import asyncio
import logging
import os
import re
import tempfile
import weakref
from http import HTTPStatus
from pathlib import Path

import torch
import websockets
from websockets.server import ServerProtocol

from auth import TokenStore, bearer_of
from core.protocol import MsgType, FLAG_BLOB, FLAG_RESPONSE, PROTOCOL_VERSION, encode_frame, encode_command, decode_frame, decode_command
from core.models import Job, MeasureTask

log = logging.getLogger("stemia")

OUTPUT_CHUNK_SIZE = 256 * 1024  # 256 KB per output chunk

# Set at image build time, `docker build --build-arg STEMIA_VERSION=x.y.z`
VERSION = os.environ.get("STEMIA_VERSION", "unknown")

# The device demucs `Separator` separates on, it uses CUDA whenever available, and the CPU otherwise
DEVICE = "gpu" if torch.cuda.is_available() else "cpu"

# The threads torch uses for its work on the CPU, the default of torch is one per core.
# On a GPU the CPU only decodes, encodes and feeds the GPU, so the default is wasteful.
# A separation took 10.5 s at 636-712% CPU with 20 threads, and 8.5 s at 104% CPU with 2 threads (RTX 3060 Ti, one track).
# The wasted CPU starves the other processes of the host, such as the radio, whose audio then skips.
# On the CPU device the threads do the separation itself, so torch keeps its default there.
# `STEMIA_THREADS` overrides it, 0 means the default of torch
GPU_THREADS = 2


def limit_threads() -> int:
    configured = os.environ.get("STEMIA_THREADS", "").strip()

    if configured:
        threads = int(configured)
    else:
        threads = GPU_THREADS if DEVICE == "gpu" else 0

    if threads > 0:
        torch.set_num_threads(threads)

    return torch.get_num_threads()

# Jobs (running + waiting) the server holds at once, a job beyond this is refused as busy.
# Raising it hides the upload time of the next track behind the current job,
# but a client which sees the server as free may then queue behind another client.
MAX_BACKLOG = 1

# Without any token, the server takes nobody, unless this says so. It is for a trusted, private network
ALLOW_ANONYMOUS = os.environ.get("STEMIA_ALLOW_ANONYMOUS", "").strip().lower() in ("1", "true", "yes")

# The most bytes a client may upload for one job
MAX_INPUT_BYTES = int(os.environ.get("STEMIA_MAX_INPUT_MB", "200")) * 1024 * 1024


# The format of an uploaded input, the file is saved as `input.<format>` so that the decoder can tell the format.
# A client never names the file, only the format, and it can only be letters and digits.
# Which formats can be read is up to the decoder, an unsupported one fails the job with its own error
INPUT_FORMAT = re.compile(r"[a-z0-9]{1,16}")


class StemServer:
    def __init__(self):
        # Separation queues (high drained first)
        self.high_queue: asyncio.Queue[Job] = asyncio.Queue()
        self.normal_queue: asyncio.Queue[Job] = asyncio.Queue()

        # Measurement queue
        self.measure_queue: asyncio.Queue[MeasureTask] = asyncio.Queue()

        # jobId -> Job for cancellation / binary frame routing
        self.pending: dict[str, Job] = {}

        # jobId -> asyncio.Event, set when file:input binary frame arrives
        self.input_ready: dict[str, asyncio.Event] = {}

        # jobId -> accumulated chunks for chunked uploads
        self.input_chunks: dict[str, list[bytes]] = {}

        # jobId -> bytes received so far, to stop an upload which grows beyond MAX_INPUT_BYTES
        self.input_sizes: dict[str, int] = {}

        # Every connected client, they all get the status
        self.clients: set[ServerProtocol] = set()

        # Accepted jobs which are not yet taken by the separation worker
        self.waiting: dict[str, Job] = {}

        # The job held by the separation worker, until the separation is over
        self.current: Job | None = None

        self.last_status: dict | None = None

        self.tokens = TokenStore()
        self.allow_anonymous = ALLOW_ANONYMOUS

        # The name of the token which each connected client came with, none while the server is open
        self.client_names: weakref.WeakKeyDictionary = weakref.WeakKeyDictionary()

    def status(self) -> dict:
        return {
            "running": 1 if self.current else 0,
            "queued": sum(1 for job in self.waiting.values() if not job.cancelled),
        }

    def is_busy(self) -> bool:
        status = self.status()
        return status["running"] + status["queued"] >= MAX_BACKLOG

    async def broadcast_status(self) -> None:
        """Tell all clients how busy the server is, only when it has changed"""
        status = self.status()

        if status == self.last_status:
            return

        self.last_status = status

        await asyncio.gather(
            *(self.send_command(ws, MsgType.STATUS_REPLY, status) for ws in list(self.clients))
        )

    def find_job(self, job_id: str) -> Job | None:
        """A job which is waiting, or the one being separated, which is no longer in `pending`"""
        if job := self.pending.get(job_id):
            return job

        if self.current and self.current.job_id == job_id:
            return self.current

        return None

    def live_jobs(self) -> list[Job]:
        jobs = list(self.pending.values())

        if self.current and self.current not in jobs:
            jobs.append(self.current)

        return jobs

    def discard_job(self, job_id: str) -> None:
        self.pending.pop(job_id, None)
        self.input_ready.pop(job_id, None)
        self.input_chunks.pop(job_id, None)
        self.input_sizes.pop(job_id, None)

    async def refuse_input(self, job: Job) -> None:
        """Stop a job whose upload is larger than allowed, its worker wakes up and finds it cancelled"""
        log.warning("job %s refused: input larger than %d bytes", job.job_id, MAX_INPUT_BYTES)

        job.cancelled = True
        self.input_chunks.pop(job.job_id, None)
        self.input_sizes.pop(job.job_id, None)

        if event := self.input_ready.get(job.job_id):
            event.set()

        await self.send_command(job.ws, MsgType.JOB_ERROR, {
            "jobId": job.job_id,
            "trackId": job.track_id,
            "error": "Input is too large",
            "code": "too_large",
        })

    async def send_command(self, ws: ServerProtocol, msg_type: MsgType, data: dict):
        try:
            await ws.send(encode_command(msg_type, data))
        except websockets.ConnectionClosed:
            pass

    async def send_file_chunked(self, ws: ServerProtocol, job_id: str, data: bytes):
        total = len(data)
        offset = 0
        try:
            while offset < total:
                end = min(offset + OUTPUT_CHUNK_SIZE, total)
                chunk = data[offset:end]
                offset = end
                is_last = (offset >= total)
                msg_type = MsgType.FILE_OUTPUT_END if is_last else MsgType.FILE_OUTPUT_CHUNK
                await ws.send(encode_frame(msg_type, job_id, chunk))
        except websockets.ConnectionClosed:
            pass

    async def fetch_job(self) -> Job:
        job = await self._next_job()

        self.waiting.pop(job.job_id, None)
        self.current = job

        await self.broadcast_status()
        return job

    async def end_job(self) -> None:
        self.current = None
        await self.broadcast_status()

    async def _next_job(self) -> Job:
        while True:
            try:
                return self.high_queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
            try:
                return self.normal_queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
            await asyncio.sleep(0.05)

    def authenticate(self, connection, request):
        """
        Runs when a client asks to upgrade, before any frame is read or any byte is accepted.
        Returns a response to refuse the client, or None to let it in
        """
        try:
            has_tokens, name = self.tokens.check(bearer_of(request.headers.get("Authorization")))
        except Exception:
            # Not able to tell who is who, so nobody comes in
            log.exception("the tokens could not be read, refusing %s", connection.remote_address)
            return connection.respond(HTTPStatus.INTERNAL_SERVER_ERROR, "The tokens could not be read\n")

        if not has_tokens and self.allow_anonymous:
            return None

        if name is None:
            if has_tokens:
                log.warning("unauthorized: %s", connection.remote_address)
            else:
                log.warning("refused %s: there is no token, and anonymous access is not allowed", connection.remote_address)

            response = connection.respond(HTTPStatus.UNAUTHORIZED, "Unauthorized\n")
            response.headers["WWW-Authenticate"] = "Bearer"
            return response

        self.client_names[connection] = name
        return None

    async def handle(self, ws: ServerProtocol):
        name = self.client_names.get(ws)
        log.info("client connected: %s%s", ws.remote_address, f" ({name})" if name else "")
        self.clients.add(ws)
        try:
            async for raw in ws:
                if not isinstance(raw, bytes):
                    log.warning("unexpected text frame from client")
                    continue

                try:
                    frame = decode_frame(raw)
                except Exception as e:
                    log.warning("invalid binary frame: %s", e)
                    continue

                if frame.msg_type & FLAG_RESPONSE:
                    log.warning("malformed request: response flag set in client frame 0x%02x", frame.msg_type)
                    continue

                # file/blob frames
                if frame.msg_type & FLAG_BLOB:
                    match frame.msg_type:
                        case MsgType.FILE_INPUT_CHUNK:
                            # Only a job of this client which waits for its input may upload
                            if (job := self.pending.get(frame.job_id)) is None or job.ws is not ws or job.cancelled:
                                continue

                            self.input_chunks.setdefault(frame.job_id, []).append(frame.payload)

                            received = self.input_sizes.get(frame.job_id, 0) + len(frame.payload)
                            self.input_sizes[frame.job_id] = received

                            if received > MAX_INPUT_BYTES:
                                await self.refuse_input(job)

                        case MsgType.FILE_INPUT_END:
                            chunks = self.input_chunks.pop(frame.job_id, [])

                            if frame.payload:
                                chunks.append(frame.payload)

                            self.input_sizes.pop(frame.job_id, None)

                            if (job := self.pending.get(frame.job_id)) and job.ws is ws and not job.cancelled:
                                data = b"".join(chunks)

                                if len(data) > MAX_INPUT_BYTES:
                                    await self.refuse_input(job)
                                    continue

                                Path(job.input_path).write_bytes(data)
                                event = self.input_ready.get(frame.job_id)

                                if event:
                                    event.set()

                                log.info("job %s received input file (%d bytes)", frame.job_id, len(data))

                        case _:
                            log.warning("unknown file/blob msg_type: 0x%02x", frame.msg_type)

                # command frames
                else:
                    try:
                        msg = decode_command(frame)
                    except Exception as e:
                        log.warning("invalid command payload: %s", e)
                        continue

                    match frame.msg_type:
                        case MsgType.HELLO:
                            await self.send_command(ws, MsgType.HELLO_REPLY, {
                                "server": "stemia",
                                "protocol": PROTOCOL_VERSION,
                                "version": VERSION,
                                "device": DEVICE,
                            })

                            await self.send_command(ws, MsgType.STATUS_REPLY, self.status())

                            log.info("hello from client %s (protocol=%s)", ws.remote_address, msg.get("protocol"))

                        case MsgType.STATUS:
                            await self.send_command(ws, MsgType.STATUS_REPLY, self.status())

                        case MsgType.JOB_SUBMIT:
                            job_id = msg["jobId"]

                            if self.is_busy():
                                await self.send_command(ws, MsgType.JOB_ERROR, {
                                    "jobId": job_id,
                                    "trackId": msg.get("trackId", ""),
                                    "error": "Server is busy",
                                    "code": "busy",
                                })

                                log.info("job %s refused: busy", job_id)
                                continue

                            track_id = msg.get("trackId")
                            input_format = msg.get("format")

                            # The server never reads or writes a path of its own client's choosing:
                            # the input is uploaded and saved under a name made here, from a known format.
                            # The trackId is only echoed back, it may hold any character, base64 has a slash
                            if not isinstance(track_id, str) or not isinstance(input_format, str) or not INPUT_FORMAT.fullmatch(input_format):
                                await self.send_command(ws, MsgType.JOB_ERROR, {
                                    "jobId": job_id,
                                    "trackId": track_id if isinstance(track_id, str) else "",
                                    "error": "A job needs a trackId and a format, letters and digits only, the input is uploaded",
                                    "code": "invalid",
                                })

                                log.warning("job %s refused: invalid trackId or format %r", job_id, input_format)
                                continue

                            priority = msg.get("priority", "normal")

                            tmp = tempfile.mkdtemp(prefix="stemia_")
                            self.input_ready[job_id] = asyncio.Event()

                            job = Job(
                                job_id=job_id,
                                track_id=track_id,
                                input_path=os.path.join(tmp, f"input.{input_format}"),
                                output_dir=tmp,
                                temp_dir=tmp,
                                ws=ws,
                                priority=priority,
                            )
                            self.pending[job_id] = job
                            self.waiting[job_id] = job

                            await (self.high_queue if priority == "high" else self.normal_queue).put(job)

                            await self.send_command(ws, MsgType.JOB_ACCEPTED, {"jobId": job_id})
                            await self.broadcast_status()

                            log.info("job %s accepted (priority=%s)", job_id, priority)

                        case MsgType.JOB_CANCEL:
                            job_id = msg["jobId"]

                            if job := self.find_job(job_id):
                                job.cancelled = True
                                if event := self.input_ready.get(job_id):
                                    event.set()

                                log.info("job %s marked cancelled", job_id)
                                await self.broadcast_status()

                        case _:
                            log.warning("unknown command msg_type: 0x%02x", frame.msg_type)

        except websockets.ConnectionClosed:
            pass
        finally:
            self.clients.discard(ws)

            for job in self.live_jobs():
                if job.ws is ws:
                    job.cancelled = True
                    if event := self.input_ready.get(job.job_id):
                        event.set()

                    log.info("job %s cancelled: client disconnected", job.job_id)

            log.info("client disconnected: %s%s", ws.remote_address, f" ({name})" if name else "")
            await self.broadcast_status()

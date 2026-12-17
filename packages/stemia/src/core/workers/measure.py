import asyncio
import logging
from pathlib import Path

import av
import numpy as np
import torch
import torchaudio
from scipy.signal import correlate

from core.protocol import MsgType
from ..server import StemServer

log = logging.getLogger("stemia")

# Offset in seconds used when it cannot be measured, close to what the real ones are
FALLBACK_OFFSET = 0.025


def _decode_mono(path: str, rate: int) -> np.ndarray:
    chunks = []
    with av.open(path) as container:
        resampler = av.AudioResampler(format="fltp", layout="mono", rate=rate)

        # Decode packet by packet, a damaged frame in the middle of an mp3 is skipped like the separation does,
        # `container.decode` would give up on the whole file
        for packet in container.demux(audio=0):
            try:
                frames = packet.decode()
            except av.error.InvalidDataError:
                log.warning("skipped a damaged packet while decoding %s", Path(path).name)
                continue

            for frame in frames:
                for rf in resampler.resample(frame):
                    chunks.append(rf.to_ndarray()[0])

        for rf in resampler.resample(None):
            chunks.append(rf.to_ndarray()[0])

    return np.concatenate(chunks) if chunks else np.array([], dtype=np.float32)


def measure_offset(original_path: str, stem_path: str) -> float:
    sr = 44100  # resolution = ~22µs, refined to sub-sample below

    window = sr * 2           # correlation window
    step = sr * 2             # distance between candidate windows
    scan_max = sr * 60        # do not look further than this into the track
    max_lag = int(sr * 0.25)  # the real offset is a few tens of ms, never a second

    # A window must carry this much energy, relative to the whole track, in both signals.
    # Silent or near-silent intros give a flat correlation, which has no meaningful peak
    min_energy = 0.3
    # Minimum normalized correlation to trust a peak (the stem lacks vocals, so it never reaches 1)
    min_quality = 0.3

    fallback_offset = FALLBACK_OFFSET

    orig = _decode_mono(original_path, sr)
    stem = _decode_mono(stem_path, sr)

    if len(orig) < window or len(stem) < window:
        return fallback_offset

    orig_rms = float(np.sqrt(np.mean(orig ** 2)) + 1e-9)
    stem_rms = float(np.sqrt(np.mean(stem ** 2)) + 1e-9)

    limit = min(len(orig), len(stem), scan_max)
    pos = 0

    while pos + window <= limit:
        orig_f = orig[pos:pos + window]
        stem_f = stem[pos:pos + window]
        pos += step

        if float(np.sqrt(np.mean(orig_f ** 2))) / orig_rms < min_energy:
            continue

        if float(np.sqrt(np.mean(stem_f ** 2))) / stem_rms < min_energy:
            continue

        corr = correlate(orig_f, stem_f, mode="full")

        # Index of lag 0 is len(stem_f) - 1, only look at lags within +-max_lag
        zero = len(stem_f) - 1
        lo, hi = zero - max_lag, zero + max_lag + 1
        peak_idx = lo + int(np.argmax(corr[lo:hi]))

        norm = float(np.linalg.norm(orig_f) * np.linalg.norm(stem_f)) + 1e-9
        quality = float(corr[peak_idx]) / norm

        if quality < min_quality:
            continue

        # Sub-sample refinement via parabolic interpolation
        y0, y1, y2 = corr[peak_idx - 1], corr[peak_idx], corr[peak_idx + 1]
        denom = y0 - 2 * y1 + y2
        fractional = 0.5 * (y0 - y2) / denom if denom != 0 else 0.0

        lag = (peak_idx + fractional) - zero
        return float(lag) / sr  # positive = stem starts later than original

    log.warning("offset measurement found no reliable window, using %.3fs", fallback_offset)
    return fallback_offset


def measure_lufs(wav: torch.Tensor, sr: int) -> float:
    loudness = torchaudio.transforms.Loudness(sr)
    return loudness(wav).item()


def _measure(input_path: str, stem_path: str, orig, no_vocals, sr: int):
    try:
        offset = measure_offset(input_path, stem_path)
    except Exception:
        # A stem which is slightly misaligned is still better than none
        log.warning("offset measurement failed, using %.3fs", FALLBACK_OFFSET, exc_info=True)
        offset = FALLBACK_OFFSET

    orig_lufs = measure_lufs(orig, sr)
    stem_lufs = measure_lufs(no_vocals, sr)
    return offset, orig_lufs, stem_lufs


async def measure_worker(server: StemServer) -> None:
    """Runs offset+loudness measurement; overlaps with next stem job."""
    loop = asyncio.get_event_loop()
    while True:
        task = await server.measure_queue.get()
        job = task.job

        if job.cancelled:
            log.info("job %s cancelled before measurement", job.job_id)
            server.discard_job(job.job_id)
            job.cleanup_temp()
            continue

        log.info("measuring job %s", job.job_id)

        try:
            offset_seconds, orig_lufs, stem_lufs = await loop.run_in_executor(
                None, _measure, task.input_path, task.stem_path, task.orig, task.no_vocals, task.sr
            )

            gain_db = orig_lufs - stem_lufs
            result = {
                "noVocals": {
                    "offsetSeconds": offset_seconds,
                    "gainDb": gain_db,
                }
            }

            log.info("job %s done: offset=%.6fs gainDb=%.4f", job.job_id, offset_seconds, gain_db)

            if job.ws:
                await server.send_command(job.ws, MsgType.JOB_DONE, {"jobId": job.job_id, "trackId": job.track_id, "result": result})

                payload = Path(task.stem_path).read_bytes()
                await server.send_file_chunked(job.ws, job.job_id, payload)

            server.discard_job(job.job_id)
            job.cleanup_temp()

        except Exception as e:
            log.exception("job %s failed during measurement", job.job_id)

            if job.ws:
                await server.send_command(job.ws, MsgType.JOB_ERROR, {"jobId": job.job_id, "trackId": job.track_id, "error": str(e)})

            server.discard_job(job.job_id)
            job.cleanup_temp()

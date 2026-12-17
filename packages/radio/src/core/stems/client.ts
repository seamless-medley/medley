import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import { TypedEmitter } from 'tiny-typed-emitter';
import WebSocket from 'ws';
import { ZodError } from 'zod';

import { createLogger, type Logger } from '../../logging';

import {
  HelloReply,
  JobAcceptedReply,
  JobDoneReply,
  JobErrorReply,
  JobProgressReply,
  MSG_FILE_INPUT_CHUNK,
  MSG_FILE_INPUT_END,
  MSG_FILE_OUTPUT_CHUNK,
  MSG_FILE_OUTPUT_END,
  MSG_HELLO,
  MSG_HELLO_REPLY,
  MSG_JOB_ACCEPTED,
  MSG_JOB_CANCEL,
  MSG_JOB_DONE,
  MSG_JOB_ERROR,
  MSG_JOB_PROGRESS,
  MSG_JOB_SUBMIT,
  MSG_STATUS,
  MSG_STATUS_REPLY,
  PROTOCOL_VERSION,
  StatusReply,
  decodeCommand,
  decodeFrame,
  encodeCommand,
  encodeFrame,
  isResponseFrame,
  peekJobId,
  type Frame,
  type JobPriority,
} from './protocol';

const CHUNK_SIZE = 64 * 1024;

const MAX_RECONNECT_DELAY = 30_000;

const HELLO_TIMEOUT = 5_000;

/**
 * While a server cannot be reached, only the first failure is logged, and then every Nth retry
 */
const LOG_EVERY_NTH_RETRY = 10;

export type StemDevice = HelloReply['device'];

export type StemJob = {
  /**
   * The track file to separate
   */
  path: string;

  /**
   * Stable identifier of the track
   */
  trackId: string;

  priority: JobPriority;

  /**
   * Where the stem is written to
   */
  outputFile: string;
}

export type StemJobResult = {
  offsetSeconds: number;
  gainDb: number;
}

export type StemRun = {
  /**
   * Settles when the job is done and its output file is completely written
   */
  result: Promise<StemJobResult>;

  /**
   * Stop the job, `result` is then rejected with `StemCancelledError`
   */
  cancel(): void;
}

/**
 * The connection was lost while the job was running, it is safe to run the job on another server
 */
export class StemDisconnectedError extends Error {
  constructor() {
    super('Disconnected');
  }
}

/**
 * The server holds as many jobs as it takes, the job is safe to run on this server later, or on another one
 */
export class StemBusyError extends Error {
  constructor() {
    super('Server is busy');
  }
}

export class StemCancelledError extends Error {
  constructor() {
    super('Cancelled');
  }
}

export type StemClientEvents = {
  /**
   * Connected to a compatible stemia server, the handshake is completed
   */
  connected: () => void;
  disconnected: () => void;
  /**
   * Connected and the server is free to take a job
   */
  idle: () => void;
}

type ActiveJob = {
  id: string;
  job: StemJob;
  upload: AbortController;
  /**
   * Settles when the server has accepted the job, or the job is over
   */
  accepted: Promise<void>;
  markAccepted: () => void;
  /**
   * Called for every report of the server, which repeats while the job works.
   * `progress` is a percentage of the stage, when the server knows it
   */
  onStage?: (stage: 'separating' | 'measuring', progress?: number) => void;
  result?: StemJobResult;
  out?: WriteStream;
  resolve: (result: StemJobResult) => void;
  reject: (error: Error) => void;
}

const describeError = (e: unknown) => e instanceof ZodError
  ? e.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ')
  : (e as Error).message;

/**
 * A stemia server, with the token it requires, if any
 */
export type StemEndpoint = {
  url: string;

  /**
   * Sent as a bearer token when connecting, a server on a trusted, private network may not require it
   */
  token?: string;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Client of a single stemia server, which separates one track at a time
 */
export class StemClient extends TypedEmitter<StemClientEvents> {
  readonly #logger: Logger;
  readonly #token?: string;

  #ws?: WebSocket;

  /**
   * True only after the server has answered the hello and proved to be a compatible stemia
   */
  #ready = false;
  #device?: StemDevice;
  #helloTimer?: NodeJS.Timeout;

  /**
   * The last status reported by the server, which covers jobs of any client, undefined until known
   */
  #status?: StatusReply;
  #retries = 0;
  #reconnectTimer?: NodeJS.Timeout;
  #stopped = true;

  #active?: ActiveJob;

  readonly endpoint: string;

  constructor({ url, token }: StemEndpoint) {
    super();
    this.#logger = createLogger({ name: 'stem-client' });

    this.endpoint = url;
    this.#token = token;

    if (token && url.startsWith('ws://') && !LOOPBACK_HOSTS.has(new URL(url).hostname)) {
      this.#logger.warn('The token is sent to %s unencrypted, use wss:// unless this is a trusted, private network', url);
    }
  }

  /**
   * Connected to a compatible stemia server, the handshake is completed
   */
  get connected() {
    return this.#ready && this.#ws?.readyState === WebSocket.OPEN;
  }

  /**
   * Connected, and neither this client nor any other client keeps the server busy
   */
  get idle() {
    return this.connected
      && this.#active === undefined
      && this.#status !== undefined
      && this.#status.running + this.#status.queued === 0;
  }

  /**
   * Ask the server for its status, the reply arrives like the status the server sends by itself
   */
  requestStatus() {
    if (this.connected) {
      this.#ws!.send(encodeCommand(MSG_STATUS, {}));
    }
  }

  /**
   * The device the server separates on, known once connected
   */
  get device() {
    return this.#device;
  }

  start() {
    if (!this.#stopped) {
      return;
    }

    this.#stopped = false;
    this.#connect();
  }

  stop() {
    this.#stopped = true;

    clearTimeout(this.#reconnectTimer);
    clearTimeout(this.#helloTimer);

    if (this.#active) {
      this.#finish(this.#active, new StemCancelledError());
    }

    this.#ws?.close();
    this.#ws = undefined;
    this.#ready = false;
  }

  /**
   * Run a job, the client must be idle
   */
  run(job: StemJob, onStage?: ActiveJob['onStage']): StemRun {
    const ws = this.#ws;

    if (!this.idle || !ws) {
      throw new Error('Not idle');
    }

    let resolve!: ActiveJob['resolve'];
    let reject!: ActiveJob['reject'];

    const result = new Promise<StemJobResult>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    let markAccepted!: () => void;
    const accepted = new Promise<void>((res) => markAccepted = res);

    const active: ActiveJob = { id: randomUUID(), job, upload: new AbortController(), accepted, markAccepted, onStage, resolve, reject };

    this.#active = active;
    this.#logger.debug('Job %s submitted to %s: %s', active.id, this.endpoint, job.path);
    this.#upload(ws, active);

    return {
      result,
      cancel: () => {
        if (this.#active === active) {
          this.#notifyCancel(active);
          this.#finish(active, new StemCancelledError());
        }
      }
    };
  }

  #connect() {
    if (this.#stopped) {
      return;
    }

    const ws = new WebSocket(this.endpoint, {
      headers: this.#token ? { Authorization: `Bearer ${this.#token}` } : undefined
    });

    this.#ws = ws;

    ws.on('open', () => {
      this.#helloTimer = setTimeout(() => this.#reject(ws, 'Handshake timed out'), HELLO_TIMEOUT);
      ws.send(encodeCommand(MSG_HELLO, { protocol: PROTOCOL_VERSION }));
    });

    ws.on('message', this.#onMessage);

    ws.on('error', (e: Error & { errors?: Error[] }) => {
      // A refused connection is an AggregateError with an empty message, one line is enough
      let reason = e.message || e.errors?.map(({ message }) => message).join(', ') || (e as NodeJS.ErrnoException).code || 'unknown';

      // The server refuses the upgrade with 401 when the token is missing or not known
      if (reason.endsWith('Unexpected server response: 401')) {
        reason += this.#token ? ', the token is not accepted' : ', the server requires a token';
      }

      // Retries of a server which has not been reachable are reported by `#onClose`
      (this.#ready || this.#retries === 0 || this.#retries % LOG_EVERY_NTH_RETRY === 0 ? this.#logger.warn : this.#logger.debug).call(
        this.#logger,
        'Socket error: %s: %s',
        this.endpoint,
        reason
      );
    });

    ws.on('close', () => this.#onClose(ws));
  }

  #onMessage = (data: WebSocket.RawData, isBinary: boolean) => {
    // A frame which is still on its way when the client is stopped is of no use
    if (!this.#ws) {
      return;
    }

    const frame = isBinary
      ? decodeFrame(
        Buffer.isBuffer(data) ? data
          : Array.isArray(data) ? Buffer.concat(data)
          : Buffer.from(data)
      )
      : undefined;

    if (!frame) {
      this.#logger.error('Invalid frame from %s', this.endpoint);

      if (!this.#ready && this.#ws) {
        this.#reject(this.#ws, 'Invalid frame before handshake');
      }

      return;
    }

    try {
      this.#handleFrame(frame);
    }
    catch (e) {
      this.#logger.error(e, 'Invalid reply from %s', this.endpoint);

      const active = this.#active;

      if (active && peekJobId(frame) === active.id) {
        this.#fail(active, describeError(e));
      }
    }
  }

  /**
   * Drop a connection which is not a compatible stemia server, the usual reconnect backoff applies
   */
  #reject(ws: WebSocket, reason: string) {
    if (this.#ws !== ws) {
      return;
    }

    this.#logger.error('Rejecting %s: %s', this.endpoint, reason);
    ws.terminate();
  }

  #completeHandshake(ws: WebSocket, reply: HelloReply) {
    clearTimeout(this.#helloTimer);

    if (reply.protocol !== PROTOCOL_VERSION) {
      this.#reject(ws, `Protocol version mismatch, server: ${reply.protocol}, client: ${PROTOCOL_VERSION}`);
      return;
    }

    this.#ready = true;
    this.#device = reply.device;
    this.#status = undefined;
    this.#retries = 0;
    this.#logger.info('Connected to %s, stemia %s on %s', this.endpoint, reply.version ?? 'unknown', reply.device);

    // The server sends its status right after the hello reply, the client is not idle until then
    this.emit('connected');
  }

  #onClose(ws: WebSocket) {
    if (this.#ws !== ws) {
      return;
    }

    clearTimeout(this.#helloTimer);

    const wasReady = this.#ready;

    this.#ready = false;
    this.#status = undefined;
    this.#ws = undefined;

    if (this.#active) {
      this.#finish(this.#active, new StemDisconnectedError());
    }

    if (wasReady) {
      this.emit('disconnected');
    }

    if (!this.#stopped) {
      const retries = this.#retries++;
      const delay = Math.min(1000 * 2 ** retries, MAX_RECONNECT_DELAY);

      // Only a connection that was established can be "disconnected", the rest simply failed to connect
      if (wasReady) {
        this.#logger.warn('Disconnected from %s, reconnecting in %d ms', this.endpoint, delay);
      }
      else if (retries % LOG_EVERY_NTH_RETRY === 0) {
        this.#logger.warn('Could not connect to %s, retrying in up to %d ms (%d attempts so far)', this.endpoint, MAX_RECONNECT_DELAY, retries + 1);
      }
      else {
        this.#logger.debug('Could not connect to %s, retrying in %d ms', this.endpoint, delay);
      }

      this.#reconnectTimer = setTimeout(() => this.#connect(), delay);
    }
  }

  async #upload(ws: WebSocket, active: ActiveJob) {
    const { job, id, upload } = active;

    const send = (data: Buffer) => new Promise<void>((resolve, reject) => {
      ws.send(data, (e) => e ? reject(e) : resolve());
    });

    try {
      await mkdir(dirname(job.outputFile), { recursive: true });
      const { size } = await stat(job.path);

      await send(encodeCommand(MSG_JOB_SUBMIT, {
        jobId: id,
        trackId: job.trackId,
        priority: job.priority,
        format: extname(job.path).slice(1).toLowerCase()
      }));

      // A refused job must not cost an upload
      await active.accepted;

      if (upload.signal.aborted) {
        return;
      }

      this.#logger.debug('Job %s accepted by %s, uploading %d bytes', id, this.endpoint, size);

      if (size === 0) {
        await send(encodeFrame(MSG_FILE_INPUT_END, id, Buffer.alloc(0)));
        return;
      }

      let sent = 0;

      for await (const chunk of createReadStream(job.path, { highWaterMark: CHUNK_SIZE, signal: upload.signal })) {
        sent += chunk.length;
        await send(encodeFrame(sent >= size ? MSG_FILE_INPUT_END : MSG_FILE_INPUT_CHUNK, id, chunk as Buffer));
      }
    }
    catch (e) {
      if (!upload.signal.aborted && this.#active === active) {
        this.#fail(active, (e as Error).message);
      }
    }
  }

  /**
   * Replies of a job which is not the active one are ignored, anything else unexpected throws
   */
  #handleFrame(frame: Frame) {
    if (!this.#ready) {
      // Until the handshake completes, the only acceptable frame is a valid hello reply
      const ws = this.#ws!;

      if (frame.msgType !== MSG_HELLO_REPLY) {
        this.#reject(ws, `Unexpected frame 0x${frame.msgType.toString(16)} before handshake`);
        return;
      }

      let reply: HelloReply;

      try {
        reply = decodeCommand(frame, HelloReply);
      }
      catch (e) {
        this.#reject(ws, `Not a stemia server, ${describeError(e)}`);
        return;
      }

      this.#completeHandshake(ws, reply);
      return;
    }

    if (!isResponseFrame(frame.msgType)) {
      throw new Error(`Malformed frame 0x${frame.msgType.toString(16)}`);
    }

    switch (frame.msgType) {
      case MSG_HELLO_REPLY:
        throw new Error('Hello received more than once');

      case MSG_FILE_OUTPUT_CHUNK:
      case MSG_FILE_OUTPUT_END: {
        const active = this.#activeOf(frame.jobId);

        if (!active) {
          return;
        }

        if (!active.out) {
          throw new Error('File received before the job is done');
        }

        if (frame.payload.length > 0) {
          active.out.write(frame.payload);
        }

        if (frame.msgType === MSG_FILE_OUTPUT_END) {
          const out = active.out;
          active.out = undefined;
          out.end(() => this.#finish(active));
        }

        return;
      }

      case MSG_STATUS_REPLY: {
        this.#status = decodeCommand(frame, StatusReply);
        this.#logger.debug('Status of %s: running=%d queued=%d', this.endpoint, this.#status.running, this.#status.queued);

        if (this.idle) {
          this.emit('idle');
        }

        return;
      }

      case MSG_JOB_ACCEPTED: {
        const { jobId } = decodeCommand(frame, JobAcceptedReply);
        this.#activeOf(jobId)?.markAccepted();
        return;
      }

      case MSG_JOB_PROGRESS: {
        const { jobId, stage, progress } = decodeCommand(frame, JobProgressReply);
        this.#activeOf(jobId)?.onStage?.(stage, progress);
        return;
      }

      case MSG_JOB_DONE: {
        const { jobId, result } = decodeCommand(frame, JobDoneReply);
        const active = this.#activeOf(jobId);

        if (!active) {
          return;
        }

        if (active.result) {
          throw new Error('Job is done more than once');
        }

        const noVocals = result.noVocals;

        if (!noVocals) {
          this.#fail(active, 'Missing noVocals result');
          return;
        }

        this.#logger.debug('Job %s done on %s, receiving the stem', jobId, this.endpoint);
        active.result = { offsetSeconds: noVocals.offsetSeconds, gainDb: noVocals.gainDb };
        active.out = createWriteStream(active.job.outputFile);
        active.out.on('error', (e) => this.#fail(active, e.message));

        return;
      }

      case MSG_JOB_ERROR: {
        const { jobId, error, code } = decodeCommand(frame, JobErrorReply);
        const active = this.#activeOf(jobId);

        if (active) {
          if (code === 'busy') {
            // What we knew about the server is outdated, wait for the fresh one before sending anything again
            this.#status = undefined;
            this.requestStatus();
            this.#finish(active, new StemBusyError());
            return;
          }

          // The server has already dropped the job, no need to cancel it
          this.#finish(active, new Error(error));
        }

        return;
      }
    }

    throw new Error(`Unknown frame 0x${frame.msgType.toString(16)}`);
  }

  #activeOf(jobId: string) {
    return this.#active?.id === jobId ? this.#active : undefined;
  }

  #notifyCancel(active: ActiveJob) {
    if (this.connected) {
      this.#ws!.send(encodeCommand(MSG_JOB_CANCEL, { jobId: active.id }));
    }
  }

  /**
   * Fail the job, also tells the server to stop working on it
   */
  #fail(active: ActiveJob, message: string) {
    this.#notifyCancel(active);
    this.#finish(active, new Error(message));
  }

  /**
   * Settle the job, with an error or successfully, then the client takes another job
   */
  #finish(active: ActiveJob, error?: Error) {
    if (this.#active !== active) {
      return;
    }

    this.#active = undefined;

    active.upload.abort();
    active.markAccepted();
    active.out?.destroy();

    if (error) {
      active.reject(error);
    }
    else if (active.result) {
      active.resolve(active.result);
    }
    else {
      active.reject(new Error('Finished without a result'));
    }

    if (this.idle) {
      this.emit('idle');
    }
  }
}

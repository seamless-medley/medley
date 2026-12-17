import { z } from 'zod';

/**
 * Stemia binary frame protocol, mirrors `packages/stemia/src/core/protocol.py`
 *
 * Frame layout:
 *   [1 byte : msgType]
 *   [4 bytes: jobId length, big-endian uint32]
 *   [N bytes: jobId (UTF-8)]
 *   [R bytes: payload]
 *
 * Command frames have an empty jobId and a UTF-8 JSON payload.
 * File frames carry the jobId and raw bytes.
 */

export const FLAG_BLOB = 1 << 7;
export const FLAG_RESPONSE = 1 << 6;

// 0x00-0x0f: protocol intrinsics, 0x10-: jobs
export const MSG_HELLO = 0x00;
export const MSG_STATUS = 0x01;
export const MSG_JOB_SUBMIT = 0x10;
export const MSG_JOB_CANCEL = 0x11;

// 0x40-0x4f: protocol intrinsics, 0x50-: jobs
export const MSG_HELLO_REPLY = FLAG_RESPONSE | 0x00;
export const MSG_STATUS_REPLY = FLAG_RESPONSE | 0x01;
export const MSG_JOB_ACCEPTED = FLAG_RESPONSE | 0x10;
export const MSG_JOB_PROGRESS = FLAG_RESPONSE | 0x11;
export const MSG_JOB_DONE = FLAG_RESPONSE | 0x12;
export const MSG_JOB_ERROR = FLAG_RESPONSE | 0x13;

/**
 * Bump together with `PROTOCOL_VERSION` in `packages/stemia/src/core/protocol.py`
 */
export const PROTOCOL_VERSION = 1;

export const MSG_FILE_INPUT_CHUNK = 0x80;
export const MSG_FILE_INPUT_END = 0x81;

export const MSG_FILE_OUTPUT_CHUNK = 0xc0;
export const MSG_FILE_OUTPUT_END = 0xc1;


export type JobPriority = 'normal' | 'high';

export type JobSubmitRequest = {
  jobId: string;
  trackId: string;
  priority: JobPriority;
  /**
   * The format of the input which is going to be uploaded, the file extension without the dot, like `mp3`
   */
  format: string;
}

export type JobCancelRequest = {
  jobId: string;
}

export type HelloRequest = {
  protocol: number;
}

export const HelloReply = z.object({
  server: z.literal('stemia'),
  protocol: z.number(),
  version: z.string().optional(),
  device: z.enum(['gpu', 'cpu'])
});

export type HelloReply = z.infer<typeof HelloReply>;

/**
 * How busy a server is, it sends this by itself whenever it changes, and when asked
 */
export const StatusReply = z.object({
  /**
   * Jobs being separated
   */
  running: z.int().min(0),
  /**
   * Jobs accepted but waiting for their turn
   */
  queued: z.int().min(0)
});

export type StatusReply = z.infer<typeof StatusReply>;

export const JobAcceptedReply = z.object({
  jobId: z.string()
});

export type JobAcceptedReply = z.infer<typeof JobAcceptedReply>;

export const JobProgressReply = z.object({
  jobId: z.string(),
  stage: z.enum(['separating', 'measuring']),
  progress: z.number().optional()
});

export type JobProgressReply = z.infer<typeof JobProgressReply>;

export const JobDoneReply = z.object({
  jobId: z.string(),
  trackId: z.string(),
  result: z.record(z.string(), z.object({
    offsetSeconds: z.number(),
    gainDb: z.number()
  }))
});

export type JobDoneReply = z.infer<typeof JobDoneReply>;

export const JobErrorReply = z.object({
  jobId: z.string(),
  trackId: z.string(),
  error: z.string(),
  /**
   * `busy`: the server takes no more jobs for now, the job is safe to send again later
   */
  code: z.string().optional()
});

export type JobErrorReply = z.infer<typeof JobErrorReply>;

type JobReplySchema =
  | typeof HelloReply
  | typeof StatusReply
  | typeof JobAcceptedReply
  | typeof JobProgressReply
  | typeof JobDoneReply
  | typeof JobErrorReply;

export type Frame = {
  msgType: number;
  jobId: string;
  payload: Buffer;
}

const HEADER_SIZE = 5;

export const isResponseFrame = (msgType: number) => (msgType & FLAG_RESPONSE) !== 0;

export function encodeFrame(msgType: number, jobId: string, payload: Buffer): Buffer {
  const jobIdBytes = Buffer.from(jobId, 'utf8');
  const header = Buffer.alloc(HEADER_SIZE);

  header.writeUInt8(msgType & 0xFF, 0);
  header.writeUInt32BE(jobIdBytes.length, 1);

  return Buffer.concat([header, jobIdBytes, payload]);
}

export function encodeCommand(msgType: typeof MSG_JOB_SUBMIT, data: JobSubmitRequest): Buffer;
export function encodeCommand(msgType: typeof MSG_JOB_CANCEL, data: JobCancelRequest): Buffer;
export function encodeCommand(msgType: typeof MSG_HELLO, data: HelloRequest): Buffer;
export function encodeCommand(msgType: typeof MSG_STATUS, data: Record<string, never>): Buffer;
export function encodeCommand(msgType: number, data: object): Buffer {
  return encodeFrame(msgType, '', Buffer.from(JSON.stringify(data), 'utf8'));
}

export function decodeFrame(data: Buffer): Frame | undefined {
  if (data.length < HEADER_SIZE) {
    return;
  }

  const msgType = data.readUInt8(0) & 0xFF;
  const jobIdLength = data.readUInt32BE(1);
  const offset = HEADER_SIZE + jobIdLength;

  if (data.length < offset) {
    return;
  }

  return {
    msgType,
    jobId: data.toString('utf8', HEADER_SIZE, offset),
    payload: data.subarray(offset)
  }
}

/**
 * Best effort to find which job a frame belongs to, even when its payload is malformed
 */
export function peekJobId(frame: Frame): string | undefined {
  if (frame.jobId) {
    return frame.jobId;
  }

  try {
    const { jobId } = JSON.parse(frame.payload.toString('utf8'));
    return typeof jobId === 'string' && jobId ? jobId : undefined;
  }
  catch {
    return undefined;
  }
}

/**
 * Decode the payload of a command frame, throws when it does not match the schema
 */
export function decodeCommand<S extends JobReplySchema>(frame: Frame, schema: S): z.infer<S> {
  return schema.parse(JSON.parse(frame.payload.toString('utf8'))) as z.infer<S>;
}

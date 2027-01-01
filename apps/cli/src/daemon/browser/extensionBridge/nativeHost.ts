import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { Readable, Writable } from 'node:stream';

import { readDaemonState } from '@/persistence';

/** Chrome Native Messaging host → extension single-message limit (1 MiB). */
export const NATIVE_MESSAGING_MAX_FRAME_BYTES = 1024 * 1024;

/** Base64 chunk payload size (600 KiB) so wrapped JSON frames stay safely below 1 MiB. */
export const NATIVE_MESSAGING_CHUNK_DATA_BYTES = 600 * 1024;

/** Threshold above which outbound frames are split into base64 chunks. */
const SINGLE_FRAME_CHUNK_THRESHOLD_BYTES = 900 * 1024;

export const EXTENSION_BRIDGE_EVENTS_PATH = '/browser/extension-bridge/events';
export const EXTENSION_BRIDGE_REPLY_PATH = '/browser/extension-bridge/reply';
export const EXTENSION_BRIDGE_CONNECTION_HEADER = 'x-happier-bridge-connection';

type NativeChunkEnvelope = Readonly<{
  __happierChunk: true;
  chunkId: string;
  index: number;
  total: number;
  data: string;
}>;

function isNativeChunkEnvelope(value: unknown): value is NativeChunkEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    record.__happierChunk === true &&
    typeof record.chunkId === 'string' &&
    record.chunkId.length > 0 &&
    typeof record.index === 'number' &&
    Number.isInteger(record.index) &&
    record.index >= 0 &&
    typeof record.total === 'number' &&
    Number.isInteger(record.total) &&
    record.total > 0 &&
    record.index < record.total &&
    typeof record.data === 'string'
  );
}

function frameJsonBytes(jsonBytes: Buffer): Buffer {
  if (jsonBytes.length > NATIVE_MESSAGING_MAX_FRAME_BYTES) {
    throw new Error(
      `Native messaging frame size (${jsonBytes.length} bytes) exceeds maximum (${NATIVE_MESSAGING_MAX_FRAME_BYTES} bytes).`,
    );
  }
  const frame = Buffer.allocUnsafe(4 + jsonBytes.length);
  frame.writeUInt32LE(jsonBytes.length, 0);
  jsonBytes.copy(frame, 4);
  return frame;
}

export function encodeNativeMessageFrame(payload: unknown): Buffer {
  return frameJsonBytes(Buffer.from(JSON.stringify(payload), 'utf8'));
}

export function encodeChunkedNativeMessages(
  payload: unknown,
  chunkDataBytes: number = NATIVE_MESSAGING_CHUNK_DATA_BYTES,
): readonly Buffer[] {
  const jsonBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  if (jsonBytes.length <= SINGLE_FRAME_CHUNK_THRESHOLD_BYTES) {
    return [frameJsonBytes(jsonBytes)];
  }

  const base64 = jsonBytes.toString('base64');
  const chunkId = randomUUID();
  const total = Math.ceil(base64.length / chunkDataBytes);
  const frames: Buffer[] = [];

  for (let index = 0; index < total; index += 1) {
    const start = index * chunkDataBytes;
    const data = base64.slice(start, start + chunkDataBytes);
    const envelope: NativeChunkEnvelope = {
      __happierChunk: true,
      chunkId,
      index,
      total,
      data,
    };
    frames.push(encodeNativeMessageFrame(envelope));
  }

  return frames;
}

export type NativeMessageFrameDecoder = Readonly<{
  push(chunk: Buffer): void;
  reset(): void;
}>;

export function createNativeMessageFrameDecoder(
  onMessage: (message: unknown) => void,
  onError?: (error: Error) => void,
): NativeMessageFrameDecoder {
  const pendingChunks: Buffer[] = [];
  let pendingOffset = 0;
  let pendingBytes = 0;
  let expectedFrameLength = -1;
  const chunkBuckets = new Map<string, { total: number; parts: Array<string | undefined>; received: number }>();

  function clearPending(): void {
    pendingChunks.length = 0;
    pendingOffset = 0;
    pendingBytes = 0;
    expectedFrameLength = -1;
  }

  function peekHeaderLength(): number {
    const first = pendingChunks[0]!;
    const avail = first.length - pendingOffset;
    if (avail >= 4) {
      return first.readUInt32LE(pendingOffset);
    }
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let chunkIdx = 0;
    let offset = pendingOffset;
    for (let i = 0; i < 4; i += 1) {
      while (offset >= pendingChunks[chunkIdx]!.length) {
        chunkIdx += 1;
        offset = 0;
      }
      const byte = pendingChunks[chunkIdx]![offset]!;
      if (i === 0) b0 = byte;
      else if (i === 1) b1 = byte;
      else if (i === 2) b2 = byte;
      else b3 = byte;
      offset += 1;
    }
    return ((b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0);
  }

  function consumeBytes(length: number): Buffer {
    const first = pendingChunks[0]!;
    const avail = first.length - pendingOffset;
    if (avail >= length) {
      const slice = first.subarray(pendingOffset, pendingOffset + length);
      pendingOffset += length;
      pendingBytes -= length;
      if (pendingOffset >= first.length) {
        pendingChunks.shift();
        pendingOffset = 0;
      }
      return slice;
    }
    const parts: Buffer[] = [];
    let remaining = length;
    while (remaining > 0) {
      const head = pendingChunks[0]!;
      const headAvail = head.length - pendingOffset;
      const take = Math.min(remaining, headAvail);
      parts.push(
        pendingOffset === 0 && take === head.length
          ? head
          : head.subarray(pendingOffset, pendingOffset + take),
      );
      pendingOffset += take;
      pendingBytes -= take;
      remaining -= take;
      if (pendingOffset >= head.length) {
        pendingChunks.shift();
        pendingOffset = 0;
      }
    }
    return Buffer.concat(parts, length);
  }

  function emitError(error: Error): void {
    if (onError) {
      onError(error);
    } else {
      throw error;
    }
  }

  function deliverParsed(parsed: unknown): void {
    if (!isNativeChunkEnvelope(parsed)) {
      onMessage(parsed);
      return;
    }

    let bucket = chunkBuckets.get(parsed.chunkId);
    if (!bucket) {
      bucket = {
        total: parsed.total,
        parts: new Array<string | undefined>(parsed.total),
        received: 0,
      };
      chunkBuckets.set(parsed.chunkId, bucket);
    }

    if (bucket.total !== parsed.total) {
      chunkBuckets.delete(parsed.chunkId);
      emitError(new Error('Mismatched chunk total in native messaging stream.'));
      return;
    }

    if (bucket.parts[parsed.index] === undefined) {
      bucket.parts[parsed.index] = parsed.data;
      bucket.received += 1;
    }

    if (bucket.received === bucket.total) {
      chunkBuckets.delete(parsed.chunkId);
      try {
        const reassembledBase64 = bucket.parts.join('');
        const jsonString = Buffer.from(reassembledBase64, 'base64').toString('utf8');
        const reassembled = JSON.parse(jsonString) as unknown;
        onMessage(reassembled);
      } catch (error) {
        emitError(error instanceof Error ? error : new Error('Failed to decode chunked native message.'));
      }
    }
  }

  return {
    push(chunk: Buffer): void {
      if (chunk.length === 0) return;
      pendingChunks.push(chunk);
      pendingBytes += chunk.length;

      while (pendingBytes >= 4) {
        if (expectedFrameLength === -1) {
          const frameLength = peekHeaderLength();
          if (frameLength === 0 || frameLength > NATIVE_MESSAGING_MAX_FRAME_BYTES) {
            clearPending();
            emitError(
              new Error(
                `Invalid native messaging frame size (${frameLength} bytes; max ${NATIVE_MESSAGING_MAX_FRAME_BYTES}).`,
              ),
            );
            return;
          }
          expectedFrameLength = frameLength;
        }
        const frameLength = expectedFrameLength;
        if (pendingBytes < 4 + frameLength) {
          return;
        }
        // Advance past the 4-byte length prefix without extra copies.
        consumeBytes(4);
        const payloadSlice = consumeBytes(frameLength);
        expectedFrameLength = -1;
        try {
          const parsed = JSON.parse(payloadSlice.toString('utf8')) as unknown;
          deliverParsed(parsed);
        } catch (error) {
          emitError(error instanceof Error ? error : new Error('Failed to parse native messaging JSON frame.'));
          return;
        }
      }
    },
    reset(): void {
      clearPending();
      chunkBuckets.clear();
    },
  };
}

export type NativeMessagingHostSession = Readonly<{
  closed: Promise<void>;
  close(): void;
}>;

export async function connectNativeMessagingHostToDaemon(input: Readonly<{
  daemonPort: number;
  controlToken: string;
  stdin: Readable;
  stdout: Writable;
  host?: string;
}>): Promise<NativeMessagingHostSession> {
  const host = input.host ?? '127.0.0.1';
  let isClosed = false;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  function writeToExtension(message: unknown): void {
    if (isClosed || input.stdout.destroyed || !input.stdout.writable) return;
    const frames = encodeChunkedNativeMessages(message);
    for (const frame of frames) {
      input.stdout.write(frame);
    }
  }

  const replyAgent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  // UI delivery and drag policy can wait on another process. Keep lifecycle and command replies moving.
  const interactiveReplyAgent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  let connectionId: string | undefined;

  async function postToDaemon(message: unknown, agent: http.Agent): Promise<Record<string, unknown> | null> {
    if (isClosed) return null;
    const body = JSON.stringify(message);
    return await new Promise<Record<string, unknown> | null>((resolve, reject) => {
      const req = http.request(
        {
          host,
          port: input.daemonPort,
          path: EXTENSION_BRIDGE_REPLY_PATH,
          method: 'POST',
          agent,
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body, 'utf8'),
            'x-happier-daemon-token': input.controlToken,
            ...(connectionId ? { [EXTENSION_BRIDGE_CONNECTION_HEADER]: connectionId } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
              if (chunks.length === 0) {
                resolve(null);
                return;
              }
              try {
                const responseBuf = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
                const parsed = JSON.parse(responseBuf.toString('utf8')) as unknown;
                resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null);
              } catch {
                resolve(null);
              }
            } else {
              reject(new Error(`Daemon bridge reply failed with HTTP ${res.statusCode ?? 'unknown'}`));
            }
          });
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  let eventsReq: http.ClientRequest | null = null;
  let ndjsonBuffer = '';

  function close(): void {
    if (isClosed) return;
    isClosed = true;
    input.stdin.off('data', onStdinData);
    input.stdin.off('end', onStdinEnd);
    input.stdin.off('close', onStdinEnd);
    // Chrome keeps its pipe open until this host exits. Stop reading when the daemon stream closes.
    input.stdin.pause();
    eventsReq?.destroy();
    eventsReq = null;
    replyAgent.destroy();
    interactiveReplyAgent.destroy();
    resolveClosed();
  }

  const stdinDecoder = createNativeMessageFrameDecoder(
    (message) => {
      const msgRecord =
        message && typeof message === 'object' && !Array.isArray(message)
          ? (message as Record<string, unknown>)
          : null;
      const capture = msgRecord?.kind === 'capture_submit';
      const popupAck = capture ? 'capture_ack' : msgRecord?.kind === 'tab_handoff' ? 'tab_handoff_ack' : null;
      const popupRequestId = popupAck && typeof msgRecord?.requestId === 'string' ? msgRecord.requestId : null;
      const isDragInAuthorize = msgRecord?.kind === 'drag_in_authorize' && typeof msgRecord.requestId === 'string';
      const dragInRequestId = isDragInAuthorize ? (msgRecord.requestId as string) : null;

      void postToDaemon(message, popupAck || isDragInAuthorize ? interactiveReplyAgent : replyAgent).then(
        (responseBody) => {
          if (dragInRequestId) {
            writeToExtension({
              kind: 'drag_in_ack',
              requestId: dragInRequestId,
              ...(typeof responseBody?.allowed === 'boolean' ? { allowed: responseBody.allowed } : {}),
              ...(typeof responseBody?.policy === 'string' ? { policy: responseBody.policy } : {}),
              ...(typeof responseBody?.errorCode === 'string' ? { errorCode: responseBody.errorCode } : {}),
              ...(typeof responseBody?.error === 'string' ? { error: responseBody.error } : {}),
            });
            return;
          }
          if (popupRequestId) {
            const accepted = responseBody?.ok === true
              && (capture ? responseBody.captured === true : responseBody.handedOff === true);
            writeToExtension({
              kind: popupAck,
              requestId: popupRequestId,
              ok: accepted,
              ...(!accepted && typeof responseBody?.errorCode === 'string'
                ? { errorCode: responseBody.errorCode }
                : !accepted
                  ? { errorCode: capture ? 'capture_target_unavailable' : 'target_unavailable' }
                  : {}),
              ...(!accepted && typeof responseBody?.error === 'string'
                ? { error: responseBody.error }
                : !accepted
                  ? { error: capture ? 'Capture target is unavailable.' : 'Happier cannot receive this tab.' }
                  : {}),
              ...(!accepted && capture && responseBody?.details ? { details: responseBody.details } : {}),
            });
          }
        },
        () => {
          if (dragInRequestId) {
            writeToExtension({
              kind: 'drag_in_ack',
              requestId: dragInRequestId,
            });
            return;
          }
          if (popupRequestId) {
            writeToExtension({
              kind: popupAck,
              requestId: popupRequestId,
              ok: false,
              errorCode: 'daemon_unavailable',
              error: 'Happier daemon control server is unavailable.',
            });
            return;
          }
          writeToExtension({
            kind: 'bridge_error',
            code: 'daemon_unavailable',
            message: 'Happier daemon control server is unavailable.',
          });
        },
      );
    },
    () => {
      close();
    },
  );

  function onStdinData(chunk: Buffer): void {
    stdinDecoder.push(chunk);
  }

  function onStdinEnd(): void {
    close();
  }

  await new Promise<void>((resolve, reject) => {
    const req = http.request(
      {
        host,
        port: input.daemonPort,
        path: EXTENSION_BRIDGE_EVENTS_PATH,
        method: 'GET',
        headers: {
          accept: 'application/x-ndjson',
          'x-happier-daemon-token': input.controlToken,
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Daemon bridge events rejected with HTTP ${res.statusCode ?? 'unknown'}`));
          return;
        }
        const connectionHeader = res.headers[EXTENSION_BRIDGE_CONNECTION_HEADER];
        connectionId = typeof connectionHeader === 'string' ? connectionHeader : undefined;
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          ndjsonBuffer += chunk;
          let cursor = 0;
          let newlineIndex = ndjsonBuffer.indexOf('\n', cursor);
          while (newlineIndex !== -1) {
            const line = ndjsonBuffer.slice(cursor, newlineIndex).trim();
            cursor = newlineIndex + 1;
            if (line.length > 0) {
              try {
                const parsed = JSON.parse(line) as unknown;
                writeToExtension(parsed);
              } catch {
                // Ignore malformed keepalive/empty lines
              }
            }
            newlineIndex = ndjsonBuffer.indexOf('\n', cursor);
          }
          if (cursor > 0) {
            ndjsonBuffer = cursor >= ndjsonBuffer.length ? '' : ndjsonBuffer.slice(cursor);
          }
        });
        res.on('end', () => close());
        res.on('close', () => close());
        resolve();
      },
    );
    eventsReq = req;
    req.on('error', (err) => {
      if (!isClosed) {
        reject(err);
      }
    });
    req.end();
  });

  input.stdin.on('data', onStdinData);
  input.stdin.on('end', onStdinEnd);
  input.stdin.on('close', onStdinEnd);

  return {
    closed,
    close,
  };
}

export async function runNativeMessagingHostFromDaemonState(options?: Readonly<{
  stdin?: Readable;
  stdout?: Writable;
  readState?: typeof readDaemonState;
}>): Promise<NativeMessagingHostSession | null> {
  const stdin = options?.stdin ?? process.stdin;
  const stdout = options?.stdout ?? process.stdout;
  const readState = options?.readState ?? readDaemonState;

  const state = await readState();
  if (!state?.httpPort || !state?.controlToken) {
    const frames = encodeChunkedNativeMessages({
      kind: 'bridge_error',
      code: 'daemon_unavailable',
      message: 'Happier daemon is not running or has no active control token.',
    });
    for (const frame of frames) {
      stdout.write(frame);
    }
    return null;
  }

  return await connectNativeMessagingHostToDaemon({
    daemonPort: state.httpPort,
    controlToken: state.controlToken,
    stdin,
    stdout,
  });
}

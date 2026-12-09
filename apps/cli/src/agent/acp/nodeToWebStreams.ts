import type { Readable, Writable } from 'node:stream';
import { parseBooleanEnv } from '@happier-dev/protocol/env/parseBooleanEnv';
import { createWriteStream, type WriteStream } from 'node:fs';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { dirname, join, resolve } from 'node:path';
import { logger } from '@/ui/logger';
import { getHolderReplayRange, setHolderReplayRange } from '@/subprocess/supervision/sessionHolderReplayPosition';

const STREAM_DESTROYED_RE = /stream was destroyed/i;

export function isClosedNodeStreamWriteError(error: unknown): boolean {
    if (!(error instanceof Error) || !('code' in error)) return false;
    return error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED';
}

/**
 * Convert Node.js streams to Web Streams for ACP SDK.
 */
export function nodeToWebStreams(
    stdin: Writable,
    stdout: Readable,
    options?: Readonly<{ disableRawIoCapture?: boolean }>,
): { writable: WritableStream<Uint8Array>; readable: ReadableStream<Uint8Array> } {
    const isBenignWriteError = (error: unknown): boolean => {
        const e = error as { message?: unknown };
        const message = typeof e?.message === 'string' ? e.message : '';
        return isClosedNodeStreamWriteError(error) || STREAM_DESTROYED_RE.test(message);
    };


    const safeCloseCapture = (stream: WriteStream | undefined): void => {
        try {
            stream?.end();
        } catch {
            // ignore
        }
    };

    const capture = (() => {
        if (options?.disableRawIoCapture || !parseBooleanEnv(sessionProcessEnvironment().HAPPIER_ACP_CAPTURE_IO, false)) return null;
        const traceFile = (sessionProcessEnvironment().HAPPIER_STACK_TOOL_TRACE_FILE ?? '').toString().trim();
        const baseDir = traceFile ? dirname(resolve(sessionWorkingDirectory(), traceFile)) : sessionWorkingDirectory();
        const withCaptureErrorHandler = (stream: WriteStream, streamLabel: 'stdin' | 'stdout'): WriteStream => {
            stream.on('error', (error) => {
                logger.debug(`[nodeToWebStreams] Ignoring ACP ${streamLabel} capture stream error`, error);
            });
            return stream;
        };
        let rawStdin: WriteStream | undefined;
        let rawStdout: WriteStream | undefined;
        try {
            const stdinPath = join(baseDir, 'acp.stdin.raw');
            const stdoutPath = join(baseDir, 'acp.stdout.raw');
            rawStdin = createWriteStream(stdinPath, { flags: 'a' });
            rawStdout = createWriteStream(stdoutPath, { flags: 'a' });
            return {
                stdinStream: withCaptureErrorHandler(rawStdin, 'stdin'),
                stdoutStream: withCaptureErrorHandler(rawStdout, 'stdout'),
            } as const;
        } catch (error) {
            safeCloseCapture(rawStdin);
            safeCloseCapture(rawStdout);
            logger.debug('[nodeToWebStreams] Failed to set up ACP IO capture', error);
            return null;
        }
    })();

    let activeStdinWriteErrorHandler: ((error: unknown) => void) | null = null;
    const onStdinError = (error: unknown): void => {
        if (activeStdinWriteErrorHandler) {
            activeStdinWriteErrorHandler(error);
            return;
        }
        if (isBenignWriteError(error)) {
            return;
        }
        logger.debug(`[nodeToWebStreams] stdin stream error without active write`, error);
    };
    stdin.on('error', onStdinError);

    let activeStdinDrainHandler: (() => void) | null = null;
    const onStdinDrain = (): void => {
        const handler = activeStdinDrainHandler;
        if (handler) {
            activeStdinDrainHandler = null;
            handler();
        }
    };
    stdin.on('drain', onStdinDrain);

    const writeChunk = (chunk: Uint8Array) => {
            if (capture) {
                try {
                    capture.stdinStream.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
                } catch {
                    // ignore capture failures
                }
            }
            return new Promise<void>((resolve, reject) => {
                let drained = false;
                let wrote = false;
                let settled = false;
                const clearActiveHandlers = () => {
                    if (activeStdinWriteErrorHandler === onWriteError) {
                        activeStdinWriteErrorHandler = null;
                    }
                    if (activeStdinDrainHandler === onDrain) {
                        activeStdinDrainHandler = null;
                    }
                };

                const onWriteError = (error: unknown) => {
                    if (settled) return;
                    settled = true;
                    clearActiveHandlers();
                    if (!isBenignWriteError(error)) {
                        logger.debug(`[nodeToWebStreams] Error writing to stdin:`, error);
                    }
                    if (error instanceof Error) {
                        reject(error);
                        return;
                    }
                    reject(new Error(String(error)));
                };
                activeStdinWriteErrorHandler = onWriteError;

                const onDrain = () => {
                    drained = true;
                    if (!wrote) return;
                    if (settled) return;
                    settled = true;
                    clearActiveHandlers();
                    resolve();
                };

                // Arm the single persistent drain router before calling stdin.write()
                // to capture synchronous drain emissions without per-write EventEmitter churn.
                activeStdinDrainHandler = onDrain;

                let ok = false;
                ok = stdin.write(chunk, (err) => {
                    wrote = true;
                    if (err) {
                        onWriteError(err);
                        return;
                    }

                    if (ok) {
                        if (!settled) {
                            settled = true;
                            clearActiveHandlers();
                            resolve();
                        }
                        return;
                    }

                    if (drained && !settled) {
                        settled = true;
                        clearActiveHandlers();
                        resolve();
                    }
                });

                drained = drained || ok;
                if (ok) {
                    // No drain will be emitted for this write; disarm immediately.
                    if (activeStdinDrainHandler === onDrain) {
                        activeStdinDrainHandler = null;
                    }
                    if (wrote && !settled) {
                        settled = true;
                        clearActiveHandlers();
                        resolve();
                    }
                }
            });
        };

    const closeWritable = () => {
            return new Promise<void>((resolve) => {
                safeCloseCapture(capture?.stdinStream);
                activeStdinWriteErrorHandler = null;
                activeStdinDrainHandler = null;
                stdin.off('error', onStdinError);
                stdin.off('drain', onStdinDrain);
                stdin.end(resolve);
            });
        };

    const abortWritable = (reason: unknown) => {
            safeCloseCapture(capture?.stdinStream);
            activeStdinWriteErrorHandler = null;
            activeStdinDrainHandler = null;
            stdin.off('error', onStdinError);
            stdin.off('drain', onStdinDrain);
            stdin.destroy(reason instanceof Error ? reason : new Error(String(reason)));
        };

    const writer = {
        write: writeChunk,
        close: closeWritable,
        abort: abortWritable,
        releaseLock() {
            // Intentionally a no-op. Some packaged runtimes do not reliably support
            // reacquiring a new Web writer for every ACP frame, so we keep one stable
            // facade bound to the same underlying stdin bridge.
        },
        get closed() {
            return Promise.resolve(undefined);
        },
        get desiredSize() {
            return null;
        },
        get ready() {
            return Promise.resolve(undefined);
        },
    } as WritableStreamDefaultWriter<Uint8Array>;

    const writable = {
        getWriter() {
            return writer;
        },
        get locked() {
            return false;
        },
        abort: abortWritable,
        close: closeWritable,
    } as unknown as WritableStream<Uint8Array>;

    let cancelStdout: (() => void) | null = null;

    const readable = new ReadableStream<Uint8Array>({
        // Keep handler refs in the underlying source closure so cancel() can remove them and avoid
        // double-closing the controller when stdout emits 'end' after a destroy().
        // (This can happen when consumers cancel reads early.)
        start(controller) {
            let closed = false;
            let cancelled = false;

            const onData = (chunk: Buffer) => {
                if (cancelled) return;
                if (capture) {
                    try {
                        capture.stdoutStream.write(chunk);
                    } catch {
                        // ignore capture failures
                    }
                }
                if (closed) return;
                // Distinct Uint8Array view over the chunk's backing buffer (zero-copy)
                // so replay-range WeakMap metadata stays isolated per enqueued view.
                const bytes = Buffer.isBuffer(chunk) || ArrayBuffer.isView(chunk)
                    ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                    : new Uint8Array(chunk);
                const replay = getHolderReplayRange(chunk);
                controller.enqueue(replay ? setHolderReplayRange(bytes, replay) : bytes);
            };

            const onEnd = () => {
                if (cancelled) return;
                if (closed) return;
                closed = true;
                safeCloseCapture(capture?.stdoutStream);
                try {
                    controller.close();
                } catch {
                    // ignore double-close
                }
            };

            const onError = (err: unknown) => {
                if (cancelled) return;
                logger.debug(`[nodeToWebStreams] Stdout error:`, err);
                if (closed) return;
                closed = true;
                safeCloseCapture(capture?.stdoutStream);
                try {
                    controller.error(err);
                } catch {
                    // ignore
                }
            };

            stdout.on('data', onData);
            stdout.on('end', onEnd);
            stdout.on('error', onError);

            cancelStdout = () => {
                cancelled = true;
                closed = true;
                safeCloseCapture(capture?.stdoutStream);
                stdout.off('data', onData);
                stdout.off('end', onEnd);
                stdout.off('error', onError);
            };
        },
        cancel() {
            try {
                cancelStdout?.();
            } catch {
                // ignore
            }
            stdout.destroy();
        },
    });

    return { writable, readable };
}

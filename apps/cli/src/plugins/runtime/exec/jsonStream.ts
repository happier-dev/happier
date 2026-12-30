import type {
    ExecProcessHandleV1,
    JsonStreamClientV1,
    JsonStreamRecordListenerV1,
} from './privateContract';

import { attachJsonlLineReader } from '@/agent/runtime/jsonl/attachJsonlLineReader';
import { logger } from '@/ui/logger';

import {
    PluginExecClientError,
    createPluginExecClientAbortError,
    createPluginExecClientProtocolError,
} from './errors';
import type { HostRuntimeLimitMeasurementRecorder } from '@/agent/runtime/state/runtimeLimitMeasurement';

import { createPluginProtocolCallbackQueue } from './callbackQueue';
import type { SessionHolderAdoption } from '@/subprocess/supervision/sessionHolderAdoption';

type ReadableStreamControls = NodeJS.ReadableStream & Readonly<{
    pause?: () => unknown;
    resume?: () => unknown;
}>;

export type CreateJsonStreamProcessClientParams = Readonly<{
    process: ExecProcessHandleV1;
    stdout: NodeJS.ReadableStream;
    write: (input: string) => Promise<void>;
    encoding?: BufferEncoding;
    maxFrameBytes?: number;
    /** Native command receipts require delivered records and an actual EOF. */
    drainOnExit?: boolean;
    readStderrPreview?: () => string;
    onFailure?: (error: Error) => void;
    recordRuntimeLimitMeasurement?: HostRuntimeLimitMeasurementRecorder;
    /**
     * A held Agent's adopt contract (`sessionHolderAdoption.ts`, with the
     * stream's declared codec): every record passes through it.
     */
    sessionHolderAdoption?: (deliver: (record: Record<string, unknown>) => void) => SessionHolderAdoption | null;
}>;

export type JsonStreamProcessClient = Readonly<{
    client: JsonStreamClientV1;
    /** The held Agent's adoption, or null for a directly spawned process. */
    sessionHolderAdoption: SessionHolderAdoption | null;
    dispose(error?: Error): void;
    settleExit(error: Error): void;
}>;

export const DEFAULT_JSON_STREAM_MAX_FRAME_BYTES = 1024 * 1024;

function createClosedError(): PluginExecClientError {
    return new PluginExecClientError('PLUGIN_EXEC_CLIENT_DISPOSED', 'Plugin exec client stream is closed', {
        details: { jsonStreamCloseReason: 'eof' },
    });
}

export function createJsonStreamProcessClient(params: CreateJsonStreamProcessClientParams): JsonStreamProcessClient {
    const stdout = params.stdout as ReadableStreamControls;
    const subscribers = new Set<JsonStreamRecordListenerV1>();
    const maxFrameBytes = params.maxFrameBytes ?? DEFAULT_JSON_STREAM_MAX_FRAME_BYTES;
    let disposedError: Error | null = null;
    let closedSettled = false;
    let cleanStreamEndCanYieldToProcessExit = false;
    let drainingEof = false;
    let retainedExitError: Error | undefined;
    let resolveClosed: () => void = () => undefined;
    let rejectClosed: (error: Error) => void = () => undefined;
    let detachLineReader: () => void = () => undefined;

    const closed = new Promise<void>((resolve, reject) => {
        resolveClosed = resolve;
        rejectClosed = reject;
    });
    closed.catch(() => undefined);

    function readStderrPreview(): string | undefined {
        const preview = params.readStderrPreview?.();
        return preview && preview.length > 0 ? preview : undefined;
    }

    function settleClosed(error?: Error): void {
        if (closedSettled) {
            return;
        }
        closedSettled = true;
        detachLineReader();
        stdout.off('end', onStreamEnd);
        stdout.off('close', onStreamClose);
        stdout.off('error', onStreamError);
        if (error) {
            cleanStreamEndCanYieldToProcessExit = false;
            disposedError = error;
            rejectClosed(error);
            return;
        }
        disposedError = createClosedError();
        cleanStreamEndCanYieldToProcessExit = true;
        resolveClosed();
    }

    function failClient(error: Error): void {
        if (closedSettled) {
            return;
        }
        settleClosed(error);
        params.onFailure?.(error);
    }

    const deliveryQueue = createPluginProtocolCallbackQueue({
        recordRuntimeLimitMeasurement: params.recordRuntimeLimitMeasurement,
        onFailure(failure) {
            failClient(new PluginExecClientError(
                failure.code,
                failure.code === 'PLUGIN_EXEC_CLIENT_BACKPRESSURE_EXCEEDED'
                    ? 'JSON stream callback queue exceeded its bounded capacity'
                    : 'JSON stream subscriber failed',
                { cause: failure.cause, stderrPreview: readStderrPreview() },
            ));
        },
    });

    async function deliverRecord(record: unknown): Promise<void> {
        if (subscribers.size === 0) {
            return;
        }
        stdout.pause?.();
        try {
            let firstFailure: unknown;
            for (const listener of [...subscribers]) {
                try {
                    await listener(record);
                } catch (error) {
                    firstFailure ??= error;
                }
            }
            if (firstFailure !== undefined) throw firstFailure;
        } finally {
            stdout.resume?.();
        }
    }

    function enqueueRecord(record: unknown, byteLength: number): void {
        deliveryQueue.enqueue(byteLength, () => deliverRecord(record));
    }

    const isRecordObject = (value: unknown): value is Record<string, unknown> =>
        typeof value === 'object' && value !== null && !Array.isArray(value);
    const adoption = params.sessionHolderAdoption?.((record) => {
        if (!closedSettled) enqueueRecord(record, Buffer.byteLength(JSON.stringify(record)));
    }) ?? null;

    function handleLine(line: string): void {
        if (closedSettled || line.trim().length === 0) {
            return;
        }
        if (Buffer.byteLength(line) > maxFrameBytes) {
            failClient(createPluginExecClientProtocolError('JSON stream record exceeded the configured size limit', undefined, readStderrPreview()));
            return;
        }
        let parsed = false;
        try {
            let record: unknown = JSON.parse(line);
            parsed = true;
            if (adoption && isRecordObject(record)) {
                record = adoption.incoming(record);
                if (record === null) return;
            }
            enqueueRecord(record, Buffer.byteLength(line));
        } catch (error) {
            if (!parsed) {
                logger.infoFile('[PluginExec] Skipped a non-JSON stdout line in a JSON stream');
                return;
            }
            failClient(createPluginExecClientProtocolError('Invalid JSON stream record', error, readStderrPreview()));
        }
    }

    function onStreamEnd(): void {
        if (closedSettled || drainingEof) return;
        const replay = adoption?.waitForExitedReplayRelease();
        if (!replay && !params.drainOnExit) {
            settleClosed();
            return;
        }
        drainingEof = true;
        void Promise.resolve(replay).then(async () => {
            await deliveryQueue.drained();
            settleClosed(retainedExitError);
        });
    }

    function onStreamClose(): void {
        if (!params.drainOnExit) return onStreamEnd();
        if (!drainingEof) {
            settleClosed(createPluginExecClientProtocolError('JSON stream closed without EOF', undefined, readStderrPreview()));
        }
    }

    function onStreamError(error: unknown): void {
        failClient(createPluginExecClientProtocolError('JSON stream failed', error, readStderrPreview()));
    }

    detachLineReader = attachJsonlLineReader(params.stdout, handleLine, {
        encoding: params.encoding,
        maxLineBytes: maxFrameBytes,
        onOversizedLine: () => {
            failClient(createPluginExecClientProtocolError('JSON stream record exceeded the configured size limit', undefined, readStderrPreview()));
        },
        onError: (error) => {
            failClient(createPluginExecClientProtocolError('JSON stream LF reader failed', error, readStderrPreview()));
        },
        onTrailingPartialLine: (partialLine) => {
            if (partialLine.length > 0) {
                failClient(createPluginExecClientProtocolError('JSON stream ended with a trailing partial record', undefined, readStderrPreview()));
            }
        },
    });

    stdout.on('end', onStreamEnd);
    stdout.on('close', onStreamClose);
    stdout.on('error', onStreamError);

    const client: JsonStreamClientV1 = Object.freeze({
        closed,
        subscribe(listener) {
            subscribers.add(listener);
            return () => {
                subscribers.delete(listener);
            };
        },
        async writeRecord(record, options) {
            if (disposedError) {
                return { kind: 'rejected_before_write', error: disposedError };
            }
            if (options?.signal?.aborted) {
                return { kind: 'rejected_before_write', error: createPluginExecClientAbortError() };
            }
            if (adoption && isRecordObject(record)) {
                try {
                    record = await adoption.outgoing(record);
                } catch (error) {
                    return { kind: 'rejected_before_write', error: error instanceof Error ? error : new Error(String(error)) };
                }
                // A cached handshake answer is delivered through the incoming record queue.
                if (record === null) return { kind: 'written' };
                if (disposedError) return { kind: 'rejected_before_write', error: disposedError };
                if (options?.signal?.aborted) {
                    return { kind: 'rejected_before_write', error: createPluginExecClientAbortError() };
                }
            }
            let encodedRecord: string | undefined;
            try {
                encodedRecord = JSON.stringify(record);
            } catch (error) {
                return {
                    kind: 'rejected_before_write',
                    error: createPluginExecClientProtocolError('JSON stream record is not JSON-serializable', error, readStderrPreview()),
                };
            }
            if (typeof encodedRecord !== 'string') {
                return {
                    kind: 'rejected_before_write',
                    error: createPluginExecClientProtocolError('JSON stream record is not JSON-serializable', undefined, readStderrPreview()),
                };
            }
            if (Buffer.byteLength(encodedRecord) > maxFrameBytes) {
                return {
                    kind: 'rejected_before_write',
                    error: createPluginExecClientProtocolError('JSON stream record exceeded the configured size limit', undefined, readStderrPreview()),
                };
            }
            try {
                await params.write(`${encodedRecord}\n`);
                return { kind: 'written' };
            } catch (error) {
                return {
                    kind: 'write_may_have_occurred',
                    error: error instanceof Error ? error : new Error(String(error)),
                };
            }
        },
    });

    return Object.freeze({
        client,
        sessionHolderAdoption: adoption,
        dispose(error = new PluginExecClientError('PLUGIN_EXEC_CLIENT_DISPOSED', 'Plugin exec client was disposed')) {
            if (cleanStreamEndCanYieldToProcessExit) {
                cleanStreamEndCanYieldToProcessExit = false;
                disposedError = error;
                return;
            }
            cleanStreamEndCanYieldToProcessExit = false;
            settleClosed(error);
        },
        settleExit(error: Error) {
            if (!closedSettled && adoption?.waitForExitedReplayRelease()) {
                retainedExitError = error;
                return;
            }
            if (cleanStreamEndCanYieldToProcessExit) {
                if (error instanceof PluginExecClientError && error.cleanProcessExit === true) {
                    return;
                }
                cleanStreamEndCanYieldToProcessExit = false;
                disposedError = error;
                return;
            }
            settleClosed(error);
        },
    });
}

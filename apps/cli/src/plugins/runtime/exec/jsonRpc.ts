import type {
    ExecClientHandlersV1,
    ExecClientHooksV1,
    JsonRpcMessageHookDecisionV1,
    JsonRpcClientV1,
    JsonRpcNotificationHandlerV1,
    JsonRpcRequestHandlerV1,
    JsonRpcRequestOptionsV1,
} from './privateContract';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { createJsonRpcApplicationError as createApplicationError, type JsonRpcApplicationError } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import { createJsonlRequestCorrelator } from '@/plugins/runtime/jsonlRequestCorrelator';

import { attachJsonlLineReader } from '@/agent/runtime/jsonl/attachJsonlLineReader';
import { logger } from '@/ui/logger';
import { stringifyWellFormedJson } from '@/utils/text';

import {
    PluginExecClientError,
    createPluginExecClientAbortError,
    createPluginExecClientProtocolError,
    sanitizeExecDiagnosticText,
} from './errors';
import { createPluginProtocolCallbackQueue } from './callbackQueue';
import type { SessionHolderAdoption } from '@/subprocess/supervision/sessionHolderAdoption';
import type { HostRuntimeLimitMeasurementRecorder } from '@/agent/runtime/state/runtimeLimitMeasurement';
import { attachContentLengthFrameReader, encodeContentLengthFrame } from './contentLengthFraming';
import { attachWebSocketFrameReader } from './webSocketFraming';

type JsonRpcObject = Record<string, unknown>;
type JsonRpcNotificationReceipt = Readonly<{ method: string; params?: unknown; receivedAtMs: number }>;
const MAX_JSON_RPC_ERROR_MESSAGE_BYTES = 500;

export type CreateJsonRpcProcessClientParams = Readonly<{
    stdout: NodeJS.ReadableStream;
    write: (input: string | Uint8Array) => Promise<void>;
    framing?: 'jsonLines' | 'contentLength' | 'webSocket';
    encoding?: BufferEncoding;
    maxFrameBytes?: number;
    requestTimeoutMs?: number;
    /** Sends `{ id }` for an aborted request using its canonical wire correlation id. */
    cancellationMethod?: string;
    handlers?: ExecClientHandlersV1['jsonRpc'];
    hooks?: ExecClientHooksV1['jsonRpc'];
    readStderrPreview?: () => string;
    onFailure?: (error: Error) => void;
    onStdoutEnd?: (close: () => void) => void;
    recordRuntimeLimitMeasurement?: HostRuntimeLimitMeasurementRecorder;
    /**
     * A held Agent's adopt contract (`sessionHolderAdoption.ts`): every frame
     * passes through it, so an adopting client never reuses an id the Agent may
     * still answer and completes the previous runner's in-flight requests.
     */
    sessionHolderAdoption?: (deliver: (message: Record<string, unknown>) => void) => SessionHolderAdoption | null;
}>;

export type JsonRpcProcessClient = Readonly<{
    /** The held Agent's adoption, or null for a directly spawned process. */
    sessionHolderAdoption: SessionHolderAdoption | null;
    client: JsonRpcClientV1;
    subscribeNotificationReceived(listener: (message: JsonRpcNotificationReceipt) => void): () => void;
    subscribeNotification(listener: (message: Readonly<{ method: string; params?: unknown }>) => void | Promise<void>): () => void;
    dispose(error?: Error): void;
    settleExit(error: Error): void;
}>;

function isObject(value: unknown): value is JsonRpcObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readId(value: unknown): string | number | null {
    return typeof value === 'string' || typeof value === 'number' ? value : null;
}

function createFrameSizeError(maxFrameBytes: number, stderrPreview?: string): PluginExecClientError {
    return createPluginExecClientProtocolError(
        `JSON-RPC frame exceeded the configured size limit (${maxFrameBytes} bytes)`,
        undefined,
        stderrPreview,
    );
}

function readTopLevelJsonRpcResponseIdFromLineStartSample(sample: string): string | number | null {
    let objectDepth = 0;
    let arrayDepth = 0;
    let responseId: string | number | null = null;
    let hasResponsePayload = false;
    let hasMethod = false;
    const readStringEnd = (start: number): number => {
        let escaped = false;
        for (let index = start + 1; index < sample.length; index += 1) {
            const char = sample[index];
            if (escaped) {
                escaped = false;
            } else if (char === '\\') {
                escaped = true;
            } else if (char === '"') {
                return index;
            }
        }
        return -1;
    };
    for (let index = 0; index < sample.length; index += 1) {
        const char = sample[index];
        if (char === '"') {
            const end = readStringEnd(index);
            if (end < 0) break;
            if (objectDepth === 1 && arrayDepth === 0) {
                let cursor = end + 1;
                while (/\s/.test(sample[cursor] ?? '')) cursor += 1;
                if (sample[cursor] === ':') {
                    let key: unknown;
                    try { key = JSON.parse(sample.slice(index, end + 1)); } catch { return null; }
                    if (key === 'method') {
                        hasMethod = true;
                    } else if (key === 'result' || key === 'error') {
                        hasResponsePayload = true;
                    } else if (key === 'id') {
                        cursor += 1;
                        while (/\s/.test(sample[cursor] ?? '')) cursor += 1;
                        if (sample[cursor] === '"') {
                            const valueEnd = readStringEnd(cursor);
                            if (valueEnd < 0) return null;
                            try {
                                const value: unknown = JSON.parse(sample.slice(cursor, valueEnd + 1));
                                responseId = typeof value === 'string' ? value : null;
                            } catch {
                                return null;
                            }
                        } else {
                            const numberMatch = /^-?\d+/.exec(sample.slice(cursor));
                            if (!numberMatch) return null;
                            const value = Number(numberMatch[0]);
                            responseId = Number.isSafeInteger(value) ? value : null;
                        }
                    }
                }
            }
            index = end;
        } else if (char === '{') objectDepth += 1;
        else if (char === '}') objectDepth -= 1;
        else if (char === '[') arrayDepth += 1;
        else if (char === ']') arrayDepth -= 1;
    }
    return hasResponsePayload && !hasMethod ? responseId : null;
}

function readJsonRpcErrorCode(value: unknown): number | string | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
    return undefined;
}

function createJsonRpcApplicationError(params: Readonly<{
    method?: string;
    error: unknown;
}>): JsonRpcApplicationError {
    const errorRecord = isObject(params.error) ? params.error : {};
    const rawMessage = typeof errorRecord.message === 'string' && errorRecord.message.trim().length > 0
        ? errorRecord.message
        : 'JSON-RPC request failed';
    return createApplicationError({
        method: params.method,
        code: readJsonRpcErrorCode(errorRecord.code),
        message: sanitizeExecDiagnosticText(rawMessage, MAX_JSON_RPC_ERROR_MESSAGE_BYTES),
        data: errorRecord.data,
        cause: params.error,
    });
}

function toErrorObject(error: unknown): Readonly<{ code: number; message: string }> {
    if (error instanceof PluginExecClientError && error.code === 'PLUGIN_EXEC_CLIENT_METHOD_NOT_FOUND') {
        return {
            code: -32601,
            message: sanitizeExecDiagnosticText(error.message, MAX_JSON_RPC_ERROR_MESSAGE_BYTES),
        };
    }
    return {
        code: -32000,
        message: error instanceof Error
            ? sanitizeExecDiagnosticText(error.message, MAX_JSON_RPC_ERROR_MESSAGE_BYTES)
            : 'JSON-RPC handler failed',
    };
}

export function createJsonRpcProcessClient(params: CreateJsonRpcProcessClientParams): JsonRpcProcessClient {
    const correlator = createJsonlRequestCorrelator<string, unknown>();
    const pendingRequestMethods = new Map<string, string>();
    const requestHandlers = new Map<string, JsonRpcRequestHandlerV1>();
    const notificationHandlers = new Map<string, JsonRpcNotificationHandlerV1>();
    const notificationSubscribers = new Set<(message: Readonly<{ method: string; params?: unknown }>) => void | Promise<void>>();
    const notificationReceiptSubscribers = new Set<(message: JsonRpcNotificationReceipt) => void>();
    const pendingWrites = new Set<(error: Error) => void>();
    const maxFrameBytes = params.maxFrameBytes;
    let nextId = 1;
    let disposedError: Error | null = null;
    let pendingIncomingMessages = 0;
    let stdoutEnded = false;
    let detachLineReader: () => void = () => undefined;
    let writeWebSocketFrame: ((frame: string) => Promise<void>) | undefined;

    for (const [method, handler] of Object.entries(params.handlers?.requests ?? {})) {
        requestHandlers.set(method, handler);
    }
    for (const [method, handler] of Object.entries(params.handlers?.notifications ?? {})) {
        notificationHandlers.set(method, handler);
    }

    function readStderrPreview(): string | undefined {
        const preview = params.readStderrPreview?.();
        return preview && preview.length > 0 ? preview : undefined;
    }

    async function writeJson(message: JsonRpcObject, onTransportWrite?: () => void): Promise<boolean> {
        if (disposedError) {
            throw disposedError;
        }
        let rejectWrite!: (error: Error) => void;
        const stopped = new Promise<never>((_resolve, reject) => { rejectWrite = reject; });
        pendingWrites.add(rejectWrite);
        try {
            // Notifications have no request correlator. Their writes must also
            // settle when the owning transport ends before an OS callback.
            return await Promise.race([writeJsonToTransport(message, onTransportWrite), stopped]);
        } finally {
            pendingWrites.delete(rejectWrite);
        }
    }

    async function writeJsonToTransport(message: JsonRpcObject, onTransportWrite?: () => void): Promise<boolean> {
        const nextMessage = await applyJsonRpcMessageHook(message, 'outgoing');
        if (disposedError) {
            throw disposedError;
        }
        if (!nextMessage) {
            return false;
        }
        const wireMessage = adoption ? await adoption.outgoing(nextMessage) : nextMessage;
        if (disposedError) {
            throw disposedError;
        }
        // Answered by the held handshake; the answer arrives as an incoming frame.
        if (!wireMessage) return true;
        const encoded = stringifyWellFormedJson(wireMessage);
        if (maxFrameBytes !== undefined && Buffer.byteLength(encoded, 'utf8') > maxFrameBytes) {
            throw createFrameSizeError(maxFrameBytes, readStderrPreview());
        }
        onTransportWrite?.();
        if (writeWebSocketFrame) {
            await writeWebSocketFrame(encoded);
            return true;
        }
        await params.write(params.framing === 'contentLength'
            ? encodeContentLengthFrame(new Uint8Array(Buffer.from(encoded, 'utf8')))
            : `${encoded}\n`);
        return true;
    }

    function failClient(error: Error): void {
        if (disposedError) {
            return;
        }
        disposedError = error;
        for (const rejectWrite of pendingWrites) rejectWrite(error);
        pendingWrites.clear();
        notificationReceiptSubscribers.clear();
        detachLineReader();
        correlator.close(error);
        pendingRequestMethods.clear();
        if (
            !(error instanceof PluginExecClientError)
            || (error.code !== 'PLUGIN_EXEC_CLIENT_DISPOSED' && error.code !== 'PLUGIN_EXEC_CLIENT_EXITED')
        ) {
            try {
                params.onFailure?.(error);
            } catch {
                // Process termination remains owned by the caller boundary.
            }
        }
    }

    const notificationDispatchQueue = createPluginProtocolCallbackQueue({
        ...(params.recordRuntimeLimitMeasurement
            ? { recordRuntimeLimitMeasurement: params.recordRuntimeLimitMeasurement }
            : {}),
        onFailure(failure) {
            failClient(new PluginExecClientError(
                failure.code,
                failure.code === 'PLUGIN_EXEC_CLIENT_BACKPRESSURE_EXCEEDED'
                    ? 'JSON-RPC notification callback queue exceeded its bounded capacity'
                    : 'JSON-RPC notification callback failed',
                { cause: failure.cause, stderrPreview: readStderrPreview() },
            ));
        },
    });

    async function handleRequest(message: JsonRpcObject, id: string | number, method: string): Promise<void> {
        const handler = requestHandlers.get(method);
        if (!handler) {
            await writeJson({
                jsonrpc: '2.0',
                id,
                error: { code: -32601, message: `No JSON-RPC handler registered for '${method}'` },
            });
            return;
        }
        let resultWritten = false;
        try {
            const result = await handler(message.params, { method, requestId: String(id) });
            if (result === undefined) {
                throw new PluginExecClientError(
                    'PLUGIN_EXEC_CLIENT_PROTOCOL_ERROR',
                    `JSON-RPC request handler for ${method} returned undefined`,
                );
            }
            await writeJson({ jsonrpc: '2.0', id, result }, () => { resultWritten = true; });
        } catch (error) {
            // A result the connection already took is the one reply; its failed write ends the client.
            if (resultWritten) throw error;
            await writeJson({ jsonrpc: '2.0', id, error: toErrorObject(error) });
        }
    }

    async function handleNotification(message: JsonRpcObject, method: string): Promise<void> {
        let firstFailure: unknown;
        for (const listener of [...notificationSubscribers]) {
            try {
                await listener({
                    method,
                    ...(Object.prototype.hasOwnProperty.call(message, 'params') ? { params: message.params } : {}),
                });
            } catch (error) {
                firstFailure ??= error;
            }
        }
        const handler = notificationHandlers.get(method);
        if (handler) {
            try {
                await handler(message.params, { method });
            } catch (error) {
                firstFailure ??= error;
            }
        }
        if (firstFailure !== undefined) throw firstFailure;
    }

    function normalizeHookDecision(
        decision: JsonRpcMessageHookDecisionV1 | undefined,
        originalMessage: JsonRpcObject,
    ): unknown {
        if (decision === undefined || decision === 'pass') {
            return originalMessage;
        }
        if (decision === 'suppress') {
            return null;
        }
        return decision.message;
    }

    async function applyJsonRpcMessageHook(
        message: JsonRpcObject,
        phase: 'incoming' | 'outgoing',
    ): Promise<JsonRpcObject | null> {
        const hook = params.hooks?.onMessage;
        if (!hook) {
            return message;
        }
        const nextMessage = normalizeHookDecision(await hook(message, { phase }), message);
        if (nextMessage === null) {
            return null;
        }
        if (!isObject(nextMessage)) {
            throw createPluginExecClientProtocolError('JSON-RPC message hook must pass, suppress, or replace with an object frame', undefined, readStderrPreview());
        }
        return nextMessage;
    }

    async function handleMessage(message: unknown): Promise<void> {
        if (!isObject(message)) {
            failClient(createPluginExecClientProtocolError('JSON-RPC frame must be an object', undefined, readStderrPreview()));
            return;
        }
        const hookedMessage = await applyJsonRpcMessageHook(message, 'incoming');
        if (!hookedMessage) {
            return;
        }
        const jsonMessage = hookedMessage;
        const id = readId(jsonMessage.id);
        if (id !== null && ('result' in jsonMessage || 'error' in jsonMessage)) {
            const requestId = String(id);
            const method = pendingRequestMethods.get(requestId);
            pendingRequestMethods.delete(requestId);
            if ('error' in jsonMessage) {
                correlator.reject(requestId, createJsonRpcApplicationError({
                    method,
                    error: jsonMessage.error,
                }));
            } else {
                correlator.resolve(requestId, jsonMessage.result);
            }
            return;
        }
        const method = typeof jsonMessage.method === 'string' ? jsonMessage.method : null;
        if (!method) {
            failClient(createPluginExecClientProtocolError('JSON-RPC frame must include a method or response id', undefined, readStderrPreview()));
            return;
        }
        if (id !== null) {
            void handleRequest(jsonMessage, id, method)
                .catch((error) => {
                    failClient(createPluginExecClientProtocolError('JSON-RPC request handler dispatch failed', error, readStderrPreview()));
                });
            return;
        }
        await handleNotification(jsonMessage, method);
    }

    function rejectCorrelatedFrame(sample: string, error: Error): boolean {
        const id = readTopLevelJsonRpcResponseIdFromLineStartSample(sample);
        if (id !== null) {
            const requestId = String(id);
            if (pendingRequestMethods.has(requestId)) {
                pendingRequestMethods.delete(requestId);
                correlator.reject(requestId, error);
                return true;
            }
        }
        return false;
    }

    function rejectOversizedFrame(sample: string, maxBytes: number): void {
        const error = createFrameSizeError(maxBytes, readStderrPreview());
        if (rejectCorrelatedFrame(sample, error)) return;
        failClient(error);
    }

    function closeAfterStdoutEnd(): void {
        if (!stdoutEnded || pendingIncomingMessages !== 0 || disposedError) return;
        const close = () => failClient(new PluginExecClientError('PLUGIN_EXEC_CLIENT_DISPOSED', 'JSON-RPC stdout is closed'));
        if (params.onStdoutEnd) params.onStdoutEnd(close);
        else close();
    }

    function onStdoutEnd(): void {
        stdoutEnded = true;
        closeAfterStdoutEnd();
    }

    async function dispatchIncomingMessage(message: unknown): Promise<void> {
        pendingIncomingMessages += 1;
        try {
            await handleMessage(message);
        } catch (error) {
            failClient(createPluginExecClientProtocolError('JSON-RPC message hook failed', error, readStderrPreview()));
        } finally {
            // A complete reply can still be in its incoming hook when stdout closes.
            pendingIncomingMessages -= 1;
            closeAfterStdoutEnd();
        }
    }

    function dispatchFrame(message: unknown, encodedFrame?: string): void {
        if (isObject(message)
            && readId(message.id) === null
            && typeof message.method === 'string') {
            if (notificationReceiptSubscribers.size > 0) {
                const receipt = { method: message.method,
                    ...(Object.prototype.hasOwnProperty.call(message, 'params') ? { params: message.params } : {}),
                    receivedAtMs: Date.now() };
                for (const listener of notificationReceiptSubscribers) listener(receipt);
            }
            const frameBytes = Buffer.byteLength(encodedFrame ?? JSON.stringify(message));
            notificationDispatchQueue.enqueue(frameBytes, () => handleMessage(message));
            return;
        }
        void dispatchIncomingMessage(message);
    }

    const adoption = params.sessionHolderAdoption?.((message) => {
        if (!disposedError) dispatchFrame(message);
    }) ?? null;

    function handleLine(line: string): void {
        if (disposedError || line.trim().length === 0) {
            return;
        }
        if (maxFrameBytes !== undefined && Buffer.byteLength(line) > maxFrameBytes) {
            rejectOversizedFrame(line, maxFrameBytes);
            return;
        }
        let parsed = false;
        try {
            let message: unknown = JSON.parse(line);
            parsed = true;
            if (adoption && isObject(message)) {
                message = adoption.incoming(message);
                if (message === null) return;
            }
            dispatchFrame(message, line);
        } catch (error) {
            if (!parsed && params.framing !== 'webSocket' && params.framing !== 'contentLength') {
                logger.infoFile('[PluginExec] Skipped a non-JSON stdout line in a JSON-RPC stream');
                return;
            }
            const failure = createPluginExecClientProtocolError('Invalid JSON-RPC frame', error, readStderrPreview());
            if (rejectCorrelatedFrame(line, failure)) return;
            failClient(failure);
        }
    }

    if (params.framing === 'webSocket') {
        const transport = attachWebSocketFrameReader({
            stdout: params.stdout,
            write: params.write,
            onFrame: handleLine,
            onError: error => failClient(createPluginExecClientProtocolError('JSON-RPC WebSocket transport failed', error, readStderrPreview())),
        });
        writeWebSocketFrame = transport.write;
        detachLineReader = transport.dispose;
    } else detachLineReader = params.framing === 'contentLength'
        ? attachContentLengthFrameReader(params.stdout, (frame) => {
            handleLine(Buffer.from(frame).toString(params.encoding ?? 'utf8'));
        }, {
            maxFrameBytes,
            onEnd: onStdoutEnd,
            onError: (error) => {
                failClient(createPluginExecClientProtocolError('JSON-RPC content-length reader failed', error, readStderrPreview()));
            },
            onTrailingPartialFrame: () => {
                failClient(createPluginExecClientProtocolError('JSON-RPC stream ended with a trailing partial frame', undefined, readStderrPreview()));
            },
        })
        : attachJsonlLineReader(params.stdout, handleLine, {
            encoding: params.encoding,
            maxLineBytes: maxFrameBytes,
            onEnd: onStdoutEnd,
            onOversizedLine: rejectOversizedFrame,
            onError: (error) => {
                failClient(createPluginExecClientProtocolError('JSON-RPC LF reader failed', error, readStderrPreview()));
            },
            onTrailingPartialLine: (partialLine) => {
                if (partialLine.length > 0) {
                    failClient(createPluginExecClientProtocolError('JSON-RPC stream ended with a trailing partial frame', undefined, readStderrPreview()));
                }
            },
        });

    const client: JsonRpcClientV1 = Object.freeze({
        async request<TParams = unknown, TResult = unknown>(
            method: string,
            requestParams?: TParams,
            options?: JsonRpcRequestOptionsV1,
        ): Promise<TResult> {
            if (disposedError) {
                throw disposedError;
            }
            if (options?.signal?.aborted) {
                throw createPluginExecClientAbortError();
            }
            const id = nextId++;
            const requestTimeoutMs = options?.timeoutMs === null
                ? undefined
                : options?.timeoutMs ?? params.requestTimeoutMs;
            const abortSignal = options?.signal;
            const requestId = String(id);
            let cancelTimeout: (() => void) | undefined;
            let onAbort: (() => void) | null = null;
            let requestWrite: Promise<boolean> | undefined;
            const cleanup = () => {
                pendingRequestMethods.delete(requestId);
                cancelTimeout?.();
                if (abortSignal && onAbort) {
                    abortSignal.removeEventListener('abort', onAbort);
                }
            };
            const promise = new Promise<TResult>((resolve, reject) => {
                pendingRequestMethods.set(requestId, method);
                correlator.add(requestId, {
                    resolve: (value) => {
                        cleanup();
                        resolve(value as TResult);
                    },
                    reject: (error) => {
                        cleanup();
                        reject(error);
                    },
                });
                if (requestTimeoutMs !== undefined) {
                    cancelTimeout = armDeadlineTimer(Date.now() + Math.max(0, requestTimeoutMs), () => {
                        correlator.reject(requestId, new PluginExecClientError(
                            'PLUGIN_EXEC_CLIENT_REQUEST_TIMEOUT',
                            `JSON-RPC request '${method}' timed out`,
                            { stderrPreview: readStderrPreview() },
                        ));
                    });
                }
                if (abortSignal) {
                    onAbort = () => {
                        if (params.cancellationMethod) {
                            // Preserve write ordering, including cancellation while the request's
                            // asynchronous outgoing hook or process write is still pending.
                            void requestWrite?.then(async wrote => {
                                if (wrote) await writeJson({ jsonrpc: '2.0', method: params.cancellationMethod,
                                    params: { id: adoption ? adoption.toWireId(id) : id } });
                            }).catch(error => failClient(error instanceof Error
                                ? error : createPluginExecClientProtocolError('JSON-RPC cancellation write failed', error)));
                        }
                        correlator.reject(requestId, createPluginExecClientAbortError());
                    };
                    if (abortSignal.aborted) {
                        onAbort();
                    } else {
                        abortSignal.addEventListener('abort', onAbort, { once: true });
                    }
                }
            });
            requestWrite = writeJson({ jsonrpc: '2.0', id, method, params: requestParams });
            const writeOutcome = requestWrite.then(
                (wrote) => ({ kind: 'write' as const, wrote }),
                (error: unknown) => ({ kind: 'writeError' as const, error }),
            );
            const requestOutcome = promise.then(
                (value) => ({ kind: 'request' as const, value }),
                (error: unknown) => ({ kind: 'requestError' as const, error }),
            );
            const firstOutcome = await Promise.race([writeOutcome, requestOutcome]);
            if (firstOutcome.kind === 'request') return firstOutcome.value;
            if (firstOutcome.kind === 'requestError') throw firstOutcome.error;
            try {
                if (firstOutcome.kind === 'writeError') throw firstOutcome.error;
                const wrote = firstOutcome.wrote;
                if (!wrote) {
                    correlator.reject(
                        requestId,
                        createPluginExecClientProtocolError('JSON-RPC request write was suppressed by a message hook', undefined, readStderrPreview()),
                    );
                }
            } catch (error) {
                correlator.reject(
                    requestId,
                    error instanceof Error ? error : createPluginExecClientProtocolError('JSON-RPC write failed', error),
                );
            }
            return await promise;
        },
        async notify<TParams = unknown>(method: string, notificationParams?: TParams): Promise<void> {
            await writeJson({ jsonrpc: '2.0', method, params: notificationParams });
        },
        registerRequestHandler<TParams = unknown, TResult = unknown>(
            method: string,
            handler: JsonRpcRequestHandlerV1<TParams, TResult>,
        ): () => void {
            if (requestHandlers.has(method)) {
                throw new PluginExecClientError(
                    'PLUGIN_EXEC_CLIENT_DUPLICATE_HANDLER',
                    `A JSON-RPC responder is already registered for '${method}'`,
                );
            }
            requestHandlers.set(method, handler as JsonRpcRequestHandlerV1);
            return () => {
                if (requestHandlers.get(method) === handler) {
                    requestHandlers.delete(method);
                }
            };
        },
        registerNotificationHandler<TParams = unknown>(
            method: string,
            handler: JsonRpcNotificationHandlerV1<TParams>,
        ): () => void {
            notificationHandlers.set(method, handler as JsonRpcNotificationHandlerV1);
            return () => {
                if (notificationHandlers.get(method) === handler) {
                    notificationHandlers.delete(method);
                }
            };
        },
    });

    return Object.freeze({
        client,
        sessionHolderAdoption: adoption,
        subscribeNotificationReceived(listener) {
            notificationReceiptSubscribers.add(listener);
            return () => { notificationReceiptSubscribers.delete(listener); };
        },
        subscribeNotification(listener) {
            notificationSubscribers.add(listener);
            return () => {
                notificationSubscribers.delete(listener);
            };
        },
        dispose(error = new PluginExecClientError('PLUGIN_EXEC_CLIENT_DISPOSED', 'Plugin exec client was disposed')) {
            failClient(error);
        },
        settleExit(error: Error) {
            failClient(error);
        },
    });
}

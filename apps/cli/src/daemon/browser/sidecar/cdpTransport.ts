import { BrowserNavigationFailureV1Schema, type BrowserNavigationFailureV1 } from '@happier-dev/protocol/browser/control/v1';
import { attachPreparedBrowserRequests } from './preparedRequestsCdp';
import type { PreparedBrowserRequests } from './preparedRequests';
import type { Readable, Writable } from 'node:stream';

import { createPendingCdpRequests } from '../pendingCdpRequests';
import type {
    BrowserSidecarCdpCommandScope,
    BrowserSidecarCdpControlTransport,
    BrowserSidecarCdpEventSubscriber,
    BrowserSidecarCdpOpenedPage, BrowserSidecarCdpOpenPageInput,
    BrowserSidecarCdpPageHandle,
} from './controlAdapter';
/** Parent ends of Chromium's inherited descriptors: child reads fd 3 and writes fd 4. */
export type BrowserSidecarCdpPipe = Readonly<{
    readable: Readable;
    writable: Writable;
}>;

type CdpJsonClient = Readonly<{
    closed: Promise<void>;
    subscribe(listener: (message: unknown) => void): () => void;
    sendJson(message: unknown, options?: Readonly<{ signal?: AbortSignal }>): Promise<void>;
}>;

export type BrowserSidecarCdpTransportErrorCode =
    | 'cdp_command_failed'
    | 'cdp_malformed_response'
    | 'cdp_page_detached'
    | 'cdp_protocol_error'
    | 'cdp_request_timeout'
    | 'cdp_transport_closed'
    | 'cdp_transport_disposed'
    | 'cdp_unavailable';

export class BrowserSidecarCdpTransportError extends Error {
    readonly code: BrowserSidecarCdpTransportErrorCode;
    /** Only transport preflight can prove nondispatch; pending/send failures may have landed. */
    readonly dispatchStatus: 'not_dispatched' | 'unknown';

    constructor(code: BrowserSidecarCdpTransportErrorCode, message: string, dispatchStatus: 'not_dispatched' | 'unknown' = 'unknown') {
        super(message);
        this.name = 'BrowserSidecarCdpTransportError';
        this.code = code;
        this.dispatchStatus = dispatchStatus;
    }
}

/** A sanitized Chromium refusal that capture can recover from on document commit. */
export class BrowserSidecarCdpInactivePageError extends BrowserSidecarCdpTransportError {
    constructor() {
        super('cdp_command_failed', 'Browser sidecar CDP command failed.');
    }
}

/** The command referred to a Chromium execution context that no longer exists. */
export class BrowserSidecarCdpContextGoneError extends BrowserSidecarCdpTransportError {
    constructor() {
        super('cdp_command_failed', 'Browser sidecar CDP command failed.');
    }
}

export function isBrowserSidecarCdpUnavailable(error: unknown): boolean {
    return error instanceof BrowserSidecarCdpTransportError
        && (error.code === 'cdp_transport_closed' || error.code === 'cdp_transport_disposed'
            || error.code === 'cdp_unavailable' || error.code === 'cdp_page_detached');
}

class BrowserSidecarCdpRequestAbortedError extends DOMException {
    readonly dispatchStatus: 'not_dispatched' | 'unknown';

    constructor(dispatchStatus: 'not_dispatched' | 'unknown') {
        super('Browser sidecar CDP request was aborted.', 'AbortError');
        this.dispatchStatus = dispatchStatus;
    }
}

export function isBrowserSidecarCdpCommandNotDispatched(error: unknown): boolean {
    return (error instanceof BrowserSidecarCdpTransportError || error instanceof BrowserSidecarCdpRequestAbortedError)
        && error.dispatchStatus === 'not_dispatched';
}

export type BrowserSidecarCdpTransport = BrowserSidecarCdpControlTransport & Readonly<{
    installPreparedRequests(policy: PreparedBrowserRequests, scope: BrowserSidecarCdpCommandScope): Promise<void>;
    closed: Promise<BrowserSidecarCdpTransportError>;
    /**
     * Subscribe to raw CDP protocol notifications (messages without an `id`). Used by the offline
     * diagnostics lane to feed the ring from the SAME live connection. Returns an unsubscribe handle.
     */
    subscribeCdpEvents(listener: BrowserSidecarCdpEventSubscriber): () => void;
    dispose(): void;
}>;

type CdpResponse = Readonly<{
    id: number;
    result?: unknown;
    error?: Readonly<{
        code?: unknown;
        message?: unknown;
        data?: unknown;
    }>;
}>;


type CdpCommandInput = BrowserSidecarCdpCommandScope & Readonly<{
    method: string;
    params?: Record<string, unknown>;
    sessionId?: string;
    targetId?: string;
}>;

function privateError(code: BrowserSidecarCdpTransportErrorCode): BrowserSidecarCdpTransportError {
    switch (code) {
        case 'cdp_command_failed':
            return new BrowserSidecarCdpTransportError(code, 'Browser sidecar CDP command failed.');
        case 'cdp_malformed_response':
            return new BrowserSidecarCdpTransportError(code, 'Browser sidecar CDP response was malformed.');
        case 'cdp_page_detached':
            return new BrowserSidecarCdpTransportError(code, 'Browser sidecar CDP page session ended.');
        case 'cdp_protocol_error':
            return new BrowserSidecarCdpTransportError(code, 'Browser sidecar CDP protocol violation.');
        case 'cdp_request_timeout':
            return new BrowserSidecarCdpTransportError(code, 'Browser sidecar CDP request timed out.');
        case 'cdp_transport_closed':
            return new BrowserSidecarCdpTransportError(code, 'Browser sidecar CDP transport closed.');
        case 'cdp_transport_disposed':
            return new BrowserSidecarCdpTransportError(code, 'Browser sidecar CDP transport was disposed.');
        case 'cdp_unavailable':
            return new BrowserSidecarCdpTransportError(code, 'Browser sidecar CDP transport is unavailable.');
    }
}

function recordValue(input: unknown): Record<string, unknown> | null {
    return input && typeof input === 'object' && !Array.isArray(input)
        ? input as Record<string, unknown>
        : null;
}

export function readBrowserSidecarCdpPageContextError(
    replyError: unknown,
): BrowserSidecarCdpInactivePageError | BrowserSidecarCdpContextGoneError | undefined {
    const error = recordValue(replyError);
    if (error?.code !== -32000) return undefined;
    if (error.message === 'Not attached to an active page') return new BrowserSidecarCdpInactivePageError();
    if (error.message === 'Cannot find context with specified id') return new BrowserSidecarCdpContextGoneError();
    return undefined;
}

export function readBrowserSidecarNavigationFailure(reply: Record<string, unknown> | null): BrowserNavigationFailureV1 | undefined {
    const network = BrowserNavigationFailureV1Schema.safeParse({ kind: 'network', errorText: reply?.errorText });
    if (network.success) return network.data;
    return reply?.isDownload === true ? { kind: 'download' } : undefined;
}

function hasOwn(input: Record<string, unknown>, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(input, key);
}

function readStringField(input: unknown, field: string): string | null {
    const record = recordValue(input);
    const value = record?.[field];
    return typeof value === 'string' && value.length > 0 ? value : null;
}

export function createBrowserSidecarCdpTransport(input: Readonly<{
    client: CdpJsonClient;
    disposeClient?: (error?: Error) => void;
}>): BrowserSidecarCdpTransport {
    const pending = createPendingCdpRequests<number>();
    const eventListeners = new Set<BrowserSidecarCdpEventSubscriber>();
    let nextId = 1;
    let disposedError: BrowserSidecarCdpTransportError | null = null;
    let settleClosed!: (error: BrowserSidecarCdpTransportError) => void;
    const closed = new Promise<BrowserSidecarCdpTransportError>(resolve => { settleClosed = resolve; });

    function failAll(error: BrowserSidecarCdpTransportError): void {
        if (!disposedError) {
            disposedError = error;
        }
        settleClosed(disposedError);
        pending.rejectAll(error);
    }

    function handleProtocolFailure(code: BrowserSidecarCdpTransportErrorCode): void {
        const error = privateError(code);
        failAll(error);
        input.disposeClient?.(error);
    }

    function dispatchEventNotification(method: string, record: Record<string, unknown>): void {
        const params = recordValue(record.params) ?? undefined;
        // A flattened page session can disappear before Chromium answers its issued commands.
        if (method === 'Target.detachedFromTarget' && typeof params?.sessionId === 'string') {
            pending.rejectAll(privateError('cdp_page_detached'), { sessionId: params.sessionId });
        } else if (method === 'Target.targetDestroyed' && typeof params?.targetId === 'string') {
            pending.rejectAll(privateError('cdp_page_detached'), { targetId: params.targetId });
        }
        if (eventListeners.size === 0) return;
        const sessionId = typeof record.sessionId === 'string' ? record.sessionId : undefined;
        const notification = {
            method,
            ...(params ? { params } : {}),
            ...(sessionId ? { sessionId } : {}),
        };
        for (const listener of [...eventListeners]) {
            try {
                listener(notification);
            } catch {
                // A diagnostics listener must never be able to break the CDP transport correlation.
            }
        }
    }

    function handleMessage(message: unknown): void {
        if (disposedError) return;
        const record = recordValue(message);
        if (!record) {
            handleProtocolFailure('cdp_malformed_response');
            return;
        }

        if (!hasOwn(record, 'id')) {
            if (typeof record.method === 'string') {
                dispatchEventNotification(record.method, record);
                return;
            }
            handleProtocolFailure('cdp_malformed_response');
            return;
        }

        if (typeof record.id !== 'number' || !Number.isInteger(record.id)) {
            handleProtocolFailure('cdp_malformed_response');
            return;
        }

        if (!pending.has(record.id)) {
            // Chrome can finish an issued command after its containing operation was cancelled.
            // That late reply must not poison unrelated commands on the same connection.
            if (record.id > 0 && record.id < nextId) return;
            handleProtocolFailure('cdp_protocol_error');
            return;
        }

        if (hasOwn(record, 'error')) {
            pending.reject(record.id, readBrowserSidecarCdpPageContextError(record.error) ?? privateError('cdp_command_failed'));
            return;
        }

        if (!hasOwn(record, 'result')) {
            pending.reject(record.id, privateError('cdp_malformed_response'));
            return;
        }

        pending.resolve(record.id, (message as CdpResponse).result);
    }

    const unsubscribe = input.client.subscribe(handleMessage);

    input.client.closed.then(() => {
        failAll(privateError('cdp_transport_closed'));
    }, (error: unknown) => {
        failAll(error instanceof BrowserSidecarCdpTransportError ? error : privateError('cdp_transport_closed'));
    });

    async function sendCommand(command: CdpCommandInput): Promise<unknown> {
        if (disposedError) {
            throw new BrowserSidecarCdpTransportError(disposedError.code, disposedError.message, 'not_dispatched');
        }
        if (command.signal?.aborted) {
            throw new BrowserSidecarCdpRequestAbortedError('not_dispatched');
        }
        if (command.deadlineMs !== undefined && command.deadlineMs <= Date.now()) {
            const error = privateError('cdp_request_timeout');
            throw new BrowserSidecarCdpTransportError(error.code, error.message, 'not_dispatched');
        }

        const id = nextId;
        nextId += 1;
        const message = {
            id,
            ...(command.sessionId ? { sessionId: command.sessionId } : {}),
            method: command.method,
            ...(command.params ? { params: command.params } : {}),
        };

        return await pending.send({
            id,
            signal: command.signal,
            deadlineMs: command.deadlineMs,
            targetId: command.targetId,
            sessionId: command.sessionId,
            abortError: () => new BrowserSidecarCdpRequestAbortedError('unknown'),
            timeoutError: () => privateError('cdp_request_timeout'),
            sendError: () => privateError('cdp_transport_closed'),
            dispatch: () => input.client.sendJson(message, { signal: command.signal }),
        });
    }

    let prepared: Awaited<ReturnType<typeof attachPreparedBrowserRequests>> | undefined;
    async function attachPage(targetId: string, scope: BrowserSidecarCdpCommandScope = {}): Promise<BrowserSidecarCdpPageHandle> {
        if (prepared) return await prepared.attachedPage(targetId, scope);
        const attached = await sendCommand({ ...scope, targetId, method: 'Target.attachToTarget', params: { targetId, flatten: true } });
        const sessionId = readStringField(attached, 'sessionId');
        if (!sessionId) throw privateError('cdp_malformed_response');
        return { targetId, sessionId };
    }

    async function openPage(pageInput: BrowserSidecarCdpOpenPageInput): Promise<BrowserSidecarCdpOpenedPage> {
        const scope = { signal: pageInput.signal, deadlineMs: pageInput.deadlineMs };
        if (scope.signal?.aborted) throw new BrowserSidecarCdpRequestAbortedError('not_dispatched');
        // Workflow open needs Chromium's navigation reply to diagnose an unreachable page.
        const navigateAfterAttach = prepared !== undefined || pageInput.beforeNavigate !== undefined || pageInput.workflowAction === true;
        // Drain an issued creation response on cancellation. Its target ID is needed to close the page.
        const createTargetResult = await sendCommand({
            deadlineMs: scope.deadlineMs,
            method: 'Target.createTarget',
            params: { url: navigateAfterAttach ? 'about:blank' : pageInput.url,
                ...(pageInput.browserContextId ? { browserContextId: pageInput.browserContextId } : {}),
                ...(!pageInput.focus ? { background: true } : {}) },
        });
        const targetId = readStringField(createTargetResult, 'targetId');
        if (!targetId) {
            throw privateError('cdp_malformed_response');
        }

        try {
            const { sessionId } = await attachPage(targetId, scope);
            await pageInput.beforeNavigate?.({ targetId, sessionId }, scope);
            const navigation = navigateAfterAttach ? recordValue(await sendCommand({
                ...scope, targetId, sessionId, method: 'Page.navigate', params: { url: pageInput.url },
            })) : undefined;

            if (pageInput.focus) {
                await sendCommand({
                    ...scope,
                    method: 'Target.activateTarget',
                    params: { targetId },
                });
            }
            if (scope.signal?.aborted) throw new BrowserSidecarCdpRequestAbortedError('unknown');
            // With pre-navigation setup, Page.navigate can finish before the view starts observing CDP events.
            const initialNavigationAborted = navigation?.isDownload === true || navigation?.errorText === 'net::ERR_ABORTED';
            if (initialNavigationAborted) return { targetId, sessionId, initialNavigationAborted: true };
            const navigationFailure = pageInput.workflowAction ? readBrowserSidecarNavigationFailure(navigation ?? null) : undefined;
            return { targetId, sessionId, ...(navigationFailure ? { navigationFailure } : {}) };
        } catch (error) {
            try {
                await sendCommand({ method: 'Target.closeTarget', params: { targetId } });
            } catch {
                // Preserve the open failure if the transport also fails to close the target.
            }
            throw error;
        }
    }

    return {
        closed,
        openPage,
        attachPage,
        async installPreparedRequests(policy, scope) {
            prepared = await attachPreparedBrowserRequests({ policy, scope, send: sendCommand, closed, subscribe: listener => {
                eventListeners.add(listener);
                return () => { eventListeners.delete(listener); };
            } });
        },
        async dispatchPageCommand(command) {
            return await sendCommand({
                method: command.method,
                params: command.params,
                sessionId: command.sessionId,
                targetId: command.targetId,
                signal: command.signal,
                deadlineMs: command.deadlineMs,
            });
        },
        async dispatchBrowserCommand(command) {
            return await sendCommand({
                method: command.method,
                params: command.params,
                signal: command.signal,
                deadlineMs: command.deadlineMs,
            });
        },
        subscribeCdpEvents(listener) {
            eventListeners.add(listener);
            return () => {
                eventListeners.delete(listener);
            };
        },
        dispose() {
            if (disposedError?.code === 'cdp_transport_disposed') return;
            const error = privateError('cdp_transport_disposed');
            disposedError = error;
            unsubscribe();
            failAll(error);
            input.disposeClient?.(error);
        },
    };
}

export async function connectBrowserSidecarCdpTransport(input: Readonly<{
    pipe: BrowserSidecarCdpPipe;
    signal?: AbortSignal;
}>): Promise<BrowserSidecarCdpTransport> {
    const { readable, writable } = input.pipe;
    const listeners = new Set<(message: unknown) => void>();
    let closed = false;
    let rejectClosed!: (error: Error) => void;
    const closedPromise = new Promise<void>((_resolve, reject) => { rejectClosed = reject; });
    // Buffer only the current frame. Decode after the NUL so split UTF-8 stays intact;
    // append fragments rather than recopying the growing screenshot on every chunk.
    const fragments: Buffer[] = [];
    const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
    function close(error: Error = privateError('cdp_transport_closed')): void {
        if (closed) return;
        closed = true;
        fragments.length = 0;
        readable.off('data', onData);
        readable.off('end', onClose);
        readable.off('close', onClose);
        writable.off('close', onClose);
        input.signal?.removeEventListener('abort', onClose);
        rejectClosed(error);
        readable.destroy();
        writable.destroy();
    }
    function onClose(): void { close(); }
    function onData(chunk: Buffer): void {
        let offset = 0;
        while (!closed) {
            const end = chunk.indexOf(0, offset);
            if (end === -1) {
                if (offset < chunk.length) fragments.push(chunk.subarray(offset));
                return;
            }
            const slice = chunk.subarray(offset, end);
            let frameBytes: Uint8Array;
            if (fragments.length === 0) {
                frameBytes = slice;
            } else {
                fragments.push(slice);
                frameBytes = Buffer.concat(fragments);
                fragments.length = 0;
            }
            let message: unknown;
            try {
                message = JSON.parse(utf8Decoder.decode(frameBytes));
            } catch {
                close(privateError('cdp_malformed_response'));
                return;
            }
            for (const listener of listeners) listener(message);
            offset = end + 1;
        }
    }
    const client: CdpJsonClient = {
        closed: closedPromise,
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        async sendJson(message, options) {
            if (options?.signal?.aborted) throw new BrowserSidecarCdpRequestAbortedError('not_dispatched');
            if (closed) throw privateError('cdp_transport_closed');
            const frame = Buffer.from(`${JSON.stringify(message)}\0`, 'utf8');
            await new Promise<void>((resolve, reject) => {
                // Node's Writable serializes complete frames. Its callback observes flush /
                // backpressure; a false write result never means resend an issued command.
                writable.write(frame, error => error ? reject(privateError('cdp_transport_closed')) : resolve());
            });
        },
    };
    const transport = createBrowserSidecarCdpTransport({ client, disposeClient: close });
    readable.on('data', onData);
    readable.once('end', onClose);
    readable.once('close', onClose);
    readable.on('error', onClose);
    writable.once('close', onClose);
    writable.on('error', onClose);
    input.signal?.addEventListener('abort', onClose, { once: true });
    if (input.signal?.aborted || readable.destroyed || writable.destroyed) {
        transport.dispose();
        throw privateError('cdp_unavailable');
    }
    return transport;
}

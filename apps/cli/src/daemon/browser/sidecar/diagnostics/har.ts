import { createMaskedBrowserHar, type BrowserHarExchange } from '@happier-dev/protocol/browser/diagnostics/egress/har';
import { configuration } from '@/configuration';
import type { BrowserPreparedAnswerV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import type { WorkflowAnswerRecordingV1, WorkflowSuiteAnswerRecordingResultV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { SaveReviewedHar } from '../../diagnostics/saveHar';
import type { SurfaceInputControl } from '../../../surfaces/inputControl';
import type {
    BrowserSidecarCdpCommandScope, BrowserSidecarCdpEventNotification, BrowserSidecarCdpPageHandle, BrowserSidecarContextCaptureSurface,
} from '../controlAdapter';
import { isBrowserCorsPreflight } from '../corsPreflight';
import { headersField } from './cdpEventSource';
import { readSidecarNetworkBody } from './requestDetails';

type View = Readonly<{ browserSessionId: string; viewId: string }>;
type ExtraHeaders = ReturnType<typeof headersField>;
type Request = {
    order: number;
    url: string;
    method: string;
    startedAtMs: number;
    timestamp: number;
    headers: ExtraHeaders;
    post?: Promise<BrowserHarExchange['requestBody']>;
    response?: { status: number; headers: ExtraHeaders; mimeType: string };
};

function object(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function bodyMimeType(headers: ExtraHeaders, fallback = ''): string {
    const value = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
    return typeof value === 'string' ? value : value?.[0] ?? fallback;
}

export type ReviewedBrowserHar = Readonly<{
    entries: ReturnType<typeof createMaskedBrowserHar>['log']['entries'];
    partial: boolean;
    bytes: string;
}>;

export type BrowserSidecarHarSurface = Readonly<{
    start(browserSessionId: string, origins: readonly string[], owner?: string): Promise<boolean>;
    stop(browserSessionId: string, owner?: string): Promise<ReviewedBrowserHar | null>;
    review(browserSessionId: string, owner?: string): Promise<ReviewedBrowserHar | null>;
    browserForOwner(owner: string): string | undefined;
}>;

type CaptureInput = Readonly<{
    capture: BrowserSidecarContextCaptureSurface;
    views: readonly View[];
    resolveInputControl(view: View): SurfaceInputControl | undefined;
}>;

async function beginBrowserHarCapture(input: CaptureInput & Readonly<{
    matches(address: string): boolean;
    early?: true;
    unavailable?(): void;
    accept(order: number, exchange: BrowserHarExchange): void;
}>) {
    const { capture } = input;
    if (!capture.subscribeCdpEvents || !capture.subscribeViewLifecycle || (input.early && !capture.subscribeBeforeNavigation)) return null;
    const requests = new Map<string, Request>();
    const requestExtra = new Map<string, ExtraHeaders>();
    const responseExtra = new Map<string, ExtraHeaders>();
    const offByView = new Map<string, () => void>();
    const controls = new Map<string, SurfaceInputControl>();
    const handles = new Map<string, BrowserSidecarCdpPageHandle>();
    const pending = new Set<Promise<void>>();
    let order = 0;
    let partial = false;
    let disposed = false;
    const dispatch = (command: Parameters<typeof capture.transport.dispatchPageCommand>[0]) =>
        capture.transport.dispatchPageCommand(command);

    function clearOpenRequests() {
        requests.clear();
        requestExtra.clear();
        responseExtra.clear();
    }
    function held() {
        if (![...controls.values()].some(control => control.isObservationHeld())) return false;
        partial = true;
        return true;
    }
    async function drain() {
        partial = true;
        clearOpenRequests();
        await Promise.all(pending);
    }
    async function bind(view: View, handle = capture.resolvePageHandle(view), scope?: BrowserSidecarCdpCommandScope) {
        if (!handle?.sessionId || disposed) return false;
        offByView.get(view.viewId)?.();
        const control = input.resolveInputControl(view);
        if (control) {
            controls.set(view.viewId, control);
            offByView.set(view.viewId, control.registerConfidentialityDrain(drain));
            held();
        }
        if (input.early && handles.has(handle.sessionId)) return true;
        handles.set(handle.sessionId, handle);
        try {
            await dispatch({ ...scope, ...handle, method: 'Network.enable' });
            return true;
        } catch {
            partial = true;
            return false;
        }
    }
    async function readBody(handle: BrowserSidecarCdpPageHandle, id: string, kind: 'request' | 'response', mimeType: string) {
        const body = await readSidecarNetworkBody(handle, id, kind, dispatch);
        return body.status === 'available' ? {
            mimeType, text: body.text, ...(body.encoding === 'base64' ? { encoding: 'base64' as const } : {}),
        } : 'unavailable' as const;
    }
    function finish(key: string, request: Request, response: NonNullable<Request['response']>, timestamp: number,
        body: Promise<BrowserHarExchange['responseBody']> | undefined) {
        requests.delete(key);
        const firstRequestHeaders = requestExtra.get(key);
        const firstResponseHeaders = responseExtra.get(key);
        requestExtra.delete(key);
        responseExtra.delete(key);
        const settled = Promise.all([request.post, body]).then(([requestBody, responseBody]) => {
            // These CDP commands were already dispatched at loadingFinished. The
            // confidentiality drain waits for them before the secret is entered.
            if (disposed) return;
            input.accept(request.order, {
                url: request.url, method: request.method, startedAtMs: request.startedAtMs,
                durationMs: Math.max(0, (timestamp - request.timestamp) * 1000), status: response.status,
                requestHeaders: { ...request.headers, ...firstRequestHeaders },
                responseHeaders: { ...response.headers, ...firstResponseHeaders }, requestBody, responseBody,
            });
        }).finally(() => pending.delete(settled));
        pending.add(settled);
    }
    function responseFrom(raw: unknown) {
        const response = object(raw);
        if (typeof response.status !== 'number') return;
        return {
            status: response.status, headers: headersField(response.headers),
            mimeType: typeof response.mimeType === 'string' ? response.mimeType : '',
        };
    }
    function observe(event: BrowserSidecarCdpEventNotification) {
        if (disposed || !event.method.startsWith('Network.') || !event.sessionId || held()) return;
        const params = event.params ?? {};
        if (typeof params.requestId !== 'string') return;
        const key = JSON.stringify([event.sessionId, params.requestId]);
        // Chromium also emits Network events for attached targets without a logical view.
        const attached = handles.get(event.sessionId);
        if (input.early && !attached) return;
        const handle = attached ?? { targetId: '', sessionId: event.sessionId };
        const request = requests.get(key);
        const timestamp = typeof params.timestamp === 'number' ? params.timestamp : 0;
        switch (event.method) {
            case 'Network.requestWillBeSent': {
                const redirected = responseFrom(params.redirectResponse);
                if (request && redirected) finish(key, request, redirected, timestamp, undefined);
                const raw = object(params.request);
                if (typeof raw.url !== 'string' || typeof raw.method !== 'string'
                    || typeof params.wallTime !== 'number') return;
                if (!input.matches(raw.url)) {
                    requestExtra.delete(key);
                    responseExtra.delete(key);
                    return;
                }
                const headers = headersField(raw.headers);
                const mimeType = bodyMimeType(headers);
                const post = raw.hasPostData === true
                    ? readBody(handle, params.requestId, 'request', mimeType)
                    : undefined;
                if (post) {
                    const settled = post.then(() => {}).finally(() => pending.delete(settled));
                    pending.add(settled);
                }
                requests.set(key, { order: order++, url: raw.url, method: raw.method,
                    startedAtMs: params.wallTime * 1000, timestamp, headers, post });
                break;
            }
            case 'Network.requestWillBeSentExtraInfo':
                requestExtra.set(key, headersField(params.headers));
                break;
            case 'Network.responseReceivedExtraInfo':
                responseExtra.set(key, headersField(params.headers));
                break;
            case 'Network.responseReceived':
                if (request) request.response = responseFrom(params.response);
                break;
            case 'Network.loadingFinished':
                if (request?.response) {
                    finish(key, request, request.response, timestamp, readBody(handle, params.requestId, 'response',
                        bodyMimeType(request.response.headers, request.response.mimeType)));
                    break;
                }
                if (request) partial = true;
                requests.delete(key);
                requestExtra.delete(key);
                responseExtra.delete(key);
                break;
            case 'Network.loadingFailed':
                if (request) partial = true;
                requests.delete(key);
                requestExtra.delete(key);
                responseExtra.delete(key);
                break;
        }
    }
    const offEvents = capture.subscribeCdpEvents(observe);
    const offViews = capture.subscribeViewLifecycle(view => {
        if (view.captureScoped) return;
        if (view.type === 'bound') void bind(view);
        else {
            offByView.get(view.viewId)?.();
            offByView.delete(view.viewId);
            controls.delete(view.viewId);
        }
    });
    const offBeforeNavigation = input.early ? capture.subscribeBeforeNavigation?.(async (view, handle, scope) => {
        if (!(await bind(view, handle, scope))) input.unavailable?.();
    }) : undefined;
    function unsubscribe() {
        offEvents();
        offViews();
        offBeforeNavigation?.();
        for (const off of offByView.values()) off();
        offByView.clear();
        controls.clear();
        handles.clear();
    }
    function dispose() {
        disposed = true;
        unsubscribe();
        clearOpenRequests();
    }
    if (!input.early && !(await Promise.all(input.views.map(view => bind(view)))).some(Boolean)) {
        dispose();
        return null;
    }
    return {
        async close() {
            if (disposed) return true;
            held();
            offEvents();
            offViews();
            offBeforeNavigation?.();
            await Promise.all(pending);
            const incomplete = partial || requests.size > 0;
            dispose();
            return incomplete;
        },
        dispose,
    };
}

function reviewHar(entries: readonly BrowserHarExchange[], partial: boolean): ReviewedBrowserHar {
    const har = createMaskedBrowserHar(entries, partial);
    return { entries: har.log.entries, partial: har.log._partial, bytes: JSON.stringify(har) };
}

function inRequestOrder(entries: Map<number, BrowserHarExchange>): BrowserHarExchange[] {
    return [...entries].sort(([first], [second]) => first - second).map(([, exchange]) => exchange);
}

export async function beginBrowserHarRecording(input: CaptureInput & Readonly<{ origins: readonly string[] }>) {
    const origins = new Set(input.origins);
    const entries = new Map<number, BrowserHarExchange>();
    const capture = await beginBrowserHarCapture({
        ...input,
        matches: address => {
            try { return origins.has(new URL(address).origin); }
            catch { return false; }
        },
        accept: (order, exchange) => { entries.set(order, exchange); },
    });
    if (!capture) return null;
    let disposed = false;
    let reviewed: Promise<ReviewedBrowserHar | null> | undefined;
    return {
        stop() {
            if (disposed) return Promise.resolve(null);
            return reviewed ??= capture.close().then(partial => {
                if (disposed) return null;
                const review = reviewHar(inRequestOrder(entries), partial);
                entries.clear();
                return review;
            });
        },
        review: () => reviewed,
        dispose() {
            disposed = true;
            capture.dispose();
            entries.clear();
            reviewed = undefined;
        },
    };
}

const unavailable = 'browser_request_rules_recording_unavailable';
type AnswerRecordingOutcome = Exclude<WorkflowAnswerRecordingV1, { status: 'recording' }> | WorkflowSuiteAnswerRecordingResultV1;
type ReviewedHarDestination = Awaited<ReturnType<SaveReviewedHar>> | { inline: { answers: BrowserPreparedAnswerV1[]; omittedCount: number } };

export function createWorkflowBrowserHarRecording(serviceId: string) {
    // At most the existing Workspace recording read limit may be retained or published.
    const maxBytes = configuration.filesDownloadMaxFileBytes;
    const batches: Map<number, BrowserHarExchange>[] = [];
    const open = new Set<() => void>();
    let byteCount = 0;
    let count = 0;
    let partial = false;
    let ended = false;

    function dispose() {
        ended = true;
        for (const close of open) close();
        open.clear();
        for (const batch of batches) batch.clear();
        batches.length = 0;
    }

    return {
        count: () => count,
        async attach(input: Omit<CaptureInput, 'views'> & Readonly<{ matches(address: string): boolean }>) {
            if (ended) return async () => {};
            const batch = new Map<number, BrowserHarExchange>();
            batches.push(batch);
            const capture = await beginBrowserHarCapture({
                ...input, views: [], early: true, unavailable: dispose,
                accept(order, exchange) {
                    if (ended) return;
                    byteCount += Buffer.byteLength(JSON.stringify(exchange));
                    if (byteCount >= maxBytes) dispose();
                    else batch.set(order, exchange);
                },
            });
            if (!capture) {
                dispose();
                return async () => {};
            }
            if (ended) capture.dispose();
            else open.add(capture.dispose);
            let closing: Promise<void> | undefined;
            return () => closing ??= (async () => {
                if (!open.has(capture.dispose)) return;
                const incomplete = await capture.close();
                open.delete(capture.dispose);
                if (ended) return;
                partial ||= incomplete;
                for (const exchange of batch.values()) {
                    if (!isBrowserCorsPreflight(exchange.method, Object.keys(exchange.requestHeaders ?? {}))) count += 1;
                }
            })();
        },
        async publish(write: (bytes: string) => Promise<ReviewedHarDestination>): Promise<AnswerRecordingOutcome> {
            const unsaved = (errorCode: string): AnswerRecordingOutcome => ({ status: 'unsaved', count, errorCode });
            if (ended || open.size) {
                dispose();
                return unsaved(unavailable);
            }
            if (count === 0) {
                dispose();
                return unsaved('browser_har_no_answers');
            }
            try {
                const { bytes, entries } = reviewHar(batches.flatMap(inRequestOrder), partial);
                dispose();
                if (!entries.length) return unsaved('browser_har_no_answers');
                if (Buffer.byteLength(bytes) >= maxBytes) return unsaved(unavailable);
                const result = await write(bytes);
                if ('inline' in result) {
                    const { answers, omittedCount } = result.inline;
                    if (answers.length) return { kind: 'suite-answer-recording.v1', serviceId, answers,
                        ...(omittedCount > 0 ? { omittedCount } : {}) };
                    if (omittedCount > 0) return { status: 'unsaved', errorCode: 'browser_har_answers_withheld', count: omittedCount };
                    return unsaved('browser_har_no_answers');
                }
                return 'recordingFile' in result
                    ? { status: 'saved', file: result.recordingFile, serviceId, count }
                    : unsaved(result.errorCode);
            } catch {
                dispose();
                return unsaved(unavailable);
            }
        },
        dispose,
    };
}

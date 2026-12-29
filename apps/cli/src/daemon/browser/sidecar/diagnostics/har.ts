import { createMaskedBrowserHar, type BrowserHarExchange } from '@happier-dev/protocol/browser/diagnostics/egress/har';
import type { SurfaceInputControl } from '../../../surfaces/inputControl';
import type {
    BrowserSidecarCdpEventNotification, BrowserSidecarCdpPageHandle, BrowserSidecarContextCaptureSurface,
} from '../controlAdapter';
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

export async function beginBrowserHarRecording(input: Readonly<{
    origins: readonly string[];
    capture: BrowserSidecarContextCaptureSurface;
    views: readonly View[];
    resolveInputControl(view: View): SurfaceInputControl | undefined;
}>) {
    const { capture } = input;
    if (!capture.subscribeCdpEvents || !capture.subscribeViewLifecycle) return null;
    const origins = new Set(input.origins);
    const entries = new Map<number, BrowserHarExchange>();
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
    let reviewed: Promise<ReviewedBrowserHar | null> | undefined;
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
    async function bind(view: View) {
        offByView.get(view.viewId)?.();
        const control = input.resolveInputControl(view);
        if (control) {
            controls.set(view.viewId, control);
            offByView.set(view.viewId, control.registerConfidentialityDrain(drain));
            held();
        }
        const handle = capture.resolvePageHandle(view);
        if (!handle?.sessionId) return false;
        handles.set(handle.sessionId, handle);
        try {
            await dispatch({ ...handle, method: 'Network.enable' });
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
            entries.set(request.order, {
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
        if (!event.method.startsWith('Network.') || !event.sessionId || held()) return;
        const params = event.params ?? {};
        if (typeof params.requestId !== 'string') return;
        const key = JSON.stringify([event.sessionId, params.requestId]);
        // Chromium also emits Network events for attached targets without a logical view.
        const handle = handles.get(event.sessionId) ?? { targetId: '', sessionId: event.sessionId };
        const request = requests.get(key);
        const timestamp = typeof params.timestamp === 'number' ? params.timestamp : 0;
        switch (event.method) {
            case 'Network.requestWillBeSent': {
                const redirected = responseFrom(params.redirectResponse);
                if (request && redirected) finish(key, request, redirected, timestamp, undefined);
                const raw = object(params.request);
                if (typeof raw.url !== 'string' || typeof raw.method !== 'string'
                    || typeof params.wallTime !== 'number') return;
                let origin: string;
                try { origin = new URL(raw.url).origin; } catch { return; }
                if (!origins.has(origin)) {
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
    function unsubscribe() {
        offEvents();
        offViews();
        for (const off of offByView.values()) off();
        offByView.clear();
        controls.clear();
        handles.clear();
    }
    function dispose() {
        disposed = true;
        unsubscribe();
        clearOpenRequests();
        entries.clear();
        reviewed = undefined;
    }
    if (!(await Promise.all(input.views.map(bind))).some(Boolean)) {
        dispose();
        return null;
    }
    return {
        stop(): Promise<ReviewedBrowserHar | null> {
            if (disposed) return Promise.resolve(null);
            if (reviewed) return reviewed;
            held();
            offEvents();
            offViews();
            reviewed = (async () => {
                await Promise.all(pending);
                if (disposed) return null;
                unsubscribe();
                const har = createMaskedBrowserHar([...entries].sort(([first], [second]) => first - second)
                    .map(([, exchange]) => exchange), partial || requests.size > 0);
                clearOpenRequests();
                entries.clear();
                return { entries: har.log.entries, partial: har.log._partial, bytes: JSON.stringify(har) };
            })();
            return reviewed;
        },
        review: () => reviewed,
        dispose,
    };
}

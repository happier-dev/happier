import { BrowserCookieApplyV1Schema, BrowserProfileLoginsImportResultV1Schema, type BrowserProfileLoginsImportResultV1 } from '@happier-dev/protocol/browser/profile/v1';
import { BrowserHttpUrlV1Schema } from '@happier-dev/protocol/browser/url';
import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';

import { invokeDesktopHost, isDesktopHost, listenDesktopHostEvent } from '@/utils/platform/desktopHost';
import type { NativeHardwareKeyboardEventLike } from '@/keyboard/runtime';
import { parseBrowserGuestKeyboardEvent } from './guestKeyboard';

import {
    desktopWebViewAvailabilitySupportsBrowsing,
    normalizeDesktopWebViewNativeAvailability,
    unavailableDesktopWebViewNativeAvailability,
    type DesktopWebViewNativeAvailability,
} from './desktopWebView';

/** Private continuation of the already admitted import; values never enter Action output. */
export async function applyDesktopBrowserLoginCookies(
    request: ReturnType<typeof BrowserCookieApplyV1Schema.parse>,
    signal?: AbortSignal,
): Promise<BrowserProfileLoginsImportResultV1> {
    if (signal?.aborted) return { status: 'unavailable', code: 'canceled' };
    if (!isDesktopHost()) return { status: 'unavailable', code: 'engine_unsupported' };
    try {
        const result = BrowserProfileLoginsImportResultV1Schema.safeParse(await invokeDesktopHost(
            'desktop_browser_apply_login_cookies', { request },
        ));
        if (result.success) return result.data;
    } catch {
        // Native errors are untrusted and may include credential material.
    }
    return { status: 'unavailable', code: 'import_unknown' };
}

export type NativeBrowserPasskeyAvailability = Readonly<{ status: 'available' }>
    | Extract<BrowserProfileLoginsImportResultV1, { status: 'unavailable' }>;

/** OS-provider ceremonies are distinct from importing a credential private key. */
export async function getDesktopBrowserNativePasskeyAvailability(
    request: Pick<DesktopBrowserOpenViewRequest, 'browserSessionId' | 'viewId' | 'profileId'>,
    signal?: AbortSignal,
): Promise<NativeBrowserPasskeyAvailability> {
    if (signal?.aborted) return { status: 'unavailable', code: 'canceled' };
    if (!isDesktopHost()) return { status: 'unavailable', code: 'engine_unsupported' };
    try {
        const raw = await invokeDesktopHost('desktop_browser_get_native_passkey_availability', { request });
        if (raw && typeof raw === 'object' && 'status' in raw && raw.status === 'available') return { status: 'available' };
        const result = BrowserProfileLoginsImportResultV1Schema.safeParse(raw);
        if (result.success && result.data.status === 'unavailable') return result.data;
    } catch {
        // Publish only the typed reason, never native diagnostic text.
    }
    return { status: 'unavailable', code: 'passkey_import_unavailable' };
}

export const DESKTOP_BROWSER_GET_AVAILABILITY_COMMAND = 'desktop_browser_get_availability';
export const DESKTOP_BROWSER_OPEN_VIEW_COMMAND = 'desktop_browser_open_view';
export const DESKTOP_BROWSER_NAVIGATE_COMMAND = 'desktop_browser_navigate';
export const DESKTOP_BROWSER_SET_BOUNDS_COMMAND = 'desktop_browser_set_bounds';
export const DESKTOP_BROWSER_SET_POINTER_PASSTHROUGH_COMMAND = 'desktop_browser_set_pointer_passthrough';
export const DESKTOP_BROWSER_CLOSE_VIEW_COMMAND = 'desktop_browser_close_view';
export const DESKTOP_BROWSER_OPEN_DEVTOOLS_COMMAND = 'desktop_browser_open_devtools';
export const DESKTOP_BROWSER_GET_PAGE_INFO_COMMAND = 'desktop_browser_get_page_info';
export const DESKTOP_BROWSER_CAPTURE_SNAPSHOT_COMMAND = 'desktop_browser_capture_snapshot';
export const DESKTOP_BROWSER_CAPTURE_RECORDING_FRAME_COMMAND = 'desktop_browser_capture_recording_frame';
export const DESKTOP_BROWSER_DRAIN_DIAGNOSTICS_COMMAND = 'desktop_browser_drain_diagnostics';
export const DESKTOP_BROWSER_EVAL_SCRIPT_COMMAND = 'desktop_browser_eval_script';
export const DESKTOP_BROWSER_DISPATCH_NAVIGATION_COMMAND = 'desktop_browser_dispatch_navigation';

export type DesktopBrowserOpenViewRequest = Readonly<{
    browserSessionId: string;
    viewId: string;
    profileId: string;
    url: string;
    /** Only preview documents consume the proxy's reserved transport-failure response fact. */
    localPreview?: boolean;
    /**
     * Canonical injected browser-diagnostics collector script. When provided, the native host runs
     * it as a document-start initialization script and attaches a Wry `ipc_handler` that buffers the
     * collector's `window.ipc.postMessage` envelopes for `drainDesktopBrowserDiagnostics`. This is
     * how the desktop engine gets full in-page console/network/resource diagnostics (no CDP needed).
     */
    diagnosticsInitScript?: string;
}>;

export type DesktopBrowserViewCommandRequest = Readonly<{
    browserSessionId: string;
    viewId: string;
    url?: string;
}>;

export type DesktopBrowserEvalScriptRequest = Readonly<{
    browserSessionId: string;
    viewId: string;
    /** A canonical injected diagnostics or automation command script. */
    script: string;
}>;

/**
 * Native history and trusted reload/stop dispatch. The Rust command derives navigation from `kind`,
 * so `script` is advisory only (the native seam never evaluates a caller-provided string). Routed
 * through the canonical `invokeDesktopBrowserCommand` normalizer so the real
 * `DesktopBrowserCommandResult` (availability + disabledReasons) is surfaced — never a blanket
 * ok:true that masks a native command failure.
 */
export type DesktopBrowserNavigationDispatchPayload = Readonly<{
    browserSessionId: string;
    viewId: string;
    kind: 'goBack' | 'goForward' | 'reload' | 'stop';
    script?: string;
}>;

export type DesktopBrowserBoundsRect = Readonly<{
    x: number;
    y: number;
    width: number;
    height: number;
    scaleFactor: number;
}>;

export type DesktopBrowserBoundsPayload = Readonly<{
    browserSessionId: string;
    viewId: string;
    visible: boolean;
    rect: DesktopBrowserBoundsRect;
}>;

export type DesktopBrowserPointerPassthroughPayload = Readonly<{
    browserSessionId: string;
    viewId: string;
    ignore: boolean;
}>;

export type DesktopBrowserCommandResult = Readonly<{
    ok: boolean;
    availability: DesktopWebViewNativeAvailability;
}>;

export type DesktopBrowserViewLoadingState = 'idle' | 'loading' | 'finished' | 'failed' | 'crashed';

export type DesktopBrowserPageNavigationIssue = Readonly<{
    url: string;
    reason: string;
}>;

export type DesktopBrowserPageInfo = Readonly<{
    browserSessionId: string;
    viewId: string;
    requestedUrl: string;
    currentUrl?: string;
    title?: string;
    loadingState: DesktopBrowserViewLoadingState;
    canGoBack: boolean;
    canGoForward: boolean;
    lastError?: DesktopBrowserPageNavigationIssue;
    lastRejectedNavigation?: DesktopBrowserPageNavigationIssue;
}>;

export type DesktopBrowserPageInfoResult = Readonly<{
    ok: boolean;
    availability: DesktopWebViewNativeAvailability;
    pageInfo?: DesktopBrowserPageInfo;
}>;

export type DesktopBrowserViewEvent =
    | Readonly<{ kind: 'pageInfoChanged'; pageInfo: DesktopBrowserPageInfo; lifecycleChanged: boolean; navigationGeneration: number }>
    | Readonly<{ kind: 'diagnosticsAvailable' }>
    | Readonly<{ kind: 'hoveredLinkChanged'; destination: string | null }>
    | Readonly<{ kind: 'keyboardShortcut'; event: NativeHardwareKeyboardEventLike }>;

type DesktopBrowserViewListener = (event: DesktopBrowserViewEvent) => void;
const browserViewListenersByKey = new Map<string, Set<DesktopBrowserViewListener>>();
let sharedBrowserViewUnlisten: (() => void) | null = null;
let sharedBrowserViewListenPromise: Promise<void> | null = null;
let sharedBrowserViewGeneration = 0;

function browserViewSubscriptionKey(browserSessionId: string, viewId: string): string {
    return `${browserSessionId}\0${viewId}`;
}

function dispatchSharedBrowserViewEvent(payload: unknown): void {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    const value = payload as Record<string, unknown>;
    if (typeof value.browserSessionId !== 'string' || typeof value.viewId !== 'string') return;
    const listeners = browserViewListenersByKey.get(browserViewSubscriptionKey(value.browserSessionId, value.viewId));
    if (!listeners || listeners.size === 0) return;

    let parsedEvent: DesktopBrowserViewEvent | null = null;
    if (value.kind === 'keyboardShortcut') {
        const event = parseBrowserGuestKeyboardEvent(value.event);
        if (event) parsedEvent = { kind: 'keyboardShortcut', event };
    } else if (value.kind === 'hoveredLinkChanged') {
        if (value.destination === null) {
            parsedEvent = { kind: 'hoveredLinkChanged', destination: null };
        } else {
            const destination = BrowserHttpUrlV1Schema.safeParse(value.destination);
            if (destination.success) parsedEvent = { kind: 'hoveredLinkChanged', destination: destination.data };
        }
    } else if (value.kind === 'diagnosticsAvailable') {
        parsedEvent = { kind: 'diagnosticsAvailable' };
    } else if (value.kind === 'pageInfoChanged' && typeof value.lifecycleChanged === 'boolean') {
        const pageInfo = normalizeDesktopBrowserPageInfo(value.pageInfo);
        const navigationGeneration = readNonNegativeInteger(value.navigationGeneration);
        if (
            navigationGeneration !== null
            && pageInfo
            && pageInfo.browserSessionId === value.browserSessionId
            && pageInfo.viewId === value.viewId
        ) {
            parsedEvent = { kind: 'pageInfoChanged', pageInfo, lifecycleChanged: value.lifecycleChanged, navigationGeneration };
        }
    }
    if (!parsedEvent) return;
    for (const listener of [...listeners]) {
        listener(parsedEvent);
    }
}

function releaseSharedBrowserViewListenerIfIdle(): void {
    if (browserViewListenersByKey.size > 0) return;
    sharedBrowserViewGeneration += 1;
    sharedBrowserViewListenPromise = null;
    const stop = sharedBrowserViewUnlisten;
    sharedBrowserViewUnlisten = null;
    stop?.();
}

function ensureSharedBrowserViewListener(): Promise<void> {
    if (sharedBrowserViewUnlisten) return Promise.resolve();
    if (sharedBrowserViewListenPromise) return sharedBrowserViewListenPromise;
    const generation = sharedBrowserViewGeneration;
    const pending = listenDesktopHostEvent<unknown>('desktop-browser-view', dispatchSharedBrowserViewEvent).then((stop) => {
        if (generation !== sharedBrowserViewGeneration || browserViewListenersByKey.size === 0) {
            stop();
            return;
        }
        sharedBrowserViewUnlisten = stop;
    }, (error) => {
        if (generation === sharedBrowserViewGeneration) {
            sharedBrowserViewListenPromise = null;
        }
        throw error;
    });
    sharedBrowserViewListenPromise = pending;
    return pending;
}

/** Native facts and IPC arrivals, scoped to the exact mounted view. No settled polling. */
export async function subscribeDesktopBrowserView(
    target: Omit<DesktopBrowserViewCommandRequest, 'url'>,
    listener: DesktopBrowserViewListener,
): Promise<() => void> {
    const key = browserViewSubscriptionKey(target.browserSessionId, target.viewId);
    let set = browserViewListenersByKey.get(key);
    if (!set) {
        set = new Set();
        browserViewListenersByKey.set(key, set);
    }
    set.add(listener);
    let active = true;
    const unsubscribe = () => {
        if (!active) return;
        active = false;
        const listeners = browserViewListenersByKey.get(key);
        if (listeners) {
            listeners.delete(listener);
            if (listeners.size === 0) browserViewListenersByKey.delete(key);
        }
        releaseSharedBrowserViewListenerIfIdle();
    };
    try {
        await ensureSharedBrowserViewListener();
    } catch (error) {
        unsubscribe();
        throw error;
    }
    return unsubscribe;
}

export type DesktopBrowserDrainDiagnosticsResult = Readonly<{
    ok: boolean;
    availability: DesktopWebViewNativeAvailability;
    /** Raw collector envelopes the injected page posted via `window.ipc.postMessage` (each is a JSON batch). */
    messages: readonly string[];
    /** Native envelopes omitted since the previous drain; absent when the host does not report loss. */
    droppedMessageCount?: number;
}>;

export type DesktopBrowserCaptureErrorCode =
    | 'captureUnsupported'
    | 'viewUnavailable'
    | 'staleNavigation'
    | 'sensitiveFieldsPresent'
    | 'captureFailed';

export type DesktopBrowserCaptureSnapshotRequest = Readonly<{
    browserSessionId: string;
    viewId: string;
    navigationGeneration: number;
    captureRequestId: string;
}>;

export type DesktopBrowserCapturedSnapshot = Readonly<{
    browserSessionId: string;
    viewId: string;
    navigationGeneration: number;
    captureRequestId: string;
    capturedAtMs: number;
    mimeType: 'image/png';
    width: number;
    height: number;
    /** Encoded image pixels per logical WebView point, reported by the native snapshot producer. */
    scaleFactor: number;
    sizeBytes: number;
    /** Raw PNG bytes delivered via binary IPC frame `[u32 LE head_len][JSON head][PNG bytes]`. */
    bytes?: Uint8Array;
    /** Legacy base64 PNG payload retained for Electron/JSON compatibility. */
    bytesBase64?: string;
}>;

export type DesktopBrowserCaptureSnapshotResult = Readonly<{
    ok: boolean;
    availability: DesktopWebViewNativeAvailability;
    snapshot?: DesktopBrowserCapturedSnapshot;
    errorCode?: DesktopBrowserCaptureErrorCode;
}>;

/**
 * Recording-frame capture (BA-4 `nativeViewCapture` producer) extends the snapshot error set with the
 * reference-only write/cap failures the native side can report (`captureTooLarge`, `captureWriteFailed`).
 */
export type DesktopBrowserRecordingFrameErrorCode =
    | DesktopBrowserCaptureErrorCode
    | 'captureTooLarge'
    | 'captureWriteFailed';

/**
 * Reference-only recording-frame capture request. Unlike a snapshot (inline base64 for an interactive
 * screenshot), the recording-frame command writes the PNG to the daemon-owned `outputPath` and enforces
 * the daemon-owned artifact path — the pixel bytes never cross back over IPC.
 */
export type DesktopBrowserCaptureRecordingFrameRequest = Readonly<{
    browserSessionId: string;
    viewId: string;
    navigationGeneration: number;
    captureRequestId: string;
    outputPath: string;
}>;

export type DesktopBrowserCapturedRecordingFrame = Readonly<{
    browserSessionId: string;
    viewId: string;
    navigationGeneration: number;
    captureRequestId: string;
    capturedAtMs: number;
    mimeType: 'image/png';
    width: number;
    height: number;
    sizeBytes: number;
    /** Local filesystem path the native side wrote the captured PNG to (reference-only). */
    path: string;
}>;

export type DesktopBrowserCaptureRecordingFrameResult = Readonly<{
    ok: boolean;
    availability: DesktopWebViewNativeAvailability;
    frame?: DesktopBrowserCapturedRecordingFrame;
    errorCode?: DesktopBrowserRecordingFrameErrorCode;
}>;

function unavailableDesktopBrowserCommandResult(
    reason: Parameters<typeof unavailableDesktopWebViewNativeAvailability>[0],
): DesktopBrowserCommandResult {
    return {
        ok: false,
        availability: unavailableDesktopWebViewNativeAvailability(reason),
    };
}

function normalizeDesktopBrowserCommandResult(payload: unknown): DesktopBrowserCommandResult {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return unavailableDesktopBrowserCommandResult('desktop_webview_native_contract_invalid');
    }

    const record = payload as Readonly<Record<string, unknown>>;
    const availability = normalizeDesktopWebViewNativeAvailability(record.availability);
    if (record.ok !== true) {
        return {
            ok: false,
            availability,
        };
    }

    if (!desktopWebViewAvailabilitySupportsBrowsing(availability)) {
        return unavailableDesktopBrowserCommandResult('desktop_webview_native_contract_invalid');
    }

    return {
        ok: true,
        availability,
    };
}

const DESKTOP_BROWSER_LOADING_STATES = new Set<string>(['idle', 'loading', 'finished', 'failed', 'crashed']);
const DESKTOP_BROWSER_CAPTURE_ERROR_CODES = new Set<string>([
    'captureUnsupported',
    'viewUnavailable',
    'staleNavigation',
    'sensitiveFieldsPresent',
    'captureFailed',
]);

const DESKTOP_BROWSER_RECORDING_FRAME_ERROR_CODES = new Set<string>([
    ...DESKTOP_BROWSER_CAPTURE_ERROR_CODES,
    'captureTooLarge',
    'captureWriteFailed',
]);

type NormalizedDesktopBrowserCapturedSnapshot =
    | Readonly<{ ok: true; snapshot: DesktopBrowserCapturedSnapshot }>
    | Readonly<{ ok: false; errorCode: DesktopBrowserCaptureErrorCode }>;

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value : null;
}

function readOptionalString(value: unknown): string | undefined {
    if (value == null) {
        return undefined;
    }
    return readString(value) ?? undefined;
}

function readNonNegativeInteger(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0
        ? value
        : null;
}

function readPositiveInteger(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value > 0
        ? value
        : null;
}

function readCanonicalRawBase64DecodedLength(value: string): number | null {
    const decodedLength = readCanonicalPaddedBase64DecodedLength(value);
    return decodedLength != null && decodedLength > 0
        ? decodedLength
        : null;
}

function normalizePageNavigationIssue(payload: unknown): DesktopBrowserPageNavigationIssue | undefined {
    if (payload == null) {
        return undefined;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return undefined;
    }
    const record = payload as Readonly<Record<string, unknown>>;
    const url = readString(record.url);
    const reason = readString(record.reason);
    return url && reason
        ? { url, reason }
        : undefined;
}

function normalizeDesktopBrowserPageInfo(payload: unknown): DesktopBrowserPageInfo | null {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return null;
    }

    const record = payload as Readonly<Record<string, unknown>>;
    const browserSessionId = readString(record.browserSessionId);
    const viewId = readString(record.viewId);
    const requestedUrl = readString(record.requestedUrl);
    const loadingState = readString(record.loadingState);
    if (!browserSessionId || !viewId || !requestedUrl || !loadingState || !DESKTOP_BROWSER_LOADING_STATES.has(loadingState)
        || typeof record.canGoBack !== 'boolean' || typeof record.canGoForward !== 'boolean') {
        return null;
    }

    return {
        browserSessionId,
        viewId,
        requestedUrl,
        currentUrl: readOptionalString(record.currentUrl),
        title: readOptionalString(record.title),
        loadingState: loadingState as DesktopBrowserViewLoadingState,
        canGoBack: record.canGoBack,
        canGoForward: record.canGoForward,
        lastError: normalizePageNavigationIssue(record.lastError),
        lastRejectedNavigation: normalizePageNavigationIssue(record.lastRejectedNavigation),
    };
}

function normalizeDesktopBrowserPageInfoResult(payload: unknown): DesktopBrowserPageInfoResult {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return unavailableDesktopBrowserPageInfoResult('desktop_webview_native_contract_invalid');
    }

    const record = payload as Readonly<Record<string, unknown>>;
    const availability = normalizeDesktopWebViewNativeAvailability(record.availability);
    if (record.ok !== true) {
        return {
            ok: false,
            availability,
        };
    }

    if (
        !desktopWebViewAvailabilitySupportsBrowsing(availability)
        || availability.supports.pageInfoDiagnostics !== true
    ) {
        return unavailableDesktopBrowserPageInfoResult('desktop_webview_native_contract_invalid');
    }

    const pageInfo = normalizeDesktopBrowserPageInfo(record.pageInfo);
    if (!pageInfo) {
        return unavailableDesktopBrowserPageInfoResult('desktop_webview_native_contract_invalid');
    }

    return {
        ok: true,
        availability,
        pageInfo,
    };
}

function readCaptureErrorCode(value: unknown): DesktopBrowserCaptureErrorCode | null {
    const code = readString(value);
    return code && DESKTOP_BROWSER_CAPTURE_ERROR_CODES.has(code)
        ? code as DesktopBrowserCaptureErrorCode
        : null;
}

const sharedSnapshotTextDecoder = new TextDecoder();

function tryReadBinarySnapshotFrameBytes(payload: unknown): Uint8Array | null {
    if (payload instanceof ArrayBuffer || Object.prototype.toString.call(payload) === '[object ArrayBuffer]') {
        return new Uint8Array(payload as ArrayBuffer);
    }
    if (ArrayBuffer.isView(payload)) {
        return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
    }
    // macOS postMessage IPC fallback can serialize raw host responses as a byte array.
    if (Array.isArray(payload) && payload.length >= 4) {
        const len = payload.length;
        const out = new Uint8Array(len);
        for (let i = 0; i < len; i += 1) {
            const value = payload[i];
            if (typeof value !== 'number') return null;
            out[i] = value;
        }
        return out;
    }
    return null;
}

function decodeBinarySnapshotIpcFrame(
    frame: Uint8Array,
): Readonly<{ head: unknown; body: Uint8Array }> | null {
    if (frame.byteLength < 4) {
        return null;
    }
    const headLength = (frame[0]! | (frame[1]! << 8) | (frame[2]! << 16) | (frame[3]! << 24)) >>> 0;
    if (headLength === 0 || 4 + headLength > frame.byteLength) {
        return null;
    }
    try {
        const head = JSON.parse(sharedSnapshotTextDecoder.decode(frame.subarray(4, 4 + headLength))) as unknown;
        return { head, body: frame.subarray(4 + headLength) };
    } catch {
        return null;
    }
}

function normalizeDesktopBrowserCapturedSnapshot(
    payload: unknown,
    request: DesktopBrowserCaptureSnapshotRequest,
    rawBytes?: Uint8Array,
): NormalizedDesktopBrowserCapturedSnapshot {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { ok: false, errorCode: 'captureFailed' };
    }

    const record = payload as Readonly<Record<string, unknown>>;
    const browserSessionId = readString(record.browserSessionId);
    const viewId = readString(record.viewId);
    const navigationGeneration = readNonNegativeInteger(record.navigationGeneration);
    const captureRequestId = readString(record.captureRequestId);
    const capturedAtMs = readNonNegativeInteger(record.capturedAtMs);
    const width = readPositiveInteger(record.width);
    const height = readPositiveInteger(record.height);
    const scaleFactor = typeof record.scaleFactor === 'number' && Number.isFinite(record.scaleFactor) && record.scaleFactor > 0
        ? record.scaleFactor : null;
    const sizeBytes = readPositiveInteger(record.sizeBytes);

    if (
        browserSessionId !== request.browserSessionId
        || viewId !== request.viewId
        || navigationGeneration !== request.navigationGeneration
        || captureRequestId !== request.captureRequestId
    ) {
        return { ok: false, errorCode: 'staleNavigation' };
    }

    if (
        capturedAtMs == null
        || record.mimeType !== 'image/png'
        || width == null
        || height == null
        || scaleFactor == null
        || sizeBytes == null
    ) {
        return { ok: false, errorCode: 'captureFailed' };
    }

    if (rawBytes !== undefined) {
        if (rawBytes.byteLength === 0 || rawBytes.byteLength !== sizeBytes) {
            return { ok: false, errorCode: 'captureFailed' };
        }
        return {
            ok: true,
            snapshot: {
                browserSessionId,
                viewId,
                navigationGeneration,
                captureRequestId,
                capturedAtMs,
                mimeType: 'image/png',
                width,
                height,
                scaleFactor,
                sizeBytes,
                bytes: rawBytes,
            },
        };
    }

    const bytesBase64 = readString(record.bytesBase64);
    const decodedSizeBytes = bytesBase64
        ? readCanonicalRawBase64DecodedLength(bytesBase64)
        : null;
    if (!bytesBase64 || decodedSizeBytes !== sizeBytes) {
        return { ok: false, errorCode: 'captureFailed' };
    }

    return {
        ok: true,
        snapshot: {
            browserSessionId,
            viewId,
            navigationGeneration,
            captureRequestId,
            capturedAtMs,
            mimeType: 'image/png',
            width,
            height,
            scaleFactor,
            sizeBytes,
            bytesBase64,
        },
    };
}

function normalizeDesktopBrowserCaptureSnapshotResult(
    payload: unknown,
    request: DesktopBrowserCaptureSnapshotRequest,
): DesktopBrowserCaptureSnapshotResult {
    let rawBytes: Uint8Array | undefined;
    let normalizedPayload: unknown = payload;
    const frame = tryReadBinarySnapshotFrameBytes(payload);
    if (frame !== null) {
        const decoded = decodeBinarySnapshotIpcFrame(frame);
        if (!decoded) {
            return unavailableDesktopBrowserCaptureSnapshotResult(
                'desktop_webview_native_contract_invalid',
                'captureFailed',
            );
        }
        normalizedPayload = decoded.head;
        rawBytes = decoded.body;
    }

    if (!normalizedPayload || typeof normalizedPayload !== 'object' || Array.isArray(normalizedPayload)) {
        return unavailableDesktopBrowserCaptureSnapshotResult(
            'desktop_webview_native_contract_invalid',
            'captureFailed',
        );
    }

    const record = normalizedPayload as Readonly<Record<string, unknown>>;
    const availability = normalizeDesktopWebViewNativeAvailability(record.availability);
    if (record.ok !== true) {
        return {
            ok: false,
            availability,
            errorCode: readCaptureErrorCode(record.errorCode) ?? 'captureFailed',
        };
    }

    if (
        !desktopWebViewAvailabilitySupportsBrowsing(availability)
        || availability.supports.capture !== true
    ) {
        return unavailableDesktopBrowserCaptureSnapshotResult(
            'desktop_webview_native_contract_invalid',
            'captureUnsupported',
        );
    }

    const snapshot = normalizeDesktopBrowserCapturedSnapshot(record.snapshot, request, rawBytes);
    if (!snapshot.ok) {
        return unavailableDesktopBrowserCaptureSnapshotResultForAvailability(availability, snapshot.errorCode);
    }

    return {
        ok: true,
        availability,
        snapshot: snapshot.snapshot,
    };
}

function unavailableDesktopBrowserPageInfoResult(
    reason: Parameters<typeof unavailableDesktopWebViewNativeAvailability>[0],
): DesktopBrowserPageInfoResult {
    return {
        ok: false,
        availability: unavailableDesktopWebViewNativeAvailability(reason),
    };
}

function unavailableDesktopBrowserCaptureSnapshotResult(
    reason: Parameters<typeof unavailableDesktopWebViewNativeAvailability>[0],
    errorCode: DesktopBrowserCaptureErrorCode,
): DesktopBrowserCaptureSnapshotResult {
    return {
        ok: false,
        availability: unavailableDesktopWebViewNativeAvailability(reason),
        errorCode,
    };
}

function unavailableDesktopBrowserCaptureSnapshotResultForAvailability(
    availability: DesktopWebViewNativeAvailability,
    errorCode: DesktopBrowserCaptureErrorCode,
): DesktopBrowserCaptureSnapshotResult {
    return {
        ok: false,
        availability,
        errorCode,
    };
}

/** The shell publishes this platform fact before the renderer can admit a Browser view. */
export function readDesktopWebViewLaunchAvailability(): DesktopWebViewNativeAvailability | null {
    if (!isDesktopHost()) return null;
    const payload = (globalThis as Record<string, unknown>).__HAPPIER_DESKTOP_BROWSER_AVAILABILITY__
        ?? (typeof window !== 'undefined'
            ? (window as unknown as Record<string, unknown>).__HAPPIER_DESKTOP_BROWSER_AVAILABILITY__
            : undefined);
    return payload === undefined ? null : normalizeDesktopWebViewNativeAvailability(payload);
}

let inFlightNativeAvailabilityRead: Promise<DesktopWebViewNativeAvailability> | null = null;

export async function readDesktopWebViewNativeAvailability(): Promise<DesktopWebViewNativeAvailability> {
    const launchAvailability = readDesktopWebViewLaunchAvailability();
    if (launchAvailability) return launchAvailability;
    if (!isDesktopHost()) {
        return unavailableDesktopWebViewNativeAvailability('tauri_host_unavailable');
    }

    if (inFlightNativeAvailabilityRead) {
        return inFlightNativeAvailabilityRead;
    }

    const pending = (async (): Promise<DesktopWebViewNativeAvailability> => {
        try {
            const payload = await invokeDesktopHost<unknown>(DESKTOP_BROWSER_GET_AVAILABILITY_COMMAND);
            return normalizeDesktopWebViewNativeAvailability(payload);
        } catch {
            return unavailableDesktopWebViewNativeAvailability('desktop_webview_native_command_unavailable');
        }
    })().finally(() => {
        if (inFlightNativeAvailabilityRead === pending) {
            inFlightNativeAvailabilityRead = null;
        }
    });
    inFlightNativeAvailabilityRead = pending;
    return pending;
}

async function invokeDesktopBrowserCommand(
    command: string,
    request:
        | DesktopBrowserOpenViewRequest
        | DesktopBrowserViewCommandRequest
        | DesktopBrowserEvalScriptRequest
        | DesktopBrowserNavigationDispatchPayload
        | DesktopBrowserBoundsPayload
        | DesktopBrowserPointerPassthroughPayload,
): Promise<DesktopBrowserCommandResult> {
    if (!isDesktopHost()) {
        return unavailableDesktopBrowserCommandResult('tauri_host_unavailable');
    }

    try {
        const payload = await invokeDesktopHost<unknown>(command, { request });
        return normalizeDesktopBrowserCommandResult(payload);
    } catch {
        return unavailableDesktopBrowserCommandResult('desktop_webview_native_command_unavailable');
    }
}

export function openDesktopBrowserView(
    request: DesktopBrowserOpenViewRequest,
): Promise<DesktopBrowserCommandResult> {
    return invokeDesktopBrowserCommand(DESKTOP_BROWSER_OPEN_VIEW_COMMAND, request);
}

export function navigateDesktopBrowserView(
    request: Required<DesktopBrowserViewCommandRequest>,
): Promise<DesktopBrowserCommandResult> {
    return invokeDesktopBrowserCommand(DESKTOP_BROWSER_NAVIGATE_COMMAND, request);
}

export function dispatchDesktopBrowserNavigation(
    request: DesktopBrowserNavigationDispatchPayload,
): Promise<DesktopBrowserCommandResult> {
    return invokeDesktopBrowserCommand(DESKTOP_BROWSER_DISPATCH_NAVIGATION_COMMAND, request);
}

export function setDesktopBrowserViewBounds(
    request: DesktopBrowserBoundsPayload,
): Promise<DesktopBrowserCommandResult> {
    return invokeDesktopBrowserCommand(DESKTOP_BROWSER_SET_BOUNDS_COMMAND, request);
}

export function setDesktopBrowserPointerPassthrough(
    request: DesktopBrowserPointerPassthroughPayload,
): Promise<DesktopBrowserCommandResult> {
    return invokeDesktopBrowserCommand(DESKTOP_BROWSER_SET_POINTER_PASSTHROUGH_COMMAND, request);
}

export function closeDesktopBrowserView(
    request: Omit<DesktopBrowserViewCommandRequest, 'url'>,
): Promise<DesktopBrowserCommandResult> {
    return invokeDesktopBrowserCommand(DESKTOP_BROWSER_CLOSE_VIEW_COMMAND, request);
}

export function openDesktopBrowserDevtools(
    request: Omit<DesktopBrowserViewCommandRequest, 'url'>,
): Promise<DesktopBrowserCommandResult> {
    return invokeDesktopBrowserCommand(DESKTOP_BROWSER_OPEN_DEVTOOLS_COMMAND, request);
}

export function evalDesktopBrowserScript(
    request: DesktopBrowserEvalScriptRequest,
): Promise<DesktopBrowserCommandResult> {
    return invokeDesktopBrowserCommand(DESKTOP_BROWSER_EVAL_SCRIPT_COMMAND, request);
}

export async function readDesktopBrowserPageInfo(
    request: Omit<DesktopBrowserViewCommandRequest, 'url'>,
): Promise<DesktopBrowserPageInfoResult> {
    if (!isDesktopHost()) {
        return unavailableDesktopBrowserPageInfoResult('tauri_host_unavailable');
    }

    try {
        const payload = await invokeDesktopHost<unknown>(DESKTOP_BROWSER_GET_PAGE_INFO_COMMAND, { request });
        return normalizeDesktopBrowserPageInfoResult(payload);
    } catch {
        return unavailableDesktopBrowserPageInfoResult('desktop_webview_native_command_unavailable');
    }
}

function unavailableDesktopBrowserDrainDiagnosticsResult(
    reason: Parameters<typeof unavailableDesktopWebViewNativeAvailability>[0],
): DesktopBrowserDrainDiagnosticsResult {
    return {
        ok: false,
        availability: unavailableDesktopWebViewNativeAvailability(reason),
        messages: [],
    };
}

function normalizeDesktopBrowserDrainDiagnosticsResult(payload: unknown): DesktopBrowserDrainDiagnosticsResult {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return unavailableDesktopBrowserDrainDiagnosticsResult('desktop_webview_native_contract_invalid');
    }
    const record = payload as Record<string, unknown>;
    const availability = normalizeDesktopWebViewNativeAvailability(record.availability);
    const rawMessages = Array.isArray(record.messages) ? record.messages : [];
    const messages = rawMessages.filter((message): message is string => typeof message === 'string');
    const droppedMessageCount = readNonNegativeInteger(record.droppedMessageCount);
    return {
        ok: record.ok === true,
        availability,
        messages,
        ...(droppedMessageCount === null ? {} : { droppedMessageCount }),
    };
}

export async function drainDesktopBrowserDiagnostics(
    request: Omit<DesktopBrowserViewCommandRequest, 'url'>,
): Promise<DesktopBrowserDrainDiagnosticsResult> {
    if (!isDesktopHost()) {
        return unavailableDesktopBrowserDrainDiagnosticsResult('tauri_host_unavailable');
    }

    try {
        const payload = await invokeDesktopHost<unknown>(DESKTOP_BROWSER_DRAIN_DIAGNOSTICS_COMMAND, { request });
        return normalizeDesktopBrowserDrainDiagnosticsResult(payload);
    } catch {
        return unavailableDesktopBrowserDrainDiagnosticsResult('desktop_webview_native_command_unavailable');
    }
}

export async function captureDesktopBrowserSnapshot(
    request: DesktopBrowserCaptureSnapshotRequest,
): Promise<DesktopBrowserCaptureSnapshotResult> {
    if (!isDesktopHost()) {
        return unavailableDesktopBrowserCaptureSnapshotResult('tauri_host_unavailable', 'captureUnsupported');
    }

    const nativeRequest: DesktopBrowserCaptureSnapshotRequest = {
        browserSessionId: request.browserSessionId,
        viewId: request.viewId,
        navigationGeneration: request.navigationGeneration,
        captureRequestId: request.captureRequestId,
    };

    try {
        const payload = await invokeDesktopHost<unknown>(DESKTOP_BROWSER_CAPTURE_SNAPSHOT_COMMAND, { request: nativeRequest });
        return normalizeDesktopBrowserCaptureSnapshotResult(payload, nativeRequest);
    } catch {
        return unavailableDesktopBrowserCaptureSnapshotResult(
            'desktop_webview_native_command_unavailable',
            'captureUnsupported',
        );
    }
}

function readRecordingFrameErrorCode(value: unknown): DesktopBrowserRecordingFrameErrorCode | null {
    const code = readString(value);
    return code && DESKTOP_BROWSER_RECORDING_FRAME_ERROR_CODES.has(code)
        ? code as DesktopBrowserRecordingFrameErrorCode
        : null;
}

function unavailableDesktopBrowserCaptureRecordingFrameResult(
    reason: Parameters<typeof unavailableDesktopWebViewNativeAvailability>[0],
    errorCode: DesktopBrowserRecordingFrameErrorCode,
): DesktopBrowserCaptureRecordingFrameResult {
    return {
        ok: false,
        availability: unavailableDesktopWebViewNativeAvailability(reason),
        errorCode,
    };
}

function unavailableDesktopBrowserCaptureRecordingFrameResultForAvailability(
    availability: DesktopWebViewNativeAvailability,
    errorCode: DesktopBrowserRecordingFrameErrorCode,
): DesktopBrowserCaptureRecordingFrameResult {
    return {
        ok: false,
        availability,
        errorCode,
    };
}

function normalizeDesktopBrowserCapturedRecordingFrame(
    payload: unknown,
    request: DesktopBrowserCaptureRecordingFrameRequest,
): DesktopBrowserCapturedRecordingFrame | { errorCode: DesktopBrowserRecordingFrameErrorCode } {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { errorCode: 'captureFailed' };
    }

    const record = payload as Readonly<Record<string, unknown>>;
    const browserSessionId = readString(record.browserSessionId);
    const viewId = readString(record.viewId);
    const navigationGeneration = readNonNegativeInteger(record.navigationGeneration);
    const captureRequestId = readString(record.captureRequestId);
    const capturedAtMs = readNonNegativeInteger(record.capturedAtMs);
    const width = readPositiveInteger(record.width);
    const height = readPositiveInteger(record.height);
    const sizeBytes = readPositiveInteger(record.sizeBytes);
    const path = readString(record.path);

    if (
        browserSessionId !== request.browserSessionId
        || viewId !== request.viewId
        || navigationGeneration !== request.navigationGeneration
        || captureRequestId !== request.captureRequestId
    ) {
        return { errorCode: 'staleNavigation' };
    }

    if (
        capturedAtMs == null
        || record.mimeType !== 'image/png'
        || width == null
        || height == null
        || sizeBytes == null
        || !path
    ) {
        return { errorCode: 'captureFailed' };
    }

    return {
        browserSessionId,
        viewId,
        navigationGeneration,
        captureRequestId,
        capturedAtMs,
        mimeType: 'image/png',
        width,
        height,
        sizeBytes,
        path,
    };
}

function normalizeDesktopBrowserCaptureRecordingFrameResult(
    payload: unknown,
    request: DesktopBrowserCaptureRecordingFrameRequest,
): DesktopBrowserCaptureRecordingFrameResult {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return unavailableDesktopBrowserCaptureRecordingFrameResult(
            'desktop_webview_native_contract_invalid',
            'captureFailed',
        );
    }

    const record = payload as Readonly<Record<string, unknown>>;
    const availability = normalizeDesktopWebViewNativeAvailability(record.availability);
    if (record.ok !== true) {
        return {
            ok: false,
            availability,
            errorCode: readRecordingFrameErrorCode(record.errorCode) ?? 'captureFailed',
        };
    }

    if (
        !desktopWebViewAvailabilitySupportsBrowsing(availability)
        || availability.supports.capture !== true
    ) {
        return unavailableDesktopBrowserCaptureRecordingFrameResult(
            'desktop_webview_native_contract_invalid',
            'captureUnsupported',
        );
    }

    const frame = normalizeDesktopBrowserCapturedRecordingFrame(record.frame, request);
    if ('errorCode' in frame) {
        return unavailableDesktopBrowserCaptureRecordingFrameResultForAvailability(availability, frame.errorCode);
    }

    return {
        ok: true,
        availability,
        frame,
    };
}

/**
 * Reference-only recording-frame capture over the canonical desktop invoke path (BA-4 `nativeViewCapture`
 * producer). The native `desktop_browser_capture_recording_frame` command writes the captured PNG to the
 * daemon-provided `outputPath` and returns ONLY a path + metadata.
 * This is the UI half of the daemon→native (Wry) capture IPC; the daemon owns the path + cap and the
 * resulting session-media artifact.
 */
export async function captureDesktopBrowserRecordingFrame(
    request: DesktopBrowserCaptureRecordingFrameRequest,
): Promise<DesktopBrowserCaptureRecordingFrameResult> {
    if (!isDesktopHost()) {
        return unavailableDesktopBrowserCaptureRecordingFrameResult('tauri_host_unavailable', 'captureUnsupported');
    }

    try {
        const payload = await invokeDesktopHost<unknown>(DESKTOP_BROWSER_CAPTURE_RECORDING_FRAME_COMMAND, { request });
        return normalizeDesktopBrowserCaptureRecordingFrameResult(payload, request);
    } catch {
        return unavailableDesktopBrowserCaptureRecordingFrameResult(
            'desktop_webview_native_command_unavailable',
            'captureUnsupported',
        );
    }
}

import {
    ARTIFACT_HTML_RESOURCE_TRANSPORT_V1,
    type ArtifactHtmlResourceTransportV1,
} from '@happier-dev/protocol/artifacts/artifactHtmlResourceWireV1';
import { PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1 } from '@happier-dev/protocol/plugins/data/hostedWebAccountDataBridgeKindV1';
import type { PluginHostedWebAccountDataBridgeChangeV1, PluginHostedWebAccountDataBridgeOperationV1, PluginHostedWebAccountDataBridgeResponseV1 } from '@happier-dev/protocol/plugins/data/hostedWebAccountDataBridgeV1';
import { wireIdentitiesEqual } from '@happier-dev/protocol/frameBridge/frameBridgeOrigin';
import { PLUGIN_UI_HOST_API_BASE_VERSION_V1, PLUGIN_UI_HOST_API_WIRE_VERSION_V1 } from '@happier-dev/protocol/plugins/ui/hostApiVersions';
import type { PluginUiHostApiWireEnvelopeV1, PluginUiHostApiWireIdentityV1 } from '@happier-dev/protocol/plugins/ui/hostApiWire';
import { isExactPluginHostedWebBridgeOriginV1, readPluginHostedWebBridgeFrameOriginV1 } from '@happier-dev/protocol/plugins/ui/hostedWebBridgeOrigin';
import type { PluginHostedWebBridgeBootstrapConfigV1, PluginHostedWebBridgeBootstrapPayloadV1, PluginHostedWebBridgeEnvelopeV1, PluginHostedWebBridgeHostMessageEnvelopeV1, PluginHostedWebBridgeResponseEnvelopeV1 } from '@happier-dev/protocol/plugins/ui/hostedWebBridge';
import { PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1, PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/protocol/plugins/ui/mountedRenderBridgeKindV1';
import type { HostedMountedRenderHostMessageV1, MountedRenderGuestTransport } from '@happier-dev/protocol/plugins/ui/mountedRenderV1';
import { projectPluginUiRenderContextForHostApiVersionV1 } from '@happier-dev/protocol/plugins/ui/hostApiPresentation';

import { PluginUiHostApiClientError } from './clientError.js';
import { installHostedQuestionPageGuest } from './hostedQuestionPageGuest.js';
import type { PluginUiThemeV1 } from './hostApi.js';
import { applyPluginUiThemeCssVariables, type PluginUiThemeVariableTarget } from './themeCssVariables.js';
import { createHostedWebNegotiation } from './hostedWebNegotiation.js';
import { PLUGIN_UI_HOST_API_CLIENT_BOOTSTRAP_KEY } from './clientBootstrapKey.js';
import { PLUGIN_UI_PRIVATE_HOSTED_WEB_GUEST_CONTROLLER_KEY } from './privateCarrierKeys.js';
import type { PluginUiHostApiClientBootstrap } from './clientBootstrap.js';

type HostedWebMessageEvent = Readonly<{
    data?: unknown;
    origin?: string;
    source?: unknown;
    ports?: readonly HostedWebMessagePort[];
}>;

type HostedWebMessagePort = {
    onmessage: ((event: Readonly<{ data?: unknown }>) => void) | null;
    postMessage(message: unknown): void;
    start(): void;
    close(): void;
};

type HostedWebMessageChannel = Readonly<{
    port1: HostedWebMessagePort;
    port2: HostedWebMessagePort;
}>;

type HostedWebThemeStyleElement = HTMLStyleElement;

export interface HostedWebPluginUiClientRealm {
    readonly location?: Readonly<{ href?: string; assign?(url: string): void }>;
    /** `null` as text in a sandboxed document, whatever address it was loaded from. */
    readonly origin?: string;
    readonly parent?: Readonly<{
        postMessage(message: unknown, targetOrigin: string, transfer?: readonly unknown[]): void;
    }>;
    readonly MessageChannel?: new () => HostedWebMessageChannel;
    readonly ReactNativeWebView?: Readonly<{
        postMessage(message: string): void;
    }>;
    readonly document?: Readonly<{
        documentElement?: PluginUiThemeVariableTarget & Readonly<{
            getBoundingClientRect(): Readonly<{ height: number }>;
            classList?: Readonly<{ toggle(token: string, force: boolean): boolean }>;
        }>;
        body?: Readonly<{ scrollHeight: number }> | null;
        head?: Readonly<{ append(element: HostedWebThemeStyleElement): void }>;
        createElement?(tagName: 'style'): HostedWebThemeStyleElement;
        addEventListener(type: 'click', listener: (event: unknown) => void, options?: unknown): void;
        removeEventListener(type: 'click', listener: (event: unknown) => void, options?: unknown): void;
    }>;
    readonly ResizeObserver?: new (callback: () => void) => Readonly<{
        observe(target: unknown): void;
        disconnect(): void;
    }>;
    addEventListener(type: 'message' | 'click', listener: (event: unknown) => void): void;
    removeEventListener(type: 'message' | 'click', listener: (event: unknown) => void): void;
}

export type AwaitHostedWebPluginUiHostApiClientBootstrapOptions = Readonly<{
    signal?: AbortSignal;
}>;

type InstallHostedWebPluginUiHostApiClientBootstrapOptions = Readonly<{
    /** Host-owned plain HTML needs presentation without an authored SDK import. */
    callerPresentation?: boolean;
    /** A by-value document's host-owned responder, carried by the exact document transport. */
    answerPrivateHostMessage?: (message: unknown, reply: (message: unknown) => void) => unknown;
}>;

type HostedWebBootstrapConfig = Readonly<PluginHostedWebBridgeBootstrapConfigV1>;

type HostedWebBootstrapState = 'preBootstrap' | 'readySent' | 'bootstrapped' | 'disconnected';

type HostedWebBootstrapController = Readonly<{
    awaitReady(options?: AwaitHostedWebPluginUiHostApiClientBootstrapOptions): Promise<PluginUiHostApiClientBootstrap>;
}>;

// Shared by independently bundled SDK copies in this browsing realm. V1's
// private contract is awaitReady(options?) -> the accepted client bootstrap.
const HOSTED_WEB_GUEST_CONTROLLER_KEY = PLUGIN_UI_PRIVATE_HOSTED_WEB_GUEST_CONTROLLER_KEY;

function readHostedWebBootstrapController(realm: object): HostedWebBootstrapController | undefined {
    const value: unknown = Reflect.get(realm, HOSTED_WEB_GUEST_CONTROLLER_KEY);
    if (!value || typeof value !== 'object' || typeof Reflect.get(value, 'awaitReady') !== 'function') return undefined;
    return value as HostedWebBootstrapController;
}

/** Reads whether this document has a hosted Plugin UI controller. Presence grants no authority. */
export function isHostedGuestRealm(): boolean {
    return typeof document !== 'undefined' && typeof window !== 'undefined'
        && readHostedWebBootstrapController(window) !== undefined;
}

/**
 * Private guest-side Data transport. It is intentionally not exported from a
 * package entry point: the hosted bootstrap owns its identity, readiness,
 * cancellation, currentness, and disconnection.
 */
export type HostedWebAccountDataTransport = Readonly<{
    request(
        operation: PluginHostedWebAccountDataBridgeOperationV1,
        options?: Readonly<{ signal?: AbortSignal; fresh?: boolean }>,
    ): Promise<PluginHostedWebAccountDataBridgeResponseV1>;
    subscribe(listener: (change: PluginHostedWebAccountDataBridgeChangeV1) => void): Readonly<{
        dispose(): void;
    }>;
    subscribeDisconnect(listener: () => void): Readonly<{
        dispose(): void;
    }>;
}>;

type PendingAccountDataRequest = Readonly<{
    resolve(value: PluginHostedWebAccountDataBridgeResponseV1): void;
    reject(error: PluginUiHostApiClientError): void;
}>;

// The accepted bootstrap carries its owner's live private Data lookup, rather
// than relying on module identity. Absence means non-hosted, not Data denial.
const HOSTED_WEB_GUEST_ACCOUNT_DATA_KEY = Symbol.for('happier.pluginUi.hostedWebGuestAccountData.v1');
type HostedWebBootstrapWithAccountData = PluginUiHostApiClientBootstrap & Readonly<{
    [HOSTED_WEB_GUEST_ACCOUNT_DATA_KEY]?: () => HostedWebAccountDataTransport | undefined;
}>;

/**
 * Internal carrier for `createPluginUiRenderContext`; it is not part of the
 * author-facing `@happier-dev/plugin-sdk/ui/client` export surface.
 */
export function readHostedWebAccountDataTransport(
    bootstrap: PluginUiHostApiClientBootstrap,
): HostedWebAccountDataTransport | undefined {
    return (bootstrap as HostedWebBootstrapWithAccountData)[HOSTED_WEB_GUEST_ACCOUNT_DATA_KEY]?.();
}

/**
 * Distinguishes a hosted bootstrap that explicitly has no mounted Data bridge
 * from a non-hosted bootstrap, which must remain available for host injection.
 */
export function isHostedWebAccountDataCapabilityKnown(
    bootstrap: PluginUiHostApiClientBootstrap,
): boolean {
    return Object.hasOwn(bootstrap, HOSTED_WEB_GUEST_ACCOUNT_DATA_KEY);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readNonEmptyTrimmedString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function isNonNegativeInt(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
    for (const key of Object.keys(record)) {
        if (!allowed.has(key)) return false;
    }
    return true;
}

const IDENTITY_KEYS = new Set(['instanceId', 'mountNonce']);
const BOOTSTRAP_CONFIG_KEYS = new Set(['identity', 'frameOrigin', 'hostOrigin']);
const BOOTSTRAP_PAYLOAD_KEYS = new Set([
    'apiVersion',
    'wireVersion',
    'identity',
    'authorPlugin',
    'subPath',
    'launchInput',
    'launch',
    'composerRef',
    'capabilities',
    'initialContext',
]);
const BOOTSTRAP_ENVELOPE_KEYS = new Set(['version', 'direction', 'identity', 'sequence', 'origin', 'kind', 'payload']);
const HOST_MESSAGE_ENVELOPE_KEYS = new Set(['version', 'direction', 'identity', 'sequence', 'kind', 'payload']);
const RESPONSE_ENVELOPE_KEYS = new Set(['version', 'identity', 'sequence', 'requestSequence', 'kind', 'payload']);
const BOOTSTRAP_CAPABILITY_KEYS = new Set(['accountData', 'mountedRender', 'questionPage']);

export function parseWireIdentity(raw: unknown): PluginUiHostApiWireIdentityV1 | null {
    if (!isPlainObject(raw) || !hasOnlyKeys(raw, IDENTITY_KEYS)) return null;
    const instanceId = readNonEmptyTrimmedString(raw.instanceId);
    const mountNonce = readNonEmptyTrimmedString(raw.mountNonce);
    if (!instanceId || !mountNonce) return null;
    return { instanceId, mountNonce };
}

function isValidBridgeOrigin(value: unknown): value is string {
    return value === 'null' || (typeof value === 'string' && isExactPluginHostedWebBridgeOriginV1(value));
}

function isBootstrapHostOrigin(value: unknown): value is string {
    if (value === 'null') return true;
    if (typeof value !== 'string') return false;
    try {
        const url = new URL(value);
        return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
    } catch {
        return false;
    }
}

function parseBootstrapConfig(raw: unknown): HostedWebBootstrapConfig | null {
    if (!isPlainObject(raw) || !hasOnlyKeys(raw, BOOTSTRAP_CONFIG_KEYS)) return null;
    const identity = parseWireIdentity(raw.identity);
    if (!identity || !isValidBridgeOrigin(raw.frameOrigin) || !isBootstrapHostOrigin(raw.hostOrigin)) return null;
    return { identity, frameOrigin: raw.frameOrigin, hostOrigin: raw.hostOrigin };
}

export function parseWireEnvelope(raw: unknown): PluginUiHostApiWireEnvelopeV1 | null {
    if (!isPlainObject(raw) || raw.wireVersion !== PLUGIN_UI_HOST_API_WIRE_VERSION_V1) return null;
    const identity = parseWireIdentity(raw.identity);
    if (!identity || typeof raw.kind !== 'string') return null;
    switch (raw.kind) {
        case 'negotiate':
            return readNonEmptyTrimmedString(raw.apiRange) ? raw as unknown as PluginUiHostApiWireEnvelopeV1 : null;
        case 'negotiated':
            return readNonEmptyTrimmedString(raw.apiVersion)
                && Array.isArray(raw.methods)
                && raw.methods.every((method) => typeof method === 'string')
                ? raw as unknown as PluginUiHostApiWireEnvelopeV1
                : null;
        case 'request':
        case 'result':
            return readNonEmptyTrimmedString(raw.requestId) && readNonEmptyTrimmedString(raw.method)
                ? raw as unknown as PluginUiHostApiWireEnvelopeV1
                : null;
        case 'cancel':
            return readNonEmptyTrimmedString(raw.requestId) ? raw as unknown as PluginUiHostApiWireEnvelopeV1 : null;
        case 'error':
            return readNonEmptyTrimmedString(raw.requestId)
                && readNonEmptyTrimmedString(raw.method)
                && isPlainObject(raw.error)
                && raw.error.name === 'PluginError'
                && readNonEmptyTrimmedString(raw.error.code) !== null
                ? raw as unknown as PluginUiHostApiWireEnvelopeV1
                : null;
        case 'subscribe':
            return readNonEmptyTrimmedString(raw.requestId)
                && readNonEmptyTrimmedString(raw.subscriptionId)
                && readNonEmptyTrimmedString(raw.method)
                ? raw as unknown as PluginUiHostApiWireEnvelopeV1
                : null;
        case 'subscription':
            return readNonEmptyTrimmedString(raw.subscriptionId) && Object.hasOwn(raw, 'event')
                ? raw as unknown as PluginUiHostApiWireEnvelopeV1
                : null;
        case 'disposeHostResource':
            return readNonEmptyTrimmedString(raw.requestId) && readNonEmptyTrimmedString(raw.subscriptionId)
                ? raw as unknown as PluginUiHostApiWireEnvelopeV1
                : null;
        case 'disconnected':
            return readNonEmptyTrimmedString(raw.reason) ? raw as unknown as PluginUiHostApiWireEnvelopeV1 : null;
        default:
            return null;
    }
}

function parseBootstrapPayload(raw: unknown): PluginHostedWebBridgeBootstrapPayloadV1 | null {
    if (!isPlainObject(raw) || !hasOnlyKeys(raw, BOOTSTRAP_PAYLOAD_KEYS)) return null;
    if (raw.apiVersion !== PLUGIN_UI_HOST_API_BASE_VERSION_V1 || raw.wireVersion !== PLUGIN_UI_HOST_API_WIRE_VERSION_V1) {
        return null;
    }
    const identity = parseWireIdentity(raw.identity);
    if (!identity) return null;
    if (raw.capabilities !== undefined) {
        if (!isPlainObject(raw.capabilities)
            || !hasOnlyKeys(raw.capabilities, BOOTSTRAP_CAPABILITY_KEYS)
            || (raw.capabilities.mountedRender !== undefined && raw.capabilities.mountedRender !== true)
            || (raw.capabilities.questionPage !== undefined && raw.capabilities.questionPage !== true)
            || typeof raw.capabilities.accountData !== 'boolean') {
            return null;
        }
    }
    return raw as unknown as PluginHostedWebBridgeBootstrapPayloadV1;
}

function parseHostMessage(raw: unknown): PluginHostedWebBridgeHostMessageEnvelopeV1 | null {
    if (!isPlainObject(raw) || raw.version !== 1 || raw.direction !== 'hostToFrame' || !isNonNegativeInt(raw.sequence)) {
        return null;
    }
    const identity = parseWireIdentity(raw.identity);
    if (!identity) return null;
    if (raw.kind === 'bootstrap') {
        if (!hasOnlyKeys(raw, BOOTSTRAP_ENVELOPE_KEYS) || !isValidBridgeOrigin(raw.origin)) return null;
        const payload = parseBootstrapPayload(raw.payload);
        if (!payload) return null;
        return {
            version: 1,
            direction: 'hostToFrame',
            identity,
            sequence: raw.sequence,
            origin: raw.origin,
            kind: 'bootstrap',
            payload,
        };
    }
    if (raw.kind === 'hostApi') {
        if (!hasOnlyKeys(raw, HOST_MESSAGE_ENVELOPE_KEYS)) return null;
        const payload = parseWireEnvelope(raw.payload);
        if (!payload) return null;
        return {
            version: 1,
            direction: 'hostToFrame',
            identity,
            sequence: raw.sequence,
            kind: 'hostApi',
            payload,
        };
    }
    if (raw.kind === PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1) {
        if (!hasOnlyKeys(raw, HOST_MESSAGE_ENVELOPE_KEYS) || !isPlainObject(raw.payload)) return null;
        return {
            version: 1,
            direction: 'hostToFrame',
            identity,
            sequence: raw.sequence,
            kind: PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1,
            payload: raw.payload as unknown as PluginHostedWebAccountDataBridgeChangeV1,
        };
    }
    if (raw.kind === PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1) {
        if (!hasOnlyKeys(raw, HOST_MESSAGE_ENVELOPE_KEYS) || !isPlainObject(raw.payload)) return null;
        return {
            version: 1, direction: 'hostToFrame', identity, sequence: raw.sequence,
            kind: PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1,
            payload: raw.payload as unknown as HostedMountedRenderHostMessageV1,
        };
    }
    return null;
}

function parseHostResponse(raw: unknown): PluginHostedWebBridgeResponseEnvelopeV1 | null {
    if (!isPlainObject(raw) || !hasOnlyKeys(raw, RESPONSE_ENVELOPE_KEYS)) return null;
    if (raw.version !== 1 || !isNonNegativeInt(raw.sequence) || !isNonNegativeInt(raw.requestSequence)) return null;
    if (raw.kind !== 'ack' && raw.kind !== 'result' && raw.kind !== 'error') return null;
    const identity = parseWireIdentity(raw.identity);
    if (!identity || !Object.hasOwn(raw, 'payload')) return null;
    return {
        version: 1,
        identity,
        sequence: raw.sequence,
        requestSequence: raw.requestSequence,
        kind: raw.kind,
        payload: raw.payload as PluginHostedWebBridgeResponseEnvelopeV1['payload'],
    };
}

function readRequiredQueryValue(url: URL, key: string): string | null {
    const value = url.searchParams.get(key)?.trim();
    return value ? value : null;
}

function readHostedWebBootstrapConfig(realm: HostedWebPluginUiClientRealm): HostedWebBootstrapConfig | null {
    const inlineConfig: unknown = Reflect.get(realm, '__HAPPIER_UI_FRAME_BOOTSTRAP_V1__');
    if (inlineConfig !== undefined) {
        return parseBootstrapConfig(inlineConfig);
    }
    const href = realm.location?.href;
    if (typeof href !== 'string' || href.trim() === '') return null;
    let url: URL;
    try {
        url = new URL(href);
    } catch {
        return null;
    }
    // A sandboxed page keeps its web address, but the host sees messages from an origin of `null`.
    const frameOrigin = realm.origin === 'null' && url.origin !== 'null'
        ? 'null'
        : readPluginHostedWebBridgeFrameOriginV1(url);
    const instanceId = readRequiredQueryValue(url, 'happierInstanceId');
    const nonce = readRequiredQueryValue(url, 'happierBridgeNonce');
    const hostOrigin = readRequiredQueryValue(url, 'happierHostOrigin');
    if (!frameOrigin || !instanceId || !nonce || !hostOrigin) return null;
    return parseBootstrapConfig({
        identity: Object.freeze({ instanceId, mountNonce: nonce }),
        frameOrigin,
        hostOrigin,
    });
}

function readMessageData(raw: unknown): unknown {
    const event = raw && typeof raw === 'object' ? raw as HostedWebMessageEvent : {};
    if (typeof event.data !== 'string') return event.data;
    try {
        return JSON.parse(event.data) as unknown;
    } catch {
        return undefined;
    }
}

function addressesThisSurface(
    config: HostedWebBootstrapConfig,
    envelope: Readonly<{
        identity: PluginUiHostApiWireIdentityV1;
    }>,
): boolean {
    return wireIdentitiesEqual(config.identity, envelope.identity);
}

function asBootstrap(
    payload: PluginHostedWebBridgeBootstrapPayloadV1,
    transport: PluginUiHostApiClientBootstrap['transport'],
    readAccountDataTransport: () => HostedWebAccountDataTransport | undefined,
    mountedRenderTransport: MountedRenderGuestTransport | undefined,
): PluginUiHostApiClientBootstrap {
    return Object.freeze(Object.defineProperties({
        identity: payload.identity,
        ...(payload.authorPlugin === undefined ? {} : { authorPlugin: payload.authorPlugin }),
        transport,
        ...(payload.launchInput === undefined ? {} : { launchInput: payload.launchInput }),
        ...(payload.launch === undefined ? {} : { launch: payload.launch }),
        ...(payload.subPath === undefined ? {} : { subPath: payload.subPath }),
        ...(payload.composerRef === undefined ? {} : { composerRef: payload.composerRef }),
    }, {
        [HOSTED_WEB_GUEST_ACCOUNT_DATA_KEY]: { value: readAccountDataTransport },
        ...(mountedRenderTransport ? { [PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY]: { value: mountedRenderTransport } } : {}),
    }));
}

function readReadyCapability(payload: unknown, capability: 'accountData' | 'artifactBinary' | 'actionFileUploads' | 'intrinsicHeight'): boolean {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    const capabilities = Reflect.get(payload, 'capabilities');
    return capabilities !== null
        && typeof capabilities === 'object'
        && !Array.isArray(capabilities)
        && Reflect.get(capabilities, capability) === true;
}

function readCallerPresentationTheme(value: unknown): PluginUiThemeV1 | null {
    if (!isPlainObject(value) || !isPlainObject(value.surface)) return null;
    const theme = value.surface.theme;
    if (!isPlainObject(theme)
        || !isPlainObject(theme.colors)
        || typeof theme.colors.text !== 'string'
        || !isPlainObject(theme.spacing)
        || !isPlainObject(theme.radii)
        || !isPlainObject(theme.typography)) {
        return null;
    }
    return theme as unknown as PluginUiThemeV1;
}

function awaitWithAbort(
    readiness: Promise<PluginUiHostApiClientBootstrap>,
    signal: AbortSignal | undefined,
): Promise<PluginUiHostApiClientBootstrap> {
    if (!signal) return readiness;
    if (signal.aborted) {
        return Promise.reject(new PluginUiHostApiClientError(
            'ui_host_bootstrap_aborted',
            'The hosted plugin UI bootstrap was cancelled before the host became ready.',
        ));
    }
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(new PluginUiHostApiClientError(
            'ui_host_bootstrap_aborted',
            'The hosted plugin UI bootstrap was cancelled before the host became ready.',
        ));
        signal.addEventListener('abort', onAbort, { once: true });
        readiness.then(
            (value) => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            (error: unknown) => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
}

function createHostedWebBootstrapController(
    realm: HostedWebPluginUiClientRealm,
    config: HostedWebBootstrapConfig,
    options: InstallHostedWebPluginUiHostApiClientBootstrapOptions,
): HostedWebBootstrapController | null {
    const nativePostMessage = realm.ReactNativeWebView?.postMessage;
    const parent = realm.parent;
    if (typeof nativePostMessage !== 'function' && (!parent || Object.is(parent, realm))) return null;

    let state: HostedWebBootstrapState = 'preBootstrap';
    let identity: PluginUiHostApiWireIdentityV1 | null = null;
    let bootstrap: PluginUiHostApiClientBootstrap | null = null;
    let terminalError: PluginUiHostApiClientError | null = null;
    let sequence = 0;
    let readySequence: number | null = null;
    let readyAcknowledged = false;
    let accountDataCapability = false;
    let artifactBinaryCapability = false;
    let actionFileUploads = false;
    let intrinsicHeightCapability = false;
    let createAccountDataTransport: (() => HostedWebAccountDataTransport) | null = null;
    let documentPort: HostedWebMessagePort | null = null;
    const artifactResources: ArtifactHtmlResourceTransportV1 | undefined = Reflect.get(realm, ARTIFACT_HTML_RESOURCE_TRANSPORT_V1);
    const listeners = new Set<(message: unknown) => void>();
    const mountedRenderListeners = new Set<(payload: unknown) => void>();
    const negotiations = createHostedWebNegotiation();
    const contextSubscriptions = new Map<string, string>();
    const accountDataListeners = new Set<(
        change: PluginHostedWebAccountDataBridgeChangeV1,
    ) => void>();
    const accountDataDisconnectListeners = new Set<() => void>();
    const accountDataPending = new Map<number, PendingAccountDataRequest>();
    let resolveReadiness!: (value: PluginUiHostApiClientBootstrap) => void;
    let rejectReadiness!: (error: PluginUiHostApiClientError) => void;
    const readiness = new Promise<PluginUiHostApiClientBootstrap>((resolve, reject) => {
        resolveReadiness = resolve;
        rejectReadiness = reject;
    });

    const removeListener = () => realm.removeEventListener('message', handleMessage);
    let removeExternalLinkCarrier: () => void = () => {};
    const presentationLifetime = new AbortController();
    let heightObserver: InstanceType<NonNullable<HostedWebPluginUiClientRealm['ResizeObserver']>> | null = null;
    let reportIntrinsicHeight: (() => void) | undefined;
    let themeStylesheet: HostedWebThemeStyleElement | null = null;
    const removePresentation = () => {
        presentationLifetime.abort();
        heightObserver?.disconnect();
        heightObserver = null;
        reportIntrinsicHeight = undefined;
        themeStylesheet?.remove();
        if (themeStylesheet) realm.document?.documentElement?.classList?.toggle('dark', false);
        themeStylesheet = null;
    };
    // Context comes from the host's semantic owner. Attach its completed sanitizer
    // output unchanged, including for author-owned clients using this transport.
    const applyContextStylesheet = (value: unknown): void => {
        if (!value || typeof value !== 'object' || !('surface' in value)) return;
        const surface = value.surface;
        if (!surface || typeof surface !== 'object' || !('theme' in surface)) return;
        const theme = surface.theme;
        if (!theme || typeof theme !== 'object') return;
        const css = 'sanitizedCss' in theme && typeof theme.sanitizedCss === 'string' ? theme.sanitizedCss : undefined;
        if (css === undefined) {
            themeStylesheet?.remove();
            if (themeStylesheet) realm.document?.documentElement?.classList?.toggle('dark', false);
            themeStylesheet = null;
            return;
        }
        const document = realm.document;
        if (!document?.head || !document.createElement) return;
        if (!themeStylesheet) {
            const sheet = document.createElement('style');
            sheet.textContent = css;
            document.head.append(sheet);
            themeStylesheet = sheet;
        } else if (themeStylesheet.textContent !== css) {
            themeStylesheet.textContent = css;
        }
        document.documentElement?.classList?.toggle('dark', 'colorScheme' in surface && surface.colorScheme === 'dark');
    };
    const sendEnvelope = (envelope: unknown): void => {
        if (typeof nativePostMessage === 'function') {
            Reflect.apply(nativePostMessage, realm.ReactNativeWebView, [JSON.stringify(envelope)]);
            return;
        }
        if (documentPort) {
            documentPort.postMessage(envelope);
            return;
        }
        parent?.postMessage(envelope, config.hostOrigin === 'null' ? '*' : config.hostOrigin);
    };
    const installIntrinsicHeightReporting = (): void => {
        if (!intrinsicHeightCapability || state !== 'bootstrapped' || reportIntrinsicHeight) return;
        const root = realm.document?.documentElement;
        if (!root) return;
        let lastHeight: number | undefined;
        reportIntrinsicHeight = () => {
            if (state !== 'bootstrapped') return;
            // scrollHeight on the root is viewport-floored and would
            // prevent a previously tall auto-height frame shrinking.
            const height = Math.ceil(Math.max(root.getBoundingClientRect().height, realm.document?.body?.scrollHeight ?? 0));
            if (!Number.isFinite(height) || height <= 0 || height === lastHeight) return;
            lastHeight = height;
            sequence += 1;
            sendEnvelope({ version: 1, identity: config.identity, sequence, kind: 'heightChanged', payload: { height } });
        };
        if (realm.ResizeObserver) {
            heightObserver = new realm.ResizeObserver(reportIntrinsicHeight);
            heightObserver.observe(root);
        }
        reportIntrinsicHeight();
    };
    const deliver = (wire: PluginUiHostApiWireEnvelopeV1, requestSequence?: number): void => {
        const expected = identity;
        if (!expected || !wireIdentitiesEqual(expected, wire.identity)) return;
        if (wire.kind === 'negotiated') {
            if (!negotiations.deliver(wire, requestSequence)) {
                fail('invalid_negotiation', 'The hosted plugin UI received an uncorrelated negotiation reply.');
            }
            return;
        }
        if (wire.kind === 'error' && wire.method === 'watchContext') {
            for (const [subscriptionId, requestId] of contextSubscriptions) {
                if (requestId === wire.requestId) contextSubscriptions.delete(subscriptionId);
            }
        }
        if (wire.kind === 'result' && wire.method === 'context') applyContextStylesheet(wire.result);
        else if (wire.kind === 'subscription' && contextSubscriptions.has(wire.subscriptionId)) applyContextStylesheet(wire.event);
        for (const listener of listeners) {
            const version = negotiations.versionFor(listener);
            if (wire.kind === 'result' && wire.method === 'context') {
                const result = projectPluginUiRenderContextForHostApiVersionV1(wire.result, version);
                listener(result === wire.result ? wire : { ...wire, result });
            } else if (wire.kind === 'subscription' && contextSubscriptions.has(wire.subscriptionId)) {
                const event = projectPluginUiRenderContextForHostApiVersionV1(wire.event, version) ?? wire.event;
                listener(event === wire.event ? wire : { ...wire, event });
            } else {
                listener(wire);
            }
        }
    };
    const disconnectAccountData = (error: PluginUiHostApiClientError): void => {
        for (const pending of [...accountDataPending.values()]) pending.reject(error);
        accountDataPending.clear();
        for (const listener of accountDataDisconnectListeners) listener();
        accountDataListeners.clear();
        accountDataDisconnectListeners.clear();
        mountedRenderListeners.clear();
    };
    const fail = (code: string, message: string): void => {
        if (state === 'disconnected') return;
        const currentIdentity = identity;
        state = 'disconnected';
        contextSubscriptions.clear();
        removeListener();
        removeExternalLinkCarrier();
        removePresentation();
        artifactResources?.disconnect();
        documentPort?.close();
        documentPort = null;
        const error = new PluginUiHostApiClientError(code, message);
        terminalError = error;
        if (currentIdentity) {
            deliver({
                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                kind: 'disconnected',
                identity: currentIdentity,
                reason: code,
            });
        }
        rejectReadiness(error);
        disconnectAccountData(error);
    };
    const disconnectFromHost = (reason: string): void => {
        if (state === 'disconnected') return;
        state = 'disconnected';
        contextSubscriptions.clear();
        removeListener();
        removeExternalLinkCarrier();
        removePresentation();
        artifactResources?.disconnect();
        documentPort?.close();
        documentPort = null;
        const error = new PluginUiHostApiClientError(
            'ui_host_bridge_disconnected',
            `The hosted plugin UI bridge was disconnected: ${reason}`,
        );
        terminalError = error;
        rejectReadiness(error);
        disconnectAccountData(error);
    };
    let accountDataTransport: HostedWebAccountDataTransport | undefined;
    const installAccountDataTransport = (): void => {
        const currentBootstrap = bootstrap;
        const createTransport = createAccountDataTransport;
        if (state !== 'bootstrapped'
            || !readyAcknowledged
            || !accountDataCapability
            || !currentBootstrap
            || !createTransport
            || accountDataTransport) return;
        accountDataTransport = createTransport();
    };
    const acceptBootstrap = (payload: PluginHostedWebBridgeBootstrapPayloadV1): void => {
        if (state !== 'readySent') {
            fail('ui_host_bootstrap_invalid', 'The hosted plugin UI received a duplicate bootstrap.');
            return;
        }
        if (!wireIdentitiesEqual(payload.identity, config.identity)) {
            fail('ui_host_bootstrap_invalid', 'The hosted plugin UI bootstrap did not match its bound surface.');
            return;
        }
        identity = payload.identity;
        const transport: PluginUiHostApiClientBootstrap['transport'] = Object.freeze({
            get actionFileUploads() { return actionFileUploads ? true as const : undefined; },
            send(message: PluginUiHostApiWireEnvelopeV1, file?: Blob) {
                if (state !== 'bootstrapped' || !identity) {
                    throw new PluginUiHostApiClientError(
                        'ui_host_bootstrap_invalid',
                        'The hosted plugin UI transport is no longer current.',
                    );
                }
                const wire = parseWireEnvelope(message);
                if (!wire) {
                    throw new TypeError('Plugin UI host wire envelope was invalid.');
                }
                if (!wireIdentitiesEqual(identity, wire.identity)) {
                    throw new TypeError('Plugin UI host wire identity does not match the hosted surface.');
                }
                // Subscribe then negotiate is the client transport contract.
                // Equal ranges share work; different SDK generations never
                // receive each other's closed negotiation reply.
                if (wire.kind === 'negotiate' && !negotiations.request(wire)) return;
                if (wire.kind === 'subscribe' && wire.method === 'watchContext') {
                    contextSubscriptions.set(wire.subscriptionId, wire.requestId);
                } else if (wire.kind === 'disposeHostResource') {
                    contextSubscriptions.delete(wire.subscriptionId);
                }
                sequence += 1;
                if (wire.kind === 'negotiate') negotiations.bindSequence(wire.apiRange, sequence);
                sendEnvelope({
                    version: 1,
                    identity: config.identity,
                    sequence,
                    kind: 'hostApi',
                    payload: wire,
                    ...(file ? { file } : {}),
                });
            },
            subscribe(listener: (message: unknown) => void) {
                listeners.add(listener);
                negotiations.add(listener);
                let disposed = false;
                return Object.freeze({
                    dispose() {
                        if (disposed) return;
                        disposed = true;
                        listeners.delete(listener);
                        negotiations.remove(listener);
                    },
                });
            },
        });
        createAccountDataTransport = () => Object.freeze({
            request(operation, options) {
                if (state !== 'bootstrapped' || !identity) {
                    return Promise.reject(new PluginUiHostApiClientError(
                        'ui_host_bridge_disconnected',
                        'The hosted Account Data transport is no longer current.',
                    ));
                }
                if (!isPlainObject(operation) || typeof operation.kind !== 'string') {
                    return Promise.reject(new PluginUiHostApiClientError(
                        'ui_host_bridge_invalid_request',
                        'The hosted Account Data request was invalid.',
                    ));
                }
                if (operation.kind === 'data' && typeof operation.operation === 'string'
                    && operation.operation.startsWith('artifact.blob.') && !artifactBinaryCapability) {
                    return Promise.reject(new PluginUiHostApiClientError('unavailable',
                        'This hosted frame does not support Artifact package transfer.'));
                }
                // The host-injected bootstrap owns the wire projection. Older
                // bootstraps ignore the option and their hosts issue each read directly.
                const freshKvRead = options?.fresh === true && operation.kind === 'data'
                    && (operation.operation === 'accountKv.get' || operation.operation === 'accountKv.list');
                const projectedOperation = freshKvRead ? { ...operation, fresh: true } : operation;
                if (options?.signal?.aborted) {
                    return Promise.reject(new PluginUiHostApiClientError(
                        'ui_host_bridge_aborted',
                        'The hosted Account Data request was cancelled before dispatch.',
                    ));
                }
                sequence += 1;
                const requestSequence = sequence;
                return new Promise<PluginHostedWebAccountDataBridgeResponseV1>((resolve, reject) => {
                    let abortCleanup: (() => void) | undefined;
                    const pending: PendingAccountDataRequest = {
                        resolve(value) {
                            if (accountDataPending.get(requestSequence) !== pending) return;
                            accountDataPending.delete(requestSequence);
                            abortCleanup?.();
                            resolve(value);
                        },
                        reject(error) {
                            if (accountDataPending.get(requestSequence) !== pending) return;
                            accountDataPending.delete(requestSequence);
                            abortCleanup?.();
                            reject(error);
                        },
                    };
                    const sendCancellation = () => {
                        if (state !== 'bootstrapped') return;
                        sequence += 1;
                        sendEnvelope({
                            version: 1,
                            identity: config.identity,
                            sequence,
                            kind: PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1,
                            payload: { kind: 'cancel', requestSequence },
                        });
                    };
                    const onAbort = () => {
                        if (accountDataPending.get(requestSequence) !== pending) return;
                        accountDataPending.delete(requestSequence);
                        abortCleanup?.();
                        sendCancellation();
                        reject(new PluginUiHostApiClientError(
                            'ui_host_bridge_aborted',
                            'The hosted Account Data request was cancelled.',
                        ));
                    };
                    if (options?.signal) {
                        options.signal.addEventListener('abort', onAbort, { once: true });
                        abortCleanup = () => options.signal?.removeEventListener('abort', onAbort);
                    }
                    accountDataPending.set(requestSequence, pending);
                    sendEnvelope({
                        version: 1,
                        identity: config.identity,
                        sequence: requestSequence,
                        kind: PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1,
                        payload: { kind: 'request', operation: projectedOperation },
                    });
                });
            },
            subscribe(listener) {
                if (state !== 'bootstrapped') return Object.freeze({ dispose() {} });
                accountDataListeners.add(listener);
                let disposed = false;
                return Object.freeze({
                    dispose() {
                        if (disposed) return;
                        disposed = true;
                        accountDataListeners.delete(listener);
                    },
                });
            },
            subscribeDisconnect(listener) {
                if (state === 'disconnected') {
                    listener();
                    return Object.freeze({ dispose() {} });
                }
                accountDataDisconnectListeners.add(listener);
                let disposed = false;
                return Object.freeze({
                    dispose() {
                        if (disposed) return;
                        disposed = true;
                        accountDataDisconnectListeners.delete(listener);
                    },
                });
            },
        });
        const mountedRenderTransport: MountedRenderGuestTransport | undefined = payload.capabilities?.mountedRender ? {
            send(message) {
                if (state !== 'bootstrapped') return;
                sendEnvelope({
                    version: 1, identity: config.identity, sequence: ++sequence,
                    kind: PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1, payload: message,
                });
            },
            subscribe(listener) {
                if (state === 'bootstrapped') mountedRenderListeners.add(listener);
                return () => { mountedRenderListeners.delete(listener); };
            },
        } : undefined;
        const acceptedBootstrap = asBootstrap(payload, transport, () => accountDataTransport, mountedRenderTransport);
        bootstrap = acceptedBootstrap;
        state = 'bootstrapped';
        const installed = Reflect.defineProperty(realm, PLUGIN_UI_HOST_API_CLIENT_BOOTSTRAP_KEY, {
            configurable: false,
            enumerable: false,
            writable: false,
            value: acceptedBootstrap,
        });
        if (!installed) {
            fail('ui_host_bootstrap_invalid', 'The hosted plugin UI bootstrap could not be installed.');
            return;
        }
        if (payload.capabilities !== undefined) {
            readyAcknowledged = true;
            accountDataCapability = payload.capabilities.accountData;
        }
        installAccountDataTransport();
        resolveReadiness(acceptedBootstrap);
        if (options.callerPresentation && payload.capabilities?.questionPage === true) {
            installHostedQuestionPageGuest(realm, acceptedBootstrap, presentationLifetime.signal);
        }
        const root = realm.document?.documentElement;
        if (root) {
            if (options.callerPresentation) {
                const applyPresentationContext = (value: unknown) => {
                    if (state !== 'bootstrapped') return;
                    const theme = readCallerPresentationTheme(value);
                    if (!theme) return;
                    applyPluginUiThemeCssVariables(theme, root);
                    // The kit's own controls differ on dark paper, with or without a stylesheet of the theme's.
                    root.classList?.toggle('dark', isPlainObject(value) && isPlainObject(value.surface)
                        && value.surface.colorScheme === 'dark');
                    reportIntrinsicHeight?.();
                };
                const failPresentation = () => {
                    if (state !== 'bootstrapped') return;
                    sequence += 1;
                    sendEnvelope({ version: 1, identity: config.identity, sequence, kind: 'error', payload: { code: 'caller_presentation_failed' } });
                    fail('caller_presentation_failed', 'The caller HTML presentation could not be established.');
                };
                const contextRequestId = 'caller-presentation:context';
                const watchRequestId = 'caller-presentation:watchContext';
                const watchSubscriptionId = 'caller-presentation:watchContext';
                const subscription = transport.subscribe((message) => {
                    if (!isPlainObject(message)) return;
                    const kind = message.kind;
                    if (kind === 'result' && message.requestId === contextRequestId) {
                        applyPresentationContext(message.result);
                    } else if (kind === 'subscription' && message.subscriptionId === watchSubscriptionId) {
                        applyPresentationContext(message.event);
                    } else if (kind === 'error' && (message.requestId === contextRequestId || message.requestId === watchRequestId)) {
                        failPresentation();
                    }
                });
                presentationLifetime.signal.addEventListener('abort', () => subscription.dispose(), { once: true });
                if (payload.initialContext !== undefined) {
                    applyContextStylesheet(payload.initialContext);
                    applyPresentationContext(payload.initialContext);
                }
                try {
                    if (payload.initialContext === undefined) {
                        transport.send({
                            wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                            kind: 'request',
                            identity: acceptedBootstrap.identity,
                            requestId: contextRequestId,
                            method: 'context',
                        });
                    }
                    transport.send({
                        wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                        kind: 'subscribe',
                        identity: acceptedBootstrap.identity,
                        requestId: watchRequestId,
                        method: 'watchContext',
                        subscriptionId: watchSubscriptionId,
                    });
                } catch {
                    failPresentation();
                }
            }
        }
        installIntrinsicHeightReporting();
    };
    const handleHostData = (data: unknown): void => {
        if (state === 'bootstrapped' && options.answerPrivateHostMessage) {
            const answer = options.answerPrivateHostMessage(data, sendEnvelope);
            if (answer !== undefined) {
                sendEnvelope(answer);
                return;
            }
        }
        const hostMessage = parseHostMessage(data);
        if (hostMessage && hostMessage.kind === 'bootstrap') {
            if (!addressesThisSurface(config, hostMessage)) return;
            if (hostMessage.origin !== config.frameOrigin) {
                fail('ui_host_bootstrap_invalid', 'The hosted plugin UI bootstrap origin did not match the frame origin.');
                return;
            }
            acceptBootstrap(hostMessage.payload);
            return;
        }
        if (state === 'readySent' && artifactResources && documentPort && hostMessage?.kind === 'hostApi'
            && hostMessage.payload.kind === 'disconnected' && addressesThisSurface(config, hostMessage)) {
            disconnectFromHost(hostMessage.payload.reason);
            return;
        }
        const response = parseHostResponse(data);
        if (response
            && addressesThisSurface(config, response)
            && readySequence !== null
            && response.requestSequence === readySequence) {
            readyAcknowledged = true;
            if (artifactResources && documentPort) {
                if (response.kind === 'ack') {
                    const port = documentPort;
                    artifactResources.connect(request => port.postMessage(request));
                } else {
                    artifactResources.disconnect();
                }
            }
            accountDataCapability = response.kind === 'ack'
                && readReadyCapability(response.payload, 'accountData');
            artifactBinaryCapability = response.kind === 'ack'
                && readReadyCapability(response.payload, 'artifactBinary');
            actionFileUploads = response.kind === 'ack' && documentPort !== null
                && readReadyCapability(response.payload, 'actionFileUploads');
            intrinsicHeightCapability = response.kind === 'ack'
                && readReadyCapability(response.payload, 'intrinsicHeight');
            installAccountDataTransport();
            installIntrinsicHeightReporting();
            return;
        }
        if (state !== 'bootstrapped') return;
        if (hostMessage && hostMessage.kind === 'hostApi') {
            if (!addressesThisSurface(config, hostMessage)) return;
            deliver(hostMessage.payload);
            if (hostMessage.payload.kind === 'disconnected') {
                disconnectFromHost(hostMessage.payload.reason);
            }
            return;
        }
        if (hostMessage && hostMessage.kind === PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1) {
            if (!addressesThisSurface(config, hostMessage)) return;
            for (const listener of accountDataListeners) listener(hostMessage.payload);
            return;
        }
        if (hostMessage && hostMessage.kind === PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1) {
            if (!addressesThisSurface(config, hostMessage)) return;
            for (const listener of mountedRenderListeners) listener(hostMessage.payload);
            return;
        }
        if (!response || !addressesThisSurface(config, response)) return;
        const collectionPending = accountDataPending.get(response.requestSequence);
        if (collectionPending) {
            if (response.kind !== 'result') {
                collectionPending.reject(new PluginUiHostApiClientError(
                    'ui_host_bridge_request_failed',
                    'The host rejected the Account Data request.',
                ));
                return;
            }
            if (!isPlainObject(response.payload) || typeof response.payload.kind !== 'string') {
                collectionPending.reject(new PluginUiHostApiClientError(
                    'ui_host_bridge_invalid_response',
                    'The host returned an invalid Account Data response.',
                ));
                return;
            }
            collectionPending.resolve(response.payload as unknown as PluginHostedWebAccountDataBridgeResponseV1);
            return;
        }
        if (response.kind !== 'result') {
            if (negotiations.isPending(response.requestSequence)) {
                fail('invalid_negotiation', 'The host rejected the plugin UI negotiation.');
            }
            return;
        }
        const wire = parseWireEnvelope(response.payload);
        if (wire) {
            if (!identity || !wireIdentitiesEqual(identity, wire.identity)) return;
            deliver(wire, response.requestSequence);
        } else if (negotiations.isPending(response.requestSequence)) {
            fail('invalid_negotiation', 'The host returned an invalid plugin UI negotiation.');
        }
    };
    const handleMessage = (rawEvent: unknown): void => {
        const event = rawEvent && typeof rawEvent === 'object' ? rawEvent as HostedWebMessageEvent : {};
        if (typeof nativePostMessage !== 'function'
            && (event.source !== parent || event.origin !== config.hostOrigin)) return;
        const data = readMessageData(event);
        handleHostData(data);
    };

    realm.addEventListener('message', handleMessage);
    if (Reflect.get(realm, '__HAPPIER_UI_FRAME_EXTERNAL_LINKS_V1__') === true
        && realm.document) {
        const web = typeof nativePostMessage !== 'function';
        const handleClick = (rawEvent: unknown, capture: boolean): void => {
            if (!rawEvent || typeof rawEvent !== 'object' || state === 'disconnected') return;
            if (Reflect.get(rawEvent, 'defaultPrevented') === true
                || Reflect.get(rawEvent, 'button') !== 0
                || Reflect.get(rawEvent, 'metaKey') === true
                || Reflect.get(rawEvent, 'ctrlKey') === true
                || Reflect.get(rawEvent, 'shiftKey') === true
                || Reflect.get(rawEvent, 'altKey') === true) return;
            const target = Reflect.get(rawEvent, 'target');
            const closest = target && typeof target === 'object' ? Reflect.get(target, 'closest') : null;
            const anchor = typeof closest === 'function' ? Reflect.apply(closest, target, ['a[href]']) : null;
            if (!anchor || typeof anchor !== 'object') return;
            const trusted = Reflect.get(rawEvent, 'isTrusted') === true;
            const location = realm.location;
            const documentUrl = trusted && web ? location?.href?.split('#', 1)[0] : undefined;
            const preventDefault = Reflect.get(rawEvent, 'preventDefault');
            if (documentUrl && typeof location?.assign === 'function') {
                const getAttribute = Reflect.get(anchor, 'getAttribute');
                const rawHref = typeof getAttribute === 'function' ? Reflect.apply(getAttribute, anchor, ['href']) : null;
                const fragment = typeof rawHref === 'string' ? rawHref.trim() : '';
                if (fragment.startsWith('#')) {
                    // A bare fragment in srcdoc resolves against the wrapper.
                    // Give guest handlers the original href before navigating.
                    if (!capture && typeof preventDefault === 'function') {
                        Reflect.apply(preventDefault, rawEvent, []);
                        location.assign(documentUrl + fragment);
                    }
                    return;
                }
            }
            if (!capture) return;
            const href = Reflect.get(anchor, 'href');
            let parsed: URL | null = null;
            if (typeof href === 'string') {
                try { parsed = new URL(href); } catch { /* Malformed anchors stay inside this document. */ }
            }
            const fragmentIndex = parsed?.href.indexOf('#') ?? -1;
            if (documentUrl && parsed && fragmentIndex >= 0 && parsed.href.slice(0, fragmentIndex) === documentUrl) return;
            const externalUrl = parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.href : null;
            // Native messages have no activation receipt. Preserve the existing
            // WebView gesture-validated navigation handoff instead of sending
            // a bridge request that the host must deny.
            if (trusted && externalUrl !== null && !web) return;
            if (typeof preventDefault === 'function') Reflect.apply(preventDefault, rawEvent, []);
            // Synthetic anchor activation must not replace the live document.
            // Only a genuine browser activation may request an external open.
            if (!trusted || externalUrl === null) return;
            sequence += 1;
            sendEnvelope({
                version: 1,
                identity: config.identity,
                sequence,
                kind: 'openExternal',
                payload: { url: externalUrl },
            });
        };
        const captureClick = (event: unknown) => handleClick(event, true);
        const bubbleClick = (event: unknown) => handleClick(event, false);
        realm.document.addEventListener('click', captureClick, true);
        if (web) realm.addEventListener('click', bubbleClick);
        removeExternalLinkCarrier = () => {
            realm.document?.removeEventListener('click', captureClick, true);
            if (web) realm.removeEventListener('click', bubbleClick);
        };
    }
    state = 'readySent';
    sequence += 1;
    readySequence = sequence;
    const readyEnvelope: PluginHostedWebBridgeEnvelopeV1 = {
        version: 1,
        identity: config.identity,
        sequence,
        kind: 'ready',
        payload: {
            ready: true,
            ...(options.callerPresentation ? { bootstrapContext: true } : {}),
            mountedRenderV1: true,
        },
    };
    if (typeof nativePostMessage !== 'function' && config.frameOrigin === 'null') {
        const MessageChannel = realm.MessageChannel;
        if (typeof MessageChannel !== 'function') {
            fail('ui_host_bootstrap_unavailable', 'This browser cannot bind hosted plugin UI traffic to its document.');
            return null;
        }
        const channel = new MessageChannel();
        documentPort = channel.port1;
        documentPort.onmessage = portEvent => {
            const data = readMessageData(portEvent);
            if (!artifactResources?.receive(data)) handleHostData(data);
        };
        documentPort.start();
        removeListener();
        // An opaque parent has no addressable targetOrigin. The fixed parent
        // WindowProxy receives the port; later traffic uses that port alone.
        parent?.postMessage(readyEnvelope, config.hostOrigin === 'null' ? '*' : config.hostOrigin, [channel.port2]);
    } else {
        sendEnvelope(readyEnvelope);
    }

    return Object.freeze({
        awaitReady(options = {}) {
            if (terminalError) return Promise.reject(terminalError);
            return awaitWithAbort(bootstrap ? Promise.resolve(bootstrap) : readiness, options.signal);
        },
    });
}

/**
 * Begins the strict guest lifecycle for one frame. The host-private client
 * bootstrap is deliberately absent until the verified post-ready envelope lands.
 */
export function installHostedWebPluginUiHostApiClientBootstrap(
    realm: HostedWebPluginUiClientRealm,
    options: InstallHostedWebPluginUiHostApiClientBootstrapOptions = {},
): boolean {
    if (readHostedWebBootstrapController(realm) || Reflect.has(realm, PLUGIN_UI_HOST_API_CLIENT_BOOTSTRAP_KEY)) return false;
    const config = readHostedWebBootstrapConfig(realm);
    if (!config) return false;
    const controller = createHostedWebBootstrapController(realm, config, options);
    if (!controller) return false;
    Object.defineProperty(realm, HOSTED_WEB_GUEST_CONTROLLER_KEY, { value: controller });
    return true;
}

export function awaitHostedWebPluginUiHostApiClientBootstrap(
    realm: HostedWebPluginUiClientRealm,
    options: AwaitHostedWebPluginUiHostApiClientBootstrapOptions = {},
): Promise<PluginUiHostApiClientBootstrap> {
    if (!readHostedWebBootstrapController(realm)) installHostedWebPluginUiHostApiClientBootstrap(realm);
    const controller = readHostedWebBootstrapController(realm);
    if (controller) return controller.awaitReady(options);
    return Promise.reject(new PluginUiHostApiClientError(
        'ui_host_bootstrap_missing',
        'The hosted plugin UI was loaded outside a Happier hosted-web surface.',
    ));
}

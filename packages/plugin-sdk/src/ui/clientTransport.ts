import { PluginUiDeviceStateRequestV1Schema, PluginUiDeviceStateResultV1Schema, PluginUiPresenceLocationV1Schema,
    PluginUiPresenceSnapshotV1Schema, type PluginUiHostSubscriptionMethodV1 } from '@happier-dev/protocol/plugins/ui/client';
import {
    PluginUiExpressionPickV1Schema,
    PluginUiQuickReactionsRequestV1Schema,
    PluginUiQuickReactionsResultV1Schema,
    PluginUiSuggestExpressionsRequestV1Schema,
    PluginUiSuggestExpressionsResultV1Schema,
    PluginUiResolveExpressionRequestV1Schema,
    PluginUiResolveExpressionResultV1Schema,
} from '@happier-dev/protocol/plugins/ui/client';
import { describePluginUiSelectActionInputRefusalV1 } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiCurrentUiActionResultV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { readPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { DiscussionReactionMutationResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { PluginUiPresentActionFailureRequestV1Schema, PluginUiActionFailurePresentationV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiWidgetAreaRequestV1Schema, PluginUiWidgetAreaResultV1Schema, PluginUiWatchEntityDragDropRequestV1Schema, PluginUiEntityDragDropStateV1Schema, PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1, PLUGIN_UI_HOST_API_WIRE_VERSION_V1, PLUGIN_UI_INSTALLED_HOST_METHODS_V1, PluginUiReadEntityDragItemRequestV1Schema, PluginUiReadEntityDragItemResultV1Schema, PluginUiUpdateEntityDragDropRequestV1Schema, PluginUiUpdateEntityDragDropResultV1Schema, PluginUiAcquireComposerInputLockRequestV1Schema, PluginUiActiveComposerResultV1Schema, PluginUiApplyComposerRequestV1Schema, PluginUiFocusComposerRequestV1Schema, PluginUiInspectComposerContentRequestV1Schema, PluginUiJsonObjectV1Schema, PluginUiOpenNewSessionRequestV1Schema, PluginUiOpenConnectedAccountsRequestV1Schema, PluginUiReadComposerRequestV1Schema, PluginUiPickComposerMediaRequestV1Schema, PluginUiPublishCurrentUiContextRequestV1Schema, PluginUiReleaseComposerContentRequestV1Schema, PluginUiReplacePageLocationRequestV1Schema, PluginUiReplacePageLocationResultV1Schema, PluginUiSetComposerDecorationsRequestV1Schema, PluginUiWatchComposerRequestV1Schema, PluginUiReadSessionRequestV1Schema, PluginUiReadStoredImageRequestV1Schema, PluginUiReadStoredImageResultV1Schema, PluginUiReadSessionResultV1Schema, PluginUiRespondToSessionPermissionRequestV1Schema, PluginUiRespondToSessionPermissionResultV1Schema, PluginUiWatchSessionRequestV1Schema, PluginLiveStreamReferenceV1Schema, PluginUiLiveStreamViewingV1Schema, PluginUiExecuteActionRequestV1Schema, PluginUiHostApiRenderContextSnapshotV1Schema, PluginUiSelectActionInputRequestV1Schema, PluginUiSelectActionInputResultV1Schema, PluginUiEphemeralInputSettlementV1Schema, PluginUiSelectedActionInputCarrierV1Schema, PluginUiHostApiWireEnvelopeV1Schema, pluginUiHostApiWireIdentitiesEqual, PluginUiResourceSubscriptionEventV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { ComposerDecorationResultV1Schema, ComposerFocusResultV1Schema, ComposerReadResultV1Schema, ComposerSnapshotV1Schema, ComposerTransactionResultV1Schema } from '@happier-dev/protocol/plugins/ui/composer';
import { ComposerContentHandleV1Schema, ComposerContentInspectWireResultV1Schema } from '@happier-dev/protocol/runtime/input/composerContentV1';
import { AttachOpenableContentToSessionResultV1Schema, OpenableContentReadResultV1Schema, OpenableContentSaveResultV1Schema, OpenableContentStatResultV1Schema } from '@happier-dev/protocol/plugins/openableContent';
import type { PluginUiHostApiWireEnvelopeV1, PluginUiHostApiWireIdentityV1, PluginUiHostMethodV1 as ProtocolPluginUiHostMethodV1, PluginUiSelectActionInputResultV1, PluginUiTargetedContributionOperationV1 } from '@happier-dev/protocol/plugins/ui/client';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginUiHostedFileHeadPressV1Schema, PluginUiSetHeadRequestV1Schema, PluginUiSetUnsavedChangesRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiSetPageNavigationRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiActionControlRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { createPluginUiActionControlBinding } from '@happier-dev/cli-common/plugins/ui';

import { PluginError } from '../errors.js';
import { PluginUiHostApiClientError } from './clientError.js';
export { PluginUiHostApiClientError };
import { projectNativeJsonValueForTransport } from '../protocol/strictJsonValue.js';
import { isPluginUiHostApiNegotiatedVersionV1, isPluginUiHostMethodSupportedInVersionV1, PluginUiHostApiWireIdentityV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PLUGIN_UI_BROWSE_MEDIA_RESULT_SCHEMAS_V1, PluginUiBrowseMediaRequestV1Schema, type PluginUiBrowseMediaRequestV1, type PluginUiBrowseMediaResultV1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import { PluginUiOpenSideChatRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenPageMachinePickerRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenAutomationEventRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenManagedMachineConfigurationRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenDeploymentRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiRevealSessionInputRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiReadMachineDisplayNameRequestV1Schema, PluginUiReadMachineDisplayNameResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiDownloadFileRequestV1Schema, FilesystemDownloadOutputSchema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiPickWorkspaceFileResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenConnectedAccountsResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import {
    decodePluginUiClipboardReadResult,
    decodePluginUiConfirmResult,
    decodePluginUiResourceContent,
    decodePluginUiResourceWatchAdmission,
    encodePluginUiDiagnostic,
} from '@happier-dev/cli-common/plugins/ui';
import type { PluginErrorData } from '../errors.js';
import type { JsonValue, PluginReference } from '../identity.js';
import { PluginUiResourceSubscriptionTargetV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiActionAdmissionResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import type { Disposable, PluginCancellationOptions } from '../lifecycle.js';
import type {
    PluginUiHostApi,
    PluginUiResourceReference,
    PluginUiActionExecutionOptions,
    PluginUiHostApiVersion,
    ComposerDecorationResultV1,
    ComposerContentHandleV1,
    ComposerContentInspectRequestV1,
    ComposerContentInspectResultV1,
    ComposerContentPickMediaRequestV1,
    ComposerFocusResultV1,
    ComposerReadResultV1,
    ComposerRefV1,
    ComposerSnapshotV1,
    ComposerTransactionResultV1,
    OpenableContentReadRequest,
    OpenableContentReadResult,
    OpenableContentRef,
    OpenableContentStatResult,
    ResourceContent,
    ResourceSubscriptionEvent,
    SessionPermissionResponseV1,
    SessionStateV1,
    SurfaceContext,
    SurfaceHostMethod,
} from './hostApi.js';

type MutuallyAssignable<TLeft, TRight> = [TLeft] extends [TRight] ? unknown : never;

/**
 * Internal closure primitive for the author-facing host API surface.
 *
 * The Protocol projection for installed surfaces and public SDK interface must
 * name exactly the same methods. Either side drifting collapses this type to `never`.
 */
export type PluginUiCanonicalHostMethodFor<
    TAuthorMethod extends PropertyKey,
    TProtocolMethod extends PropertyKey,
> =
    & TProtocolMethod
    & MutuallyAssignable<TAuthorMethod, TProtocolMethod>
    & MutuallyAssignable<TProtocolMethod, TAuthorMethod>;

/**
 * UI-D27 closure, type-only and consumed rather than declared.
 *
 * The public SDK interface is closed against the installed method projection. A method
 * added to either side without its counterpart collapses this alias to `never`
 * and stops every `request(...)`/`subscribe(...)` call below from compiling.
 */
type CanonicalHostMethod = PluginUiCanonicalHostMethodFor<
    Exclude<keyof PluginUiHostApi, 'version'>,
    (typeof PLUGIN_UI_INSTALLED_HOST_METHODS_V1)[number]
>;

export interface PluginUiHostApiClientTransport {
    readonly actionFileUploads?: true;
    send(message: PluginUiHostApiWireEnvelopeV1, file?: Blob): void | Promise<void>;
    subscribe(listener: (message: unknown) => void): Disposable;
}

export interface CreatePluginUiHostApiClientFromTransportOptions {
    readonly identity: PluginUiHostApiWireIdentityV1;
    /** Installed source metadata used only to qualify author-local references. */
    readonly authorPlugin?: Readonly<{ id: string; version: string }>;
    readonly transport: PluginUiHostApiClientTransport;
    readonly apiRange?: string;
    /**
     * Optional caller-owned opening-handshake budget. Without one, negotiation
     * remains pending until the host answers, the caller aborts, or the
     * transport disconnects.
     *
     * Ordinary operations are deliberately unbounded: `selectActionInput` is
     * held open by a person filling a form, and a wall-clock deadline on it
     * cancels valid work. Their lifetime is owned by the caller's
     * `AbortSignal`, the mount retirement that aborts it, and the terminal
     * disconnect that settles everything in flight.
     */
    readonly negotiationTimeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly createRequestId?: () => string;
    readonly createSubscriptionId?: () => string;
    /**
     * Fired once when the client goes terminally offline — a host
     * `disconnected`, an aborted signal, a failed negotiation or a dead
     * transport. Host-private: it is how `createPluginUiRenderContext` aborts
     * the author's `RenderContext.signal` when the surface is retired (§3.12),
     * and it is not part of the published author surface.
     */
    readonly onDisconnected?: (reason: string) => void;
    /** Host-private projection of the current retained-mount activity fact. */
    readonly onContextActivity?: (activity: Readonly<{ active: boolean }>) => void;
}

type PendingRequest = Readonly<{
    method: CanonicalHostMethod;
    resolve(value: JsonValue | undefined): void;
    reject(error: PluginUiHostApiClientError): void;
    abortCleanup?: () => void;
}>;

type SelectedActionInputCarrier = Readonly<{
    operation: PluginUiTargetedContributionOperationV1;
    result: Extract<PluginUiSelectActionInputResultV1, Readonly<{ kind: 'submitted' }>>;
}>;
/**
 * A subscription's local state (§3.6).
 *
 * `admitted` is flipped synchronously when the host's establishment result
 * settles, so an event the host sends in the same turn as its acknowledgement is
 * not dropped by a microtask boundary. Events that arrive before admission are
 * held in `buffered` and flushed in arrival order — a subscription never
 * silently loses an event, and delivery stays serialized per subscription.
 */
type SubscriptionRecord = {
    readonly method: SubscriptionHostMethod;
    readonly deliver: (value: JsonValue, subscriptionId: string) => void;
    admitted: boolean;
    retired: boolean;
    readonly buffered: JsonValue[];
    readonly onRetire?: () => void;
};
type EstablishedSubscription = Readonly<{
    subscriptionId: string;
    establishment: JsonValue | undefined;
    dispose: () => void;
}>;
type SubscriptionHostMethod = PluginUiHostSubscriptionMethodV1;

/**
 * Decode a resource subscription event through the canonical Protocol owner
 * rather than a hand-rolled shape check, and require the event to name the
 * subscription the envelope addressed.
 */
function readResourceSubscriptionEvent(value: JsonValue, subscriptionId: string): ResourceSubscriptionEvent {
    const parsed = PluginUiResourceSubscriptionEventV1Schema.safeParse(value);
    if (!parsed.success || parsed.data.subscriptionId !== subscriptionId) {
        throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid resource subscription event.');
    }
    if (parsed.data.kind === 'pages') {
        return { ...parsed.data, pages: parsed.data.pages.map(({ bytesBase64, ...page }) => ({
            ...page, bytes: decodeBase64(bytesBase64),
        })) };
    }
    return parsed.data;
}

const HOST_API_CORRELATION_SEQUENCE_KEY = Symbol.for('happier.pluginUi.hostApiCorrelationSequence.v1');
function defaultId(prefix: string): string {
    // These ids address one host transport, even when its local clients were
    // loaded from independent SDK bundles during the same clock tick.
    let sequence = Reflect.get(globalThis, HOST_API_CORRELATION_SEQUENCE_KEY) as { value: number } | undefined;
    if (sequence === undefined) {
        sequence = { value: 0 };
        Object.defineProperty(globalThis, HOST_API_CORRELATION_SEQUENCE_KEY, { value: sequence });
    }
    sequence.value += 1;
    return `${prefix}-${Date.now()}-${sequence.value}`;
}
const INSTALLED_HOST_METHODS: ReadonlySet<string> = new Set(PLUGIN_UI_INSTALLED_HOST_METHODS_V1);
function isAdvertisableHostMethod(
    method: ProtocolPluginUiHostMethodV1,
): method is SurfaceHostMethod {
    return INSTALLED_HOST_METHODS.has(method);
}
function asJsonReference(reference: PluginReference): JsonValue {
    return typeof reference === 'string' ? reference : { pluginId: reference.pluginId, localId: reference.localId };
}
function asJsonResourceReference(reference: Parameters<PluginUiHostApi['watchResource']>[0]): JsonValue {
    const parsed = PluginUiResourceSubscriptionTargetV1Schema.safeParse(reference);
    if (!parsed.success) throw new PluginUiHostApiClientError('invalid_payload', 'Resource reference is invalid.');
    return parsed.data;
}
function createExecuteActionRequest(action: PluginReference, input?: JsonValue, options?: PluginUiActionExecutionOptions) {
    const parsed = PluginUiExecuteActionRequestV1Schema.safeParse({
        // Preserve the author-provided runtime shape for the strict Protocol
        // owner. Projecting first would silently drop unknown object fields and
        // create a second, weaker Action grammar at this transport boundary.
        action,
        ...(input === undefined ? {} : { input }),
        ...(options?.sessionAddress === undefined ? {} : { sessionAddress: options.sessionAddress }),
        ...(options?.externalActionTarget === undefined ? {} : { externalActionTarget: options.externalActionTarget }),
    });
    if (!parsed.success) {
        throw new PluginUiHostApiClientError('invalid_payload', 'executeAction request is invalid.');
    }
    return parsed.data;
}
function isJsonRecord(value: JsonValue | undefined): value is Readonly<Record<string, JsonValue>> {
    return value !== undefined && value !== null && !Array.isArray(value) && typeof value === 'object';
}
function requireRecord(value: JsonValue | undefined, label: string): Readonly<Record<string, JsonValue>> {
    if (!isJsonRecord(value)) throw new PluginUiHostApiClientError('invalid_payload', `${label} must be an object.`);
    return value;
}
function requireTransportJsonObject(value: unknown, label: string): JsonValue {
    const parsed = PluginUiJsonObjectV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError('invalid_payload', `${label} must be transport-safe JSON.`);
    }
    return parsed.data;
}
function readRenderContextSnapshot(value: JsonValue): Readonly<{
    surface: SurfaceContext;
    activity: Readonly<{ active: boolean }>;
}> {
    const parsed = PluginUiHostApiRenderContextSnapshotV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid render context snapshot.');
    }
    return Object.freeze({
        surface: parsed.data.surface,
        activity: Object.freeze({ active: parsed.data.activity.active }),
    });
}
function cloneJsonValue<T>(value: T): T {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(cloneJsonValue) as T;
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (entry !== undefined) copy[key] = cloneJsonValue(entry);
    }
    return copy as T;
}

function decodeBase64(value: string): Uint8Array {
    if (readPaddedBase64DecodedLength(value) === null) {
        throw new PluginUiHostApiClientError('invalid_payload', 'Host returned malformed resource bytes.');
    }
    try {
        if (typeof Buffer !== 'undefined') {
            const decoded = Buffer.from(value, 'base64');
            const bytes = new Uint8Array(decoded.byteLength);
            bytes.set(decoded);
            return bytes;
        }
        const decoded = globalThis.atob(value);
        const bytes = new Uint8Array(decoded.length);
        for (let i = 0; i < decoded.length; i += 1) {
            bytes[i] = decoded.charCodeAt(i);
        }
        return bytes;
    } catch {
        throw new PluginUiHostApiClientError('invalid_payload', 'Host returned malformed resource bytes.');
    }
}

/**
 * The host owns ref admission and request normalization. The client merely
 * preserves the public opaque fields in a JSON-safe envelope; it never turns a
 * handle into a path or supplies an implicit read ceiling.
 */
function openableContentRefToJson(ref: OpenableContentRef): JsonValue {
    return { kind: ref.kind, handle: ref.handle };
}

function readOpenableContentStatResult(value: JsonValue | undefined): OpenableContentStatResult {
    const parsed = OpenableContentStatResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid openable-content stat result.',
        );
    }
    return parsed.data;
}

function readOpenableContentReadResult(value: JsonValue | undefined): OpenableContentReadResult {
    const parsed = OpenableContentReadResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid openable-content read result.',
        );
    }
    return parsed.data;
}

function readActiveComposerResult(value: JsonValue | undefined) {
    const parsed = PluginUiActiveComposerResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid active Composer result.',
        );
    }
    return parsed.data;
}

function readSessionReadResult(value: JsonValue | undefined): SessionStateV1 | null {
    const parsed = PluginUiReadSessionResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid Session state.');
    }
    return parsed.data;
}

function readSessionPermissionResponse(value: JsonValue | undefined): SessionPermissionResponseV1 {
    const parsed = PluginUiRespondToSessionPermissionResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Session permission response.',
        );
    }
    return parsed.data;
}

function readComposerReadResult(value: JsonValue | undefined): ComposerReadResultV1 {
    const parsed = ComposerReadResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer read result.',
        );
    }
    return parsed.data;
}

function readComposerSnapshot(value: JsonValue | undefined): ComposerSnapshotV1 {
    const parsed = ComposerSnapshotV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer observation.',
        );
    }
    return parsed.data;
}

function readComposerTransactionResult(value: JsonValue | undefined): ComposerTransactionResultV1 {
    const parsed = ComposerTransactionResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer transaction result.',
        );
    }
    return parsed.data;
}

function readComposerFocusResult(value: JsonValue | undefined): ComposerFocusResultV1 {
    const parsed = ComposerFocusResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer focus result.',
        );
    }
    return parsed.data;
}

function readComposerDecorationResult(value: JsonValue | undefined): ComposerDecorationResultV1 {
    const parsed = ComposerDecorationResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer decoration result.',
        );
    }
    return parsed.data;
}

function readComposerContentHandle(value: JsonValue | undefined): ComposerContentHandleV1 {
    const parsed = ComposerContentHandleV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer content handle.',
        );
    }
    return parsed.data;
}

function readComposerContentInspection(value: JsonValue | undefined): ComposerContentInspectResultV1 {
    const parsed = ComposerContentInspectWireResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer content inspection.',
        );
    }
    return Object.freeze({
        offset: parsed.data.offset,
        bytes: decodeBase64(parsed.data.bytesBase64),
        eof: parsed.data.eof,
    });
}

export async function createPluginUiHostApiClientFromTransport(
    options: CreatePluginUiHostApiClientFromTransportOptions,
): Promise<PluginUiHostApi> {
    const createRequestId = options.createRequestId ?? (() => defaultId('plugin-ui-request'));
    const createSubscriptionId = options.createSubscriptionId ?? (() => defaultId('plugin-ui-subscription'));
    const pending = new Map<string, PendingRequest>();
    const subscriptions = new Map<string, SubscriptionRecord>();
    const lifetime = new AbortController();
    const issuedInjectedRequestIds = options.createRequestId === undefined ? undefined : new Set<string>();
    const issuedInjectedSubscriptionIds = options.createSubscriptionId === undefined ? undefined : new Set<string>();
    let online = true;
    let terminalError: PluginUiHostApiClientError | undefined;
    let negotiated: { version: PluginUiHostApiVersion; methodSet: ReadonlySet<string> } | undefined;
    const requestedApiRange = options.apiRange ?? PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1;
    let negotiationTimeout: ReturnType<typeof setTimeout> | undefined;
    let resolveNegotiation!: () => void;
    let rejectNegotiation!: (error: PluginUiHostApiClientError) => void;
    const negotiation = new Promise<void>((resolve, reject) => { resolveNegotiation = resolve; rejectNegotiation = reject; });

    function unavailable(code = 'ui_host_unavailable', message = 'Plugin UI host API is unavailable.'): PluginUiHostApiClientError {
        return new PluginUiHostApiClientError(code, message, true);
    }
    function nextRequestId(requestedId?: string): string {
        const requestId = requestedId ?? createRequestId();
        if (requestId.trim() === '') throw new PluginUiHostApiClientError('invalid_request_id', 'The host API request id must not be empty.');
        if (pending.has(requestId) || issuedInjectedRequestIds?.has(requestId)) throw new PluginUiHostApiClientError('duplicate_request_id', 'The host API request id was already issued.');
        issuedInjectedRequestIds?.add(requestId);
        return requestId;
    }
    function nextSubscriptionId(): string {
        const subscriptionId = createSubscriptionId();
        if (subscriptionId.trim() === '') throw new PluginUiHostApiClientError('invalid_subscription_id', 'The host API subscription id must not be empty.');
        if (issuedInjectedSubscriptionIds?.has(subscriptionId)) throw new PluginUiHostApiClientError('duplicate_subscription_id', 'The host API subscription id was already issued.');
        issuedInjectedSubscriptionIds?.add(subscriptionId);
        return subscriptionId;
    }
    function settle(id: string, action: (request: PendingRequest) => void): void {
        const request = pending.get(id);
        if (!request) return;
        pending.delete(id);
        request.abortCleanup?.();
        action(request);
    }
    let transportSubscription: Disposable | undefined;
    let transportDisposed = false;
    function disposeTransport(): void {
        if (transportDisposed || transportSubscription === undefined) return;
        transportDisposed = true;
        void transportSubscription.dispose();
    }
    function terminate(error: PluginUiHostApiClientError): void {
        if (!online) return;
        online = false;
        lifetime.abort();
        terminalError = error;
        if (negotiationTimeout) clearTimeout(negotiationTimeout);
        rejectNegotiation(error);
        // Pending requests have already been issued. Losing their receipt does
        // not establish that an effect did not run, even if reconnecting is safe.
        const issuedError = new PluginUiHostApiClientError(error.code, error.message, false, {
            details: { layer: 'transport', phase: 'settlement' },
            ...(error.diagnostics === undefined ? {} : { diagnostics: error.diagnostics }),
            ...(error.remediation === undefined ? {} : { remediation: error.remediation }),
        });
        for (const id of [...pending.keys()]) settle(id, (request) => request.reject(issuedError));
        subscriptions.clear();
        disposeTransport();
        // Last, so an observer sees a fully settled client rather than one still
        // holding pending requests it is about to reject.
        try {
            options.onDisconnected?.(error.code);
        } catch {
            // An observer's failure cannot keep the client pretending to be online.
        }
    }
    function disconnect(reason: string): void {
        terminate(unavailable(reason));
    }
    transportSubscription = options.transport.subscribe((raw) => {
        const parsed = PluginUiHostApiWireEnvelopeV1Schema.safeParse(raw);
        if (!parsed.success) {
            if (raw && typeof raw === 'object' && Reflect.get(raw, 'kind') === 'negotiated') {
                const address = PluginUiHostApiWireIdentityV1Schema.safeParse(Reflect.get(raw, 'identity'));
                if (address.success && pluginUiHostApiWireIdentitiesEqual(options.identity, address.data)) {
                    disconnect('invalid_negotiation');
                }
            }
            return;
        }
        if (!pluginUiHostApiWireIdentitiesEqual(options.identity, parsed.data.identity)) return;
        const message = parsed.data;
        if (message.kind === 'negotiated') {
            if (negotiated) {
                disconnect('invalid_negotiation');
                return;
            }
            if (!isPluginUiHostApiNegotiatedVersionV1(message.apiVersion, requestedApiRange)) {
                disconnect('incompatible_api_version');
                return;
            }
            if (new Set(message.methods).size !== message.methods.length
                || message.methods.some(method => !isPluginUiHostMethodSupportedInVersionV1(method, message.apiVersion))) {
                disconnect('invalid_negotiation');
                return;
            }
            try {
                if (negotiationTimeout) clearTimeout(negotiationTimeout);
                const methods = message.methods.filter(isAdvertisableHostMethod);
                negotiated = {
                    version: {
                        apiVersion: message.apiVersion,
                        wireVersion: message.wireVersion,
                        // Negotiation reports installed handlers from the SDK's
                        // advertised subset of the Protocol method vocabulary.
                        methods,
                    },
                    methodSet: new Set<string>(methods),
                };
                resolveNegotiation();
            } catch (error) {
                terminate(error instanceof PluginUiHostApiClientError ? error : unavailable());
            }
            return;
        }
        if (message.kind === 'disconnected') { disconnect(message.reason); return; }
        if (message.kind === 'result') settle(message.requestId, (request) => {
            if (request.method === message.method) request.resolve(message.result);
            else request.reject(new PluginUiHostApiClientError('invalid_response_method'));
        });
        if (message.kind === 'error') settle(message.requestId, (request) => {
            if (request.method !== message.method) {
                request.reject(new PluginUiHostApiClientError('invalid_response_method'));
                return;
            }
            request.reject(new PluginUiHostApiClientError(
                message.error.code,
                message.error.message,
                message.error.retryable,
                {
                    ...(message.error.details === undefined ? {} : { details: message.error.details }),
                    ...(message.error.effectAttempted === undefined ? {} : { effectAttempted: message.error.effectAttempted }),
                    ...(message.error.actionHandlerInvocation === undefined ? {} : { actionHandlerInvocation: message.error.actionHandlerInvocation }),
                    ...(message.error.remediation === undefined ? {} : { remediation: message.error.remediation }),
                    ...(message.error.failureCause === undefined ? {} : { failureCause: message.error.failureCause }),
                    ...(message.error.diagnostics === undefined ? {} : { diagnostics: message.error.diagnostics }),
                },
            ));
        });
        if (message.kind === 'subscription') {
            const record = subscriptions.get(message.subscriptionId);
            if (!record || record.retired) return;
            // Held until admission so an event racing the acknowledgement is
            // neither lost nor delivered out of order.
            if (!record.admitted) record.buffered.push(message.event);
            else deliverSubscriptionEvent(message.subscriptionId, record, message.event);
        }
    });
    if (!online) disposeTransport();

    if (options.negotiationTimeoutMs !== undefined) {
        negotiationTimeout = setTimeout(() => disconnect('negotiation_timeout'), options.negotiationTimeoutMs);
    }
    if (options.signal?.aborted) disconnect('aborted');
    else options.signal?.addEventListener('abort', () => disconnect('aborted'), { once: true });
    await Promise.resolve(options.transport.send({ wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1, kind: 'negotiate', identity: options.identity, apiRange: requestedApiRange })).catch(() => disconnect('transport_unavailable'));
    await negotiation;
    if (terminalError) throw terminalError;
    if (!negotiated) throw unavailable('negotiation_failed');

    function send(envelope: PluginUiHostApiWireEnvelopeV1, file?: Blob): void {
        void Promise.resolve(file ? options.transport.send(envelope, file) : options.transport.send(envelope))
            .catch(() => disconnect('transport_unavailable'));
    }
    /**
     * The single settlement owner for anything the host answers by `requestId`:
     * ordinary operations AND subscription establishment. Cancel, abort and
     * duplicate-id behavior therefore cannot drift between the two.
     *
     * There is no wall-clock deadline here. The host answers every request it
     * admits, and the operations behind them are open-ended by design — a
     * `selectActionInput` form is held by a person. Abandonment is therefore
     * caller-driven (`signal`) or terminal (`terminate` settles every pending
     * request when the client goes offline), never a timer that guesses how
     * long a human may take.
     */
    function settleWithHost(input: Readonly<{
        method: CanonicalHostMethod;
        requestId: string;
        signal?: AbortSignal;
        envelope: PluginUiHostApiWireEnvelopeV1;
        file?: Blob;
        /**
         * Fired when the CALLER abandons the operation (an abort) rather than
         * the host answering it. Establishment uses it to decide whether the
         * host may still admit — and therefore still owes a retirement.
         */
        onAbandon?: () => void;
    }>): Promise<JsonValue | undefined> {
        return new Promise((resolve, reject) => {
            const cancel = () => send({ wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1, kind: 'cancel', identity: options.identity, requestId: input.requestId });
            const abort = () => {
                input.onAbandon?.();
                cancel();
                settle(input.requestId, (entry) => entry.reject(new PluginUiHostApiClientError('aborted')));
            };
            input.signal?.addEventListener('abort', abort, { once: true });
            pending.set(input.requestId, {
                method: input.method,
                resolve,
                reject,
                ...(input.signal ? { abortCleanup: () => input.signal?.removeEventListener('abort', abort) } : {}),
            });
            send(input.envelope, input.file);
        });
    }
    /**
     * Is `method` in the host's factual advertised set? Widened to the canonical
     * vocabulary so a staged method is answered `false` here — never advertised,
     * therefore never requested — instead of failing to typecheck.
     */
    function advertises(method: CanonicalHostMethod): boolean {
        return negotiated?.methodSet.has(method) === true;
    }

    function assertComposerScopeSupported(ref: ComposerRefV1): void {
        if (ref.kind === 'discussion' && !advertises('readDiscussionComposer')) {
            throw new PluginUiHostApiClientError('unsupported_method', 'Discussion Composer operations are unavailable.');
        }
    }

    async function readComposerScope(
        ref: ComposerRefV1,
        signal?: AbortSignal,
    ): Promise<ComposerReadResultV1> {
        const payload = PluginUiReadComposerRequestV1Schema.safeParse({ ref });
        if (!payload.success) {
            throw new PluginUiHostApiClientError('invalid_payload', 'readComposer request is invalid.');
        }
        assertComposerScopeSupported(payload.data.ref);
        return readComposerReadResult(await request(
            payload.data.ref.kind === 'discussion' ? 'readDiscussionComposer' : 'readComposer',
            payload.data,
            signal,
        ));
    }
    /**
     * A returned structured Action object is the sole author-visible value that
     * can retain a selected-operation currentness expectation. The association
     * is private to this client and never becomes Action input, a result field,
     * caller provenance, or a replayable token.
     */
    const selectedOperationByAction = new WeakMap<object, SelectedActionInputCarrier>();

    function request(
        method: CanonicalHostMethod,
        payload?: JsonValue,
        signal?: AbortSignal,
        selectedActionInput?: SelectedActionInputCarrier,
        consumeSelectedActionInput?: true,
        onIssued?: (requestId: string) => void,
        requestedId?: string,
        file?: Blob,
    ): Promise<JsonValue | undefined> {
        if (!online) return Promise.reject(unavailable());
        if (file && !options.transport.actionFileUploads) return Promise.reject(new PluginUiHostApiClientError('unsupported_method'));
        if (!advertises(method)) return Promise.reject(new PluginUiHostApiClientError('unsupported_method', `Host method ${method} is unavailable.`));
        if (signal?.aborted) return Promise.reject(new PluginUiHostApiClientError('aborted'));
        let requestId: string;
        try { requestId = nextRequestId(requestedId); } catch (error) { return Promise.reject(error); }
        onIssued?.(requestId);
        return settleWithHost({
            method,
            requestId,
            ...(signal ? { signal } : {}),
            ...(file ? { file } : {}),
            envelope: {
                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                kind: 'request',
                identity: options.identity,
                requestId,
                method,
                ...(payload === undefined ? {} : { payload }),
                ...(selectedActionInput === undefined
                    ? {}
                    : {
                        targetedOperation: selectedActionInput.operation,
                        selectedActionInput: selectedActionInput.result,
                    }),
                ...(consumeSelectedActionInput === undefined ? {} : { consumeSelectedActionInput }),
            },
        });
    }
    /**
     * Retire a subscription locally and, exactly once, at the host.
     *
     * `atHost` is false only when the host itself rejected establishment: it
     * never admitted the subscription, so telling it to dispose the resource would be
     * noise for a subscription that does not exist.
     */
    function retireSubscription(
        subscriptionId: string,
        record: SubscriptionRecord | undefined,
        atHost = true,
    ): void {
        if (!record || record.retired) return;
        record.retired = true;
        record.onRetire?.();
        record.buffered.length = 0;
        subscriptions.delete(subscriptionId);
        if (!online || !atHost) return;
        let requestId: string;
        try { requestId = nextRequestId(); } catch { return; }
        send({ wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1, kind: 'disposeHostResource', identity: options.identity, requestId, subscriptionId });
    }
    /**
     * Acknowledged-async establishment (§3.6): the promise resolves only after
     * the host admits the subscription, and a rejected establishment never
     * yields a disposable. Abandoning establishment retires a late admission
     * instead of leaving an orphan subscription at the host.
     */
    async function subscribe(
        method: SubscriptionHostMethod,
        payload: JsonValue | ((subscriptionId: string) => JsonValue) | undefined,
        deliver: (value: JsonValue, subscriptionId: string) => void,
        signal?: AbortSignal,
        onRetire?: () => void,
        selectedActionInput?: SelectedActionInputCarrier,
    ): Promise<EstablishedSubscription> {
        if (!online) throw unavailable();
        if (!advertises(method)) throw new PluginUiHostApiClientError('unsupported_method', `Host method ${method} is unavailable.`);
        if (signal?.aborted) throw new PluginUiHostApiClientError('aborted');
        const subscriptionId = nextSubscriptionId();
        const subscriptionPayload = typeof payload === 'function' ? payload(subscriptionId) : payload;
        const requestId = nextRequestId();
        const record: SubscriptionRecord = { method, deliver, admitted: false, retired: false, buffered: [], onRetire };
        subscriptions.set(subscriptionId, record);
        let abandoned = false;
        let establishment: JsonValue | undefined;
        try {
            establishment = await settleWithHost({
                method,
                requestId,
                ...(signal ? { signal } : {}),
                envelope: { wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1, kind: 'subscribe', identity: options.identity, requestId, subscriptionId, method,
                    ...(subscriptionPayload === undefined ? {} : { payload: subscriptionPayload }),
                    ...(selectedActionInput === undefined ? {} : {
                        targetedOperation: selectedActionInput.operation,
                        selectedActionInput: selectedActionInput.result,
                    }),
                },
                onAbandon: () => { abandoned = true; },
            });
        } catch (error) {
            // A host rejection means nothing was admitted; an abandoned
            // establishment may still be admitted late, so it is retired at the
            // host as well. Either way no disposable is produced.
            retireSubscription(subscriptionId, record, abandoned);
            throw error;
        }
        record.admitted = true;
        const buffered = record.buffered.splice(0, record.buffered.length);
        for (const event of buffered) {
            if (record.retired) break;
            deliverSubscriptionEvent(subscriptionId, record, event);
        }
        let disposed = false;
        return Object.freeze({ subscriptionId, establishment, dispose: () => {
            if (disposed) return;
            disposed = true;
            retireSubscription(subscriptionId, record);
        } });
    }
    /**
     * A malformed event terminates THAT subscription with one diagnostic; an
     * author listener exception is isolated and diagnosed, and never corrupts
     * the registry or terminates delivery.
     */
    function deliverSubscriptionEvent(subscriptionId: string, record: SubscriptionRecord, event: JsonValue): void {
        try {
            record.deliver(event, subscriptionId);
        } catch (error) {
            const code = error instanceof PluginUiHostApiClientError ? error.code : 'listener_failed';
            if (error instanceof PluginUiHostApiClientError) retireSubscription(subscriptionId, record);
            void request('diagnostic', encodePluginUiDiagnostic({
                code: `plugin_ui_subscription_${code}`,
                severity: 'error',
                message: `Plugin UI ${record.method} subscription event was not delivered.`,
            })).catch(() => undefined);
        }
    }

    const initial = negotiated;
    const saveOpenableContent: NonNullable<PluginUiHostApi['saveOpenableContent']> = async (openableRequest, requestOptions) => {
        const result = await request('saveOpenableContent', {
            ref: openableContentRefToJson(openableRequest.ref),
            expectedRevision: openableRequest.expectedRevision,
            base64: openableRequest.base64,
            as: openableRequest.as,
            ...(openableRequest.as === 'copy' && openableRequest.copyNameSuffix !== undefined
                ? { copyNameSuffix: openableRequest.copyNameSuffix } : {}),
        }, requestOptions?.signal);
        const parsed = OpenableContentSaveResultV1Schema.safeParse(result);
        if (!parsed.success) {
            throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid openable-content save result.');
        }
        return parsed.data;
    };

    const attachOpenableContentToSession: NonNullable<PluginUiHostApi['attachOpenableContentToSession']> =
        async (attachmentRequest, options) => {
            const result = await request('attachOpenableContentToSession', {
                ...attachmentRequest,
                ref: openableContentRefToJson(attachmentRequest.ref),
            }, options?.signal);
            const parsed = AttachOpenableContentToSessionResultV1Schema.safeParse(result);
            if (!parsed.success) {
                throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid Session attachment result.');
            }
            return parsed.data;
        };

    const api = {
        actionControl: async (control, controller, requestOptions) => {
            const parsed = PluginUiActionControlRequestV1Schema.safeParse({ kind: 'bind', subscriptionId: 'binding', ...control });
            if (!parsed.success || parsed.data.kind !== 'bind') throw new PluginUiHostApiClientError('invalid_payload');
            const payload = parsed.data;
            return await createPluginUiActionControlBinding({ controller, signal: requestOptions?.signal,
                withdrawalSignal: requestOptions?.withdrawalSignal, lifetimeSignal: lifetime.signal,
                subscribe: (listener, onRetire, signal) => subscribe('actionControl', subscriptionId => ({ ...payload, subscriptionId }), listener, signal, onRetire),
                request: (requestPayload, signal) => request('actionControl', requestPayload, signal),
            });
        },
        presentActionFailure: async (failure, options) => {
            const payload = PluginUiPresentActionFailureRequestV1Schema.parse(failure);
            return PluginUiActionFailurePresentationV1Schema.parse(await request('presentActionFailure', requireTransportJsonObject(payload, 'Action failure'), options?.signal));
        },
        version: () => options.transport.actionFileUploads ? { ...initial.version, actionFileUploads: true } : initial.version,
        watchCurrentUiAction: async (listener, requestOptions) => {
            const subscription = await subscribe('watchCurrentUiAction', undefined, value =>
                listener(PluginUiCurrentUiActionResultV1Schema.parse(value)), requestOptions?.signal);
            return Object.freeze({ dispose: subscription.dispose });
        },
        publishCurrentUiContext: (enrichment) => {
            const payload = PluginUiPublishCurrentUiContextRequestV1Schema.safeParse({ enrichment });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'Current UI context enrichment is invalid.',
                );
            }
            void request('publishCurrentUiContext', payload.data).catch(() => undefined);
        },
        context: async (requestOptions) => {
            const result = await request('context', undefined, requestOptions?.signal);
            if (result === undefined) {
                throw new PluginUiHostApiClientError('invalid_payload', 'Host context response is missing.');
            }
            const next = readRenderContextSnapshot(result);
            options.onContextActivity?.(next.activity);
            return next.surface;
        },
        watchContext: async (listener, requestOptions) => {
            const subscription = await subscribe(
                'watchContext',
                undefined,
                (value) => {
                    const next = readRenderContextSnapshot(value);
                    options.onContextActivity?.(next.activity);
                    listener(next.surface);
                },
                requestOptions?.signal,
            );
            return Object.freeze({ dispose: subscription.dispose });
        },
        // The public interface carries typed overloads for host ActionSpecs; the
        // transport is uniform, so it implements the general JSON signature once.
        executeAction: (async (
            action: PluginReference,
            input?: JsonValue,
            requestOptions?: PluginUiActionExecutionOptions,
        ) => {
            const explicitSelectedActionInput = requestOptions?.selectedActionInput;
            const selectedActionInput = explicitSelectedActionInput === undefined
                ? (typeof action === 'object' && action !== null
                    ? selectedOperationByAction.get(action)
                    : undefined)
                : (() => {
                    const parsed = PluginUiSelectedActionInputCarrierV1Schema.safeParse(
                        explicitSelectedActionInput,
                    );
                    return parsed.success ? parsed.data : undefined;
                })();
            if (explicitSelectedActionInput !== undefined && !selectedActionInput) {
                return Promise.reject(new PluginUiHostApiClientError(
                    'invalid_payload',
                    'Selected Action input is invalid.',
                ));
            }
            // This is a closed mounted-host request fact, not an author API
            // option. A plugin cannot gain authority by asserting it: only an
            // exact host-selected carrier can make it onto the strict wire arm.
            const consumeSelectedActionInput = (
                requestOptions as (PluginUiActionExecutionOptions & Readonly<{
                    consumeSelectedActionInput?: unknown;
                }>) | undefined
            )?.consumeSelectedActionInput === true;
            if (consumeSelectedActionInput && !selectedActionInput) {
                return Promise.reject(new PluginUiHostApiClientError(
                    'invalid_payload',
                    'Selected Action input is required for terminal consumption.',
                ));
            }
            return (await request(
                'executeAction',
                createExecuteActionRequest(action, input, requestOptions),
                requestOptions?.signal,
                selectedActionInput,
                consumeSelectedActionInput ? true : undefined,
                requestOptions?.onIssued,
                requestOptions?.requestId,
                requestOptions?.file,
            )) ?? null;
        }
        ) as PluginUiHostApi['executeAction'],
        downloadFile: async (download, requestOptions) => {
            const payload = PluginUiDownloadFileRequestV1Schema.safeParse(download);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Download request is invalid.');
            const result = FilesystemDownloadOutputSchema.safeParse(await request('downloadFile', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Download result is invalid.');
            return result.data;
        },
        selectActionInput: async (selectionRequest, requestOptions) => {
            const payload = PluginUiSelectActionInputRequestV1Schema.safeParse(selectionRequest);
            if (!payload.success) {
                const refusal = describePluginUiSelectActionInputRefusalV1(payload.error.issues, createRequestId());
                throw new PluginUiHostApiClientError(
                    refusal.code,
                    'selectActionInput request is invalid.',
                    refusal.retryable,
                    refusal,
                );
            }
            let selectionRequestId: string | undefined;
            const result = PluginUiSelectActionInputResultV1Schema.safeParse(await request(
                'selectActionInput',
                payload.data,
                requestOptions?.signal,
                undefined,
                undefined,
                (requestId) => { selectionRequestId = requestId; },
            ));
            if (!result.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'Host returned an invalid selectActionInput result.',
                );
            }
            if (result.data.kind === 'submitted' && 'operation' in payload.data) {
                // Strict admission above establishes this JSON-only shape; detach the private settlement without admitting it again.
                const retainedResult = cloneJsonValue(result.data);
                const selectedActionInput = Object.freeze({
                    operation: payload.data.operation,
                    result: retainedResult,
                });
                selectedOperationByAction.set(result.data.action, selectedActionInput);
                // `settleWithHost` correctly removes its in-flight abort
                // listener when the select request answers. The selected
                // settlement remains active after that answer, though, so its
                // original mount/account lifetime must still retire the exact
                // host entry. The request id is already the host's one
                // correlation key; no second selection registry is created.
                if (requestOptions?.signal && selectionRequestId !== undefined) {
                    const admittedSelectionRequestId = selectionRequestId;
                    const cancelSelection = () => send({
                        wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                        kind: 'cancel',
                        identity: options.identity,
                        requestId: admittedSelectionRequestId,
                    });
                    if (requestOptions.signal.aborted) cancelSelection();
                    else requestOptions.signal.addEventListener('abort', cancelSelection, { once: true });
                }
            }
            return result.data;
        },
        openNewSession: async (openRequest, requestOptions) => {
            const payload = PluginUiOpenNewSessionRequestV1Schema.safeParse(openRequest);
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'openNewSession request is invalid.',
                );
            }
            const selected = requestOptions?.preparedReviewWorkspace === undefined
                ? undefined
                : PluginUiSelectedActionInputCarrierV1Schema.safeParse(
                    requestOptions.preparedReviewWorkspace,
                );
            if (
                (selected !== undefined && !selected.success)
                || (payload.data.checkoutIntent === 'preparedReviewWorkspace')
                    !== (selected !== undefined && selected.success)
            ) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'A prepared review-workspace request requires its exact selected operation.',
                );
            }
            await request(
                'openNewSession',
                projectNativeJsonValueForTransport(payload.data),
                requestOptions?.signal,
                selected?.success ? selected.data : undefined,
                selected?.success ? true : undefined,
                undefined,
                requestOptions?.requestId,
            );
        },
        browseMedia: async <TRequest extends PluginUiBrowseMediaRequestV1>(input: TRequest, options?: PluginCancellationOptions) => {
            const payload = PluginUiBrowseMediaRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Media request is invalid.');
            const result = await request('browseMedia', payload.data, options?.signal);
            const parsed = PLUGIN_UI_BROWSE_MEDIA_RESULT_SCHEMAS_V1[input.op].safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Media result is invalid.');
            // The result schema is selected by the request's own operation.
            return parsed.data as PluginUiBrowseMediaResultV1<TRequest['op']>;
        },
        openPageMachinePicker: async (input, options) => {
            const payload = PluginUiOpenPageMachinePickerRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Machine picker request is invalid.');
            await request('openPageMachinePicker', payload.data, options?.signal);
        },
        pageBack: async options => {
            await request('pageBack', {}, options?.signal);
        },
        openExpressionPicker: async options => {
            const result = await request('openExpressionPicker', options?.mode ? { mode: options.mode } : null, options?.signal);
            const parsed = PluginUiExpressionPickV1Schema.safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Expression choice is invalid.');
            return parsed.data;
        },
        mutateDiscussionReaction: async (input, options) => {
            const result = await request('mutateDiscussionReaction', input, options?.signal);
            const parsed = DiscussionReactionMutationResultV1Schema.safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Discussion reaction result is invalid.');
            return parsed.data;
        },
        quickReactions: async (input, options) => {
            const payload = PluginUiQuickReactionsRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Quick reaction request is invalid.');
            const result = await request('quickReactions', payload.data, options?.signal);
            const parsed = PluginUiQuickReactionsResultV1Schema.safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Quick reaction choices are invalid.');
            return parsed.data;
        },
        suggestExpressions: async (input, options) => {
            const payload = PluginUiSuggestExpressionsRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Expression suggestion input is invalid.');
            const result = await request('suggestExpressions', payload.data, options?.signal);
            const parsed = PluginUiSuggestExpressionsResultV1Schema.safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Expression suggestions are invalid.');
            return parsed.data;
        },
        resolveExpression: async (input, options) => {
            const payload = PluginUiResolveExpressionRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Expression reference is invalid.');
            const result = await request('resolveExpression', payload.data, options?.signal);
            const parsed = PluginUiResolveExpressionResultV1Schema.safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Resolved expression is invalid.');
            return parsed.data;
        },
        openSideChat: async (openRequest, requestOptions) => {
            const payload = PluginUiOpenSideChatRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Side Chat request is invalid.');
            await request('openSideChat', projectNativeJsonValueForTransport(payload.data), requestOptions?.signal);
        },
        openAutomationEvent: async (openRequest, requestOptions) => {
            const payload = PluginUiOpenAutomationEventRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Automation Event seed is invalid.');
            await request('openAutomationEvent', payload.data, requestOptions?.signal);
        },
        revealSessionInput: async (input, requestOptions) => {
            const payload = PluginUiRevealSessionInputRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Session input reveal is invalid.');
            await request('revealSessionInput', payload.data, requestOptions?.signal);
        },
        settleEphemeralInput: async (settlement, requestOptions) => {
            const payload = PluginUiEphemeralInputSettlementV1Schema.safeParse(settlement);
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'Ephemeral input settlement is invalid.',
                );
            }
            await request('settleEphemeralInput', payload.data, requestOptions?.signal);
        },
        readResource: async (resource, requestOptions): Promise<ResourceContent> => {
            const decoded = decodePluginUiResourceContent(
                await request('readResource', { resource: asJsonResourceReference(resource),
                    ...(requestOptions?.input === undefined ? {} : { input: requestOptions.input }),
                    ...(requestOptions?.fresh ? { fresh: requestOptions.fresh } : {}) }, requestOptions?.signal),
                decodeBase64,
            );
            if (!decoded.ok) throw new PluginUiHostApiClientError('invalid_payload', decoded.diagnostic);
            return decoded.value;
        },
        statOpenableContent: async (ref, requestOptions): Promise<OpenableContentStatResult> => (
            readOpenableContentStatResult(await request(
                'statOpenableContent',
                { ref: openableContentRefToJson(ref) },
                requestOptions?.signal,
            ))
        ),
        readOpenableContent: async (
            openableRequest: OpenableContentReadRequest,
            requestOptions,
        ): Promise<OpenableContentReadResult> => (
            readOpenableContentReadResult(await request(
                'readOpenableContent',
                {
                    ref: openableContentRefToJson(openableRequest.ref),
                    expectedRevision: openableRequest.expectedRevision,
                    ...(openableRequest.maxBytes === undefined ? {} : { maxBytes: openableRequest.maxBytes }),
                },
                requestOptions?.signal,
            ))
        ),
        ...(advertises('saveOpenableContent') ? { saveOpenableContent } : {}),
        ...(advertises('attachOpenableContentToSession') ? { attachOpenableContentToSession } : {}),
        watchOpenableContent: async (ref, listener, options) => {
            const subscription = await subscribe('watchOpenableContent', { ref: openableContentRefToJson(ref) }, event => {
                if (event === 'invalidated') listener();
            }, options?.signal);
            return { dispose: subscription.dispose };
        },
        watchResource: async (resource, listener, requestOptions) => {
            const selected = requestOptions?.selectedActionInput === undefined ? undefined
                : PluginUiSelectedActionInputCarrierV1Schema.safeParse(requestOptions.selectedActionInput);
            if (selected && !selected.success) {
                throw new PluginUiHostApiClientError('invalid_payload', 'Selected Action input is invalid.');
            }
            const subscription = await subscribe(
                'watchResource',
                { resource: asJsonResourceReference(resource),
                    ...(requestOptions?.input === undefined ? {} : { input: requestOptions.input }) },
                (value, subscriptionId) => listener(readResourceSubscriptionEvent(value, subscriptionId)),
                requestOptions?.signal,
                undefined,
                selected?.data,
            );
            const admission = decodePluginUiResourceWatchAdmission(
                subscription.establishment,
                subscription.subscriptionId,
                decodeBase64,
                selected?.success === true,
            );
            return Object.freeze({
                dispose: subscription.dispose,
                subscriptionId: subscription.subscriptionId,
                ...admission,
            });
        },
        readSession: async (sessionId, requestOptions) => {
            const payload = PluginUiReadSessionRequestV1Schema.safeParse({ sessionId,
                ...(requestOptions?.includeActivity !== undefined ? { includeActivity: requestOptions.includeActivity } : {}),
                ...(requestOptions?.includeModelSelection !== undefined ? { includeModelSelection: requestOptions.includeModelSelection } : {}),
                ...(requestOptions?.includeWaitingAnswer ? { includeWaitingAnswer: requestOptions.includeWaitingAnswer } : {}),
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError('invalid_payload', 'readSession request is invalid.');
            }
            return readSessionReadResult(await request('readSession', payload.data, requestOptions?.signal));
        },
        readMachineDisplayName: async (readRequest, requestOptions) => {
            const payload = PluginUiReadMachineDisplayNameRequestV1Schema.safeParse(readRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Machine display request is invalid.');
            const result = PluginUiReadMachineDisplayNameResultV1Schema.safeParse(await request('readMachineDisplayName', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Machine display response is invalid.');
            return result.data;
        },
        readStoredImage: async (image, requestOptions) => {
            const payload = PluginUiReadStoredImageRequestV1Schema.safeParse({ image });
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Stored image reference is invalid.');
            const result = PluginUiReadStoredImageResultV1Schema.safeParse(await request('readStoredImage', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Stored image response is invalid.');
            return result.data;
        },
        readEntityDragItem: async (readRequest, requestOptions) => {
            const payload = PluginUiReadEntityDragItemRequestV1Schema.safeParse(readRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Entity identity request is invalid.');
            const result = PluginUiReadEntityDragItemResultV1Schema.safeParse(await request('readEntityDragItem', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Entity identity response is invalid.');
            return result.data;
        },
        widgetArea: async (input, requestOptions) => {
            const payload = PluginUiWidgetAreaRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Widget area request is invalid.');
            const result = PluginUiWidgetAreaResultV1Schema.safeParse(await request('widgetArea', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Widget area response is invalid.');
            return result.data;
        },
        updateEntityDragDrop: async (update, requestOptions) => {
            const payload = PluginUiUpdateEntityDragDropRequestV1Schema.safeParse(update);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Hosted drag event is invalid.');
            const result = PluginUiUpdateEntityDragDropResultV1Schema.safeParse(await request('updateEntityDragDrop', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Hosted drag response is invalid.');
            return result.data;
        },
        watchEntityDragDrop: async (input, listener, requestOptions) => {
            const payload = PluginUiWatchEntityDragDropRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload');
            const subscription = await subscribe('watchEntityDragDrop', payload.data, value => listener(PluginUiEntityDragDropStateV1Schema.parse(value)), requestOptions?.signal);
            return Object.freeze({ dispose: subscription.dispose });
        },
        watchSession: async (sessionId, listener, requestOptions) => {
            const payload = PluginUiWatchSessionRequestV1Schema.safeParse({ sessionId,
                ...(requestOptions?.includeActivity !== undefined ? { includeActivity: requestOptions.includeActivity } : {}),
                ...(requestOptions?.includeWaitingAnswer ? { includeWaitingAnswer: requestOptions.includeWaitingAnswer } : {}),
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError('invalid_payload', 'watchSession request is invalid.');
            }
            const subscription = await subscribe(
                'watchSession',
                payload.data,
                (value, subscriptionId) => listener(readResourceSubscriptionEvent(value, subscriptionId)),
                requestOptions?.signal,
            );
            return Object.freeze({ dispose: subscription.dispose });
        },
        watchLiveStream: async (reference, listener, requestOptions) => {
            const parsed = PluginLiveStreamReferenceV1Schema.safeParse(reference);
            if (!parsed.success) throw new PluginUiHostApiClientError('invalid_payload', 'Live stream reference is invalid.');
            const subscription = await subscribe('watchLiveStream', { reference: parsed.data },
                (value, subscriptionId) => listener(readResourceSubscriptionEvent(value, subscriptionId)), requestOptions?.signal);
            const admitted = PluginUiLiveStreamViewingV1Schema.safeParse(subscription.establishment);
            if (!admitted.success || admitted.data.subscriptionId !== subscription.subscriptionId) {
                subscription.dispose();
                throw new PluginUiHostApiClientError('invalid_payload', 'Live stream admission is invalid.');
            }
            return Object.freeze({ dispose: subscription.dispose });
        },
        watchPresence: async (location, listener, requestOptions) => {
            const parsed = PluginUiPresenceLocationV1Schema.safeParse(location);
            if (!parsed.success) throw new PluginUiHostApiClientError('invalid_payload');
            const subscription = await subscribe('watchPresence', { location: parsed.data },
                value => listener(PluginUiPresenceSnapshotV1Schema.parse(value)), requestOptions?.signal);
            return Object.freeze({ dispose: subscription.dispose });
        },
        respondToSessionPermission: async (responseRequest, requestOptions) => {
            const payload = PluginUiRespondToSessionPermissionRequestV1Schema.safeParse(responseRequest);
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'respondToSessionPermission request is invalid.',
                );
            }
            return readSessionPermissionResponse(await request(
                'respondToSessionPermission',
                payload.data,
                requestOptions?.signal,
            ));
        },
        activeComposer: async (requestOptions) => {
            const ref = readActiveComposerResult(await request(
                'activeComposer',
                undefined,
                requestOptions?.signal,
            ));
            if (ref !== null) assertComposerScopeSupported(ref);
            return ref;
        },
        readComposer: (ref, requestOptions) => readComposerScope(ref, requestOptions?.signal),
        readDiscussionComposer: (ref, requestOptions) => {
            if (ref.kind !== 'discussion') {
                return Promise.reject(new PluginUiHostApiClientError('invalid_payload', 'A Discussion Composer scope is required.'));
            }
            return readComposerScope(ref, requestOptions?.signal);
        },
        watchComposer: async (ref, listener, requestOptions) => {
            const payload = PluginUiWatchComposerRequestV1Schema.safeParse({ ref });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'watchComposer request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            const subscription = await subscribe(
                'watchComposer',
                payload.data,
                (value) => listener(readComposerSnapshot(value)),
                requestOptions?.signal,
            );
            return Object.freeze({ dispose: subscription.dispose });
        },
        applyComposer: async (ref, transaction, requestOptions): Promise<ComposerTransactionResultV1> => {
            const payload = PluginUiApplyComposerRequestV1Schema.safeParse({ ref, transaction });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'applyComposer request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            return readComposerTransactionResult(await request(
                'applyComposer',
                requireTransportJsonObject(payload.data, 'applyComposer request'),
                requestOptions?.signal,
            ));
        },
        focusComposer: async (ref, requestOptions): Promise<ComposerFocusResultV1> => {
            const payload = PluginUiFocusComposerRequestV1Schema.safeParse({ ref });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'focusComposer request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            return readComposerFocusResult(await request(
                'focusComposer',
                payload.data,
                requestOptions?.signal,
            ));
        },
        setComposerDecorations: async (ref, key, decorations, requestOptions): Promise<ComposerDecorationResultV1> => {
            const payload = PluginUiSetComposerDecorationsRequestV1Schema.safeParse({
                ref,
                key,
                decorations,
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'setComposerDecorations request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            return readComposerDecorationResult(await request(
                'setComposerDecorations',
                payload.data,
                requestOptions?.signal,
            ));
        },
        acquireComposerInputLock: async (ref, lockRequest, requestOptions) => {
            const payload = PluginUiAcquireComposerInputLockRequestV1Schema.safeParse({
                ref,
                request: lockRequest,
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'acquireComposerInputLock request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            const subscription = await subscribe(
                'acquireComposerInputLock',
                payload.data,
                () => {
                    throw new PluginUiHostApiClientError(
                        'invalid_payload',
                        'A Composer input lock must not emit subscription events.',
                    );
                },
                requestOptions?.signal,
            );
            return Object.freeze({ dispose: subscription.dispose });
        },
        pickComposerMedia: async (
            ref,
            mediaRequest: ComposerContentPickMediaRequestV1,
            requestOptions,
        ): Promise<ComposerContentHandleV1> => {
            const payload = PluginUiPickComposerMediaRequestV1Schema.safeParse({
                ref,
                request: mediaRequest,
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'pickComposerMedia request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            return readComposerContentHandle(await request(
                'pickComposerMedia',
                payload.data,
                requestOptions?.signal,
            ));
        },
        inspectComposerContent: async (
            handle,
            inspectRequest: ComposerContentInspectRequestV1,
            requestOptions,
        ): Promise<ComposerContentInspectResultV1> => {
            const payload = PluginUiInspectComposerContentRequestV1Schema.safeParse({
                handle,
                request: inspectRequest,
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'inspectComposerContent request is invalid.',
                );
            }
            return readComposerContentInspection(await request(
                'inspectComposerContent',
                payload.data,
                requestOptions?.signal,
            ));
        },
        releaseComposerContent: async (handle, requestOptions): Promise<void> => {
            const payload = PluginUiReleaseComposerContentRequestV1Schema.safeParse({ handle });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'releaseComposerContent request is invalid.',
                );
            }
            await request('releaseComposerContent', payload.data, requestOptions?.signal);
        },
        // `destination`, `subPath`, and `instanceKey` all ride the one mounted
        // open request. The Protocol schema remains the owner of its bounded
        // values; this client only binds a bare local id to its own plugin. A
        // qualified destination stays intact for the host Surface Registry.
        openSurface: async (view, input, requestOptions) => {
            if (typeof view === 'string' && options.authorPlugin === undefined) {
                throw new PluginUiHostApiClientError('unavailable', 'A local destination requires an installed plugin source.');
            }
            const destination = typeof view === 'string'
                ? qualifyPluginContributionReferenceV1(view, options.authorPlugin!.id)
                : view;
            await request('openSurface', {
                destination,
                ...(input === undefined ? {} : { input }),
                ...(requestOptions?.subPath === undefined ? {} : { subPath: requestOptions.subPath }),
                ...(requestOptions?.backLocation === undefined ? {} : { backLocation: requestOptions.backLocation }),
                ...(requestOptions?.instanceKey === undefined ? {} : { instanceKey: requestOptions.instanceKey }),
                ...(requestOptions?.presentation === undefined ? {} : { presentation: requestOptions.presentation }),
            }, requestOptions?.signal);
        },
        openManagedMachineConfiguration: async (openRequest, requestOptions) => {
            const payload = PluginUiOpenManagedMachineConfigurationRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload');
            await request('openManagedMachineConfiguration', payload.data, requestOptions?.signal);
        },
        openDeployment: async (openRequest, requestOptions) => {
            const payload = PluginUiOpenDeploymentRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload');
            await request('openDeployment', payload.data, requestOptions?.signal);
        },
        pickWorkspaceFile: async (options) => {
            const result = PluginUiPickWorkspaceFileResultV1Schema.safeParse(
                await request('pickWorkspaceFile', {}, options?.signal),
            );
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'pickWorkspaceFile_response_invalid');
            return result.data;
        },
        openConnectedAccounts: async (openRequest = {}, requestOptions) => {
            const payload = PluginUiOpenConnectedAccountsRequestV1Schema.safeParse(openRequest);
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'openConnectedAccounts request is invalid.',
                );
            }
            const result = PluginUiOpenConnectedAccountsResultV1Schema.safeParse(
                await request('openConnectedAccounts', payload.data, requestOptions?.signal),
            );
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid Connected Accounts result.');
            return result.data;
        },
        // The page's own location, replaced in place. The request schema is the
        // sole normalizer and bound: an illegal or over-long location is
        // refused HERE rather than sent, so a page can never make the host
        // decide whether an escape attempt is a route.
        replacePageLocation: async (subPath, replaceOptions) => {
            const payload = PluginUiReplacePageLocationRequestV1Schema.safeParse({
                subPath,
                ...(replaceOptions?.backLocation === undefined
                    ? {}
                    : { backLocation: replaceOptions.backLocation }),
                ...(replaceOptions?.preserveUnsavedChanges === undefined ? {} : { preserveUnsavedChanges: replaceOptions.preserveUnsavedChanges }),
                ...(replaceOptions?.view === undefined ? {} : { view: replaceOptions.view }),
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'replacePageLocation request is invalid.',
                );
            }
            const settled = PluginUiReplacePageLocationResultV1Schema.safeParse(
                await request('replacePageLocation', payload.data, replaceOptions?.signal),
            );
            if (!settled.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'replacePageLocation result is invalid.',
                );
            }
            return Object.freeze(settled.data);
        },
        setPageNavigation: async (navigation, options) => {
            const payload = PluginUiSetPageNavigationRequestV1Schema.parse({ navigation });
            await request('setPageNavigation', payload, options?.signal);
        },
        deviceState: async (input, options) => {
            const payload = PluginUiDeviceStateRequestV1Schema.parse(input);
            return PluginUiDeviceStateResultV1Schema.parse(await request('deviceState', payload, options?.signal));
        },
        setUnsavedChanges: async (isDirty, options) => {
            const payload = PluginUiSetUnsavedChangesRequestV1Schema.safeParse({ isDirty });
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Unsaved changes must be a boolean.');
            await request('setUnsavedChanges', payload.data, options?.signal);
        },
        ...(advertises('setHead') && advertises('onHeadPress') ? {
            setHead: async (head, options) => {
                const payload = PluginUiSetHeadRequestV1Schema.safeParse({ head });
                if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'File head is invalid.');
                await request('setHead', projectNativeJsonValueForTransport(payload.data), options?.signal);
            },
            onHeadPress: async (listener, options) => {
                const subscription = await subscribe('onHeadPress', undefined, event => {
                    const press = PluginUiHostedFileHeadPressV1Schema.safeParse(event);
                    if (!press.success) throw new PluginUiHostApiClientError('invalid_payload', 'File head press is invalid.');
                    listener(press.data);
                }, options?.signal);
                return { dispose: subscription.dispose };
            },
        } satisfies Pick<PluginUiHostApi, 'setHead' | 'onHeadPress'> : {}),
        admitAction: async (action, input, options) => {
            const payload = PluginUiExecuteActionRequestV1Schema.safeParse({ action, ...(input === undefined ? {} : { input }) });
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Action admission input is invalid.');
            const result = PluginUiActionAdmissionResultV1Schema.safeParse(await request('admitAction', payload.data, options?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Action admission result is invalid.');
            return result.data.admitted;
        },
        notify: async (message, notifyOptions) => { await request('notify', { message, ...(notifyOptions?.severity === undefined ? {} : { severity: notifyOptions.severity }) }, notifyOptions?.signal); },
        confirm: async (message, confirmOptions) => {
            const decoded = decodePluginUiConfirmResult(await request('confirm', { message,
                ...(confirmOptions?.title === undefined ? {} : { title: confirmOptions.title }),
                ...(confirmOptions?.action === undefined ? {} : { action: confirmOptions.action }),
            }, confirmOptions?.signal));
            if (!decoded.ok) throw new PluginUiHostApiClientError('invalid_payload', decoded.diagnostic);
            return decoded.value;
        },
        diagnostic: (data) => { void request('diagnostic', encodePluginUiDiagnostic(data)).catch(() => undefined); },
        readClipboard: async (requestOptions) => {
            const decoded = decodePluginUiClipboardReadResult(
                await request('readClipboard', undefined, requestOptions?.signal),
            );
            if (!decoded.ok) throw new PluginUiHostApiClientError('invalid_payload', decoded.diagnostic);
            return decoded.value;
        },
        writeClipboard: async (value, requestOptions) => { await request('writeClipboard', { value }, requestOptions?.signal); },
        openExternalLink: async (url, requestOptions) => { await request('openExternalLink', { url }, requestOptions?.signal); },
        openResource: async (resource, requestOptions) => {
            const anchor = requestOptions?.anchor;
            // The anchor rides beside the intent's own fields; the intent itself never carries screen coordinates.
            await request('openResource', anchor ? { ...resource, anchor: { rect: { x: anchor.rect.x, y: anchor.rect.y,
                width: anchor.rect.width, height: anchor.rect.height }, viewport: { width: anchor.viewport.width, height: anchor.viewport.height } } }
                : resource, requestOptions?.signal);
        },
    } satisfies PluginUiHostApi;
    return api;
}

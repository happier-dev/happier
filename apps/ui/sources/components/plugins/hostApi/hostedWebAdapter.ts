import {
    PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1,
    PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1,
    PluginUiActionControlEventV1Schema,
    PLUGIN_UI_HOST_API_BASE_VERSION_V1,
    PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
    ComposerSnapshotV1Schema,
    PluginHostedFrameOpenExternalPayloadV1Schema,
    PluginHostedWebAccountDataBridgeRequestV1Schema,
    PluginUiHostApiRequestEnvelopeV1Schema,
    PluginUiHostApiWireEnvelopeV1Schema,
    PluginUiSelectActionInputRequestV1Schema,
    describePluginUiSelectActionInputRefusalV1,
    PluginUiSelectActionInputResultV1Schema,
    pluginUiHostApiWireIdentitiesEqual,
    pluginUiSelectedActionInputMatchesOperation,
    pluginUiSelectedActionInputsEqual,
    pluginUiTargetedContributionOperationKey,
    resolvePluginUiHostApiVersionV1,
    isPluginUiHostMethodSupportedInVersionV1,
    type PluginHostedWebBridgeEnvelopeV1,
    type PluginHostedWebBridgeBootstrapPayloadV1,
    type PluginHostedWebBridgeHostMessageEnvelopeV1,
    type PluginHostedWebAccountDataBridgeChangeV1,
    type PluginHostedWebAccountDataBridgeOperationV1,
    type PluginHostedWebAccountDataBridgeResponseV1,
    type PluginUiLaunchInputV1,
    type PluginUiSubPathV1,
    type ComposerRefV1,
    type PluginHostedWebBridgeResponseEnvelopeV1,
    type PluginUiCurrentUiActionResultV1,
    type PluginUiHostApiErrorCodeV1,
    type PluginUiHostApiErrorPayloadV1,
    type PluginUiHostApiRequestMethodV1,
    type PluginUiHostMethodV1,
    PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1,
    PLUGIN_UI_QUESTION_PAGE_HOST_METHODS_V1,
    type PluginUiHostApiRequestEnvelopeV1,
    type PluginUiHostApiWireEnvelopeV1,
    type PluginUiHostApiWireIdentityV1,
    type PluginUiJsonValueV1,
    type ComposerSnapshotV1,
    type PluginUiResourceSubscriptionEventV1,
    type PluginUiSurfaceContextV1,
    type PluginUiTargetedContributionOperationV1,
    type PluginUiSelectActionInputResultV1,
} from '@happier-dev/protocol/plugins/ui';
import { ActionOperationListV2RequestSchema } from '@happier-dev/protocol/actions/operations/v1';
import { isJsonObject, projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginUiHostReadReferenceV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1 } from '@happier-dev/protocol/plugins/ui/mountedRenderBridgeKindV1';

import { readHostedFrameIntrinsicHeight } from './hostedFrameIntrinsicHeight';

import { resolveNegotiatedPluginSurfaceHostApiMethods } from './negotiatedMethods';
import {
    createPluginUiHostReadyStateStore,
    type PluginUiHostReadyStateChange,
    type PluginUiHostReadyStateSnapshot,
} from './readyState';
import {
    createPluginSurfaceHostApiPluginErrorData,
    readPluginSurfaceHostApiErrorPayload,
    settlePluginSurfaceHostApiRequest,
    type PluginSurfaceHostApiRequestOptions,
} from '../surfaces/createPluginSurfaceHostApi';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import type { BrowserFrameMessageReceipt } from '@/components/browser/frame/types';
import { createHostedMountedRenderBridge, type HostedMountedRenderScope } from '../surfaces/mountedRenderReceiver';

export type PluginHostedWebHostApiRequestHandler = (
    request: PluginUiHostApiRequestEnvelopeV1,
    options?: PluginSurfaceHostApiRequestOptions,
) => PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1>;

/** Host-private viewer authority. It is never serialized into guest context. */
export type CallerHostedHtmlMountAuthority = Readonly<{
    kind: 'callerHostedHtml' | 'questionPage';
    sessionId?: string;
    recordRevision: string;
}>;

export type CallerHostedHtmlHostApiRequest = Readonly<{
    requestId: string;
    method: PluginUiHostApiRequestMethodV1;
    payload?: PluginUiJsonValueV1;
}>;

export type CallerHostedHtmlHostApiRequestHandler = (
    request: CallerHostedHtmlHostApiRequest,
    options?: PluginSurfaceHostApiRequestOptions,
) => PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1>;

/**
 * Data owns query semantics; this mounted transport owns only the one framed
 * request/cancel/currentness/disposal lifecycle around that owner.
 */
export type PluginHostedWebAccountDataBridge = Readonly<{
    artifactBinaryAvailable?: true;
    handle(
        operation: PluginHostedWebAccountDataBridgeOperationV1,
        options?: Readonly<{ signal?: AbortSignal }>,
    ): Promise<PluginHostedWebAccountDataBridgeResponseV1>;
    dispose(): void;
}>;

export type PluginHostedWebAccountDataBridgeFactory = (
    input: Readonly<{
        publish(change: PluginHostedWebAccountDataBridgeChangeV1): void;
    }>,
) => PluginHostedWebAccountDataBridge;

export type PluginHostedWebCanonicalHostApiBinding = Readonly<{
    identity: PluginUiHostApiWireIdentityV1;
    authorPlugin?: Readonly<{ id: string; version: string }>;
    surface: PluginUiJsonValueV1;
    methods: readonly PluginUiHostMethodV1[];
    activity?: Readonly<{ active: boolean }>;
}>;

/**
 * The host->frame sink the mounted frame supplies (EU-8). Its presence is what
 * makes this transport able to serve a subscription at all.
 */
export type PluginHostedWebHostMessageSink = (
    envelope: PluginHostedWebBridgeHostMessageEnvelopeV1,
) => void;

/**
 * The subscription methods this transport has a PRODUCER for.
 *
 * `watchContext` is answered from the mount's own surface fact, which this
 * adapter holds and pushes. `watchResource` (EU-4b) and a factual
 * `watchComposer`, Composer input locks and `watchSession` are established through the
 * mount's own host handlers, then use this same framed subscription lifecycle
 * for delivery or lease retirement. Neither is served unless the mount
 * actually installed it; the `satisfies` binding keeps this inside the
 * canonical vocabulary.
 */
const HOSTED_WEB_PRODUCED_SUBSCRIPTION_METHODS = new Set<PluginUiHostMethodV1>(
    [
        'actionControl',
        'watchCurrentUiAction',
        'watchContext',
        'watchResource',
        'watchComposer',
        'acquireComposerInputLock',
        'watchSession',
        'watchOpenableContent',
        'watchLiveStream',
        'watchPresence',
        'watchEntityDragDrop',
    ] as const satisfies readonly PluginUiHostMethodV1[],
);
const HOSTED_WEB_HOST_RESOURCE_SUBSCRIPTION_METHODS = new Set<PluginUiHostMethodV1>(
    [
        'actionControl',
        'watchCurrentUiAction',
        'watchResource',
        'watchComposer',
        'acquireComposerInputLock',
        'watchSession',
        'watchOpenableContent',
        'watchLiveStream',
        'watchPresence',
        'watchEntityDragDrop',
    ] as const satisfies readonly PluginUiHostMethodV1[],
);
const CANONICAL_SUBSCRIPTION_METHODS = new Set<PluginUiHostMethodV1>(
    PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1,
);

/**
 * The mounted document owner lends this exact physical publisher only to a
 * factual Composer child. It addresses the bridge's existing guest-owned
 * subscription id; it is not a second event channel or registry.
 */
export type PluginHostedWebComposerSubscriptionPublisher = (input: Readonly<{
    subscriptionId: string;
    snapshot: ComposerSnapshotV1;
}>) => boolean;

export type HostedFrameHostApiBridgeHandler<TAuthority> = ((
    envelope: PluginHostedWebBridgeEnvelopeV1,
    receipt?: BrowserFrameMessageReceipt,
) => Promise<PluginHostedWebBridgeResponseEnvelopeV1>) & Readonly<{
    getReadyState(): PluginUiHostReadyStateSnapshot<TAuthority>;
    /** Release guest readiness held by the physical candidate's preparation. */
    activate(): void;
    updateMountedRenderScope(scope: HostedMountedRenderScope | undefined): void;
    recordReadyTimeout(): PluginUiHostReadyStateSnapshot<TAuthority>;
    /**
     * The mount's context producer for this transport — the hosted-web twin of
     * `CanonicalPluginReactNativeHostApiAdapter.pushSurfaceContext`. Every
     * established `watchContext` subscription observes the new snapshot in
     * order; an identical snapshot is not republished, so establishing a
     * subscription is not itself an event.
     */
    pushSurfaceContext(
        surface: PluginUiJsonValueV1,
        activity?: Readonly<{ active: boolean }>,
    ): void;
    /**
     * EU-4b: deliver one live resource invalidation to whichever established
     * subscription it names. The event comes from the mount's ONE invalidation
     * sink — the same sink the React Native transport observes — so hosted web
     * gains delivery without a second subscription owner or a second producer.
     */
    publishResourceSubscriptionEvent(
        event: PluginUiResourceSubscriptionEventV1,
        terminal?: boolean,
    ): boolean;
    /** Delivers one exact Composer snapshot through the existing framed wire. */
    publishComposerSubscriptionEvent: PluginHostedWebComposerSubscriptionPublisher;
    dispose(): void;
}>;

export type PluginHostedWebHostApiBridgeHandler =
    HostedFrameHostApiBridgeHandler<PluginUiSurfaceContextV1>;
export type CallerHostedHtmlHostApiBridgeHandler =
    HostedFrameHostApiBridgeHandler<CallerHostedHtmlMountAuthority>;

type MountedRequestSettlement = Readonly<{
    kind: 'result';
    payload: PluginUiJsonValueV1;
}> | Readonly<{
    kind: 'error';
    payload: Readonly<PluginUiHostApiErrorPayloadV1>;
}>;

type HostedFrameMountedRequestHandler = (input: Readonly<{
    activeUi?: true;
    requestId: string;
    method: PluginUiHostApiRequestMethodV1;
    payload?: PluginUiJsonValueV1;
    options?: PluginSurfaceHostApiRequestOptions;
}>) => Promise<MountedRequestSettlement>;

/**
 * The hosted wire cannot retain the SDK client's object identity (the RN
 * transport has a retained value). This is a mount-local lookup key for one
 * exact admitted operation, including its role. It is not guest authority.
 */
function createBridgeResponse(params: Readonly<{
    envelope: PluginHostedWebBridgeEnvelopeV1;
    kind: PluginHostedWebBridgeResponseEnvelopeV1['kind'];
    payload: PluginUiJsonValueV1;
}>): PluginHostedWebBridgeResponseEnvelopeV1 {
    return {
        version: 1,
        identity: params.envelope.identity,
        sequence: params.envelope.sequence,
        requestSequence: params.envelope.sequence,
        kind: params.kind,
        payload: params.payload,
    };
}

function createBridgeError(
    envelope: PluginHostedWebBridgeEnvelopeV1,
    code: PluginUiHostApiErrorCodeV1,
    diagnostics: readonly string[] = [],
): PluginHostedWebBridgeResponseEnvelopeV1 {
    return createBridgeResponse({
        envelope,
        kind: 'error',
        payload: {
            code,
            diagnostics: [...diagnostics],
        },
    });
}

function isLifecycleBridgeMessage(kind: PluginHostedWebBridgeEnvelopeV1['kind']): boolean {
    return kind === 'heightChanged'
        || kind === 'error';
}

type HostedFrameHostApiBridgeParams<TAuthority> = Readonly<{
    /** Host-private authority used only for readiness/currentness diagnostics. */
    authority: TAuthority;
    requestIdPrefix: string;
    /**
     * The opaque frame address minted by the physical mount lifetime. Both
     * directions use this one identity without exposing plugin authority.
     */
    identity: PluginUiHostApiWireIdentityV1;
    handleMountedRequest?: HostedFrameMountedRequestHandler;
    /**
     * The mounted host supplies this only when its canonical Account-lifetime
     * Data client and the descriptor's declared bridge arm are both present.
     */
    createAccountDataBridge?: PluginHostedWebAccountDataBridgeFactory;
    mountedRender?: HostedMountedRenderScope;
    mountedRenderServerId?: string;
    canonicalHostApi?: PluginHostedWebCanonicalHostApiBinding;
    /**
     * The mounted owner may change the factual installed-method set without
     * changing the bound surface. A later guest `negotiate` reads this current
     * fact; it is deliberately not a second bridge or lifetime owner.
     */
    readInstalledMethods?: () => readonly PluginUiHostMethodV1[];
    /** Optional exact outer-source ceiling after incumbent transport projection. */
    negotiatedMethodCeiling?: readonly PluginUiHostMethodV1[];
    questionPage?: true;
    /**
     * EU-8: the mounted frame's host->frame sink. Absent when no frame is
     * attached, which is exactly when this transport must not advertise a
     * subscription method.
     */
    postToFrame?: PluginHostedWebHostMessageSink;
    /** A volatile caller Resource uses the attached frame's synchronous delivery edge. */
    canPublishCallerResourceResult?: () => boolean;
    bootstrap?: Readonly<{
        frameOrigin: string;
        launchInput?: PluginUiLaunchInputV1;
        launch?: PluginHostedWebBridgeBootstrapPayloadV1['launch'];
        subPath?: PluginUiSubPathV1;
        composerRef?: ComposerRefV1;
    }>;
    /** The bound controller owns currentness; this adapter only consults it. */
    isCurrent?: () => boolean;
    isHostOffline?: () => boolean;
    isPreparing?: () => boolean;
    onReadyStateChange?: (state: PluginUiHostReadyStateChange<TAuthority>) => void;
    onGuestError?: () => void;
    onOpenExternal?: (url: string) => void | Promise<void>;
    /** Validated intrinsic content height; outer presentation owns clamping. */
    onHeightChanged?: (height: number) => void;
    nowMs?: () => number;
}>;

/**
 * Neutral hosted-frame request/subscription/currentness kernel. Outer adapters
 * bind either installed-plugin or caller-authored Session authority.
 */
export function createHostedFrameHostApiBridgeHandler<TAuthority>(
    params: HostedFrameHostApiBridgeParams<TAuthority>,
): HostedFrameHostApiBridgeHandler<TAuthority> {
    const authority = params.authority;
    const readyState = createPluginUiHostReadyStateStore({ surface: authority, nowMs: params.nowMs });
    const hasMountedRequestHandler = params.handleMountedRequest !== undefined;
    // UI-D02/UI-D03: what this transport can actually serve. The mount's
    // factually installed methods run through the ONE negotiated-method rule
    // (shared with the React Native mount), are narrowed to what the hosted-web
    // transport carries, and are narrowed again to the mount-owned methods alone
    // when no host request handler is wired.
    const resolveCanonicalMethods = () => {
        const ceiling = params.negotiatedMethodCeiling === undefined
            ? null
            : new Set(params.negotiatedMethodCeiling);
        return new Set<PluginUiHostMethodV1>(
            resolveNegotiatedPluginSurfaceHostApiMethods({
                installedMethods: params.readInstalledMethods?.() ?? params.canonicalHostApi?.methods ?? [],
                canPushToSurface: params.postToFrame !== undefined,
            }).filter((method) => {
                // Hosted HTML owns the whole frame. Native/declarative pages retain the shared
                // area port, but it is neither advertised nor dispatched through this carrier.
                if (method === 'widgetArea') return false;
                if (method === 'proposeAnswer' && params.questionPage !== true) return false;
                if (ceiling && !ceiling.has(method)) return false;
                if (CANONICAL_SUBSCRIPTION_METHODS.has(method)) {
                    return HOSTED_WEB_PRODUCED_SUBSCRIPTION_METHODS.has(method);
                }
                return method === 'context' || hasMountedRequestHandler;
            }),
        );
    };
    // Dispatch authority is document-scoped: installed ∩ transport ∩ ceiling.
    // Semantic negotiation only projects a client's readable advertisement.
    // Current presentation and older authored SDKs share this wire identity,
    // so a later 1.0 negotiation cannot revoke a 1.1 sibling's operations.
    let canonicalMethods = resolveCanonicalMethods();
    /**
     * In-flight canonical requests, keyed by wire request id, each holding the
     * caller's cancellation. A `cancel` message both suppresses the answer and
     * ABORTS the request at the mount — otherwise a hosted-web plugin that
     * withdrew a `confirm` left the dialog on screen waiting for an answer
     * nobody would receive, the same defect the React Native adapter had.
     */
    const canonicalPending = new Map<string, AbortController>();
    /**
     * A successful selectActionInput is the only producer for targeted execute
     * provenance in this wire transport. There is one latest active settlement
     * per admitted operation; a replacement atomically retires its predecessor.
     * The guest's later envelope is an untrusted value lookup only.
     */
    const selectedTargetedOperations = new Map<string, Readonly<{
        operation: PluginUiTargetedContributionOperationV1;
        result: Extract<PluginUiSelectActionInputResultV1, Readonly<{ kind: 'submitted' }>>;
        /** The guest's one existing select request correlation id. */
        selectionRequestId: string;
    }>>();

    function resolveSelectedTargetedOperation(
        operation: PluginUiTargetedContributionOperationV1 | undefined,
        result: Extract<PluginUiSelectActionInputResultV1, Readonly<{ kind: 'submitted' }>> | undefined,
    ) {
        if (operation === undefined && result === undefined) return undefined;
        if (operation === undefined || result === undefined) return null;
        const selected = selectedTargetedOperations.get(pluginUiTargetedContributionOperationKey(operation));
        return selected !== undefined
            && pluginUiSelectedActionInputMatchesOperation(result, operation)
            && pluginUiSelectedActionInputsEqual(selected.result, result)
            ? selected : null;
    }

    function hasRetainedSelectedTargetedOperationRequestId(requestId: string): boolean {
        for (const retained of selectedTargetedOperations.values()) {
            if (retained.selectionRequestId === requestId) return true;
        }
        return false;
    }

    function retireSelectedTargetedOperationBySelectionRequestId(requestId: string): void {
        for (const [operationKey, retained] of selectedTargetedOperations) {
            if (retained.selectionRequestId !== requestId) continue;
            // A replacement uses a fresh request id. The reference guard keeps
            // a stale raw cancel from deleting a newer settlement even if a
            // malicious guest tries to collide operation identities.
            if (selectedTargetedOperations.get(operationKey) === retained) {
                selectedTargetedOperations.delete(operationKey);
            }
            return;
        }
    }
    /**
     * Outer bridge request sequences are transport-owned correlation. Keeping
     * cancellation here avoids inventing a second Data request identity.
     */
    const accountDataPending = new Map<number, AbortController>();
    /**
     * Established `watchContext` subscriptions, by the guest's own subscription
     * id. The id is the guest's, so a retirement it sends and an event the host
     * pushes address the same subscription without a second identity space.
     */
    const contextSubscriptions = new Set<string>();
    /**
     * The bridge's one host-resource subscription registry, keyed by the
     * guest's own subscription id. Resource and factual Composer watches use
     * the same request/retire/currentness lifecycle; only their published
     * values differ. A pending entry has reached the mount but has not yet
     * acknowledged establishment. `retired` keeps that same id unavailable
     * only while an admitted cleanup or late establishment is settling, so a
     * raw guest cannot reuse the id and make the old completion act on its
     * successor.
     */
    const hostResourceSubscriptions = new Map<string, 'pending' | 'active' | 'retired' | Readonly<{ state: 'pending' | 'active'; release: () => void }>>();
    const hostResourceState = (subscriptionId: string) => {
        const value = hostResourceSubscriptions.get(subscriptionId);
        return typeof value === 'object' ? value.state : value;
    };
    /**
     * A mount-side watch pumps from the moment it is admitted, which is before
     * this bridge has written the establishment response. `pending` is
     * therefore a publishable state: the guest already holds the subscription
     * record and buffers everything that precedes its own acknowledgement, so
     * forwarding is what makes that pre-ACK buffer reachable. Only a `retired`
     * or unknown id is suppressed.
     */
    function isPublishableHostResourceState(
        state: 'pending' | 'active' | 'retired' | undefined,
    ): state is 'pending' | 'active' {
        return state === 'pending' || state === 'active';
    }
    let currentSurface: PluginUiJsonValueV1 | undefined = params.canonicalHostApi?.surface;
    let currentActivity = params.canonicalHostApi?.activity ?? Object.freeze({ active: false });
    let currentSurfaceSemanticKey = currentSurface === undefined
        ? undefined
        : stableJsonStringify({ surface: currentSurface, activity: currentActivity });
    const currentBootstrap = params.bootstrap;
    let pushSequence = 0;
    let disposed = false;
    let mountedRender: ReturnType<typeof createHostedMountedRenderBridge> | undefined;
    let mountedRenderScope = params.mountedRender;
    let preparation: Promise<void> | undefined;
    let finishPreparation: (() => void) | undefined;

    function isCurrent(): boolean {
        try {
            return params.isCurrent?.() ?? true;
        } catch {
            return false;
        }
    }

    const toMountedRequestId = (requestId: string): string => `${params.requestIdPrefix}:canonical:${requestId}`;

    // A hosted guest knows the ID it gave executeAction. Its matching Resource
    // reference must use the same mounted namespace as that Action's envelope.
    function resolveMountedRequestPayload(
        method: PluginUiHostApiRequestMethodV1,
        payload: PluginUiJsonValueV1 | undefined,
    ): PluginUiJsonValueV1 | undefined {
        if ((method !== 'readResource' && method !== 'watchResource') || !isJsonObject(payload)) return payload;
        const reference = PluginUiHostReadReferenceV1Schema.safeParse(payload.resource);
        if (!reference.success || reference.data.hostRead !== 'action.operations.get') return payload;
        const selector = ActionOperationListV2RequestSchema.safeParse(reference.data.input);
        if (!selector.success || !selector.data.requestIdentity) return payload;
        const { requestIdentity } = selector.data;
        return {
            ...payload,
            resource: {
                ...reference.data,
                input: {
                    ...selector.data,
                    requestIdentity: { ...requestIdentity, requestId: toMountedRequestId(requestIdentity.requestId) },
                },
            },
        };
    }

    async function settleMountedRequest(input: Readonly<{
        activeUi?: true;
        requestId: string;
        method: PluginUiHostApiRequestMethodV1;
        payload?: PluginUiJsonValueV1;
        options?: PluginSurfaceHostApiRequestOptions;
    }>, signal?: AbortSignal): Promise<MountedRequestSettlement & Readonly<{ requestId: string }>> {
        const requestId = toMountedRequestId(input.requestId);
        if (!params.handleMountedRequest) return { kind: 'error', requestId, payload: { code: 'unavailable', diagnostics: [] } };
        const payload = resolveMountedRequestPayload(input.method, input.payload);
        const options = signal ? { ...input.options, signal } : input.options;
        return { ...await params.handleMountedRequest({ ...input, requestId,
            ...(payload === undefined ? {} : { payload }), ...(options === undefined ? {} : { options }) }), requestId };
    }

    /**
     * Post one canonical wire envelope to the frame.
     *
     * Every host-originated fact goes through here, so the frame sees exactly
     * one host->frame envelope shape and the surface identity on it is always
     * the mount's own. A frame that is not attached simply receives nothing —
     * there is deliberately no queue: the sink is installed with the frame,
     * long before a guest can establish anything, so a buffer would only hide a
     * wiring bug.
     */
    function pushToFrame(
        wire: PluginUiHostApiWireEnvelopeV1,
        terminal = false,
    ): void {
        const sink = params.postToFrame;
        if (!sink || (!terminal && !isCurrent())) return;
        pushSequence += 1;
        sink({
            version: 1,
            direction: 'hostToFrame',
            identity: params.identity,
            sequence: pushSequence,
            kind: 'hostApi',
            payload: wire,
        });
    }

    /** The Data wakeup uses the exact same mounted host->frame sink and nonce. */
    function pushAccountDataChange(
        change: PluginHostedWebAccountDataBridgeChangeV1,
    ): void {
        const sink = params.postToFrame;
        if (disposed || !sink || !isCurrent()) return;
        pushSequence += 1;
        sink({
            version: 1,
            direction: 'hostToFrame',
            identity: params.identity,
            sequence: pushSequence,
            kind: PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1,
            payload: change,
        });
    }

    function pushBootstrapToFrame(
        options?: Readonly<{ includeInitialContext?: boolean }>,
    ): void {
        const sink = params.postToFrame;
        const binding = params.canonicalHostApi;
        const bootstrap = currentBootstrap;
        if (disposed || !sink || !binding || !bootstrap || !isCurrent()) return;
        pushSequence += 1;
        const includeInitialContext = options?.includeInitialContext === true;
        sink({
            version: 1,
            direction: 'hostToFrame',
            identity: params.identity,
            sequence: pushSequence,
            origin: bootstrap.frameOrigin,
            kind: 'bootstrap',
            payload: {
                apiVersion: PLUGIN_UI_HOST_API_BASE_VERSION_V1,
                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                identity: binding.identity,
                ...(binding.authorPlugin === undefined ? {} : { authorPlugin: binding.authorPlugin }),
                ...(bootstrap.subPath === undefined ? {} : { subPath: bootstrap.subPath }),
                ...(bootstrap.launchInput === undefined ? {} : { launchInput: bootstrap.launchInput }),
                ...(bootstrap.launch === undefined ? {} : { launch: bootstrap.launch }),
                ...(bootstrap.composerRef === undefined ? {} : { composerRef: bootstrap.composerRef }),
                ...(includeInitialContext || mountedRender || canonicalMethods.has('proposeAnswer') ? {
                    capabilities: {
                        accountData: accountDataBridge !== undefined,
                        ...(mountedRender ? { mountedRender: true as const } : {}),
                        ...(canonicalMethods.has('proposeAnswer') ? { questionPage: true as const } : {}),
                    },
                } : {}),
                ...(includeInitialContext
                    ? {
                        initialContext: {
                            surface: currentSurface ?? binding.surface,
                            activity: currentActivity,
                        },
                    }
                    : {}),
            },
        });
    }

    // The Data adapter is created once for this mounted transport, over the
    // existing Account-lifetime client. It has no independent lifecycle.
    const accountDataBridge = params.createAccountDataBridge?.({
        publish: pushAccountDataChange,
    });

    /**
     * Retire one daemon-side subscription through the mount's own transport
     * operation. Best effort by design: local retirement is already final, and
     * the daemon reclaims a subscription nobody polls.
     */
    async function retireHostResourceSubscription(subscriptionId: string): Promise<void> {
        if (!hasMountedRequestHandler) return;
        await settleMountedRequest({
            requestId: `resource-retire:${subscriptionId}`,
            method: 'disposeHostResource',
            payload: { subscriptionId },
        });
    }

    function canonicalBridgeResponse(
        envelope: PluginHostedWebBridgeEnvelopeV1,
        wire: PluginUiHostApiWireEnvelopeV1,
    ): PluginHostedWebBridgeResponseEnvelopeV1 {
        return createBridgeResponse({ envelope, kind: 'result', payload: wire });
    }

    function canonicalBridgeAck(
        envelope: PluginHostedWebBridgeEnvelopeV1,
    ): PluginHostedWebBridgeResponseEnvelopeV1 {
        return createBridgeResponse({ envelope, kind: 'ack', payload: null });
    }

    function canonicalDisconnected(
        envelope: PluginHostedWebBridgeEnvelopeV1,
        reason: string,
    ): PluginHostedWebBridgeResponseEnvelopeV1 {
        const binding = params.canonicalHostApi;
        if (!binding) return createBridgeError(envelope, 'unsupported_method');
        return canonicalBridgeResponse(envelope, {
            wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
            kind: 'disconnected',
            identity: binding.identity,
            reason,
        });
    }

    function canonicalRequestError(
        envelope: PluginHostedWebBridgeEnvelopeV1,
        // Any wire message the host answers by request id: an ordinary request
        // and a subscription establishment settle through the same path, so
        // they must fail through the same typed envelope too.
        message: Readonly<{
            identity: PluginUiHostApiWireIdentityV1;
            requestId: string;
            method: PluginUiHostMethodV1;
        }>,
        code: string,
        diagnostics: readonly string[] = [],
        messageText?: string,
        metadata?: Pick<import('@happier-dev/protocol/plugins/ui').PluginUiHostApiErrorPayloadV1, 'layer' | 'phase' | 'retryable' | 'details' | 'requestId' | 'actionHandlerInvocation'>,
    ): PluginHostedWebBridgeResponseEnvelopeV1 {
        const { diagnostics: errorDiagnostics, ...error } = createPluginSurfaceHostApiPluginErrorData(
            code, diagnostics, messageText, { requestId: message.requestId, ...metadata });
        return canonicalBridgeResponse(envelope, {
            wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
            kind: 'error',
            identity: message.identity,
            requestId: message.requestId,
            method: message.method,
            error: { ...error, ...(errorDiagnostics ? { diagnostics: [...errorDiagnostics] } : {}) },
        });
    }

    async function handleCanonicalWireEnvelope(
        envelope: PluginHostedWebBridgeEnvelopeV1,
        receipt?: BrowserFrameMessageReceipt,
    ): Promise<PluginHostedWebBridgeResponseEnvelopeV1> {
        const binding = params.canonicalHostApi;
        if (!binding) return createBridgeError(envelope, 'unsupported_method');
        const parsed = PluginUiHostApiWireEnvelopeV1Schema.safeParse(envelope.payload);
        if (!parsed.success) return createBridgeError(envelope, 'invalid_payload');
        const message = parsed.data;
        if (envelope.file && (!receipt || message.kind !== 'request' || message.method !== 'executeAction')) {
            return createBridgeError(envelope, 'invalid_payload');
        }
        if (!pluginUiHostApiWireIdentitiesEqual(binding.identity, message.identity)) {
            return canonicalDisconnected(envelope, 'stale_surface');
        }
        if (disposed) return canonicalDisconnected(envelope, 'host_api_handler_disposed');

        if (message.kind === 'negotiate') {
            const apiVersion = resolvePluginUiHostApiVersionV1(message.apiRange);
            if (!apiVersion) {
                return canonicalDisconnected(envelope, 'incompatible_api_version');
            }
            const negotiatedMethods = resolveCanonicalMethods();
            canonicalMethods = negotiatedMethods;
            return canonicalBridgeResponse(envelope, {
                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                kind: 'negotiated',
                identity: binding.identity,
                apiVersion,
                methods: [...canonicalMethods].filter(method => isPluginUiHostMethodSupportedInVersionV1(method, apiVersion)),
            });
        }
        if (message.kind === 'cancel') {
            retireSelectedTargetedOperationBySelectionRequestId(message.requestId);
            canonicalPending.get(message.requestId)?.abort();
            return canonicalBridgeAck(envelope);
        }
        if (message.kind === 'disposeHostResource') {
            contextSubscriptions.delete(message.subscriptionId);
            const state = hostResourceState(message.subscriptionId);
            const owned = hostResourceSubscriptions.get(message.subscriptionId);
            if (typeof owned === 'object') owned.release();
            if (state === 'active') {
                hostResourceSubscriptions.set(message.subscriptionId, 'retired');
                await retireHostResourceSubscription(message.subscriptionId);
                if (hostResourceSubscriptions.get(message.subscriptionId) === 'retired') {
                    hostResourceSubscriptions.delete(message.subscriptionId);
                }
            } else if (state === 'pending') {
                // A pending request cannot be retired until its mount-side
                // host-resource call settles. Retain its id as a short-lived
                // tombstone so an immediate reuse cannot steal that settlement.
                hostResourceSubscriptions.set(message.subscriptionId, 'retired');
            }
            return canonicalBridgeAck(envelope);
        }
        if (message.kind !== 'request' && message.kind !== 'subscribe') return canonicalBridgeAck(envelope);
        if (params.isHostOffline?.()) {
            return canonicalRequestError(envelope, message, 'unavailable', [], undefined, { retryable: true });
        }
        // Requests and pending subscriptions share the guest's cancellation address.
        if (canonicalPending.has(message.requestId) || hasRetainedSelectedTargetedOperationRequestId(message.requestId)) {
            return canonicalRequestError(envelope, message, 'invalid_payload', ['duplicate_request_id']);
        }
        if (message.kind === 'subscribe') {
            // Establishment is answered on the RESPONSE path and events arrive
            // on the push path, exactly as the React Native mount does it: the
            // client admits the subscription when this settles and buffers any
            // event that races the acknowledgement.
            // A subscription method this transport cannot feed is refused here
            // as well as withheld from the advertised set, so an author who
            // ignores `version().methods` still gets a typed refusal instead of
            // a subscription that observes nothing forever.
            if (!HOSTED_WEB_PRODUCED_SUBSCRIPTION_METHODS.has(message.method)
                || !canonicalMethods.has(message.method)) {
                return canonicalRequestError(envelope, message, 'unsupported_method');
            }
            if (
                contextSubscriptions.has(message.subscriptionId)
                || hostResourceSubscriptions.has(message.subscriptionId)
            ) {
                return canonicalRequestError(
                    envelope,
                    message,
                    'invalid_payload',
                    ['duplicate_subscription_id'],
                );
            }
            const targetedSelection = resolveSelectedTargetedOperation(message.targetedOperation, message.selectedActionInput);
            if (targetedSelection === null) return canonicalRequestError(envelope, message, 'invalid_payload');
            let admission: PluginUiJsonValueV1 | undefined;
            if (HOSTED_WEB_HOST_RESOURCE_SUBSCRIPTION_METHODS.has(message.method)) {
                if (!hasMountedRequestHandler) {
                    return canonicalRequestError(envelope, message, 'unavailable');
                }
                // Openable Content uses subscription callbacks for its wire identity
                // and keeps its strict ref payload intact. In-band subscriptions
                // take their identity from the envelope after the guest payload.
                const requestPayload = message.method === 'watchOpenableContent'
                    ? message.payload
                    : {
                        ...(message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)
                            ? message.payload
                            : {}),
                        subscriptionId: message.subscriptionId,
                    };
                hostResourceSubscriptions.set(message.subscriptionId, 'pending');
                const cancellation = new AbortController();
                canonicalPending.set(message.requestId, cancellation);
                const response = await settleMountedRequest({
                    requestId: message.requestId,
                    method: message.method,
                    payload: requestPayload,
                    ...(targetedSelection === undefined ? {} : { options: {
                        targetedOperation: targetedSelection.operation,
                        selectedActionInput: targetedSelection.result,
                    } }),
                    ...(message.method === 'actionControl' ? { options: { actionControlSubscription: {
                        retain: (release: () => void) => {
                            const state = hostResourceState(message.subscriptionId);
                            if (disposed || !isCurrent() || (state !== 'pending' && state !== 'active')) { release(); return; }
                            hostResourceSubscriptions.set(message.subscriptionId, { state, release });
                        },
                        publish: (event: import('@happier-dev/protocol/plugins/ui').PluginUiActionControlEventV1) => {
                            if (!isPublishableHostResourceState(hostResourceState(message.subscriptionId))) return;
                            const parsed = PluginUiActionControlEventV1Schema.parse(event);
                            pushToFrame({
                                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                                kind: 'subscription',
                                identity: binding.identity,
                                subscriptionId: message.subscriptionId,
                                event: projectNativeJsonValueForTransport(parsed),
                            });
                        },
                    } } } : {}),
                    ...(message.method === 'watchCurrentUiAction' ? { options: { currentUiActionSubscription: {
                        retain: (release: () => void) => {
                            const state = hostResourceState(message.subscriptionId);
                            if (disposed || !isCurrent() || !isPublishableHostResourceState(state)) { release(); return; }
                            hostResourceSubscriptions.set(message.subscriptionId, { state, release });
                        },
                        publish: (event: PluginUiCurrentUiActionResultV1) => {
                            if (disposed || !isCurrent() || !isPublishableHostResourceState(hostResourceState(message.subscriptionId))) return;
                            pushToFrame({
                                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                                kind: 'subscription',
                                identity: binding.identity,
                                subscriptionId: message.subscriptionId,
                                event,
                            });
                        },
                    } } } : {}),
                    ...(message.method === 'watchOpenableContent' ? { options: { openableContentSubscription: {
                        retain: (release: () => void) => {
                            const state = hostResourceState(message.subscriptionId);
                            if (disposed || !isCurrent() || !isPublishableHostResourceState(state)) { release(); return; }
                            hostResourceSubscriptions.set(message.subscriptionId, { state, release });
                        },
                        publish: () => {
                            if (disposed || !isCurrent() || !isPublishableHostResourceState(hostResourceState(message.subscriptionId))) return;
                            pushToFrame({ wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1, kind: 'subscription', identity: binding.identity,
                                subscriptionId: message.subscriptionId, event: 'invalidated' });
                        },
                    } } } : {}),
                    ...(message.method === 'watchEntityDragDrop' ? { options: { entityDragDropSubscription: {
                        retain: (release: () => void) => { hostResourceSubscriptions.set(message.subscriptionId, { state: 'pending', release }); },
                        publish: (state: import('@happier-dev/protocol/plugins/ui').PluginUiEntityDragDropStateV1) => {
                            if (!isPublishableHostResourceState(hostResourceState(message.subscriptionId))) return;
                            pushToFrame({
                                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                                kind: 'subscription',
                                identity: binding.identity,
                                subscriptionId: message.subscriptionId,
                                event: state,
                            });
                        },
                    } } } : {}),
                    ...(message.method === 'watchPresence' ? { options: { presenceSubscription: {
                        retain: (release: () => void) => {
                            const state = hostResourceState(message.subscriptionId);
                            if (disposed || !isCurrent() || (state !== 'pending' && state !== 'active')) { release(); return; }
                            hostResourceSubscriptions.set(message.subscriptionId, { state, release });
                        },
                        publish: (snapshot: import('@happier-dev/protocol/plugins/ui').PluginUiPresenceSnapshotV1) => {
                            if (!isPublishableHostResourceState(hostResourceState(message.subscriptionId))) return;
                            pushToFrame({
                                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                                kind: 'subscription',
                                identity: binding.identity,
                                subscriptionId: message.subscriptionId,
                                event: snapshot,
                            });
                        },
                    } } } : {}),
                }, cancellation.signal).finally(() => canonicalPending.delete(message.requestId));
                if (response.kind === 'error') {
                    const retained = hostResourceSubscriptions.get(message.subscriptionId);
                    if (typeof retained === 'object') retained.release();
                    hostResourceSubscriptions.delete(message.subscriptionId);
                    return canonicalRequestError(
                        envelope,
                        message,
                        response.payload.code,
                        response.payload.diagnostics,
                        response.payload.message,
                        { ...response.payload, requestId: response.requestId },
                    );
                }
                admission = response.payload;
                if (disposed || !isCurrent() || hostResourceState(message.subscriptionId) !== 'pending') {
                    const retained = hostResourceSubscriptions.get(message.subscriptionId);
                    if (typeof retained === 'object') retained.release();
                    // The mount admitted a subscription after either this bridge,
                    // its bound surface, or the guest subscription retired. The
                    // completion is the first safe point at which the one
                    // host-resource lifecycle can close it. Keep its retired id
                    // reserved until that id-only cleanup settles, otherwise a
                    // successor could be mistaken for the abandoned observer.
                    await retireHostResourceSubscription(message.subscriptionId);
                    hostResourceSubscriptions.delete(message.subscriptionId);
                    return canonicalDisconnected(
                        envelope,
                        disposed ? 'host_api_handler_disposed' : 'stale_surface',
                    );
                }
                const retained = hostResourceSubscriptions.get(message.subscriptionId);
                hostResourceSubscriptions.set(message.subscriptionId, typeof retained === 'object' ? { ...retained, state: 'active' } : 'active');
            } else {
                contextSubscriptions.add(message.subscriptionId);
            }
            return canonicalBridgeResponse(envelope, {
                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                kind: 'result',
                identity: binding.identity,
                requestId: message.requestId,
                method: message.method,
                // The canonical Resource-watch owner has already established
                // this subscription and returned its baseline. The bridge is
                // transport-only: preserve that JSON acknowledgement so the
                // SDK client can match its exact subscription and validate the
                // canonical digest before using it as a baseline.
                ...(admission === undefined ? {} : { result: admission }),
            });
        }
        if (!canonicalMethods.has(message.method)) {
            return canonicalRequestError(envelope, message, 'unsupported_method');
        }
        if (message.method === 'context') {
            return canonicalBridgeResponse(envelope, {
                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                kind: 'result',
                identity: binding.identity,
                requestId: message.requestId,
                method: message.method,
                result: {
                    surface: currentSurface ?? binding.surface,
                    activity: currentActivity,
                },
            });
        }
        if (!hasMountedRequestHandler) return canonicalRequestError(envelope, message, 'unavailable');
        const selectionRequest = message.method === 'selectActionInput'
            ? PluginUiSelectActionInputRequestV1Schema.safeParse(message.payload)
            : null;
        if (selectionRequest && !selectionRequest.success) {
            const refusal = describePluginUiSelectActionInputRefusalV1(selectionRequest.error.issues, message.requestId);
            return canonicalRequestError(envelope, message, refusal.code, [], undefined, refusal);
        }
        const targetedSelection = resolveSelectedTargetedOperation(message.targetedOperation, message.selectedActionInput);
        if (targetedSelection === null) return canonicalRequestError(envelope, message, 'invalid_payload');
        const targetedSelectionKey = message.targetedOperation === undefined ? undefined
            : pluginUiTargetedContributionOperationKey(message.targetedOperation);
        if (message.consumeSelectedActionInput === true) {
            // The strict wire schema already requires the exact paired carrier;
            // this reference check is the mounted host's authority boundary.
            // It deletes before `handleRequest`, so success, failure and
            // cancellation cannot leave a replayable selected settlement.
            if (
                targetedSelection === undefined
                || targetedSelectionKey === undefined
                || selectedTargetedOperations.get(targetedSelectionKey) !== targetedSelection
            ) {
                return canonicalRequestError(envelope, message, 'invalid_payload');
            }
            selectedTargetedOperations.delete(targetedSelectionKey);
        }
        const cancellation = new AbortController();
        canonicalPending.set(message.requestId, cancellation);
        try {
            const response = await settleMountedRequest({
                requestId: message.requestId,
                ...(currentActivity.active ? { activeUi: true } : {}),
                method: message.method,
                ...(message.payload === undefined ? {} : { payload: message.payload }),
                options: {
                    ...(envelope.file ? { actionFile: envelope.file } : {}),
                    ...(receipt === undefined
                        ? {}
                        : { consumeHostTransientActivation: receipt.consumeTransientActivation }),
                    ...(targetedSelection === undefined
                        ? {}
                        : {
                            targetedOperation: targetedSelection.operation,
                            selectedActionInput: targetedSelection.result,
                        }),
                },
            }, cancellation.signal);
            // Admission above is the one currentness decision. An admitted
            // settlement is answered even when the effect's own consequence
            // disposed this bridge (opening New Session unmounts its
            // requester), matching the React Native carrier; only the
            // guest's own cancel replaces it with the withdrawal ack.
            if (!disposed && cancellation.signal.aborted) return canonicalBridgeAck(envelope);
            if (response.kind === 'error') {
                return canonicalRequestError(
                    envelope,
                    message,
                    response.payload.code,
                    response.payload.diagnostics,
                    response.payload.message,
                    { ...response.payload, requestId: response.requestId },
                );
            }
            const result = response.payload;
            if (selectionRequest?.success && 'operation' in selectionRequest.data) {
                const selectionResult = PluginUiSelectActionInputResultV1Schema.safeParse(result);
                if (selectionResult.success && selectionResult.data.kind === 'submitted') {
                    if (!pluginUiSelectedActionInputMatchesOperation(
                        selectionResult.data,
                        selectionRequest.data.operation,
                    )) {
                        return canonicalRequestError(envelope, message, 'invalid_payload');
                    }
                    const selectedKey = pluginUiTargetedContributionOperationKey(
                        selectionRequest.data.operation,
                    );
                    // The wire result crosses into guest ownership. Retain an
                    // exact private JSON copy so later guest mutation cannot
                    // alter the host-selected input supplied to canonical
                    // action dispatch. Strict reparse keeps the retained copy
                    // on the Protocol boundary without relying on a runtime-
                    // specific structured-clone global.
                    const retainedResult = PluginUiSelectActionInputResultV1Schema.parse(
                        JSON.parse(JSON.stringify(selectionResult.data)),
                    );
                    if (retainedResult.kind === 'submitted') {
                        selectedTargetedOperations.set(selectedKey, {
                            operation: selectionRequest.data.operation,
                            result: retainedResult,
                            selectionRequestId: message.requestId,
                        });
                    }
                }
            }
            const wire = {
                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                kind: 'result',
                identity: binding.identity,
                requestId: message.requestId,
                method: message.method,
                ...(result === undefined ? {} : { result }),
            } as const;
            if (params.canPublishCallerResourceResult
                && (message.method === 'readResource' || message.method === 'watchResource')) {
                if (disposed || !isCurrent() || !params.canPublishCallerResourceResult()) {
                    return canonicalRequestError(envelope, message, 'unavailable');
                }
                pushToFrame(wire);
                return canonicalBridgeAck(envelope);
            }
            return canonicalBridgeResponse(envelope, wire);
        } catch {
            return canonicalRequestError(envelope, message, 'internal_error', ['host_api_handler_failed']);
        } finally {
            canonicalPending.delete(message.requestId);
        }
    }

    async function handleAccountDataBridgeEnvelope(
        envelope: PluginHostedWebBridgeEnvelopeV1,
    ): Promise<PluginHostedWebBridgeResponseEnvelopeV1> {
        const bridge = accountDataBridge;
        if (!bridge) return createBridgeError(envelope, 'unsupported_method');
        const parsed = PluginHostedWebAccountDataBridgeRequestV1Schema.safeParse(envelope.payload);
        if (!parsed.success) return createBridgeError(envelope, 'invalid_payload');
        if (parsed.data.kind === 'cancel') {
            accountDataPending.get(parsed.data.requestSequence)?.abort();
            return canonicalBridgeAck(envelope);
        }
        if (accountDataPending.has(envelope.sequence)) {
            return createBridgeError(envelope, 'invalid_payload', [
                'hosted_web_duplicate_request_sequence',
            ]);
        }

        const cancellation = new AbortController();
        accountDataPending.set(envelope.sequence, cancellation);
        try {
            const response = await bridge.handle(parsed.data.operation, {
                signal: cancellation.signal,
            });
            if (disposed || cancellation.signal.aborted) return canonicalBridgeAck(envelope);
            if (!isCurrent()) return createBridgeError(envelope, 'stale_surface');
            return createBridgeResponse({ envelope, kind: 'result', payload: response });
        } catch {
            if (disposed || cancellation.signal.aborted) return canonicalBridgeAck(envelope);
            if (!isCurrent()) return createBridgeError(envelope, 'stale_surface');
            return createBridgeError(envelope, 'internal_error', [
                'hosted_web_collection_ui_query_failed',
            ]);
        } finally {
            if (accountDataPending.get(envelope.sequence) === cancellation) {
                accountDataPending.delete(envelope.sequence);
            }
        }
    }

    async function handleBridgeEnvelope(
        envelope: PluginHostedWebBridgeEnvelopeV1,
        receipt?: BrowserFrameMessageReceipt,
    ): Promise<PluginHostedWebBridgeResponseEnvelopeV1> {
        if (!pluginUiHostApiWireIdentitiesEqual(params.identity, envelope.identity)) {
            return createBridgeError(envelope, 'stale_surface');
        }
        if (envelope.kind === 'ready' && !disposed && params.isPreparing?.()) {
            preparation ??= new Promise<void>(resolve => { finishPreparation = resolve; });
            await preparation;
        }
        if (!isCurrent()) {
            return createBridgeError(envelope, 'stale_surface');
        }
        if (envelope.kind === 'hostApi') {
            if (!disposed && readyState.read().state !== 'ready') {
                return createBridgeError(envelope, 'unavailable', [
                    'hosted_web_bootstrap_required',
                ]);
            }
            return handleCanonicalWireEnvelope(envelope, receipt);
        }
        if (envelope.kind === PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1) {
            if (!disposed && readyState.read().state !== 'ready') {
                return createBridgeError(envelope, 'unavailable', [
                    'hosted_web_bootstrap_required',
                ]);
            }
            if (disposed) {
                return createBridgeError(envelope, 'unavailable', ['host_api_handler_disposed']);
            }
            return handleAccountDataBridgeEnvelope(envelope);
        }
        if (disposed) {
            return createBridgeError(envelope, 'unavailable', ['host_api_handler_disposed']);
        }
        if (envelope.kind === PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1) {
            if (!mountedRender) return createBridgeError(envelope, 'unsupported_method');
            return mountedRender.handle(envelope.payload)
                ? canonicalBridgeAck(envelope)
                : createBridgeError(envelope, 'invalid_payload');
        }

        if (envelope.kind === 'ready') {
            const recorded = readyState.recordReady();
            if (recorded.result === 'recorded') {
                // The strict guest-ready message is the only bootstrap trigger.
                // It has already passed source/origin/nonce/address validation
                // in the frame adapter before reaching this owner.
                const includeInitialContext = envelope.payload !== null
                    && typeof envelope.payload === 'object'
                    && !Array.isArray(envelope.payload)
                    && Reflect.get(envelope.payload, 'bootstrapContext') === true;
                const sink = params.postToFrame;
                const mountedRenderServerId = params.mountedRenderServerId ?? mountedRenderScope?.serverId;
                if (mountedRenderServerId && sink && params.canonicalHostApi && params.bootstrap
                    && envelope.payload !== null && typeof envelope.payload === 'object'
                    && Reflect.get(envelope.payload, 'mountedRenderV1') === true) {
                    mountedRender = createHostedMountedRenderBridge({
                        serverId: mountedRenderServerId,
                        scope: mountedRenderScope,
                        isCurrent,
                        push: payload => sink({
                            version: 1, direction: 'hostToFrame', identity: params.identity,
                            sequence: ++pushSequence, kind: PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1, payload,
                        }),
                    });
                }
                pushBootstrapToFrame({ includeInitialContext });
                params.onReadyStateChange?.({
                    state: 'ready',
                    surface: authority,
                    updatedAtMs: recorded.snapshot.updatedAtMs,
                    diagnostics: [],
                });
            }
            return createBridgeResponse({
                envelope,
                kind: 'ack',
                payload: {
                    accepted: true,
                    readyState: recorded.result,
                    capabilities: {
                        accountData: accountDataBridge !== undefined,
                        ...(accountDataBridge?.artifactBinaryAvailable ? { artifactBinary: true } : {}),
                        ...(receipt && params.canonicalHostApi ? { actionFileUploads: true } : {}),
                        ...(params.onHeightChanged ? { intrinsicHeight: true } : {}),
                    },
                },
            });
        }

        if (envelope.kind === 'heightChanged') {
            const height = readHostedFrameIntrinsicHeight(envelope.payload);
            if (height === null) {
                return createBridgeError(envelope, 'invalid_payload');
            }
            params.onHeightChanged?.(height);
            return createBridgeResponse({
                envelope,
                kind: 'ack',
                payload: { accepted: true },
            });
        }

        if (envelope.kind === 'openExternal') {
            const payload = PluginHostedFrameOpenExternalPayloadV1Schema.safeParse(envelope.payload);
            if (!payload.success) return createBridgeError(envelope, 'invalid_payload');
            let parsed: URL;
            try {
                parsed = new URL(payload.data.url);
            } catch {
                return createBridgeError(envelope, 'invalid_payload');
            }
            if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || payload.data.url !== payload.data.url.trim()) {
                return createBridgeError(envelope, 'invalid_payload');
            }
            if (!receipt?.consumeTransientActivation() || !params.onOpenExternal) {
                return createBridgeError(envelope, 'denied');
            }
            await params.onOpenExternal(parsed.href);
            return createBridgeResponse({ envelope, kind: 'ack', payload: { accepted: true } });
        }

        if (envelope.kind === 'error') params.onGuestError?.();

        if (isLifecycleBridgeMessage(envelope.kind)) {
            return createBridgeResponse({
                envelope,
                kind: 'ack',
                payload: { accepted: true },
            });
        }
        return createBridgeError(envelope, 'unsupported_method');
    }

    const handler = Object.assign(handleBridgeEnvelope, {
        getReadyState: (): PluginUiHostReadyStateSnapshot<TAuthority> => readyState.read(),
        activate: (): void => {
            finishPreparation?.();
            finishPreparation = undefined;
        },
        updateMountedRenderScope: (scope: HostedMountedRenderScope | undefined): void => {
            if (disposed || scope === mountedRenderScope) return;
            mountedRenderScope = scope;
            mountedRender?.updateScope(scope);
        },
        pushSurfaceContext: (
            surface: PluginUiJsonValueV1,
            activity: Readonly<{ active: boolean }> = currentActivity,
        ): void => {
            const binding = params.canonicalHostApi;
            if (disposed || !binding) return;
            const surfaceSemanticKey = stableJsonStringify({ surface, activity });
            if (surfaceSemanticKey === currentSurfaceSemanticKey) return;
            currentSurface = surface;
            currentActivity = Object.freeze({ active: activity.active });
            currentSurfaceSemanticKey = surfaceSemanticKey;
            if (!isCurrent()) return;
            for (const subscriptionId of [...contextSubscriptions]) {
                pushToFrame({
                    wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                    kind: 'subscription',
                    identity: binding.identity,
                    subscriptionId,
                    event: { surface, activity: currentActivity },
                });
            }
        },
        publishResourceSubscriptionEvent: (event: PluginUiResourceSubscriptionEventV1, terminal = false): boolean => {
            const binding = params.canonicalHostApi;
            const state = hostResourceState(event.subscriptionId);
            const deliverAtRetirement = terminal && state === 'active' && event.kind === 'error';
            if (disposed || !binding || (!deliverAtRetirement && !isCurrent()) || !isPublishableHostResourceState(state)) return false;
            pushToFrame({
                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                kind: 'subscription',
                identity: binding.identity,
                subscriptionId: event.subscriptionId,
                event: event as unknown as PluginUiJsonValueV1,
            }, deliverAtRetirement);
            // A terminal arm ends the subscription at the host too, so a later
            // event cannot address a subscription the guest already retired.
            // While the establishment is still in flight the id must stay
            // `pending`: the guest is waiting on that acknowledgement to flush
            // the very event just pushed, so retiring it here would answer
            // `disconnected` and discard the terminal arm instead of
            // delivering it. Its own dispose closes the id straight after.
            if ((event.kind === 'complete' || event.kind === 'error') && state === 'active') {
                hostResourceSubscriptions.delete(event.subscriptionId);
            }
            return true;
        },
        publishComposerSubscriptionEvent: (
            input: Parameters<PluginHostedWebComposerSubscriptionPublisher>[0],
        ): boolean => {
            const binding = params.canonicalHostApi;
            const snapshot = ComposerSnapshotV1Schema.safeParse(input.snapshot);
            if (!snapshot.success
                || disposed
                || !binding
                || !isCurrent()
                || !isPublishableHostResourceState(hostResourceState(input.subscriptionId))) {
                return false;
            }
            pushToFrame({
                wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                kind: 'subscription',
                identity: binding.identity,
                subscriptionId: input.subscriptionId,
                event: snapshot.data,
            });
            return true;
        },
        recordReadyTimeout: (): PluginUiHostReadyStateSnapshot<TAuthority> => {
            const snapshot = readyState.recordTimeout();
            if (snapshot.state === 'timedOut') {
                params.onReadyStateChange?.({
                    state: 'timedOut',
                    surface: authority,
                    updatedAtMs: snapshot.updatedAtMs,
                    diagnostics: snapshot.diagnostics,
                });
            }
            return snapshot;
        },
        dispose: (): void => {
            if (disposed) return;
            const binding = params.canonicalHostApi;
            // §3.12: retirement must reach the frame, not wait to be discovered
            // on the frame's next request. The guest terminates every pending
            // call and every subscription the moment it lands, which is what
            // makes a retired surface inert instead of quietly stale. Pushed
            // BEFORE `disposed` flips so the envelope is still built.
            if (binding) {
                pushToFrame({
                    wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                    kind: 'disconnected',
                    identity: binding.identity,
                    reason: 'host_api_handler_disposed',
                }, true);
            }
            disposed = true;
            finishPreparation?.();
            finishPreparation = undefined;
            contextSubscriptions.clear();
            for (const [subscriptionId, state] of hostResourceSubscriptions) {
                if (typeof state === 'object') state.release();
                if (state === 'active') void retireHostResourceSubscription(subscriptionId);
            }
            hostResourceSubscriptions.clear();
            for (const cancellation of canonicalPending.values()) cancellation.abort();
            canonicalPending.clear();
            selectedTargetedOperations.clear();
            for (const cancellation of accountDataPending.values()) cancellation.abort();
            accountDataPending.clear();
            accountDataBridge?.dispose();
            mountedRender?.dispose();
            readyState.reset();
        },
    });

    return handler;
}

type InstalledPluginHostedWebBridgeParams = Omit<
    HostedFrameHostApiBridgeParams<PluginUiSurfaceContextV1>,
    'authority' | 'handleMountedRequest' | 'questionPage'
> & Readonly<{
    surface: PluginUiSurfaceContextV1;
    handleRequest?: PluginHostedWebHostApiRequestHandler;
}>;

/** Trusted installed-plugin adapter. Its full public ABI remains unchanged. */
export function createPluginHostedWebHostApiBridgeHandler(
    params: InstalledPluginHostedWebBridgeParams,
): PluginHostedWebHostApiBridgeHandler {
    const { surface, handleRequest, ...bridgeParams } = params;
    return createHostedFrameHostApiBridgeHandler({
        ...bridgeParams,
        authority: surface,
        questionPage: undefined,
        ...(handleRequest === undefined ? {} : {
            handleMountedRequest: async (input): Promise<MountedRequestSettlement> => {
                const request = PluginUiHostApiRequestEnvelopeV1Schema.safeParse({
                    version: 1,
                    requestId: input.requestId,
                    surface,
                    method: input.method,
                    ...(input.payload === undefined ? {} : { payload: input.payload }),
                });
                if (!request.success) {
                    return { kind: 'error', payload: { code: 'invalid_payload', diagnostics: [] } };
                }
                const options = input.activeUi
                    ? { ...input.options, activeHostedWebUi: true as const }
                    : input.options;
                const settled = await settlePluginSurfaceHostApiRequest(
                    request.data,
                    () => options === undefined ? handleRequest(request.data) : handleRequest(request.data, options),
                );
                return settled.kind === 'error'
                    ? { kind: 'error', payload: settled.payload }
                    : { kind: 'result', payload: settled.payload ?? null };
            },
        }),
    });
}

type CallerHostedHtmlBridgeParams = Omit<
    HostedFrameHostApiBridgeParams<CallerHostedHtmlMountAuthority>,
    'authority' | 'handleMountedRequest' | 'createAccountDataBridge' | 'negotiatedMethodCeiling' | 'questionPage'
> & Readonly<{
    callerAuthority: CallerHostedHtmlMountAuthority;
    handleRequest?: CallerHostedHtmlHostApiRequestHandler;
    authorizeRequest?: (request: CallerHostedHtmlHostApiRequest) => boolean;
}>;

/** Reduced caller-authored adapter; it never constructs plugin authority. */
export function createCallerHostedHtmlHostApiBridgeHandler(
    params: CallerHostedHtmlBridgeParams,
): CallerHostedHtmlHostApiBridgeHandler {
    const { callerAuthority, handleRequest, authorizeRequest, ...bridgeParams } = params;
    return createHostedFrameHostApiBridgeHandler({
        ...bridgeParams,
        authority: callerAuthority,
        questionPage: callerAuthority.kind === 'questionPage' ? true : undefined,
        negotiatedMethodCeiling: callerAuthority.kind === 'questionPage'
            ? PLUGIN_UI_QUESTION_PAGE_HOST_METHODS_V1
            : PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1,
        ...(handleRequest === undefined ? {} : {
            handleMountedRequest: async (input): Promise<MountedRequestSettlement> => {
                const request = {
                    requestId: input.requestId,
                    method: input.method,
                    ...(input.payload === undefined ? {} : { payload: input.payload }),
                } satisfies CallerHostedHtmlHostApiRequest;
                if (authorizeRequest && !authorizeRequest(request)) {
                    return {
                        kind: 'error',
                        payload: { code: 'denied', diagnostics: ['caller_capability_not_admitted'] },
                    };
                }
                try {
                    const payload = await handleRequest(request, input.options);
                    const error = readPluginSurfaceHostApiErrorPayload(payload);
                    return error
                        ? { kind: 'error', payload: error }
                        : { kind: 'result', payload };
                } catch {
                    return {
                        kind: 'error',
                        payload: { code: 'internal_error', diagnostics: ['host_api_handler_failed'] },
                    };
                }
            },
        }),
    });
}

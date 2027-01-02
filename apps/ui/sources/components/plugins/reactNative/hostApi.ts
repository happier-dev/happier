import {
    PluginUiExpressionPickV1Schema,
    PluginUiQuickReactionsRequestV1Schema,
    PluginUiQuickReactionsResultV1Schema,
    PluginUiSuggestExpressionsRequestV1Schema,
    PluginUiSuggestExpressionsResultV1Schema,
    PluginUiResolveExpressionRequestV1Schema,
    PluginUiResolveExpressionResultV1Schema,
} from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiDeviceStateRequestV1Schema, PluginUiDeviceStateResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { DiscussionReactionMutationResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { PluginUiPresentActionFailureRequestV1Schema, PluginUiActionFailurePresentationV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import {
    PluginUiSetPageNavigationRequestV1Schema,
    PluginUiOpenPageMachinePickerRequestV1Schema,
    PluginUiPageBackRequestV1Schema,
    PluginUiActionControlRequestV1Schema,
    PluginUiSetUnsavedChangesRequestV1Schema,
    PluginUiWidgetAreaRequestV1Schema,
    PluginUiWidgetAreaResultV1Schema,
    PluginUiWatchEntityDragDropRequestV1Schema, PluginUiEntityDragDropStateV1Schema,
    PluginUiReadEntityDragItemRequestV1Schema,
    PluginUiReadEntityDragItemResultV1Schema,
    PluginUiUpdateEntityDragDropRequestV1Schema,
    PluginUiUpdateEntityDragDropResultV1Schema,
    PLUGIN_UI_HOST_API_VERSION_V1,
    PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
    PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1,
    PluginUiExecuteActionRequestV1Schema,
    PluginUiDownloadFileRequestV1Schema,
    PluginUiActionAdmissionResultV1Schema,
    PluginUiEphemeralInputSettlementV1Schema,
    PluginUiAcquireComposerInputLockRequestV1Schema,
    PluginUiActiveComposerResultV1Schema,
    PluginUiApplyComposerRequestV1Schema,
    PluginUiFocusComposerRequestV1Schema,
    PluginUiInspectComposerContentRequestV1Schema,
    PluginUiInspectComposerContentResultV1Schema,
    PluginUiHostApiRequestMethodV1Schema,
    PluginUiHostApiRequestEnvelopeV1Schema,
    PluginUiJsonValueV1Schema,
    PluginUiOpenNewSessionRequestV1Schema,
    PluginUiOpenSideChatRequestV1Schema,
    PluginUiOpenAutomationEventRequestV1Schema,
    PluginUiOpenConnectedAccountsRequestV1Schema,
    PluginUiOpenConnectedAccountsResultV1Schema,
    PluginUiPickWorkspaceFileResultV1Schema,
    PluginUiOpenManagedMachineConfigurationRequestV1Schema,
    PluginUiOpenDeploymentRequestV1Schema,
    PluginUiDisposeHostResourceRequestV1Schema,
    PluginUiResourceSubscriptionRequestV1Schema,
    PluginUiResourceSubscriptionTargetV1Schema,
    PluginUiReadComposerRequestV1Schema,
    PluginUiPickComposerMediaRequestV1Schema,
    PluginUiPickComposerMediaResultV1Schema,
    PluginUiPublishCurrentUiContextRequestV1Schema,
    PluginUiReleaseComposerContentRequestV1Schema,
    PluginUiReplacePageLocationRequestV1Schema,
    PluginUiReplacePageLocationResultV1Schema,
    PluginUiSetComposerDecorationsRequestV1Schema,
    PluginUiSelectActionInputRequestV1Schema,
    describePluginUiSelectActionInputRefusalV1,
    PluginUiSelectActionInputResultV1Schema,
    PluginUiWatchComposerRequestV1Schema,
    PluginUiReadSessionRequestV1Schema,
    PluginUiReadMachineDisplayNameRequestV1Schema,
    PluginUiReadMachineDisplayNameResultV1Schema,
    PluginUiRevealSessionInputRequestV1Schema,
    PluginUiReadSessionResultV1Schema,
    PluginUiReadStoredImageRequestV1Schema,
    PluginUiReadStoredImageResultV1Schema,
    PluginUiRespondToSessionPermissionRequestV1Schema,
    PluginUiRespondToSessionPermissionResultV1Schema,
    PluginUiWatchSessionRequestV1Schema,
    PluginUiWatchLiveStreamRequestV1Schema,
    ComposerDecorationResultV1Schema,
    ComposerFocusResultV1Schema,
    ComposerReadResultV1Schema,
    ComposerSnapshotV1Schema,
    ComposerTransactionResultV1Schema,
    type PluginUiHostApiRequestMethodV1,
    type PluginUiHostApiRequestEnvelopeV1,
    type PluginUiHostMethodV1,
    type PluginUiJsonValueV1,
    type PluginUiResourceSubscriptionEventV1,
    type PluginUiResourceSubscriptionRequestV1,
    type PluginUiWatchComposerRequestV1,
    type PluginUiWatchSessionRequestV1,
    type PluginUiSurfaceContextV1,
} from '@happier-dev/protocol/plugins/ui';
import { FilesystemDownloadOutputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { randomUUID } from '@/platform/randomUUID';
import {
    OpenableContentReadResultV1Schema,
    OpenableContentSaveResultV1Schema,
    OpenableContentStatResultV1Schema,
} from '@happier-dev/protocol/plugins/openableContent';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginUiPresenceLocationV1Schema, PluginUiPresenceSnapshotV1Schema, PluginUiWatchPresenceRequestV1Schema,
    type PluginUiPresenceSnapshotV1, type PluginUiWatchPresenceRequestV1 } from '@happier-dev/protocol/plugins/ui';
import { PluginUiCurrentUiActionResultV1Schema, type PluginUiCurrentUiActionResultV1 } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import type {
    PluginUiHostApi,
    PluginUiActionExecutionOptions,
    ResourceContent,
    SurfaceContext,
    ComposerSnapshotV1,
} from '@happier-dev/plugin-sdk/ui';
import {
    PluginError,
    type JsonValue,
    type PluginCancellationOptions,
    type PluginReference,
} from '@happier-dev/plugin-sdk';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';
import { loadPluginUiHostSupport } from '../hostApi/loadPluginUiHostSupport';

import { resolveNegotiatedPluginSurfaceHostApiMethods } from '../hostApi/negotiatedMethods';
import { createPluginUiHostSubscriptionRegistry } from '../hostApi/subscriptions';
import {
    createPluginSurfaceHostApiPluginErrorData,
    settlePluginSurfaceHostApiRequest,
    type PluginSurfaceHostApiRequestOptions,
} from '../surfaces/createPluginSurfaceHostApi';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readActionFailureDetails } from '@/components/plugins/surfaces/actionFailure';
import { decodeBase64 } from '@/encryption/base64';
import { createSelectedActionInputCustody } from '../hostApi/selectedActionInputCustody';
import { recordPluginActionControlPlacement } from '@/components/plugins/surfaces/pluginSurfaceActionControls';

export type PluginReactNativeHostApiRequestHandler = (
    request: PluginUiHostApiRequestEnvelopeV1,
    options?: PluginSurfaceHostApiRequestOptions,
) => PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1>;

type PluginReactNativeHostRequestSubscription = Readonly<{
    subscriptionId: string;
    admittedDigest?: string;
    initialSnapshot?: ResourceContent;
    initialActionResult?: PluginUiJsonValueV1;
    dispose: () => Promise<void>;
}>;

/**
 * Host-private request transport for the canonical author API. Its
 * `requestSurface` is the controller dispatch envelope, not a public renderer
 * context or a second source of author-visible surface facts.
 */
type PluginReactNativeHostRequestTransport = Readonly<{
    watchOpenableContent: (ref: import('@happier-dev/protocol/plugins/openableContent').OpenableContentRefV1, listener: () => void,
        options?: PluginSurfaceHostApiRequestOptions) => Promise<PluginReactNativeHostRequestSubscription>;
    watchPresence: (payload: PluginUiWatchPresenceRequestV1, listener: (snapshot: PluginUiPresenceSnapshotV1) => void,
        options?: PluginSurfaceHostApiRequestOptions) => Promise<PluginReactNativeHostRequestSubscription>;
    watchCurrentUiAction: (subscriptionId: string, listener: (result: PluginUiCurrentUiActionResultV1) => void,
        options?: PluginSurfaceHostApiRequestOptions) => Promise<PluginReactNativeHostRequestSubscription>;
    actionControl: (payload: Extract<import('@happier-dev/protocol/plugins/ui').PluginUiActionControlRequestV1, { kind: 'bind' }>, listener: (event: unknown, subscriptionId: string) => void, onRetire: () => void, options?: PluginSurfaceHostApiRequestOptions) => Promise<PluginReactNativeHostRequestSubscription>;
    watchEntityDragDrop: (payload: import('@happier-dev/protocol/plugins/ui').PluginUiWatchEntityDragDropRequestV1 & Readonly<{ subscriptionId: string }>, listener: (state: import('@happier-dev/protocol/plugins/ui').PluginUiEntityDragDropStateV1) => void, options?: PluginSurfaceHostApiRequestOptions) => Promise<PluginReactNativeHostRequestSubscription>;
    watchLiveStream: (payload: import('@happier-dev/protocol/plugins/ui').PluginUiWatchLiveStreamRequestV1,
        listener: (event: PluginUiResourceSubscriptionEventV1) => void,
        options?: PluginSurfaceHostApiRequestOptions) => Promise<PluginReactNativeHostRequestSubscription>;
    request: (
        method: PluginUiHostApiRequestMethodV1,
        payload?: PluginUiJsonValueV1,
        options?: PluginSurfaceHostApiRequestOptions,
        onIssued?: (requestId: string) => void,
    ) => Promise<PluginUiJsonValueV1 | undefined>;
    watchResource: (
        payload: PluginUiResourceSubscriptionRequestV1,
        listener: (event: PluginUiResourceSubscriptionEventV1) => void,
        options?: PluginSurfaceHostApiRequestOptions,
    ) => Promise<PluginReactNativeHostRequestSubscription>;
    /** A Session watch rides the same invalidation-signal lifecycle as a Resource watch. */
    watchSession: (
        payload: PluginUiWatchSessionRequestV1 & Readonly<{ subscriptionId: string }>,
        listener: (event: PluginUiResourceSubscriptionEventV1) => void,
        options?: PluginSurfaceHostApiRequestOptions,
    ) => Promise<PluginReactNativeHostRequestSubscription>;
    watchComposer: (
        payload: PluginUiWatchComposerRequestV1 & Readonly<{ subscriptionId: string }>,
        listener: (snapshot: ComposerSnapshotV1) => void,
        options?: PluginSurfaceHostApiRequestOptions,
    ) => Promise<PluginReactNativeHostRequestSubscription>;
    acquireComposerInputLock: (
        payload: PluginUiJsonValueV1 & Readonly<{ subscriptionId: string }>,
        options?: PluginSurfaceHostApiRequestOptions,
    ) => Promise<PluginReactNativeHostRequestSubscription>;
    publishSubscriptionEvent: (event: PluginUiResourceSubscriptionEventV1) => boolean;
    publishComposerSubscriptionEvent: (input: Readonly<{
        subscriptionId: string;
        snapshot: ComposerSnapshotV1;
    }>) => boolean;
    dispose: () => void;
}>;

function createHostApiError(
    code: string,
    diagnostics: readonly string[] = [],
    message?: string,
    metadata?: Pick<import('@happier-dev/protocol/plugins/ui').PluginUiHostApiErrorPayloadV1, 'layer' | 'phase' | 'retryable' | 'details' | 'requestId' | 'actionHandlerInvocation'>,
): PluginError {
    const data = createPluginSurfaceHostApiPluginErrorData(code, diagnostics, message, metadata);
    return data.actionHandlerInvocation === 'notStarted'
        ? createPluginActionHandlerNotStartedError(data) : new PluginError(data);
}

function throwHostApiError(
    code: string,
    diagnostics: readonly string[] = [],
    message?: string,
): never {
    throw createHostApiError(code, diagnostics, message);
}

function createRequestEnvelope(input: Readonly<{
    requestId: string;
    surface: PluginUiSurfaceContextV1;
    method: PluginUiHostApiRequestMethodV1;
    payload?: PluginUiJsonValueV1;
}>): PluginUiHostApiRequestEnvelopeV1 {
    const envelope: PluginUiHostApiRequestEnvelopeV1 = {
        version: 1,
        requestId: input.requestId,
        surface: input.surface,
        method: input.method,
        ...(input.payload !== undefined ? { payload: input.payload } : {}),
    };
    const parsed = PluginUiHostApiRequestEnvelopeV1Schema.safeParse(envelope);
    if (!parsed.success) {
        throwHostApiError('invalid_payload');
    }
    return envelope;
}

function createPluginReactNativeHostRequestTransport(params: Readonly<{
    requestSurface: PluginUiSurfaceContextV1;
    handleRequest: PluginReactNativeHostApiRequestHandler;
    isRequestSurfaceCurrent?: (surface: PluginUiSurfaceContextV1) => boolean;
}>): PluginReactNativeHostRequestTransport {
    const resourceListeners = new Map<string, (event: PluginUiResourceSubscriptionEventV1) => void>();
    const settledResourceSubscriptionIds = new Set<string>();
    const composerListeners = new Map<string, (snapshot: ComposerSnapshotV1) => void>();
    const settledComposerSubscriptionIds = new Set<string>();
    let disposed = false;
    // Mount authority stays in the envelope's surface/currentness owner. Root
    // Actions reuse this opaque correlation field with their bounded budget.
    const createRequestId = randomUUID;
    const subscriptions = createPluginUiHostSubscriptionRegistry({
        deliverSubscriptionEvent: (event) => {
            resourceListeners.get(event.subscriptionId)?.(event);
        },
        deliverSubscriptionValue: ({ subscriptionId, value }) => {
            const parsed = ComposerSnapshotV1Schema.safeParse(value);
            if (parsed.success) composerListeners.get(subscriptionId)?.(parsed.data);
        },
    });

    function assertActive(): void {
        if (disposed || params.isRequestSurfaceCurrent?.(params.requestSurface) === false) {
            throwHostApiError('stale_surface');
        }
    }

    /**
     * The direct RN/RNW carrier has no cancellation wire. Caller withdrawal
     * therefore settles this carrier immediately — for EVERY signal-accepting
     * request, with no per-method allowlist — while the mounted handler may
     * finish its own work in the background. A response that wins the race
     * stays authoritative; a later response after withdrawal is inert. The
     * signal still travels beside the request, so a handler holding something
     * in front of the user (a confirmation dialog) can retire it and never
     * report the withdrawal as a user decision.
     */
    function settleWithCallerCancellation<T>(
        settlement: Promise<T>,
        signal: AbortSignal | undefined,
    ): Promise<T> {
        if (!signal) return settlement;
        if (signal.aborted) {
            return Promise.reject(createHostApiError('unavailable', ['aborted'], undefined,
                { layer: 'transport', phase: 'settlement', retryable: false }));
        }
        let removeAbortListener: (() => void) | undefined;
        const cancellation = new Promise<never>((_resolve, reject) => {
            const onAbort = () => reject(createHostApiError('unavailable', ['aborted'], undefined,
                { layer: 'transport', phase: 'settlement', retryable: false }));
            removeAbortListener = () => signal.removeEventListener('abort', onAbort);
            signal.addEventListener('abort', onAbort, { once: true });
        });
        return Promise.race([settlement, cancellation]).finally(() => {
            removeAbortListener?.();
        });
    }

    /**
     * Establishment methods whose settlement is a host-RESOURCE lease rather
     * than an author-visible result. Their post-establishment currentness — and
     * the exact late-admission host cleanup it owes — is owned by the
     * subscription establishment paths below, so the plain-request settlement
     * rule in `request` deliberately leaves them to that owner. This is the
     * Protocol's canonical subscription family, not a second list.
     */
    const subscriptionEstablishmentMethods = new Set<PluginUiHostApiRequestMethodV1>(
        PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1,
    );

    async function request(
        rawMethod: PluginUiHostApiRequestMethodV1,
        payload?: PluginUiJsonValueV1,
        options?: PluginSurfaceHostApiRequestOptions,
        onIssued?: (requestId: string) => void,
    ): Promise<PluginUiJsonValueV1 | undefined> {
        const parsedMethod = PluginUiHostApiRequestMethodV1Schema.safeParse(rawMethod);
        if (!parsedMethod.success) {
            throwHostApiError('unsupported_method');
        }
        const method = parsedMethod.data;
        if (method === 'context') {
            assertActive();
            return params.requestSurface;
        }
        assertActive();
        throwIfAborted(options?.signal);
        const envelope = createRequestEnvelope({
            requestId: options?.requestId ?? createRequestId(),
            surface: params.requestSurface,
            method,
            ...(payload !== undefined ? { payload } : {}),
        });
        onIssued?.(envelope.requestId);

        const settlement = settlePluginSurfaceHostApiRequest(
            envelope,
            () => params.handleRequest(envelope, options),
        );
        const submittedControl = method === 'actionControl' && payload !== null && typeof payload === 'object'
            && 'kind' in payload && payload.kind === 'prepared';
        // The prepared request carries an explicit Stop to the mounted owner. Keep
        // its receipt so the control can present the operation's terminal result.
        const response = await (submittedControl || subscriptionEstablishmentMethods.has(method)
            && (method !== 'actionControl' || options?.actionControlSubscription !== undefined)
            ? settlement
            : settleWithCallerCancellation(settlement, options?.signal));
        // Admission (`assertActive` above, then the mounted owner) is the one
        // currentness decision. Once the owner settled admitted finite work,
        // that outcome is delivered even when the effect's own consequence tore
        // this carrier down (opening New Session unmounts its requester); only
        // the caller's withdrawal, settled by the race above, replaces it.
        // Subscription establishment owns its own late-lease cleanup.
        if (response.kind === 'error') {
            throw createHostApiError(response.payload.code, response.payload.diagnostics, response.payload.message,
                { ...response.payload, requestId: response.payload.requestId ?? response.requestId });
        }
        return response.payload;
    }

    async function disposeSettledHostResource(subscriptionId: string): Promise<void> {
        const disposePayload = PluginUiDisposeHostResourceRequestV1Schema.parse({
            subscriptionId,
        });
        const envelope = createRequestEnvelope({
            requestId: createRequestId(),
            surface: params.requestSurface,
            method: 'disposeHostResource',
            payload: disposePayload,
        });
        try {
            await params.handleRequest(envelope);
        } catch {
            // Surface retirement remains authoritative even when host cleanup fails.
        }
    }

    async function watchResource(
        payload: PluginUiResourceSubscriptionRequestV1,
        listener: (event: PluginUiResourceSubscriptionEventV1) => void,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginReactNativeHostRequestSubscription> {
        const parsedPayload = PluginUiResourceSubscriptionRequestV1Schema.safeParse(payload);
        if (!parsedPayload.success) {
            throwHostApiError('invalid_payload');
        }
        return await establishInvalidationSubscription(
            'watchResource',
            parsedPayload.data.subscriptionId,
            parsedPayload.data,
            listener,
            options,
        );
    }

    async function watchSession(
        payload: PluginUiWatchSessionRequestV1 & Readonly<{ subscriptionId: string }>,
        listener: (event: PluginUiResourceSubscriptionEventV1) => void,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginReactNativeHostRequestSubscription> {
        const parsedPayload = PluginUiWatchSessionRequestV1Schema.safeParse({
            sessionId: payload.sessionId,
            ...(payload.includeActivity === undefined ? {} : { includeActivity: payload.includeActivity }),
            ...(payload.includeWaitingAnswer ? { includeWaitingAnswer: payload.includeWaitingAnswer } : {}),
            ...(payload.includeArchivedStop ? { includeArchivedStop: payload.includeArchivedStop } : {}),
            ...(payload.taskClaimRunIds?.length ? { taskClaimRunIds: payload.taskClaimRunIds } : {}),
        });
        const subscriptionId = payload.subscriptionId.trim();
        if (!parsedPayload.success || !subscriptionId) {
            throwHostApiError('invalid_payload');
        }
        return await establishInvalidationSubscription(
            'watchSession',
            subscriptionId,
            { subscriptionId, ...parsedPayload.data },
            listener,
            options,
        );
    }

    /**
     * The one invalidation-signal establishment lifecycle. Resource and
     * Session watches differ only in their request payload; registry
     * bookkeeping, late-admission custody and `disposeHostResource`
     * retirement are shared.
     */
    async function establishInvalidationSubscription(
        method: Extract<PluginUiHostApiRequestMethodV1, 'watchResource' | 'watchSession' | 'watchLiveStream'>,
        subscriptionId: string,
        requestPayload: PluginUiJsonValueV1,
        listener: (event: PluginUiResourceSubscriptionEventV1) => void,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginReactNativeHostRequestSubscription> {
        // Register before opening the host watch. Its pump may publish as soon
        // as the daemon accepts the subscription; registering after awaiting
        // the response would silently drop that first invalidation.
        resourceListeners.set(subscriptionId, listener);
        subscriptions.register({
            surface: params.requestSurface,
            subscriptionId,
        });
        let locallyRetired = false;
        const retirePendingSubscription = () => {
            if (locallyRetired) return;
            locallyRetired = true;
            resourceListeners.delete(subscriptionId);
            settledResourceSubscriptionIds.delete(subscriptionId);
            subscriptions.dispose({
                surface: params.requestSurface,
                subscriptionId,
            });
        };
        if (options?.signal?.aborted) {
            retirePendingSubscription();
            throwHostApiError('unavailable', ['aborted']);
        }
        const abortSignal = options?.signal;
        let abandoned = false;
        let removeAbortListener: (() => void) | undefined;
        const abortPromise = abortSignal
            ? new Promise<never>((_resolve, reject) => {
                const onAbort = () => {
                    abandoned = true;
                    retirePendingSubscription();
                    reject(createHostApiError('unavailable', ['aborted']));
                };
                removeAbortListener = () => abortSignal.removeEventListener('abort', onAbort);
                abortSignal.addEventListener('abort', onAbort, { once: true });
            })
            : undefined;
        const establishment = request(method, requestPayload, options);
        let established: PluginUiJsonValueV1 | undefined;
        try {
            established = await (abortPromise
                ? Promise.race([establishment, abortPromise])
                : establishment);
        } catch (error) {
            removeAbortListener?.();
            retirePendingSubscription();
            if (abandoned) {
                // The outer establishment owner settles caller withdrawal
                // promptly. If the mounted owner admits the lease afterwards,
                // retire that exact late acknowledgement only after it exists;
                // disposing before admission can be a no-op and leak the lease.
                void establishment.then(
                    () => disposeSettledHostResource(subscriptionId),
                    () => undefined,
                ).catch(() => undefined);
            }
            throw error;
        }
        removeAbortListener?.();
        const admission = method === 'watchResource'
            ? (await loadPluginUiHostSupport()).decodePluginUiResourceWatchAdmission(
                established,
                subscriptionId,
                (bytesBase64) => decodeBase64(bytesBase64, 'base64'),
                options?.selectedActionInput !== undefined,
            )
            : {};
        if (
            disposed
            || params.isRequestSurfaceCurrent?.(params.requestSurface) === false
            || options?.signal?.aborted
        ) {
            retirePendingSubscription();
            await disposeSettledHostResource(subscriptionId);
            if (options?.signal?.aborted) {
                throwHostApiError('unavailable', ['aborted']);
            }
            throwHostApiError('stale_surface');
        }
        settledResourceSubscriptionIds.add(subscriptionId);

        return Object.freeze({
            subscriptionId,
            ...admission,
            dispose: async () => {
                retirePendingSubscription();
                await disposeSettledHostResource(subscriptionId);
            },
        });
    }

    async function establishComposerHostResource(
        method: Extract<PluginUiHostApiRequestMethodV1, 'watchComposer' | 'acquireComposerInputLock'>,
        payload: PluginUiJsonValueV1 & Readonly<{ subscriptionId: string }>,
        listener?: (snapshot: ComposerSnapshotV1) => void,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginReactNativeHostRequestSubscription> {
        if (options?.signal?.aborted) {
            throwHostApiError('unavailable', ['aborted']);
        }
        const abortSignal = options?.signal;
        let locallyRetired = false;
        const retirePendingSubscription = () => {
            if (locallyRetired) return;
            locallyRetired = true;
            composerListeners.delete(payload.subscriptionId);
            settledComposerSubscriptionIds.delete(payload.subscriptionId);
            subscriptions.dispose({
                surface: params.requestSurface,
                subscriptionId: payload.subscriptionId,
            });
        };
        // Register before the host confirms establishment. The mounted document
        // may publish its current Composer snapshot synchronously with that
        // acknowledgement; registering afterwards would lose that first value.
        if (listener) composerListeners.set(payload.subscriptionId, listener);
        subscriptions.register({
            surface: params.requestSurface,
            subscriptionId: payload.subscriptionId,
        });
        let abandoned = false;
        let removeAbortListener: (() => void) | undefined;
        const abortPromise = abortSignal
            ? new Promise<never>((_resolve, reject) => {
                const onAbort = () => {
                    abandoned = true;
                    retirePendingSubscription();
                    reject(createHostApiError('unavailable', ['aborted']));
                };
                removeAbortListener = () => abortSignal.removeEventListener('abort', onAbort);
                abortSignal.addEventListener('abort', onAbort, { once: true });
            })
            : undefined;
        const establishment = request(method, payload, options);
        try {
            await (abortPromise
                ? Promise.race([establishment, abortPromise])
                : establishment);
        } catch (error) {
            removeAbortListener?.();
            retirePendingSubscription();
            if (abandoned) {
                // Same late-admission custody as the Resource watch: the
                // caller settles promptly, then an admitted host lease is
                // disposed only after its acknowledgement exists.
                void establishment.then(
                    () => disposeSettledHostResource(payload.subscriptionId),
                    () => undefined,
                ).catch(() => undefined);
            }
            throw error;
        }
        removeAbortListener?.();
        if (
            disposed
            || params.isRequestSurfaceCurrent?.(params.requestSurface) === false
            || options?.signal?.aborted
        ) {
            retirePendingSubscription();
            await disposeSettledHostResource(payload.subscriptionId);
            if (options?.signal?.aborted) {
                throwHostApiError('unavailable', ['aborted']);
            }
            throwHostApiError('stale_surface');
        }
        settledComposerSubscriptionIds.add(payload.subscriptionId);
        return Object.freeze({
            subscriptionId: payload.subscriptionId,
            dispose: async () => {
                retirePendingSubscription();
                await disposeSettledHostResource(payload.subscriptionId);
            },
        });
    }

    async function watchComposer(
        payload: PluginUiWatchComposerRequestV1 & Readonly<{ subscriptionId: string }>,
        listener: (snapshot: ComposerSnapshotV1) => void,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginReactNativeHostRequestSubscription> {
        const parsedPayload = PluginUiWatchComposerRequestV1Schema.safeParse({ ref: payload.ref });
        if (!parsedPayload.success || !payload.subscriptionId.trim()) {
            throwHostApiError('invalid_payload');
        }
        return await establishComposerHostResource(
            'watchComposer',
            { subscriptionId: payload.subscriptionId, ...parsedPayload.data },
            listener,
            options,
        );
    }

    async function acquireComposerInputLock(
        payload: PluginUiJsonValueV1 & Readonly<{ subscriptionId: string }>,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginReactNativeHostRequestSubscription> {
        if (!payload.subscriptionId.trim()) throwHostApiError('invalid_payload');
        return await establishComposerHostResource('acquireComposerInputLock', payload, undefined, options);
    }

    return Object.freeze({
        request,
        actionControl: async (payload, listener, onRetire, options) => {
            let active = true;
            let release: (() => void) | undefined;
            const retire = () => { if (!active) return; active = false; onRetire(); release?.(); };
            subscriptions.register({ surface: params.requestSurface, subscriptionId: payload.subscriptionId,
                release: retire, deliverValue: value => listener(value, payload.subscriptionId) });
            try {
                await request('actionControl', payload, { ...options, actionControlSubscription: {
                    retain: value => { if (active) release = value; else value(); },
                    publish: event => { subscriptions.publishValue(params.requestSurface, {
                        subscriptionId: payload.subscriptionId, value: PluginUiJsonValueV1Schema.parse(event),
                    }); },
                } });
            } catch (error) { subscriptions.dispose({ surface: params.requestSurface, subscriptionId: payload.subscriptionId }); throw error; }
            return { subscriptionId: payload.subscriptionId,
                dispose: async () => { subscriptions.dispose({ surface: params.requestSurface, subscriptionId: payload.subscriptionId }); } };
        },
        watchOpenableContent: async (ref, listener, options) => {
            const subscriptionId = randomUUID();
            const subscription = subscriptions.registerValue(params.requestSurface, subscriptionId, listener);
            try {
                await request('watchOpenableContent', { ref }, { ...options, openableContentSubscription: {
                    retain: subscription.retain,
                    publish: () => subscription.publish('invalidated'),
                } });
            } catch (error) { subscription.dispose(); throw error; }
            return { subscriptionId, dispose: async () => { subscription.dispose(); } };
        },
        watchEntityDragDrop: async (payload, listener, options) => {
            const subscription = subscriptions.registerValue(params.requestSurface, payload.subscriptionId,
                value => listener(PluginUiEntityDragDropStateV1Schema.parse(value)));
            try {
                await request('watchEntityDragDrop', payload, { ...options, entityDragDropSubscription: subscription });
            } catch (error) { subscription.dispose(); throw error; }
            return { subscriptionId: payload.subscriptionId, dispose: async () => { subscription.dispose(); } };
        },
        watchPresence: async (payload, listener, options) => {
            const parsed = PluginUiWatchPresenceRequestV1Schema.safeParse(payload);
            if (!parsed.success) throwHostApiError('invalid_payload');
            const subscription = subscriptions.registerValue(params.requestSurface, parsed.data.subscriptionId,
                value => listener(PluginUiPresenceSnapshotV1Schema.parse(value)));
            try {
                await request('watchPresence', parsed.data, { ...options, presenceSubscription: subscription });
            } catch (error) { subscription.dispose(); throw error; }
            return { subscriptionId: parsed.data.subscriptionId, dispose: async () => { subscription.dispose(); } };
        },
        watchCurrentUiAction: async (subscriptionId, listener, options) => {
            const subscription = subscriptions.registerValue(params.requestSurface, subscriptionId,
                value => listener(PluginUiCurrentUiActionResultV1Schema.parse(value)));
            try {
                await request('watchCurrentUiAction', { subscriptionId }, { ...options, currentUiActionSubscription: subscription });
            } catch (error) { subscription.dispose(); throw error; }
            return { subscriptionId, dispose: async () => { subscription.dispose(); } };
        },
        watchResource,
        watchSession,
        watchLiveStream: async (payload, listener, options) => {
            const parsed = PluginUiWatchLiveStreamRequestV1Schema.safeParse(payload);
            if (!parsed.success) throwHostApiError('invalid_payload');
            return await establishInvalidationSubscription('watchLiveStream', parsed.data.subscriptionId, parsed.data, listener, options);
        },
        watchComposer,
        acquireComposerInputLock,
        publishSubscriptionEvent: (event) => subscriptions.publish(params.requestSurface, event),
        publishComposerSubscriptionEvent: (input) => {
            const parsed = ComposerSnapshotV1Schema.safeParse(input.snapshot);
            if (!parsed.success) return false;
            return subscriptions.publishValue(params.requestSurface, {
                subscriptionId: input.subscriptionId,
                value: parsed.data,
            });
        },
        dispose: () => {
            const activeSubscriptionIds = [
                ...new Set([...settledResourceSubscriptionIds, ...settledComposerSubscriptionIds]),
            ];
            disposed = true;
            resourceListeners.clear();
            settledResourceSubscriptionIds.clear();
            composerListeners.clear();
            settledComposerSubscriptionIds.clear();
            subscriptions.disposeSurface(params.requestSurface);
            for (const subscriptionId of activeSubscriptionIds) {
                void disposeSettledHostResource(subscriptionId);
            }
        },
    });
}

export type CanonicalPluginReactNativeHostApiAdapter = Readonly<{
    api: PluginUiHostApi;
    /** Renderer reads the same current snapshot as public context/watchContext. */
    getSurfaceContext: () => SurfaceContext;
    subscribeSurfaceContext: (listener: () => void) => () => void;
    /**
     * EU-4b: deliver one live resource invalidation into the ONE subscription
     * registry this adapter already owns. `PluginSurfaceHost` connects the
     * mount's invalidation sink here; nothing else publishes, and no second
     * registry exists.
     */
    publishResourceSubscriptionEvent: (event: PluginUiResourceSubscriptionEventV1) => boolean;
    /** Deliver one exact Composer snapshot through this mount's existing subscription lifecycle. */
    publishComposerSubscriptionEvent: (input: Readonly<{
        subscriptionId: string;
        snapshot: ComposerSnapshotV1;
    }>) => boolean;
    /**
     * The mount's context producer (UI-D03). `PluginSurfaceHost` calls this when
     * locale, theme, contrast, text scale, motion, screen-reader state or safe
     * areas change, and every established `watchContext` subscriber receives it
     * in order. An identical snapshot is not republished.
     */
    pushSurfaceContext: (surface: SurfaceContext) => void;
    /** Fence this exact adapter before permanent cleanup can notify observers. */
    retire: () => void;
    isCurrent: () => boolean;
    dispose: () => void;
}>;

/**
 * The canonical React Native transport's factual method set (UI-D02/UI-D03).
 *
 * `context` and `watchContext` are both answered by the adapter from the ONE
 * mount-owned surface fact — the snapshot for the read, the push producer for
 * the subscription — so a mount that owns a valid surface serves both. Every
 * other method needs an installed host request handler. A mount whose surface
 * snapshot did not validate installs nothing at all and therefore advertises
 * nothing, including `watchContext`.
 *
 * This is a transport projection of `PLUGIN_UI_HOST_METHODS_V1`, not a second
 * vocabulary: the tuple stays the only place a method name is declared. The
 * rule itself lives in `../hostApi/negotiatedMethods.ts` because the hosted-web
 * transport applies exactly the same one; this mount is simply the transport
 * that can always push, being in-process.
 */
export function resolveCanonicalPluginReactNativeHostApiMethods(
    installedMethods: readonly PluginUiHostMethodV1[],
): readonly PluginUiHostMethodV1[] {
    return resolveNegotiatedPluginSurfaceHostApiMethods({
        installedMethods,
        canPushToSurface: true,
    });
}

function canonicalReferencePayload(reference: string | Readonly<{ pluginId: string; localId: string }>): PluginUiJsonValueV1 {
    return typeof reference === 'string'
        ? reference
        : { pluginId: reference.pluginId, localId: reference.localId };
}

function canonicalResourceReferencePayload(reference: Parameters<PluginUiHostApi['watchResource']>[0]): PluginUiJsonValueV1 {
    const parsed = PluginUiResourceSubscriptionTargetV1Schema.safeParse(reference);
    if (!parsed.success) throwHostApiError('invalid_payload', ['resource_reference_invalid']);
    return parsed.data;
}

type PublicResourceSubscriptionListener = Parameters<PluginUiHostApi['watchResource']>[1];

/** Authors receive watched pages as bytes, exactly as the hosted SDK client decodes them. */
function deliverDecodedResourceSubscriptionEvents(
    listener: PublicResourceSubscriptionListener,
): (event: PluginUiResourceSubscriptionEventV1) => void {
    return (event) => {
        if (event.kind !== 'pages') return listener(event);
        listener({ ...event, pages: event.pages.map(({ bytesBase64, ...page }) => ({
            ...page, bytes: decodeBase64(bytesBase64, 'base64'),
        })) });
    };
}

function throwIfAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
        throwHostApiError('unavailable', ['aborted']);
    }
}

async function readCanonicalResource(value: PluginUiJsonValueV1 | undefined): Promise<ResourceContent> {
    const { decodePluginUiResourceContent } = await loadPluginUiHostSupport();
    const decoded = decodePluginUiResourceContent(
        value,
        (bytesBase64) => decodeBase64(bytesBase64, 'base64'),
    );
    if (!decoded.ok) throwHostApiError('invalid_payload', [decoded.diagnostic]);
    return decoded.value;
}

function readCanonicalOpenableContentStat(value: PluginUiJsonValueV1 | undefined) {
    const parsed = OpenableContentStatResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throwHostApiError('invalid_payload', ['openable_content_stat_response_invalid']);
    }
    return parsed.data;
}

function readCanonicalOpenableContentRead(value: PluginUiJsonValueV1 | undefined) {
    const parsed = OpenableContentReadResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throwHostApiError('invalid_payload', ['openable_content_read_response_invalid']);
    }
    return parsed.data;
}

function readCanonicalActiveComposer(value: PluginUiJsonValueV1 | undefined) {
    const parsed = PluginUiActiveComposerResultV1Schema.safeParse(value);
    if (!parsed.success) throwHostApiError('invalid_payload', ['active_composer_response_invalid']);
    return parsed.data;
}

function readCanonicalComposer(value: PluginUiJsonValueV1 | undefined) {
    const parsed = ComposerReadResultV1Schema.safeParse(value);
    if (!parsed.success) throwHostApiError('invalid_payload', ['read_composer_response_invalid']);
    return parsed.data;
}

function readCanonicalComposerTransaction(value: PluginUiJsonValueV1 | undefined) {
    const parsed = ComposerTransactionResultV1Schema.safeParse(value);
    if (!parsed.success) throwHostApiError('invalid_payload', ['apply_composer_response_invalid']);
    return parsed.data;
}

function readCanonicalComposerFocus(value: PluginUiJsonValueV1 | undefined) {
    const parsed = ComposerFocusResultV1Schema.safeParse(value);
    if (!parsed.success) throwHostApiError('invalid_payload', ['focus_composer_response_invalid']);
    return parsed.data;
}

function readCanonicalComposerDecorations(value: PluginUiJsonValueV1 | undefined) {
    const parsed = ComposerDecorationResultV1Schema.safeParse(value);
    if (!parsed.success) throwHostApiError('invalid_payload', ['set_composer_decorations_response_invalid']);
    return parsed.data;
}

function readCanonicalComposerMediaHandle(value: PluginUiJsonValueV1 | undefined) {
    const parsed = PluginUiPickComposerMediaResultV1Schema.safeParse(value);
    if (!parsed.success) throwHostApiError('invalid_payload', ['pick_composer_media_response_invalid']);
    return parsed.data;
}

function readCanonicalComposerContentInspection(value: PluginUiJsonValueV1 | undefined) {
    const parsed = PluginUiInspectComposerContentResultV1Schema.safeParse(value);
    if (!parsed.success) throwHostApiError('invalid_payload', ['inspect_composer_content_response_invalid']);
    try {
        return Object.freeze({
            offset: parsed.data.offset,
            bytes: decodeBase64(parsed.data.bytesBase64, 'base64'),
            eof: parsed.data.eof,
        });
    } catch {
        throwHostApiError('invalid_payload', ['inspect_composer_content_bytes_invalid']);
    }
}

/**
 * Canonical public SDK adapter for generated renderer artifacts. The request
 * transport above is host-private plumbing, not an alternate public API.
 *
 * UI-D02: `installedMethods` is the mount's factual host-method set (see
 * `resolveInstalledPluginSurfaceHostMethods`). `version().methods` is that set
 * intersected with what this adapter implements — never a constant — and calling
 * a method outside it fails with a typed `unsupported_method` instead of
 * dispatching into a host that cannot serve it.
 *
 * **What `PluginCancellationOptions` means here**, decided once for every member
 * rather than per method:
 *
 * - `context` / `watchContext` settle from mount-owned facts with nothing
 *   awaited, so the entry check IS the whole window;
 * - EVERY in-flight request call settles caller withdrawal promptly at the one
 *   request carrier — no per-method allowlist — and a mounted-handler response
 *   that loses that race is inert; the signal still travels beside the request,
 *   so a handler holding something in front of the user (`confirm`) retires it
 *   and never reports the withdrawal as a user decision;
 * - a host settlement that wins before withdrawal stays authoritative;
 *   cancellation does not promise to roll back a host effect;
 * - finite work keeps its admitted result across an authority change; physical
 *   disposal drops its late response. Subscription establishments keep their
 *   own establishment-currentness owner and exact late-lease cleanup.
 */
export function createCanonicalPluginReactNativeHostApiAdapter(params: Readonly<{
    surface: SurfaceContext;
    requestSurface: PluginUiSurfaceContextV1;
    handleRequest: PluginReactNativeHostApiRequestHandler;
    installedMethods: readonly PluginUiHostMethodV1[];
    /**
     * Reads the controller's current factual method set without replacing this
     * mount-scoped adapter when a daemon reconnects or temporarily revalidates.
     */
    getInstalledMethods?: () => readonly PluginUiHostMethodV1[];
    /**
     * Reads the controller's STRUCTURAL method set (`admissionMethods`), which
     * excludes transient availability narrowing. It is what separates a method
     * this mount can never serve from one it merely cannot serve right now;
     * without it every absence reads as a permanent capability verdict.
     */
    getAdmissionMethods?: () => readonly PluginUiHostMethodV1[];
    /** Consumes the mount controller's currentness fact; this adapter does not own it. */
    isCurrent?: () => boolean;
}>): CanonicalPluginReactNativeHostApiAdapter {
    let retired = false;
    let disposed = false;
    const lifetime = new AbortController();
    const isCurrent = () => !retired && !disposed && params.isCurrent?.() !== false;
    const transport = createPluginReactNativeHostRequestTransport({
        requestSurface: params.requestSurface,
        handleRequest: params.handleRequest,
        isRequestSurfaceCurrent: isCurrent,
    });
    // Derived from the canonical vocabulary so a method added to the owner and
    // to `PluginUiHostApi` is advertised here without touching this file.
    const resolveNegotiatedMethods = (): readonly PluginUiHostMethodV1[] =>
        resolveCanonicalPluginReactNativeHostApiMethods(
            params.getInstalledMethods?.() ?? params.installedMethods,
        );
    const resolveStructuralMethods = (): readonly PluginUiHostMethodV1[] =>
        resolveCanonicalPluginReactNativeHostApiMethods(
            params.getAdmissionMethods?.() ?? params.getInstalledMethods?.() ?? params.installedMethods,
        );
    let currentSurface = params.surface;
    const selectedInputs = createSelectedActionInputCustody();
    const contextWatchers = new Set<(surface: SurfaceContext) => void>();
    const disposables = new Set<() => void>();

    function assertDeliveryActive(signal?: AbortSignal): void {
        if (disposed) throwHostApiError('stale_surface');
        throwIfAborted(signal);
    }

    function assertActive(signal?: AbortSignal): void {
        if (!isCurrent()) {
            throwHostApiError('stale_surface');
        }
        assertDeliveryActive(signal);
    }

    function assertInstalled(method: PluginUiHostMethodV1): void {
        if (resolveNegotiatedMethods().includes(method)) return;
        // The bound host owns temporary availability and its target-specific
        // refusal. A structurally admitted call must reach that owner rather
        // than lose its reason to an adapter-local unavailable error.
        if (resolveStructuralMethods().includes(method)) return;
        throwHostApiError('unsupported_method', [`host_api_method_not_installed:${method}`]);
    }

    function assertComposerScopeSupported(ref: Parameters<PluginUiHostApi['readComposer']>[0]): void {
        if (ref.kind === 'discussion') assertInstalled('readDiscussionComposer');
    }

    async function readComposer(ref: Parameters<PluginUiHostApi['readComposer']>[0], options?: PluginCancellationOptions) {
        assertActive(options?.signal);
        const payload = PluginUiReadComposerRequestV1Schema.safeParse({ ref });
        if (!payload.success) throwHostApiError('invalid_payload');
        assertComposerScopeSupported(payload.data.ref);
        const method = payload.data.ref.kind === 'discussion' ? 'readDiscussionComposer' : 'readComposer';
        assertInstalled(method);
        return readCanonicalComposer(await transport.request(
            method, payload.data, options?.signal ? { signal: options.signal } : undefined,
        ));
    }

    /**
     * Admission for the two fire-and-forget members (`publishCurrentUiContext`,
     * `diagnostic`). They return nothing, acknowledge nothing and are called
     * from author effects and cleanups, so a synchronous throw there is not a
     * typed answer the author can act on: it unwinds React's commit and takes
     * the app down. A retired mount's publication is already void — the host
     * retired its slot synchronously — and a method the daemon has only
     * transiently withdrawn is re-advertised on recovery. Both are dropped,
     * exactly as the hosted-web client transport drops a failed request.
     * A method this mount can never serve still fails loudly as
     * `unsupported_method`: that is a capability verdict, not currentness.
     */
    function admitFireAndForget(method: PluginUiHostMethodV1): boolean {
        if (!isCurrent()) return false;
        if (resolveNegotiatedMethods().includes(method)) return true;
        if (resolveStructuralMethods().includes(method)) return false;
        throwHostApiError('unsupported_method', [`host_api_method_not_installed:${method}`]);
    }

    function disposable(dispose: () => void): Readonly<{ dispose: () => void }> {
        let active = true;
        const wrapped = () => {
            if (!active) return;
            active = false;
            disposables.delete(wrapped);
            dispose();
        };
        disposables.add(wrapped);
        return Object.freeze({ dispose: wrapped });
    }

    const writeClipboardImage: NonNullable<PluginUiHostApi['writeClipboardImage']> = async (pngBase64, options) => {
        assertActive(options?.signal);
        assertInstalled('writeClipboardImage');
        await transport.request('writeClipboardImage', { pngBase64 }, options?.signal ? { signal: options.signal } : undefined);
    };

    const saveOpenableContent: NonNullable<PluginUiHostApi['saveOpenableContent']> = async (request, options) => {
        assertActive(options?.signal);
        assertInstalled('saveOpenableContent');
        const result = await transport.request('saveOpenableContent', {
            ref: { kind: request.ref.kind, handle: request.ref.handle },
            expectedRevision: request.expectedRevision,
            base64: request.base64,
            as: request.as,
            ...(request.as === 'copy' && request.copyNameSuffix !== undefined
                ? { copyNameSuffix: request.copyNameSuffix } : {}),
        }, options?.signal ? { signal: options.signal } : undefined);
        assertDeliveryActive(options?.signal);
        const parsed = OpenableContentSaveResultV1Schema.safeParse(result);
        if (!parsed.success) throwHostApiError('invalid_payload', ['openable_content_save_response_invalid']);
        return parsed.data;
    };

    const openAssignmentStart: NonNullable<PluginUiHostApi['openAssignmentStart']> = async (options) => {
        assertActive(options?.signal);
        assertInstalled('openAssignmentStart');
        await transport.request('openAssignmentStart', undefined, options?.signal ? { signal: options.signal } : undefined);
    };
    // Subscription addresses, like request ids, are opaque wire correlation.
    // Mount/artifact/target identity stays in the admitted surface envelope;
    // embedding it here can exceed the daemon's existing subscription-id bound.
    const apiShape: PluginUiHostApi = {
        presentActionFailure: async (failure, options) => {
            assertActive(options?.signal);
            assertInstalled('presentActionFailure');
            const payload = PluginUiPresentActionFailureRequestV1Schema.parse(failure);
            return PluginUiActionFailurePresentationV1Schema.parse(await transport.request('presentActionFailure',
                projectNativeJsonValueForTransport({ ...payload, details: readActionFailureDetails(payload.details) }), options));
        },
        actionControl: async (control, controller, options) => {
            assertActive(options?.signal);
            assertInstalled('actionControl');
            const payload = PluginUiActionControlRequestV1Schema.safeParse({ kind: 'bind',
                subscriptionId: randomUUID(), ...control });
            if (!payload.success || payload.data.kind !== 'bind') throwHostApiError('invalid_payload');
            const bind = payload.data;
            const { createPluginUiActionControlBinding } = await loadPluginUiHostSupport();
            assertActive(options?.signal);
            const binding = await createPluginUiActionControlBinding({ controller,
                signal: options?.signal, withdrawalSignal: options?.withdrawalSignal, lifetimeSignal: lifetime.signal,
                subscribe: (listener, onRetire, signal) => transport.actionControl(bind, listener, onRetire, { signal }),
                request: (request, signal) => transport.request('actionControl', request, { signal }),
            });
            const owned = disposable(() => { void binding.dispose(); });
            const bound = Object.freeze({ update: binding.update, dispose: owned.dispose });
            // Same realm: the host draws this control where the author declares it.
            recordPluginActionControlPlacement(bound, bind.subscriptionId);
            return bound;
        },
        widgetArea: async (request, options) => {
            assertActive(options?.signal);
            assertInstalled('widgetArea');
            const payload = PluginUiWidgetAreaRequestV1Schema.safeParse(request);
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = PluginUiWidgetAreaResultV1Schema.safeParse(await transport.request('widgetArea', payload.data,
                options?.signal ? { signal: options.signal } : undefined));
            if (!result.success) throwHostApiError('invalid_payload');
            return result.data;
        },
        watchEntityDragDrop: async (request, listener, options) => {
            assertActive(options?.signal); assertInstalled('watchEntityDragDrop');
            const payload = PluginUiWatchEntityDragDropRequestV1Schema.parse(request);
            const subscription = await transport.watchEntityDragDrop({ ...payload, subscriptionId: randomUUID() }, listener, options);
            if (disposed || options?.signal?.aborted) { await subscription.dispose(); assertActive(options?.signal); }
            return disposable(() => { void subscription.dispose(); });
        },
        readEntityDragItem: async (request, options) => {
            assertActive(options?.signal); assertInstalled('readEntityDragItem');
            const payload = PluginUiReadEntityDragItemRequestV1Schema.safeParse(request);
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = PluginUiReadEntityDragItemResultV1Schema.safeParse(await transport.request('readEntityDragItem', payload.data, options?.signal ? { signal: options.signal } : undefined));
            if (!result.success) throwHostApiError('invalid_payload');
            return result.data;
        },
        updateEntityDragDrop: async (request, options) => {
            assertActive(options?.signal); assertInstalled('updateEntityDragDrop');
            const payload = PluginUiUpdateEntityDragDropRequestV1Schema.safeParse(request);
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = PluginUiUpdateEntityDragDropResultV1Schema.safeParse(await transport.request('updateEntityDragDrop', payload.data, options?.signal ? { signal: options.signal } : undefined));
            if (!result.success) throwHostApiError('invalid_payload');
            return result.data;
        },
        version: () => Object.freeze({
            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
            wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
            // This mount's structural contract is stable. Transient daemon
            // reachability is reported by assertInstalled as typed
            // `unavailable`, matching the hosted-web negotiation semantics.
            // Only the framed question page can propose an answer.
            methods: Object.freeze(resolveStructuralMethods().filter((method) => method !== 'proposeAnswer')),
        }),
        publishCurrentUiContext: (enrichment) => {
            const payload = PluginUiPublishCurrentUiContextRequestV1Schema.safeParse({ enrichment });
            if (!payload.success) throwHostApiError('invalid_payload');
            if (!admitFireAndForget('publishCurrentUiContext')) return;
            // Like the browser transport, publication has no acknowledgement or
            // author-visible ID. The mount/controller remains the authority for
            // admission and synchronous retirement; a late transport failure
            // cannot leave a second client-side context owner behind.
            void transport.request('publishCurrentUiContext', payload.data).catch(() => undefined);
        },
        context: async (options) => {
            assertActive(options?.signal);
            assertInstalled('context');
            return currentSurface;
        },
        // UI-D03: a real subscription over the mount's push producer. It never
        // emits a synthetic first snapshot — `context()` is the read — and it is
        // established through a promise so an abandoned or stale establishment
        // rejects instead of yielding a disposable that observes nothing.
        watchContext: async (listener, options) => {
            assertActive(options?.signal);
            assertInstalled('watchContext');
            contextWatchers.add(listener);
            return disposable(() => {
                contextWatchers.delete(listener);
            });
        },
        // The public interface carries typed host-ActionSpec overloads; the
        // transport is uniform, so the adapter implements the general signature
        // once and is cast to the overloaded member.
        executeAction: (async (
            action: PluginReference,
            input?: JsonValue,
            options?: PluginUiActionExecutionOptions,
        ) => {
            assertActive(options?.signal);
            assertInstalled('executeAction');
            // This adapter only serializes the Protocol-owned raw request. It
            // does not classify host Actions or bind contributed references;
            // the mounted dispatcher owns both decisions after this transport.
            const actionRequest = PluginUiExecuteActionRequestV1Schema.safeParse({
                action,
                ...(input === undefined ? {} : { input }),
                ...(options?.sessionAddress === undefined ? {} : { sessionAddress: options.sessionAddress }),
                ...(options?.externalActionTarget === undefined ? {} : { externalActionTarget: options.externalActionTarget }),
            });
            if (!actionRequest.success) throwHostApiError('invalid_payload');
            // This mounted-host fact intentionally has no public SDK option
            // type. It can only remove an exact active host-selected carrier;
            // it cannot manufacture one or grant an Action any authority.
            const consumeSelectedActionInput = (
                options as (PluginUiActionExecutionOptions & Readonly<{
                    consumeSelectedActionInput?: unknown;
                }>) | undefined
            )?.consumeSelectedActionInput === true;
            // A terminal relay is one-shot even when the outer dispatcher
            // fails, observes cancellation, or returns an ambiguous result.
            // Delete synchronously before crossing that external boundary.
            const custody = selectedInputs.settle(action, options?.selectedActionInput, consumeSelectedActionInput);
            if (!custody.ok) throwHostApiError('invalid_payload', [custody.reason]);
            const targetedSelection = custody.selected;
            const requestOptions = options?.signal || options?.requestId || options?.onHeld || targetedSelection
                ? {
                    ...(options?.signal ? { signal: options.signal } : {}),
                    ...(options?.requestId ? { requestId: options.requestId } : {}),
                    ...(options?.onHeld ? { onHeld: options.onHeld } : {}),
                    ...(targetedSelection
                        ? {
                            targetedOperation: targetedSelection.carrier.operation,
                            selectedActionInput: targetedSelection.carrier.result,
                        }
                        : {}),
                }
                : undefined;
            const result = await transport.request('executeAction', actionRequest.data, requestOptions, options?.onIssued);
            // The host response is the canonical settlement. Once an outward
            // effect succeeds, later local retirement must not hide that known
            // result and encourage a blind retry.
            return result;
        }) as PluginUiHostApi['executeAction'],
        downloadFile: async (download, options) => {
            assertActive(options?.signal);
            assertInstalled('downloadFile');
            const payload = PluginUiDownloadFileRequestV1Schema.safeParse(download);
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = FilesystemDownloadOutputSchema.safeParse(await transport.request('downloadFile', payload.data,
                options?.signal ? { signal: options.signal } : undefined));
            if (!result.success) throwHostApiError('invalid_payload', ['download_result_invalid']);
            return result.data;
        },
        selectActionInput: async (selectionRequest, options) => {
            assertActive(options?.signal);
            assertInstalled('selectActionInput');
            const parsedRequest = PluginUiSelectActionInputRequestV1Schema.safeParse(selectionRequest);
            if (!parsedRequest.success) {
                const refusal = describePluginUiSelectActionInputRefusalV1(parsedRequest.error.issues, randomUUID());
                throw createHostApiError(refusal.code, [], undefined, refusal);
            }
            const result = await transport.request(
                'selectActionInput',
                parsedRequest.data,
                options?.signal ? { signal: options.signal } : undefined,
            );
            const parsedResult = PluginUiSelectActionInputResultV1Schema.safeParse(result);
            if (!parsedResult.success) {
                throwHostApiError('invalid_payload', ['select_action_input_response_invalid']);
            }
            if (parsedResult.data.kind === 'submitted' && 'operation' in parsedRequest.data) {
                selectedInputs.retain(parsedRequest.data.operation, parsedResult.data, options?.signal);
            }
            return parsedResult.data;
        },
        openNewSession: async (openRequest, options) => {
            assertActive(options?.signal);
            assertInstalled('openNewSession');
            const payload = PluginUiOpenNewSessionRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throwHostApiError('invalid_payload');
            const selected = options?.preparedReviewWorkspace === undefined
                ? undefined
                : selectedInputs.resolve(options.preparedReviewWorkspace);
            if (
                (payload.data.checkoutIntent === 'preparedReviewWorkspace')
                    !== (selected !== undefined)
            ) {
                throwHostApiError('invalid_payload', ['prepared_review_workspace_selection_invalid']);
            }
            // A preparation is a terminal use of this exact selected operation.
            // Retire it before crossing the mounted host boundary so success,
            // failure, cancellation and an ambiguous transport result cannot
            // leave a replayable workspace mutation.
            selected?.release();
            const requestOptions = options?.signal || options?.requestId || selected
                ? {
                    ...(options?.signal ? { signal: options.signal } : {}),
                    ...(options?.requestId ? { requestId: options.requestId } : {}),
                    ...(selected
                        ? {
                            targetedOperation: selected.carrier.operation,
                            selectedActionInput: selected.carrier.result,
                        }
                        : {}),
                }
                : undefined;
            await transport.request(
                'openNewSession',
                projectNativeJsonValueForTransport(payload.data),
                requestOptions,
            );
            // No post-settlement `assertActive`: opening the New Session screen
            // routinely retires the requesting surface, so an accepted launch
            // stays a success (the request carrier delivers every admitted
            // settlement, even after that teardown disposed it).
        },
        openExpressionPicker: async options => {
            assertActive(options?.signal);
            assertInstalled('openExpressionPicker');
            const result = await transport.request('openExpressionPicker', options?.mode ? { mode: options.mode } : null,
                options?.signal ? { signal: options.signal } : undefined);
            const parsed = PluginUiExpressionPickV1Schema.safeParse(result);
            if (!parsed.success) throwHostApiError('invalid_response');
            return parsed.data;
        },
        mutateDiscussionReaction: async (input, options) => {
            assertActive(options?.signal);
            assertInstalled('mutateDiscussionReaction');
            const result = await transport.request('mutateDiscussionReaction', input, options?.signal ? { signal: options.signal } : undefined);
            const parsed = DiscussionReactionMutationResultV1Schema.safeParse(result);
            if (!parsed.success) throwHostApiError('invalid_response');
            return parsed.data;
        },
        quickReactions: async (input, options) => {
            assertActive(options?.signal);
            assertInstalled('quickReactions');
            const payload = PluginUiQuickReactionsRequestV1Schema.safeParse(input);
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = await transport.request('quickReactions', payload.data, options?.signal ? { signal: options.signal } : undefined);
            const parsed = PluginUiQuickReactionsResultV1Schema.safeParse(result);
            if (!parsed.success) throwHostApiError('invalid_response');
            return parsed.data;
        },
        suggestExpressions: async (input, options) => {
            assertActive(options?.signal);
            assertInstalled('suggestExpressions');
            const payload = PluginUiSuggestExpressionsRequestV1Schema.safeParse(input);
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = await transport.request('suggestExpressions', payload.data, options?.signal ? { signal: options.signal } : undefined);
            const parsed = PluginUiSuggestExpressionsResultV1Schema.safeParse(result);
            if (!parsed.success) throwHostApiError('invalid_response');
            return parsed.data;
        },
        resolveExpression: async (input, options) => {
            assertActive(options?.signal);
            assertInstalled('resolveExpression');
            const payload = PluginUiResolveExpressionRequestV1Schema.safeParse(input);
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = await transport.request('resolveExpression', payload.data, options?.signal ? { signal: options.signal } : undefined);
            const parsed = PluginUiResolveExpressionResultV1Schema.safeParse(result);
            if (!parsed.success) throwHostApiError('invalid_response');
            return parsed.data;
        },
        openSideChat: async (openRequest, options) => {
            assertActive(options?.signal);
            assertInstalled('openSideChat');
            const payload = PluginUiOpenSideChatRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throwHostApiError('invalid_payload');
            const wirePayload = PluginUiJsonValueV1Schema.safeParse(payload.data);
            if (!wirePayload.success) throwHostApiError('invalid_payload');
            await transport.request('openSideChat', wirePayload.data, options?.signal ? { signal: options.signal } : undefined);
        },
        get openAssignmentStart() {
            return resolveNegotiatedMethods().includes('openAssignmentStart') ? openAssignmentStart : undefined;
        },
        openAutomationEvent: async (openRequest, options) => {
            assertActive(options?.signal);
            assertInstalled('openAutomationEvent');
            const payload = PluginUiOpenAutomationEventRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throwHostApiError('invalid_payload');
            await transport.request('openAutomationEvent', payload.data,
                options?.signal ? { signal: options.signal } : undefined);
        },
        settleEphemeralInput: async (settlement, options) => {
            assertActive(options?.signal);
            assertInstalled('settleEphemeralInput');
            const payload = PluginUiEphemeralInputSettlementV1Schema.safeParse(settlement);
            if (!payload.success) throwHostApiError('invalid_payload');
            await transport.request(
                'settleEphemeralInput',
                payload.data,
                options?.signal ? { signal: options.signal } : undefined,
            );
        },
        readResource: async (resource, options) => {
            assertActive(options?.signal);
            assertInstalled('readResource');
            const result = await transport.request('readResource', {
                resource: canonicalResourceReferencePayload(resource),
                ...(options?.input === undefined ? {} : { input: options.input }),
                ...(options?.fresh ? { fresh: options.fresh } : {}),
            }, options?.signal ? { signal: options.signal } : undefined);
            const resourceContent = await readCanonicalResource(result);
            assertDeliveryActive(options?.signal);
            return resourceContent;
        },
        watchOpenableContent: async (ref, listener, options) => {
            assertActive(options?.signal);
            assertInstalled('watchOpenableContent');
            const subscription = await transport.watchOpenableContent(ref, listener, options);
            try { assertDeliveryActive(options?.signal); } catch (error) { await subscription.dispose(); throw error; }
            return { dispose: subscription.dispose };
        },
        statOpenableContent: async (ref, options) => {
            assertActive(options?.signal);
            assertInstalled('statOpenableContent');
            const result = await transport.request('statOpenableContent', {
                ref: { kind: ref.kind, handle: ref.handle },
            }, options?.signal ? { signal: options.signal } : undefined);
            assertDeliveryActive(options?.signal);
            return readCanonicalOpenableContentStat(result);
        },
        get writeClipboardImage() {
            return resolveNegotiatedMethods().includes('writeClipboardImage') ? writeClipboardImage : undefined;
        },
        get saveOpenableContent() {
            return resolveNegotiatedMethods().includes('saveOpenableContent') ? saveOpenableContent : undefined;
        },
        readOpenableContent: async (request, options) => {
            assertActive(options?.signal);
            assertInstalled('readOpenableContent');
            const result = await transport.request('readOpenableContent', {
                ref: { kind: request.ref.kind, handle: request.ref.handle },
                expectedRevision: request.expectedRevision,
                ...(request.maxBytes === undefined ? {} : { maxBytes: request.maxBytes }),
            }, options?.signal ? { signal: options.signal } : undefined);
            assertDeliveryActive(options?.signal);
            return readCanonicalOpenableContentRead(result);
        },
        // EU-4b: a real subscription over the mount's daemon-backed
        // `watchResource` handler. The host-private request transport owns
        // establishment, registry bookkeeping and `disposeHostResource`
        // retirement, so this public member delegates rather than creating a
        // second subscription lifecycle. It is advertised only when the mount
        // installed the handler.
        watchResource: async (resource, listener, options) => {
            assertActive(options?.signal);
            assertInstalled('watchResource');
            // A Resource has its own identity; only the explicit operation
            // carrier can select the retained Action custody for this watch.
            const custody = selectedInputs.settle(undefined, options?.selectedActionInput, false);
            if (!custody.ok) throwHostApiError('invalid_payload', [custody.reason]);
            const targetedSelection = custody.selected;
            const subscription = await transport.watchResource(
                {
                    subscriptionId: randomUUID(),
                    resource: canonicalResourceReferencePayload(resource) as PluginUiResourceSubscriptionRequestV1['resource'],
                    ...(options?.input === undefined ? {} : { input: options.input }),
                },
                deliverDecodedResourceSubscriptionEvents(listener),
                options?.signal || targetedSelection ? {
                    ...(options?.signal ? { signal: options.signal } : {}),
                    ...(targetedSelection ? {
                        targetedOperation: targetedSelection.carrier.operation,
                        selectedActionInput: targetedSelection.carrier.result,
                    } : {}),
                } : undefined,
            );
            // An author who abandoned establishment must not be left holding a
            // live daemon subscription.
            if (disposed || options?.signal?.aborted) {
                await subscription.dispose();
                assertActive(options?.signal);
            }
            const disposableSubscription = disposable(() => { void subscription.dispose(); });
            return Object.freeze({
                ...disposableSubscription,
                subscriptionId: subscription.subscriptionId,
                ...(subscription.admittedDigest === undefined ? {} : { admittedDigest: subscription.admittedDigest }),
                ...(subscription.initialSnapshot === undefined ? {} : { initialSnapshot: subscription.initialSnapshot }),
                ...(subscription.initialActionResult === undefined ? {} : { initialActionResult: subscription.initialActionResult }),
            });
        },
        revealSessionInput: async (input, options) => {
            assertActive(options?.signal);
            assertInstalled('revealSessionInput');
            const payload = PluginUiRevealSessionInputRequestV1Schema.safeParse(input);
            if (!payload.success) throwHostApiError('invalid_payload');
            await transport.request('revealSessionInput', payload.data,
                options?.signal ? { signal: options.signal } : undefined);
        },
        readSession: async (sessionId, options) => {
            assertActive(options?.signal);
            assertInstalled('readSession');
            const payload = PluginUiReadSessionRequestV1Schema.safeParse({ sessionId,
                ...(options?.includeActivity !== undefined ? { includeActivity: options.includeActivity } : {}),
                ...(options?.includeModelSelection !== undefined ? { includeModelSelection: options.includeModelSelection } : {}),
                ...(options?.includeWaitingAnswer ? { includeWaitingAnswer: options.includeWaitingAnswer } : {}),
                ...(options?.includeArchivedStop ? { includeArchivedStop: options.includeArchivedStop } : {}),
                ...(options?.taskClaimRunIds?.length ? { taskClaimRunIds: [...options.taskClaimRunIds] } : {}),
            });
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = PluginUiReadSessionResultV1Schema.safeParse(await transport.request(
                'readSession',
                payload.data,
                options?.signal ? { signal: options.signal } : undefined,
            ));
            if (!result.success) throwHostApiError('invalid_payload');
            return result.data;
        },
        readMachineDisplayName: async (readRequest, options) => {
            assertActive(options?.signal);
            assertInstalled('readMachineDisplayName');
            const payload = PluginUiReadMachineDisplayNameRequestV1Schema.safeParse(readRequest);
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = PluginUiReadMachineDisplayNameResultV1Schema.safeParse(await transport.request(
                'readMachineDisplayName', payload.data, options?.signal ? { signal: options.signal } : undefined,
            ));
            if (!result.success) throwHostApiError('invalid_payload');
            return result.data;
        },
        readStoredImage: async (image, options) => {
            assertActive(options?.signal);
            assertInstalled('readStoredImage');
            const payload = PluginUiReadStoredImageRequestV1Schema.safeParse({ image });
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = PluginUiReadStoredImageResultV1Schema.safeParse(await transport.request(
                'readStoredImage',
                payload.data,
                options?.signal ? { signal: options.signal } : undefined,
            ));
            if (!result.success) throwHostApiError('invalid_payload');
            return result.data;
        },
        watchSession: async (sessionId, listener, options) => {
            assertActive(options?.signal);
            assertInstalled('watchSession');
            const subscription = await transport.watchSession(
                {
                    subscriptionId: randomUUID(),
                    sessionId,
                    ...(options?.includeActivity !== undefined ? { includeActivity: options.includeActivity } : {}),
                    ...(options?.includeWaitingAnswer ? { includeWaitingAnswer: options.includeWaitingAnswer } : {}),
                    ...(options?.includeArchivedStop ? { includeArchivedStop: options.includeArchivedStop } : {}),
                    ...(options?.taskClaimRunIds?.length ? { taskClaimRunIds: [...options.taskClaimRunIds] } : {}),
                },
                deliverDecodedResourceSubscriptionEvents(listener),
                options?.signal ? { signal: options.signal } : undefined,
            );
            if (disposed || options?.signal?.aborted) {
                await subscription.dispose();
                assertActive(options?.signal);
            }
            return disposable(() => { void subscription.dispose(); });
        },
        watchLiveStream: async (reference, listener, options) => {
            assertActive(options?.signal); assertInstalled('watchLiveStream');
            const subscription = await transport.watchLiveStream({ reference,
                subscriptionId: randomUUID() }, deliverDecodedResourceSubscriptionEvents(listener),
                options?.signal ? { signal: options.signal } : undefined);
            if (disposed || options?.signal?.aborted) { await subscription.dispose(); assertActive(options?.signal); }
            return disposable(() => { void subscription.dispose(); });
        },
        watchPresence: async (location, listener, options) => {
            assertActive(options?.signal); assertInstalled('watchPresence');
            const parsed = PluginUiPresenceLocationV1Schema.safeParse(location);
            if (!parsed.success) throwHostApiError('invalid_payload');
            const subscription = await transport.watchPresence({ location: parsed.data, subscriptionId: randomUUID() }, listener, options);
            if (disposed || options?.signal?.aborted) { await subscription.dispose(); assertActive(options?.signal); }
            return disposable(() => { void subscription.dispose(); });
        },
        watchCurrentUiAction: async (listener, options) => {
            assertActive(options?.signal); assertInstalled('watchCurrentUiAction');
            const subscription = await transport.watchCurrentUiAction(randomUUID(), listener, options);
            if (disposed || options?.signal?.aborted) { await subscription.dispose(); assertActive(options?.signal); }
            return disposable(() => { void subscription.dispose(); });
        },
        respondToSessionPermission: async (responseRequest, options) => {
            assertActive(options?.signal);
            assertInstalled('respondToSessionPermission');
            const payload = PluginUiRespondToSessionPermissionRequestV1Schema.safeParse(responseRequest);
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = PluginUiRespondToSessionPermissionResultV1Schema.safeParse(await transport.request(
                'respondToSessionPermission',
                payload.data,
                options?.signal ? { signal: options.signal } : undefined,
            ));
            if (!result.success) throwHostApiError('invalid_payload');
            return result.data;
        },
        activeComposer: async (options) => {
            assertActive(options?.signal);
            assertInstalled('activeComposer');
            const result = await transport.request(
                'activeComposer',
                undefined,
                options?.signal ? { signal: options.signal } : undefined,
            );
            assertDeliveryActive(options?.signal);
            return readCanonicalActiveComposer(result);
        },
        readComposer,
        readDiscussionComposer: async (ref, options) => {
            if (ref.kind !== 'discussion') throwHostApiError('invalid_payload');
            return readComposer(ref, options);
        },
        watchComposer: async (ref, listener, options) => {
            assertActive(options?.signal);
            assertInstalled('watchComposer');
            const payload = PluginUiWatchComposerRequestV1Schema.safeParse({ ref });
            if (!payload.success) throwHostApiError('invalid_payload');
            assertComposerScopeSupported(payload.data.ref);
            const subscription = await transport.watchComposer({
                subscriptionId: randomUUID(),
                ...payload.data,
            }, listener, options?.signal ? { signal: options.signal } : undefined);
            if (disposed || options?.signal?.aborted) {
                await subscription.dispose();
                assertActive(options?.signal);
            }
            return disposable(() => { void subscription.dispose(); });
        },
        applyComposer: async (ref, transaction, options) => {
            assertActive(options?.signal);
            assertInstalled('applyComposer');
            const payload = PluginUiApplyComposerRequestV1Schema.safeParse({ ref, transaction });
            if (!payload.success) throwHostApiError('invalid_payload');
            assertComposerScopeSupported(payload.data.ref);
            return readCanonicalComposerTransaction(await transport.request(
                'applyComposer',
                PluginUiJsonValueV1Schema.parse(payload.data),
                options?.signal ? { signal: options.signal } : undefined,
            ));
        },
        focusComposer: async (ref, options) => {
            assertActive(options?.signal);
            assertInstalled('focusComposer');
            const payload = PluginUiFocusComposerRequestV1Schema.safeParse({ ref });
            if (!payload.success) throwHostApiError('invalid_payload');
            assertComposerScopeSupported(payload.data.ref);
            return readCanonicalComposerFocus(await transport.request(
                'focusComposer',
                payload.data,
                options?.signal ? { signal: options.signal } : undefined,
            ));
        },
        setComposerDecorations: async (ref, key, decorations, options) => {
            assertActive(options?.signal);
            assertInstalled('setComposerDecorations');
            const payload = PluginUiSetComposerDecorationsRequestV1Schema.safeParse({ ref, key, decorations });
            if (!payload.success) throwHostApiError('invalid_payload');
            assertComposerScopeSupported(payload.data.ref);
            return readCanonicalComposerDecorations(await transport.request(
                'setComposerDecorations',
                payload.data,
                options?.signal ? { signal: options.signal } : undefined,
            ));
        },
        acquireComposerInputLock: async (ref, lockRequest, options) => {
            assertActive(options?.signal);
            assertInstalled('acquireComposerInputLock');
            const payload = PluginUiAcquireComposerInputLockRequestV1Schema.safeParse({
                ref,
                request: lockRequest,
            });
            if (!payload.success) throwHostApiError('invalid_payload');
            assertComposerScopeSupported(payload.data.ref);
            const subscription = await transport.acquireComposerInputLock({
                subscriptionId: randomUUID(),
                ...payload.data,
            }, options?.signal ? { signal: options.signal } : undefined);
            if (disposed || options?.signal?.aborted) {
                await subscription.dispose();
                assertActive(options?.signal);
            }
            return disposable(() => { void subscription.dispose(); });
        },
        pickComposerMedia: async (ref, mediaRequest, options) => {
            assertActive(options?.signal);
            assertInstalled('pickComposerMedia');
            const payload = PluginUiPickComposerMediaRequestV1Schema.safeParse({
                ref,
                request: mediaRequest,
            });
            if (!payload.success) throwHostApiError('invalid_payload');
            assertComposerScopeSupported(payload.data.ref);
            const result = await transport.request(
                'pickComposerMedia',
                payload.data,
                options?.signal ? { signal: options.signal } : undefined,
            );
            // The settlement rule at the request carrier refuses a staged media
            // decision from a retired mount, so such a handle can never
            // re-enter a live draft. The transfer owner retains completed
            // stages for its own explicit-release/expiry lifecycle.
            return readCanonicalComposerMediaHandle(result);
        },
        inspectComposerContent: async (handle, inspectRequest, options) => {
            assertActive(options?.signal);
            assertInstalled('inspectComposerContent');
            const payload = PluginUiInspectComposerContentRequestV1Schema.safeParse({
                handle,
                request: inspectRequest,
            });
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = await transport.request(
                'inspectComposerContent',
                payload.data,
                options?.signal ? { signal: options.signal } : undefined,
            );
            return readCanonicalComposerContentInspection(result);
        },
        releaseComposerContent: async (handle, options) => {
            assertActive(options?.signal);
            assertInstalled('releaseComposerContent');
            const payload = PluginUiReleaseComposerContentRequestV1Schema.safeParse({ handle });
            if (!payload.success) throwHostApiError('invalid_payload');
            await transport.request(
                'releaseComposerContent',
                payload.data,
                options?.signal ? { signal: options.signal } : undefined,
            );
        },
        openManagedMachineConfiguration: async (request, options) => {
            assertActive(options?.signal);
            assertInstalled('openManagedMachineConfiguration');
            const payload = PluginUiOpenManagedMachineConfigurationRequestV1Schema.safeParse(request);
            if (!payload.success) throwHostApiError('invalid_payload');
            await transport.request('openManagedMachineConfiguration', payload.data, options);
        },
        openDeployment: async (request, options) => {
            assertActive(options?.signal);
            assertInstalled('openDeployment');
            const payload = PluginUiOpenDeploymentRequestV1Schema.safeParse(request);
            if (!payload.success) throwHostApiError('invalid_payload');
            await transport.request('openDeployment', payload.data, options);
        },
        pickWorkspaceFile: async (options) => {
            assertActive(options?.signal);
            assertInstalled('pickWorkspaceFile');
            const result = PluginUiPickWorkspaceFileResultV1Schema.safeParse(
                await transport.request('pickWorkspaceFile', options?.content ? { content: true } : {}, options),
            );
            if (!result.success) throwHostApiError('invalid_payload');
            return result.data;
        },
        openConnectedAccounts: async (request = {}, options) => {
            assertActive(options?.signal);
            assertInstalled('openConnectedAccounts');
            const payload = PluginUiOpenConnectedAccountsRequestV1Schema.safeParse(request);
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = PluginUiOpenConnectedAccountsResultV1Schema.safeParse(
                await transport.request('openConnectedAccounts', payload.data, options),
            );
            if (!result.success) throwHostApiError('invalid_payload');
            return result.data;
        },
        openSurface: async (destination, input, options) => {
            assertActive(options?.signal);
            assertInstalled('openSurface');
            await transport.request('openSurface', {
                destination: qualifyPluginContributionReferenceV1(
                    destination,
                    params.requestSurface.pluginId,
                ),
                ...(input !== undefined ? { input: input as PluginUiJsonValueV1 } : {}),
                // EU-5b: the plugin-local location inside a full-page
                // destination. Forwarded verbatim; the mounted handler's
                // Protocol schema owns what a legal location is.
                ...(options?.subPath !== undefined ? { subPath: options.subPath } : {}),
                ...(options?.backLocation !== undefined ? { backLocation: options.backLocation } : {}),
                ...(options?.instanceKey !== undefined ? { instanceKey: options.instanceKey } : {}),
                ...(options?.presentation !== undefined ? { presentation: options.presentation } : {}),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        // EU-5b's interaction counterpart: the page's OWN location, replaced in
        // place. It is a separate method from `openSurface` because it is a
        // separate contract — no destination selection, no history entry — and
        // because it answers with the location the host settled on, which the
        // page renders even when that is not the location it asked for.
        replacePageLocation: async (subPath, options) => {
            assertActive(options?.signal);
            assertInstalled('replacePageLocation');
            const payload = PluginUiReplacePageLocationRequestV1Schema.safeParse({
                subPath,
                ...(options?.backLocation === undefined ? {} : { backLocation: options.backLocation }),
                ...(options?.preserveUnsavedChanges === undefined ? {} : { preserveUnsavedChanges: options.preserveUnsavedChanges }),
                ...(options?.view === undefined ? {} : { view: options.view }),
            });
            if (!payload.success) throwHostApiError('invalid_payload');
            const settled = PluginUiReplacePageLocationResultV1Schema.safeParse(await transport.request(
                'replacePageLocation',
                payload.data,
                options?.signal ? { signal: options.signal } : undefined,
            ));
            if (!settled.success) throwHostApiError('invalid_payload', ['page_location_result_invalid']);
            return Object.freeze(settled.data);
        },
        setPageNavigation: async (navigation, options) => {
            assertInstalled('setPageNavigation');
            const payload = PluginUiSetPageNavigationRequestV1Schema.parse({ navigation });
            await transport.request('setPageNavigation', payload, options?.signal ? { signal: options.signal } : undefined);
        },
        openPageMachinePicker: async (input, options) => {
            assertInstalled('openPageMachinePicker');
            const payload = PluginUiOpenPageMachinePickerRequestV1Schema.parse(input);
            await transport.request('openPageMachinePicker', payload, options?.signal ? { signal: options.signal } : undefined);
        },
        pageBack: async (options) => {
            assertInstalled('pageBack');
            await transport.request('pageBack', PluginUiPageBackRequestV1Schema.parse({}), options?.signal ? { signal: options.signal } : undefined);
        },
        deviceState: async (input, options) => {
            assertActive(options?.signal);
            assertInstalled('deviceState');
            const payload = PluginUiDeviceStateRequestV1Schema.parse(input);
            const result = await transport.request('deviceState', payload, options?.signal ? { signal: options.signal } : undefined);
            assertDeliveryActive(options?.signal);
            return PluginUiDeviceStateResultV1Schema.parse(result);
        },
        setUnsavedChanges: async (isDirty, options) => {
            assertActive(options?.signal);
            assertInstalled('setUnsavedChanges');
            const payload = PluginUiSetUnsavedChangesRequestV1Schema.safeParse({ isDirty });
            if (!payload.success) throwHostApiError('invalid_payload');
            await transport.request('setUnsavedChanges', payload.data, options?.signal ? { signal: options.signal } : undefined);
        },
        admitAction: async (action, input, options) => {
            assertActive(options?.signal);
            assertInstalled('admitAction');
            const payload = PluginUiExecuteActionRequestV1Schema.safeParse({ action, ...(input === undefined ? {} : { input }) });
            if (!payload.success) throwHostApiError('invalid_payload');
            const result = await transport.request('admitAction', payload.data, options?.signal ? { signal: options.signal } : undefined);
            assertDeliveryActive(options?.signal);
            const parsed = PluginUiActionAdmissionResultV1Schema.safeParse(result);
            if (!parsed.success) throwHostApiError('invalid_payload');
            return parsed.data.admitted;
        },
        notify: async (message, options) => {
            assertActive(options?.signal);
            assertInstalled('notify');
            await transport.request('notify', {
                message,
                ...(options?.severity === undefined ? {} : { severity: options.severity }),
            }, options?.signal ? { signal: options.signal } : undefined);
        },
        // The one method whose in-flight window is bounded by the USER rather
        // than by host work, so the author's signal must reach the mount and not
        // merely be read on the way in: an abort after the dialog opened has to
        // dismiss it, and a late answer to a withdrawn question is inert.
        confirm: async (message, options) => {
            assertActive(options?.signal);
            assertInstalled('confirm');
            const result = await transport.request('confirm', {
                message,
                ...(options?.title === undefined ? {} : { title: options.title }),
                ...(options?.action === undefined ? {} : { action: options.action }),
            }, options?.signal ? { signal: options.signal } : undefined);
            // A host that ignored the cancellation still may not answer a
            // question the author withdrew: the request carrier settles a
            // mid-flight withdrawal as the typed failure — never a boolean the
            // plugin would read as the user's decision — while the signal
            // beside the request lets the mount dismiss the open dialog.
            const { decodePluginUiConfirmResult } = await loadPluginUiHostSupport();
            assertDeliveryActive(options?.signal);
            const decoded = decodePluginUiConfirmResult(result);
            if (!decoded.ok) throwHostApiError('invalid_payload', [decoded.diagnostic]);
            return decoded.value;
        },
        diagnostic: (data) => {
            if (!admitFireAndForget('diagnostic')) return;
            void loadPluginUiHostSupport().then(({ encodePluginUiDiagnostic }) => {
                if (!admitFireAndForget('diagnostic')) return;
                return transport.request('diagnostic', encodePluginUiDiagnostic(data));
            }).catch(() => undefined);
        },
        readClipboard: async (options) => {
            assertActive(options?.signal);
            assertInstalled('readClipboard');
            const result = await transport.request(
                'readClipboard',
                undefined,
                options?.signal ? { signal: options.signal } : undefined,
            );
            const { decodePluginUiClipboardReadResult } = await loadPluginUiHostSupport();
            assertDeliveryActive(options?.signal);
            const decoded = decodePluginUiClipboardReadResult(result);
            if (!decoded.ok) throwHostApiError('invalid_payload', [decoded.diagnostic]);
            return decoded.value;
        },
        writeClipboard: async (value, options) => {
            assertActive(options?.signal);
            assertInstalled('writeClipboard');
            await transport.request(
                'writeClipboard',
                { value },
                options?.signal ? { signal: options.signal } : undefined,
            );
        },
        openExternalLink: async (url, options) => {
            assertActive(options?.signal);
            assertInstalled('openExternalLink');
            await transport.request(
                'openExternalLink',
                { url },
                options?.signal ? { signal: options.signal } : undefined,
            );
        },
        openResource: async (resource, options) => {
            assertActive(options?.signal);
            assertInstalled('openResource');
            await transport.request('openResource', resource, options?.signal ? { signal: options.signal } : undefined);
        },
    };
    const api = Object.freeze(apiShape);

    return Object.freeze({
        api,
        getSurfaceContext: () => currentSurface,
        subscribeSurfaceContext: (listener: () => void) => {
            if (disposed) return () => {};
            contextWatchers.add(listener);
            return () => { contextWatchers.delete(listener); };
        },
        publishResourceSubscriptionEvent: (event) => transport.publishSubscriptionEvent(event),
        publishComposerSubscriptionEvent: (input) => transport.publishComposerSubscriptionEvent(input),
        pushSurfaceContext: (surface: SurfaceContext) => {
            if (disposed || surface === currentSurface) return;
            if (sameStrictJsonValue(surface, currentSurface)) return;
            // Host factories publish immutable snapshots. Keep equal nested
            // facts stable while delivering each changed publication once.
            const retained = { ...surface };
            const next = surface as Readonly<Record<string, unknown>>;
            const previous = currentSurface as Readonly<Record<string, unknown>>;
            for (const key of Object.keys(retained)) {
                const value = next[key];
                if (value !== null && typeof value === 'object' && Object.hasOwn(previous, key)
                    && sameStrictJsonValue(value, previous[key])) Object.assign(retained, { [key]: previous[key] });
            }
            currentSurface = Object.freeze(retained);
            // Serialized per push and isolated per listener: one author's
            // failure never stops the next subscriber from observing the change.
            for (const watcher of [...contextWatchers]) {
                try {
                    watcher(currentSurface);
                } catch {
                    // Diagnosed by the surface's own error boundary; the
                    // subscription registry stays intact.
                }
            }
        },
        // Insertion cleanup fences admission; layout disposal may notify React observers.
        retire: () => { retired = true; },
        isCurrent,
        dispose: () => {
            if (disposed) return;
            retired = true;
            disposed = true;
            lifetime.abort();
            selectedInputs.dispose();
            for (const dispose of [...disposables]) dispose();
            contextWatchers.clear();
            transport.dispose();
        },
    });
}

import { PluginUiPresentActionFailureRequestV1Schema } from '@happier-dev/protocol/plugins/ui';
import {
    PLUGIN_UI_HOST_METHODS_V1,
    PluginUiHostMethodV1Schema,
    PluginUiHostApiErrorPayloadV1Schema,
    PluginUiHostApiResponseEnvelopeV1Schema,
    PluginUiSurfaceContextV1Schema,
    type PluginUiHostApiErrorPayloadV1,
    type PluginUiHostApiRequestMethodV1,
    type PluginUiHostApiRequestEnvelopeV1,
    type PluginUiHostApiResponseEnvelopeV1,
    type PluginUiHostMethodV1,
    type PluginUiJsonValueV1,
    type PluginUiSurfaceContextV1,
    type PluginUiSelectActionInputResultV1,
    type PluginUiTargetedContributionOperationV1,
} from '@happier-dev/protocol/plugins/ui';
import { isPluginError, readPluginErrorRequestIdV1, type PluginErrorData } from '@happier-dev/plugin-sdk';
import { readPluginActionFailureAuthorPayload, readPluginActionFailureHandlerInvocation } from '@happier-dev/protocol/plugins/actions/invocation';
import type { PluginUiActionProjection } from '@/sync/domains/plugins/ui/projection';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { createPluginConnectionSettlement } from './connectionSettlement';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { log } from '@/log';
import { isAbortError } from '@/sync/http/abortError';

/**
 * The CALLER's cancellation for one in-flight request (§3.4).
 *
 * The request envelope is JSON and carries a request, not a lifetime, so the
 * author's `PluginCancellationOptions` signal reaches the mount beside it rather
 * than inside it. Every transport that can observe a caller withdrawing a
 * request — the React Native adapter directly, the hosted-web bridge through its
 * `cancel` wire message — passes it here, so cancellation has ONE in-process
 * mechanism instead of one per transport.
 *
 * A handler that owns nothing cancellable ignores it. A handler holding
 * something in front of the user (the confirmation dialog) must retire it, and
 * must not report the withdrawal as a user decision.
 */
export type PluginSurfaceHostApiRequestOptions = Readonly<{
    /** Structured-clone sidecar from the exact hosted web Action request. */
    actionFile?: Blob;
    /** Caller correlation for a finite request; never an authority grant. */
    requestId?: string;
    /** Mounted control delivery/release belongs to the physical subscription, never author JSON. */
    actionControlSubscription?: Readonly<{
        publish: (event: import('@happier-dev/protocol/plugins/ui').PluginUiActionControlEventV1) => void;
        retain: (release: () => void) => void;
    }>;
    /** The existing subscription carrier owns delivery and release, never author JSON. */
    entityDragDropSubscription?: Readonly<{
        publish: (state: import('@happier-dev/protocol/plugins/ui').PluginUiEntityDragDropStateV1) => void;
        retain: (release: () => void) => void;
    }>;
    openableContentSubscription?: Readonly<{
        publish: () => void;
        retain: (release: () => void) => void;
    }>;
    headPressSubscription?: Readonly<{
        publish: (press: import('@happier-dev/protocol/plugins/ui').PluginUiHostedFileHeadPressV1) => void;
        retain: (release: () => void) => void;
    }>;
    presenceSubscription?: Readonly<{
        publish: (snapshot: import('@happier-dev/protocol/plugins/ui').PluginUiPresenceSnapshotV1) => void;
        retain: (release: () => void) => void;
    }>;
    currentUiActionSubscription?: Readonly<{
        publish: (event: import('@happier-dev/protocol/plugins/ui').PluginUiCurrentUiActionResultV1) => void;
        retain: (release: () => void) => void;
    }>;
    signal?: AbortSignal;
    /** Host-private finite admission; the caller's signal becomes subscriber detachment after this point. */
    onDaemonActionOperationAdmitted?: (requestId: string) => void;
    /** Incumbent host declaration held only beside pre-invocation settlement, never author JSON. */
    expectedContributedAction?: PluginUiActionProjection;
    /** Physical iframe/WebView embedding, measured by its host rather than authored JSON. */
    getHostedFrameBounds?: () => Promise<import('@/components/ui/treeDragDrop/treeDragDropTypes').WindowBounds | null>;
    /** Host-private activity stamp from the installed hosted-web bridge. */
    activeHostedWebUi?: true;
    /** Host-private activity stamp from a mounted renderer, never author JSON. */
    activeMountedUi?: true;
    onHeld?: import('@happier-dev/plugin-sdk/ui').PluginUiActionExecutionOptions['onHeld'];
    mountedDepartureSignal?: AbortSignal;
    /** Host-private one-use proof minted by the exact physical frame. */
    consumeHostTransientActivation?: () => boolean;
    /**
     * Host-private admission handle retained only from an exact target-scoped
     * form selection. It is never decoded from a public action payload.
     */
    targetedOperation?: PluginUiTargetedContributionOperationV1;
    /**
     * The complete host-selected settlement retained beside the exact admitted
     * operation. It never comes from an author Action payload; the hosted/RN
     * transports restore it only after their private selected-operation lookup.
     */
    selectedActionInput?: Extract<
        PluginUiSelectActionInputResultV1,
        Readonly<{ kind: 'submitted' }>
    >;
}>;

export type PluginSurfaceHostApiV1 = Readonly<{
    platform: PluginUiSurfaceContextV1['platform'];
    channel: PluginUiSurfaceContextV1['channel'];
    /**
     * The host-method set this mount can actually serve (UI-D02). Derived from
     * the installed handlers plus the locally answered `context`; never a
     * constant, so a mount that installs nothing advertises nothing.
     */
    installedMethods: readonly PluginUiHostMethodV1[];
    /**
     * The current mount's structurally installed method set for renderer
     * admission. It is stable across transient availability changes, but clears
     * when the mount retires so a stale surface cannot be admitted.
     */
    admissionMethods: readonly PluginUiHostMethodV1[];
    handleRequest: (
        request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ) => PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1>;
    /** Physical host readiness committed; resume calls held by this same facade. */
    notifyConnectionSettled?: () => void;
    /** Host-private pre-invocation admission; nested Actions share this facade's waiter. */
    waitForConnectionSettlement?: (
        error: PluginUiHostApiErrorPayloadV1,
        request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ) => Promise<void> | null;
    /**
     * Retire whatever the installed handlers put in front of the user (§3.4:
     * feedback and confirmation retire with the surface). Idempotent, and absent
     * when nothing installed here owns user-visible state.
     */
    dispose?: () => void;
}>;

export type PluginSurfaceHostApiMethodHandler = (
    request: PluginUiHostApiRequestEnvelopeV1,
    options?: PluginSurfaceHostApiRequestOptions,
) => PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1>;

/**
 * `context` is answered by this factory from the parsed surface context, so it is
 * the one request method a mount never installs. Every other member of the single
 * canonical vocabulary (`PLUGIN_UI_HOST_METHODS_V1` plus the transport-only
 * operations) is installable.
 */
export type PluginSurfaceHostApiHandlers = Partial<
    Record<
        Exclude<PluginUiHostApiRequestMethodV1, 'context'>,
        PluginSurfaceHostApiMethodHandler
    >
>;

/**
 * `handleRequest` is an incumbent host-local raw-JSON seam: declarative
 * controls consume its result directly, while both physical transports settle
 * it below. Keep host failures ordinary strict JSON at that seam, but retain
 * their local producer identity until the one shared settlement point. This
 * lexical WeakMap never serializes or crosses a bundle/transport boundary, so
 * an Action result is always classified by provenance rather than its JSON
 * members (including a domain `{ code: 'timeout' }`).
 */
const pluginSurfaceHostApiErrorPayloads = new WeakMap<object, Readonly<{
    payload: PluginUiHostApiErrorPayloadV1;
    connectionPendingEligible: boolean;
}>>();

/**
 * Creates a host-owned raw failure for direct host-local consumers. Its
 * identity is retained only until the shared physical-transport settlement
 * below; the returned value itself remains ordinary strict JSON.
 */
export function createPluginSurfaceHostApiError(
    code: string,
    diagnostics: readonly string[] = [],
    message?: string,
    options?: Readonly<{ connectionPendingEligible?: boolean }> & Pick<PluginUiHostApiErrorPayloadV1, 'layer' | 'phase' | 'retryable' | 'details' | 'failureCause' | 'remediation' | 'requestId' | 'effectAttempted' | 'actionHandlerInvocation'>,
): PluginUiJsonValueV1 {
    const writtenMessage = message ?? (options?.layer ? resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: code }).body : undefined);
    const payload = PluginUiHostApiErrorPayloadV1Schema.parse({
        code,
        ...(options?.details === undefined ? {} : { details: options.details }),
        ...(options?.failureCause === undefined ? {} : { failureCause: options.failureCause }),
        ...(options?.remediation === undefined ? {} : { remediation: options.remediation }),
        ...(options?.requestId === undefined ? {} : { requestId: options.requestId }),
        ...(options?.effectAttempted === undefined ? {} : { effectAttempted: options.effectAttempted }),
        ...(options?.actionHandlerInvocation === undefined ? {} : { actionHandlerInvocation: options.actionHandlerInvocation }),
        ...(options?.layer === undefined ? {} : { layer: options.layer }),
        ...(options?.phase === undefined ? {} : { phase: options.phase }),
        ...(options?.retryable === undefined ? {} : { retryable: options.retryable }),
        ...(writtenMessage === undefined ? {} : { message: writtenMessage }),
        diagnostics: diagnostics.flatMap((diagnostic) => {
            const normalized = diagnostic.trim();
            return normalized.length > 0 ? [normalized] : [];
        }),
    });
    const result = Object.freeze({
        ...payload,
        diagnostics: Object.freeze([...payload.diagnostics]),
    }) satisfies PluginUiJsonValueV1;
    pluginSurfaceHostApiErrorPayloads.set(result, { payload, connectionPendingEligible: options?.connectionPendingEligible === true });
    return result;
}

/**
 * Projects the shared mounted-host failure vocabulary to the one public SDK
 * exception shape consumed by both physical transports.
 */
export function createPluginSurfaceHostApiPluginErrorData(
    code: string,
    diagnostics: readonly string[] = [],
    message?: string,
    metadata?: Pick<PluginUiHostApiErrorPayloadV1, 'layer' | 'phase' | 'retryable' | 'details' | 'failureCause' | 'remediation' | 'requestId' | 'effectAttempted' | 'actionHandlerInvocation'> & Readonly<{ requestId?: string }>,
): PluginErrorData {
    return {
        name: 'PluginError',
        ...(metadata?.failureCause === undefined ? {} : { failureCause: metadata.failureCause }),
        ...(metadata?.effectAttempted === undefined ? {} : { effectAttempted: metadata.effectAttempted }),
        ...(metadata?.actionHandlerInvocation === undefined ? {} : { actionHandlerInvocation: metadata.actionHandlerInvocation }),
        ...(metadata?.remediation === undefined ? {} : { remediation: metadata.remediation }),
        code,
        ...(message === undefined ? {} : { message }),
        // A coarse wrapper code says nothing about whether an effect entered.
        retryable: metadata?.retryable ?? false,
        ...(metadata?.details !== undefined ? { details: metadata.details } :
            metadata && (metadata.effectAttempted !== undefined || metadata.layer !== undefined || metadata.phase !== undefined || metadata.requestId !== undefined) ? { details: {
            ...(metadata.effectAttempted === undefined ? {} : { effectAttempted: metadata.effectAttempted }),
            ...(metadata.requestId === undefined ? {} : { requestId: metadata.requestId }),
            ...(metadata.layer === undefined ? {} : { layer: metadata.layer }),
            ...(metadata.phase === undefined ? {} : { phase: metadata.phase }),
        } } : {}),
        ...(diagnostics.length === 0
            ? {}
            : {
                diagnostics: diagnostics.map((diagnostic) => ({
                    code: diagnostic,
                    severity: 'error' as const,
                })),
            }),
    };
}

/** Read only the closed failure metadata from the incumbent SDK details seam. */
export function readPluginSurfaceHostApiFailureMetadata(
    details: unknown,
): Pick<PluginUiHostApiErrorPayloadV1, 'layer' | 'phase'> {
    if (!details || typeof details !== 'object' || Array.isArray(details)) return {};
    const layer = PluginUiHostApiErrorPayloadV1Schema.shape.layer.safeParse(Reflect.get(details, 'layer'));
    const phase = PluginUiHostApiErrorPayloadV1Schema.shape.phase.safeParse(Reflect.get(details, 'phase'));
    return {
        ...(layer.success && layer.data !== undefined ? { layer: layer.data } : {}),
        ...(phase.success && phase.data !== undefined ? { phase: phase.data } : {}),
    };
}

export function readPluginSurfaceHostApiErrorPayload(
    value: unknown,
): PluginUiHostApiErrorPayloadV1 | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return pluginSurfaceHostApiErrorPayloads.get(value)?.payload ?? null;
}

/**
 * Converts one mounted-host settlement into the Protocol-owned response
 * envelope. Both physical transports consume this single boundary, so a
 * plugin Action result is never classified from the shape of its JSON.
 */
export async function settlePluginSurfaceHostApiRequest(
    request: PluginUiHostApiRequestEnvelopeV1,
    invoke: () => PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1>,
): Promise<PluginUiHostApiResponseEnvelopeV1> {
    const base = {
        version: 1 as const,
        requestId: request.requestId,
        surface: request.surface,
        method: request.method,
    };
    const settleError = (error: PluginUiHostApiErrorPayloadV1) => {
        if (request.method === 'executeAction' || request.method === 'admitAction') {
            const requestId = error.requestId ?? request.requestId;
            const stage = error.failureCause?.phase ?? error.phase ?? 'host_settlement';
            log.log(`[Plugin Action] refusal ${JSON.stringify({ requestId, code: error.code, stage })}`);
            return PluginUiHostApiResponseEnvelopeV1Schema.parse({
                ...base, kind: 'error', payload: { ...error, requestId },
            });
        }
        return PluginUiHostApiResponseEnvelopeV1Schema.parse({ ...base, kind: 'error', payload: error });
    };
    try {
        const payload = await invoke();
        const error = readPluginSurfaceHostApiErrorPayload(payload);
        return error ? settleError(error)
            : PluginUiHostApiResponseEnvelopeV1Schema.parse({ ...base, kind: 'result', payload });
    } catch (error) {
        if (isPluginError(error)) {
            const author = readPluginActionFailureAuthorPayload(error.data);
            const actionHandlerInvocation = request.method === 'executeAction' || request.method === 'admitAction'
                ? readPluginActionFailureHandlerInvocation(error)
                : undefined;
            return settleError({
                ...author,
                ...(actionHandlerInvocation === undefined ? {} : { actionHandlerInvocation }),
                code: error.code, message: error.message, retryable: error.retryable,
                requestId: readPluginErrorRequestIdV1(error) ?? request.requestId,
                ...(author.effectAttempted === undefined && request.method !== 'executeAction' && request.method !== 'admitAction'
                    && isJsonObject(error.details) && typeof error.details.effectAttempted === 'boolean'
                    ? { effectAttempted: error.details.effectAttempted } : {}),
                ...readPluginSurfaceHostApiFailureMetadata(error.details),
                diagnostics: error.diagnostics?.map(diagnostic => diagnostic.code) ?? [],
            });
        }
        const aborted = isAbortError(error);
        return settleError(aborted ? {
            code: 'unavailable',
            diagnostics: ['plugin_ui_invocation_aborted'],
        } : {
            code: 'internal_error',
            diagnostics: ['host_api_handler_failed'],
        });
    }
}

export type CreatePluginSurfaceHostApiInput = Readonly<{
    surfaceContext: PluginUiSurfaceContextV1;
    handlers?: PluginSurfaceHostApiHandlers;
    /** Mounted semantic bundles may change without withdrawing the physical caller. */
    readHandlers?: () => PluginSurfaceHostApiHandlers;
    /** Controller-projected host support whose execution binding may be unavailable. */
    admissionMethods?: readonly PluginUiHostMethodV1[];
    fallback?: PluginSurfaceHostApiMethodHandler;
    /**
     * The bound controller's mount predicate. This factory only consumes it at
     * the request facade; it never creates a second lifecycle/epoch owner.
     */
    isCurrent?: () => boolean;
    /** The controller's captured Account, which can retire while a handler is pending. */
    accountLifetime?: Pick<import('@/sync/domains/scope/serverAccountScope').ServerAccountScopeLifetime, 'onRetire'>;
    /**
     * A controller-owned live capability predicate. It can narrow an otherwise
     * installed method during an environment refresh without replacing the
     * mount, its public adapter, or its cancellation lifetime.
     */
    /** A request also passes its payload, so an owner can admit one exact call its method set withholds. */
    isMethodAvailable?: (method: PluginUiHostMethodV1, payload?: unknown) => boolean;
    /** Host-private context for an existing provenance-tagged unavailable result. */
    resolveUnavailableError?: (error: PluginUiHostApiErrorPayloadV1, request: PluginUiHostApiRequestEnvelopeV1) => PluginUiHostApiErrorPayloadV1 | undefined;
    /** Positive host readiness observation; unrelated or settled refusals remain terminal. */
    isConnectionPending?: (error: PluginUiHostApiErrorPayloadV1, request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions) => boolean;
    /** The mount's answer to a request its page may not make; undefined lets the request go on. */
    refuseRequest?: (request: PluginUiHostApiRequestEnvelopeV1) => PluginUiJsonValueV1 | undefined;
    /** Called once when the mount retires this host API. */
    onDispose?: () => void;
}>;

/**
 * The factual installed set for a mount (UI-D02): `context`, answered here from
 * the validated snapshot, plus every canonical method carrying an installed
 * handler. Transport-only operations are never advertised, and `fallback` is
 * deliberately not counted — it types an unhandled method as unavailable, it
 * does not install one.
 */
export function resolveInstalledPluginSurfaceHostMethods(
    handlers: PluginSurfaceHostApiHandlers,
): readonly PluginUiHostMethodV1[] {
    return Object.freeze(PLUGIN_UI_HOST_METHODS_V1.filter(
        (method) => method === 'context' || method === 'presentActionFailure' || handlers[method] !== undefined,
    ));
}

/** Bind the native renderer's activity to finite Action requests from its own facade. */
export function bindMountedPluginUiActivity(
    handleRequest: PluginSurfaceHostApiV1['handleRequest'],
    isActive: () => boolean,
    readDepartureSignal?: () => AbortSignal | undefined,
): PluginSurfaceHostApiV1['handleRequest'] {
    return (request, options) => handleRequest(request, (request.method === 'executeAction' || request.method === 'admitAction') && isActive()
        ? { ...options, activeMountedUi: true, ...(options?.onHeld ? { mountedDepartureSignal: readDepartureSignal?.() } : {}) }
        : options);
}

function createDisabledPluginSurfaceHostApi(
    diagnostics: readonly string[],
): PluginSurfaceHostApiV1 {
    const failClosed = (): PluginUiJsonValueV1 =>
        createPluginSurfaceHostApiError('invalid_payload', diagnostics);
    return Object.freeze({
        platform: 'web',
        channel: 'store',
        // Without a valid surface snapshot not even `context` is installed.
        installedMethods: Object.freeze([]),
        admissionMethods: Object.freeze([]),
        handleRequest: failClosed,
    });
}

/** Host-only Protocol adapter. Author code consumes PluginUiHostApi from plugin-sdk/ui. */
export function createPluginSurfaceHostApi(
    input: CreatePluginSurfaceHostApiInput,
): PluginSurfaceHostApiV1 {
    const parsedContext = PluginUiSurfaceContextV1Schema.safeParse(input.surfaceContext);
    if (!parsedContext.success) {
        return createDisabledPluginSurfaceHostApi([
            'host_api_surface_context_invalid',
            ...parsedContext.error.issues.map(
                (issue) => `surface_context:${issue.path.join('.') || '<root>'}:${issue.code}`,
            ),
        ]);
    }
    const surfaceContext = parsedContext.data;
    const readHandlers = () => input.readHandlers?.() ?? input.handlers ?? {};
    const readInstalledMethods = () => resolveInstalledPluginSurfaceHostMethods(readHandlers());
    const readAdmissionMethods = () => {
        const installedMethods = readInstalledMethods();
        return Object.freeze(PLUGIN_UI_HOST_METHODS_V1.filter(method =>
            installedMethods.includes(method) || input.admissionMethods?.includes(method),
        ));
    };
    const isMethodAvailable = input.isMethodAvailable
        ? (method: PluginUiHostMethodV1, payload?: unknown) => method === 'presentActionFailure' || input.isMethodAvailable!(method, payload)
        : undefined;
    let disposed = false;
    const connectionSettlement = createPluginConnectionSettlement();
    const waitForConnectionSettlement: NonNullable<PluginSurfaceHostApiV1['waitForConnectionSettlement']> = (error, request, options) => {
        if (error.retryable === false) return null;
        return connectionSettlement.wait({
            isPending: () => input.isConnectionPending?.(error, request, options) === true,
            isCurrent: () => !disposed && input.isCurrent?.() !== false,
            signal: options?.signal,
        });
    };
    const enrichUnavailable = (result: PluginUiJsonValueV1, request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions): PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1> => {
        const error = readPluginSurfaceHostApiErrorPayload(result);
        if (!error) return result;
        const flagged = result !== null && typeof result === 'object'
            && pluginSurfaceHostApiErrorPayloads.get(result)?.connectionPendingEligible === true;
        // An entered Action may report the same diagnostic as a cold daemon
        // gate. Only the dispatcher's exact pre-invocation signal permits
        // replay here; nested continuations wait below their entered caller.
        const eligible = flagged || (request.method !== 'executeAction' && error.code === 'unavailable');
        const pending = eligible ? waitForConnectionSettlement(error, request, options) : null;
        // Only the controller's positive, pre-invocation readiness refusal can
        // enter this wait. Domain results and settled outages stay terminal.
        // The physical host wakes it on connection settlement; no polling or
        // author-side retry can repeat an already-admitted effect.
        if (pending) {
            if (disposed || input.isCurrent?.() === false) {
                return createPluginSurfaceHostApiError('stale_surface', ['plugin_surface_retired']);
            }
            return pending.then(() => dispatchRequest(request, options));
        }
        // An Action names its own reason as the code. The diagnostics decide whether the mount has the sentence for it:
        // an offline Machine, or a plugin on that Machine that is too old to save.
        const resolved = input.resolveUnavailableError?.(error, request) ?? error;
        return resolved === error ? result : createPluginSurfaceHostApiError(resolved.code, resolved.diagnostics, resolved.message, resolved);
    };
    const resolveLiveInstalledMethods = (): readonly PluginUiHostMethodV1[] => {
        // A retired mount cannot serve even its locally synthesized context.
        // Keep the advertised set aligned with the same currentness predicate
        // that rejects a request below; otherwise a consumer could negotiate a
        // stale method that the only request owner must refuse.
        if (disposed || input.isCurrent?.() === false) return Object.freeze([]);
        const installedMethods = readInstalledMethods();
        if (!isMethodAvailable) return installedMethods;
        return Object.freeze(installedMethods.filter((method) => isMethodAvailable(method)));
    };
    const onDispose = input.onDispose;
    function dispatchRequest(
        request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ): PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1> {
        if (disposed || input.isCurrent?.() === false) {
            return createPluginSurfaceHostApiError('stale_surface', ['plugin_surface_retired']);
        }
        if (options?.signal?.aborted) {
            return createPluginSurfaceHostApiError('unavailable', ['plugin_ui_invocation_aborted']);
        }
        const refused = input.refuseRequest?.(request);
        if (refused !== undefined) return refused;
        const releasedMethod = PluginUiHostMethodV1Schema.safeParse(request.method);
        const handlers = readHandlers();
        // A request admits only its addressed method. Enumerating the full
        // live set repeats currentness and unrelated method admissions;
        // negotiation getters still read that complete set independently.
        if (releasedMethod.success && ((releasedMethod.data !== 'context' && releasedMethod.data !== 'presentActionFailure' && handlers[releasedMethod.data] === undefined)
            || (isMethodAvailable !== undefined && !isMethodAvailable(releasedMethod.data, request.payload)))) {
            // Structural absence and transient narrowing are different facts.
            // Keep the method admitted while its connection is pending; a
            // settled outage still returns the existing unavailable envelope.
            return readAdmissionMethods().includes(releasedMethod.data)
                ? enrichUnavailable(createPluginSurfaceHostApiError(
                    'unavailable',
                    [`host_api_method_unavailable:${request.method}`], undefined, { connectionPendingEligible: true },
                ), request, options)
                : createPluginSurfaceHostApiError(
                    'unsupported_method',
                    [`host_api_method_not_installed:${request.method}`],
                );
        }
        if (request.method === 'context') return surfaceContext;
        if (request.method === 'presentActionFailure') {
            const parsed = PluginUiPresentActionFailureRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload');
            // The caller says when it reads a finished step's failure instead of its own refused Action.
            const { failureCause } = parsed.data;
            if (failureCause && 'phase' in failureCause && failureCause.phase === 'workflow.step') {
                return import('../../workflows/presentation/workflowProblemPresentation')
                    .then(({ presentWorkflowStepFailure }) => presentWorkflowStepFailure(parsed.data));
            }
            return import('../../../sync/ops/actions/resolveActionExecutionFailureMessage')
                .then(({ presentActionExecutionFailure }) => presentActionExecutionFailure(parsed.data, undefined, { pluginId: surfaceContext.pluginId }));
        }

        const handler = handlers[request.method];
        const invoke = handler ?? input.fallback;
        if (invoke) {
            const result = invoke(request, options);
            if (!input.resolveUnavailableError && !input.isConnectionPending) return result;
            return result instanceof Promise
                ? result.then(value => enrichUnavailable(value, request, options))
                : enrichUnavailable(result, request, options);
        }
        return createPluginSurfaceHostApiError(
            'unsupported_method',
            [`host_api_method_not_installed:${request.method}`],
        );
    }
    function handleRequest(
        request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ): PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1> {
        const result = dispatchRequest(request, options);
        const lifetime = input.accountLifetime;
        if (!lifetime || !(result instanceof Promise)) return result;

        // Account retirement settles the caller even if its transport never
        // answers. Physical disposal alone can be caused by a successful effect
        // (for example navigation), so only Account retirement competes here.
        let retirement: ReturnType<typeof lifetime.onRetire> | undefined;
        const retired = new Promise<PluginUiJsonValueV1>(resolve => {
            retirement = lifetime.onRetire(() => resolve(createPluginSurfaceHostApiError(
                'stale_surface', ['plugin_surface_retired'], undefined, { retryable: false },
            )));
        });
        return Promise.race([result, retired]).finally(() => retirement?.dispose());
    }
    const notifyConnectionSettled = connectionSettlement.notify;
    return Object.freeze({
        platform: surfaceContext.platform,
        channel: surfaceContext.channel,
        get installedMethods(): readonly PluginUiHostMethodV1[] { return resolveLiveInstalledMethods(); },
        get admissionMethods(): readonly PluginUiHostMethodV1[] {
            return disposed || input.isCurrent?.() === false ? Object.freeze([]) : readAdmissionMethods();
        },
        handleRequest,
        notifyConnectionSettled,
        waitForConnectionSettlement,
        dispose: (): void => {
            if (disposed) return;
            disposed = true;
            connectionSettlement.dispose();
            onDispose?.();
        },
    });
}

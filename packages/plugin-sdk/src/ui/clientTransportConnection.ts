import { wireIdentitiesEqual } from '@happier-dev/protocol/frameBridge/frameBridgeOrigin';
import { PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1, PLUGIN_UI_HOST_API_WIRE_VERSION_V1, PLUGIN_UI_INSTALLED_HOST_METHODS_V1, isPluginUiHostMethodSupportedInVersionV1 } from '@happier-dev/protocol/plugins/ui/hostApiVersions';
import type { PluginUiHostMethodV1 as ProtocolPluginUiHostMethodV1, PluginUiHostSubscriptionMethodV1 } from '@happier-dev/protocol/plugins/ui/hostApiDefinition';
import type { PluginUiHostApiWireEnvelopeV1, PluginUiHostApiWireIdentityV1 } from '@happier-dev/protocol/plugins/ui/hostApiWire';
import type { PluginUiSelectActionInputResultV1 } from '@happier-dev/protocol/plugins/ui/hostApiRequests';
import type { PluginUiTargetedContributionOperationV1 } from '@happier-dev/protocol/plugins/ui/targetedContributions';

import type { JsonValue } from '../identity.js';
import type { Disposable } from '../lifecycle.js';
import { PluginUiHostApiClientError } from './clientError.js';
import type { PluginUiHostApi, PluginUiHostApiVersion, SurfaceHostMethod } from './hostApi.js';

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

export type SelectedActionInputCarrier = Readonly<{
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
export type HostApiConnectionDecoders = Readonly<{
    readEnvelope(value: unknown): PluginUiHostApiWireEnvelopeV1 | null;
    readIdentity(value: unknown): PluginUiHostApiWireIdentityV1 | null;
    acceptsApiVersion(version: string, requestedRange: string): boolean;
}>;

export async function connectPluginUiHostApiTransport(
    options: CreatePluginUiHostApiClientFromTransportOptions,
    decoders: HostApiConnectionDecoders,
) {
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
        const message = decoders.readEnvelope(raw);
        if (!message) {
            if (raw && typeof raw === 'object' && Reflect.get(raw, 'kind') === 'negotiated') {
                const address = decoders.readIdentity(Reflect.get(raw, 'identity'));
                if (address && wireIdentitiesEqual(options.identity, address)) {
                    disconnect('invalid_negotiation');
                }
            }
            return;
        }
        if (!wireIdentitiesEqual(options.identity, message.identity)) return;
        if (message.kind === 'negotiated') {
            if (negotiated) {
                disconnect('invalid_negotiation');
                return;
            }
            if (!decoders.acceptsApiVersion(message.apiVersion, requestedApiRange)) {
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
            void request('diagnostic', {
                code: `plugin_ui_subscription_${code}`,
                severity: 'error',
                message: `Plugin UI ${record.method} subscription event was not delivered.`,
            }).catch(() => undefined);
        }
    }

    const initial = negotiated;
    return {
        request, send, subscribe, advertises, createRequestId, lifetime,
        version: (): PluginUiHostApiVersion => options.transport.actionFileUploads
            ? { ...initial.version, actionFileUploads: true } : initial.version,
    };
}

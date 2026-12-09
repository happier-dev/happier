import { AGENT_SESSION_RUNTIME_EVENT_KINDS_V1 } from '@happier-dev/protocol/runtime/eventKindsV1';
import { HAPPIER_HOST_EVENT_PREFIX_V1, readHostEventNamespaceV1 } from '@happier-dev/protocol/plugins/events/v1';
import { HostEventTargetV1Schema } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import { HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1, hostEventIdForSemanticEventV1, parseHostEventPayloadV1 } from '@happier-dev/protocol/plugins/events/hostV1';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { HostEventEnvelopeV1, HostEventIdV1, HostEventTargetV1, HostSemanticEventV1, ParsedPluginEventContributionV1 } from '@happier-dev/protocol';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginContributionLocalIdSchema } from '@happier-dev/protocol/plugins/contribution-identity';
import { isPluginError, PluginError, type Disposable, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type {
    HostEvents,
    PluginEventEmitResult,
    PluginEvents,
} from '@happier-dev/plugin-sdk/events';
import type {
    PluginContributionRef } from '@happier-dev/plugin-sdk';

import type { HostRuntimeLimitMeasurementRecorder } from '@/agent/runtime/state/runtimeLimitMeasurement';

import { validatePluginEventPayloadSchema } from '../../context/eventPayloadSchema';
import { clonePluginPlainData } from '../../plainData';
import type { PluginInvocationServicesSeed } from './types';
import { resolvePluginActionCaller, withPluginEventActionOrigin } from './actionCaller';

const RESERVED_RUNTIME_EVENT_IDS = new Set<string>(AGENT_SESSION_RUNTIME_EVENT_KINDS_V1);

type DeliveredPluginEvent = Readonly<{
    ref: PluginContributionRef;
    payload: JsonValue;
    sequence: number;
}>;

type EventPublicationIdentity = Readonly<{
    /** Host-private initiating caller; never taken from plugin event payload. */
    originActionCaller?: import('@happier-dev/protocol/actions').ActionCaller;
    pluginId: string;
    pluginVersion: string;
    contributionId: string;
    contributionQualifiedId: string;
    occurrenceId: string;
    correlationId: string;
    surface: PluginInvocationServicesSeed['surface'];
}>;

type BrokerPublication = Readonly<{
    event: DeliveredPluginEvent;
    identity: EventPublicationIdentity;
}>;

type BrokerSubscription = {
    readonly refKey: string;
    readonly ref: PluginContributionRef;
    readonly identity: EventPublicationIdentity;
    readonly listener: (event: DeliveredPluginEvent) => void | Promise<void>;
    readonly isCurrent: () => boolean;
    readonly isEffectCapable: () => boolean;
    readonly priority: number;
    readonly orderKey: string;
    readonly queue: Array<Readonly<{ publication: BrokerPublication; bytes: number }>>;
    queueHead: number;
    pendingDeliveries: number;
    pendingBytes: number;
    processing: boolean;
    disposed: boolean;
};

/** Host-only audience of the authenticated Account feed and its admitted subscribers. */
export type HostEventAccountAudience = Readonly<NonNullable<ActionRequestAttributionV1['requester']>>;

type HostBrokerSubscription = {
    readonly target: Readonly<{
        eventId: HostEventTargetV1['eventId'];
        scope:
            | Readonly<{ kind: 'session'; sessionId: string }>
            | Readonly<{ kind: 'event-session' }>
            | Readonly<{ kind: 'machine' }>
            | Readonly<{ kind: 'account' }>;
    }>;
    readonly accountAudience?: HostEventAccountAudience;
    readonly listener: (event: HostEventEnvelopeV1) => void | Promise<void>;
    readonly isCurrent: () => boolean;
    readonly isEffectCapable: () => boolean;
    readonly queue: HostEventEnvelopeV1[];
    queueHead: number;
    processing: boolean;
    disposed: boolean;
};

export type StablePluginEventsBroker = Readonly<{
    emit(publication: Omit<BrokerPublication, 'event'> & Readonly<{
        event: Omit<DeliveredPluginEvent, 'sequence'>;
    }>): Promise<PluginEventEmitResult>;
    subscribe(params: Readonly<{
        ref: PluginContributionRef;
        identity: EventPublicationIdentity;
        listener: (event: DeliveredPluginEvent) => void | Promise<void>;
        isCurrent: () => boolean;
        isEffectCapable?: () => boolean;
        priority?: number;
        orderKey?: string;
    }>): Disposable;
    publishHostEvent(event: HostSemanticEventV1): void;
    publishHostEventEnvelope(event: HostEventEnvelopeV1, options?: Readonly<{ accountAudience?: HostEventAccountAudience }>): void;
    subscribeHost(params: Readonly<{
        target: HostEventTargetV1;
        accountAudience?: HostEventAccountAudience;
        currentSessionId?: string;
        bindCurrentSessionToEvent?: true;
        listener: (event: HostEventEnvelopeV1) => void | Promise<void>;
        isCurrent: () => boolean;
        isEffectCapable?: () => boolean;
    }>): Disposable;
}>;

function eventError(code: string, message: string): PluginError {
    return new PluginError({ code, message });
}

function pluginEventRefKey(ref: PluginContributionRef): string {
    return `${ref.pluginId}\u0000${ref.localId}`;
}

function readEventRef(value: unknown): PluginContributionRef {
    try {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw eventError('plugin_events_invalid_ref', 'Plugin event reference is invalid');
        }
        const pluginId = Reflect.get(value, 'pluginId');
        const localId = Reflect.get(value, 'localId');
        if (typeof pluginId !== 'string' || typeof localId !== 'string') {
            throw eventError('plugin_events_invalid_ref', 'Plugin event reference is invalid');
        }
        if (readHostEventNamespaceV1(`${pluginId}/${localId}`) !== null) {
            throw eventError('plugin_events_reserved', `Plugin event target '${pluginId}/${localId}' uses the reserved host namespace`);
        }
        const parsed = PluginContributionIdentityV1Schema.safeParse({ pluginId, localId });
        if (!parsed.success) {
            throw eventError('plugin_events_invalid_ref', 'Plugin event reference is invalid');
        }
        return Object.freeze(parsed.data);
    } catch (error) {
        if (isPluginError(error)) throw error;
        throw eventError('plugin_events_invalid_ref', 'Plugin event reference is invalid');
    }
}

function encodedPublicationBytes(publication: BrokerPublication): number {
    return Buffer.byteLength(JSON.stringify(publication), 'utf8');
}

function readSubscriptionQueueHighWater(
    subscriptions: readonly BrokerSubscription[],
): Readonly<{ queuedItems: number; queuedBytes: number }> {
    let queuedItems = 0;
    let queuedBytes = 0;
    for (const subscription of subscriptions) {
        queuedItems = Math.max(queuedItems, subscription.pendingDeliveries);
        queuedBytes = Math.max(queuedBytes, subscription.pendingBytes);
    }
    return { queuedItems, queuedBytes };
}

function readAttemptedSubscriptionQueueHighWater(
    subscriptions: readonly BrokerSubscription[],
    publicationBytes: number,
): Readonly<{ queuedItems: number; queuedBytes: number }> {
    let queuedItems = 0;
    let queuedBytes = 0;
    for (const subscription of subscriptions) {
        queuedItems = Math.max(queuedItems, subscription.pendingDeliveries + 1);
        queuedBytes = Math.max(queuedBytes, subscription.pendingBytes + publicationBytes);
    }
    return { queuedItems, queuedBytes };
}

export function createStablePluginEventsBroker(params?: Readonly<{
    /** Only a consumer with a real transport budget supplies queue limits. */
    queueLimits?: Readonly<{
        pendingDeliveriesPerSubscription: number;
        pendingBytesPerSubscription: number;
    }>;
    onListenerError?: (error: Readonly<{
        publication: BrokerPublication;
        subscriptionIdentity: EventPublicationIdentity;
        error: unknown;
    }>) => void;
    recordRuntimeLimitMeasurement?: HostRuntimeLimitMeasurementRecorder;
    onHostListenerError?: (error: Readonly<{
        event: HostEventEnvelopeV1;
        error: unknown;
    }>) => void;
}>): StablePluginEventsBroker {
    const subscriptionsByRef = new Map<string, Set<BrokerSubscription>>();
    const sortedTargetsByRef = new Map<string, readonly BrokerSubscription[]>();
    const hostSubscriptionsByEventId = new Map<HostEventIdV1, Set<HostBrokerSubscription>>();
    const recordRuntimeLimitMeasurement = params?.recordRuntimeLimitMeasurement;
    const queueLimits = params?.queueLimits;
    let sequence = 0;

    const disposeSubscription = (subscription: BrokerSubscription): void => {
        if (subscription.disposed) return;
        subscription.disposed = true;
        subscription.queue.length = 0;
        subscription.queueHead = 0;
        subscription.pendingDeliveries = 0;
        subscription.pendingBytes = 0;
        const bucket = subscriptionsByRef.get(subscription.refKey);
        if (bucket) {
            bucket.delete(subscription);
            if (bucket.size === 0) subscriptionsByRef.delete(subscription.refKey);
        }
        sortedTargetsByRef.delete(subscription.refKey);
    };

    const drain = (subscription: BrokerSubscription): void => {
        if (subscription.processing || subscription.disposed) return;
        subscription.processing = true;
        void (async () => {
            try {
                while (!subscription.disposed) {
                    if (subscription.queueHead >= subscription.queue.length) {
                        subscription.queue.length = 0;
                        subscription.queueHead = 0;
                        return;
                    }
                    const queued = subscription.queue[subscription.queueHead]!;
                    subscription.queue[subscription.queueHead] = undefined as never;
                    subscription.queueHead += 1;
                    if (subscription.queueHead >= subscription.queue.length) {
                        subscription.queue.length = 0;
                        subscription.queueHead = 0;
                    } else if (subscription.queueHead >= 64 && subscription.queueHead * 2 >= subscription.queue.length) {
                        subscription.queue.splice(0, subscription.queueHead);
                        subscription.queueHead = 0;
                    }
                    if (!subscription.isCurrent()) {
                        disposeSubscription(subscription);
                        return;
                    }
                    if (!subscription.isEffectCapable()) {
                        subscription.pendingDeliveries -= 1;
                        subscription.pendingBytes -= queued.bytes;
                        continue;
                    }
                    try {
                        await withPluginEventActionOrigin(queued.publication.identity.originActionCaller,
                            () => subscription.listener(queued.publication.event));
                    } catch (error) {
                        try {
                            params?.onListenerError?.({
                                publication: queued.publication,
                                subscriptionIdentity: subscription.identity,
                                error,
                            });
                        } catch {
                            // Listener diagnostics are failure-isolated from broker delivery.
                        }
                    } finally {
                        if (!subscription.disposed) {
                            subscription.pendingDeliveries -= 1;
                            subscription.pendingBytes -= queued.bytes;
                        }
                    }
                }
            } finally {
                subscription.processing = false;
                if (!subscription.disposed && subscription.queueHead < subscription.queue.length) drain(subscription);
            }
        })();
    };

    const disposeHostSubscription = (subscription: HostBrokerSubscription): void => {
        if (subscription.disposed) return;
        subscription.disposed = true;
        subscription.queue.length = 0;
        subscription.queueHead = 0;
        const bucket = hostSubscriptionsByEventId.get(subscription.target.eventId);
        if (bucket) {
            bucket.delete(subscription);
            if (bucket.size === 0) hostSubscriptionsByEventId.delete(subscription.target.eventId);
        }
    };

    const drainHost = (subscription: HostBrokerSubscription): void => {
        if (subscription.processing || subscription.disposed) return;
        subscription.processing = true;
        void (async () => {
            try {
                while (!subscription.disposed) {
                    if (subscription.queueHead >= subscription.queue.length) {
                        subscription.queue.length = 0;
                        subscription.queueHead = 0;
                        return;
                    }
                    const queued = subscription.queue[subscription.queueHead]!;
                    subscription.queue[subscription.queueHead] = undefined as never;
                    subscription.queueHead += 1;
                    if (subscription.queueHead >= subscription.queue.length) {
                        subscription.queue.length = 0;
                        subscription.queueHead = 0;
                    } else if (subscription.queueHead >= 64 && subscription.queueHead * 2 >= subscription.queue.length) {
                        subscription.queue.splice(0, subscription.queueHead);
                        subscription.queueHead = 0;
                    }
                    if (!subscription.isCurrent()) {
                        disposeHostSubscription(subscription);
                        return;
                    }
                    if (!subscription.isEffectCapable()) continue;
                    try {
                        await subscription.listener(queued);
                    } catch (error) {
                        try {
                            params?.onHostListenerError?.({ event: queued, error });
                        } catch {
                            // Host Event diagnostics are failure-isolated from lifecycle producers.
                        }
                    }
                }
            } finally {
                subscription.processing = false;
                if (!subscription.disposed && subscription.queueHead < subscription.queue.length) drainHost(subscription);
            }
        })();
    };

    const deliverHostEventEnvelope = (event: HostEventEnvelopeV1, accountAudience?: HostEventAccountAudience): void => {
        const accountBound = event.eventId === HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1;
        if (accountBound && !accountAudience) return;
        const bucket = hostSubscriptionsByEventId.get(event.eventId);
        if (!bucket || bucket.size === 0) return;
        for (const subscription of bucket) {
            if (!subscription.isCurrent()) {
                disposeHostSubscription(subscription);
                continue;
            }
            if (accountBound && (
                subscription.accountAudience?.serverId !== accountAudience?.serverId
                || subscription.accountAudience?.accountId !== accountAudience?.accountId
            )) continue;
            if (!subscription.isEffectCapable()) continue;
            if (
                subscription.target.scope.kind === 'session'
                && (
                    event.scope.kind !== 'session'
                    || subscription.target.scope.sessionId !== event.scope.sessionId
                )
            ) continue;
            if (
                subscription.target.scope.kind === 'account'
                && event.scope.kind !== 'account'
            ) continue;
            subscription.queue.push(event);
            drainHost(subscription);
        }
    };

    const publishHostEventEnvelope = (input: HostEventEnvelopeV1, accountAudience?: HostEventAccountAudience): void => {
        const target = HostEventTargetV1Schema.safeParse({
            eventId: input.eventId,
            scope: input.scope,
        });
        if (!target.success || target.data.scope.kind === 'current-session') {
            throw eventError('plugin_host_events_invalid_event', 'Host Event envelope is invalid');
        }
        const payload = parseHostEventPayloadV1(input.eventId, input.payload);
        const event = Object.freeze({
            eventId: input.eventId,
            scope: Object.freeze({ ...input.scope }),
            payload,
        }) as HostEventEnvelopeV1;
        deliverHostEventEnvelope(event, accountAudience);
    };

    return Object.freeze({
        async emit(input): Promise<PluginEventEmitResult> {
            if (!Number.isSafeInteger(sequence + 1)) {
                throw eventError('plugin_events_sequence_exhausted', 'Plugin event broker sequence is exhausted');
            }
            const nextSequence = sequence + 1;
            const event = Object.freeze({
                ref: Object.freeze({ ...input.event.ref }),
                payload: input.event.payload,
                sequence: nextSequence,
            });
            const refKey = pluginEventRefKey(event.ref);
            const bucket = subscriptionsByRef.get(refKey);
            const targets: BrokerSubscription[] = [];
            if (bucket && bucket.size > 0) {
                let ordered = sortedTargetsByRef.get(refKey);
                if (!ordered) {
                    ordered = [...bucket].sort((left, right) => (
                        left.priority - right.priority
                        || left.orderKey.localeCompare(right.orderKey)
                    ));
                    sortedTargetsByRef.set(refKey, ordered);
                }
                for (const subscription of ordered) {
                    if (!subscription.isCurrent()) {
                        disposeSubscription(subscription);
                        continue;
                    }
                    if (!subscription.isEffectCapable()) continue;
                    targets.push(subscription);
                }
            }
            const publication = Object.freeze({
                event,
                identity: input.identity,
            });
            const bytes = targets.length > 0 && (queueLimits || recordRuntimeLimitMeasurement)
                ? encodedPublicationBytes(publication) : 0;
            if (queueLimits && bytes > queueLimits.pendingBytesPerSubscription) {
                if (recordRuntimeLimitMeasurement) {
                    const highWater = readAttemptedSubscriptionQueueHighWater(targets, bytes);
                    recordRuntimeLimitMeasurement(Object.freeze({
                        family: 'plugin-event-broker',
                        ...highWater,
                        backpressured: true,
                    }));
                }
                throw eventError('plugin_event_backpressure', 'Plugin event exceeds the per-subscription byte limit');
            }
            const exceedsLimit = queueLimits && targets.some((subscription) => (
                subscription.pendingDeliveries + 1 > queueLimits.pendingDeliveriesPerSubscription
                || subscription.pendingBytes + bytes > queueLimits.pendingBytesPerSubscription
            ));
            if (exceedsLimit) {
                if (recordRuntimeLimitMeasurement) {
                    const highWater = readAttemptedSubscriptionQueueHighWater(targets, bytes);
                    recordRuntimeLimitMeasurement(Object.freeze({
                        family: 'plugin-event-broker',
                        ...highWater,
                        backpressured: true,
                    }));
                }
                throw eventError('plugin_event_backpressure', 'Plugin event queue capacity is unavailable');
            }
            sequence = nextSequence;
            for (const subscription of targets) {
                subscription.queue.push(Object.freeze({ publication, bytes }));
                subscription.pendingDeliveries += 1;
                subscription.pendingBytes += bytes;
            }
            if (targets.length > 0 && recordRuntimeLimitMeasurement) {
                const highWater = readSubscriptionQueueHighWater(targets);
                recordRuntimeLimitMeasurement(Object.freeze({
                    family: 'plugin-event-broker',
                    ...highWater,
                    backpressured: false,
                    sequence,
                }));
            }
            for (const subscription of targets) drain(subscription);
            return Object.freeze({
                status: 'admitted',
                sequence,
                subscriberCount: targets.length,
            });
        },
        subscribe(subscriptionParams): Disposable {
            const ref = Object.freeze({ ...subscriptionParams.ref });
            const refKey = pluginEventRefKey(ref);
            const subscription: BrokerSubscription = {
                refKey,
                ref,
                identity: subscriptionParams.identity,
                listener: subscriptionParams.listener,
                isCurrent: subscriptionParams.isCurrent,
                isEffectCapable:
                    subscriptionParams.isEffectCapable
                    ?? (() => true),
                priority: subscriptionParams.priority ?? 0,
                orderKey: subscriptionParams.orderKey ?? '',
                queue: [],
                queueHead: 0,
                pendingDeliveries: 0,
                pendingBytes: 0,
                processing: false,
                disposed: false,
            };
            let bucket = subscriptionsByRef.get(refKey);
            if (!bucket) {
                bucket = new Set();
                subscriptionsByRef.set(refKey, bucket);
            }
            bucket.add(subscription);
            sortedTargetsByRef.delete(refKey);
            return Object.freeze({
                dispose() {
                    disposeSubscription(subscription);
                },
            });
        },
        publishHostEvent(input): void {
            const eventId = hostEventIdForSemanticEventV1(input);
            const payload = parseHostEventPayloadV1(eventId, input);
            if (!('sessionId' in payload)) {
                throw eventError('plugin_host_events_invalid_event', 'Runtime Host Event has no Session scope');
            }
            const sessionId = payload.sessionId;
            if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
                throw eventError('plugin_host_events_invalid_event', 'Host Event envelope is invalid');
            }
            deliverHostEventEnvelope(Object.freeze({
                eventId,
                scope: Object.freeze({ kind: 'session' as const, sessionId }),
                payload,
            }) as HostEventEnvelopeV1);
        },
        publishHostEventEnvelope(input, options): void {
            publishHostEventEnvelope(input, options?.accountAudience);
        },
        subscribeHost(subscriptionParams): Disposable {
            const parsed = HostEventTargetV1Schema.safeParse(subscriptionParams.target);
            if (!parsed.success) {
                throw eventError('plugin_host_events_invalid_target', 'Host Event subscription target is invalid');
            }
            const target: HostBrokerSubscription['target'] | null = parsed.data.scope.kind === 'current-session'
                ? subscriptionParams.currentSessionId
                    ? Object.freeze({
                        eventId: parsed.data.eventId,
                        scope: Object.freeze({ kind: 'session' as const, sessionId: subscriptionParams.currentSessionId }),
                    })
                    : subscriptionParams.bindCurrentSessionToEvent
                        ? Object.freeze({
                            eventId: parsed.data.eventId,
                            scope: Object.freeze({ kind: 'event-session' as const }),
                        })
                        : null
                : Object.freeze({
                    eventId: parsed.data.eventId,
                    scope: Object.freeze({ ...parsed.data.scope }),
                });
            if (!target) {
                throw eventError('plugin_host_events_current_session_unavailable', 'A current-session Host Event target requires a bound session');
            }
            const accountAudience = subscriptionParams.accountAudience;
            if (target.eventId === HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1 && !accountAudience) {
                return Object.freeze({ dispose() {} });
            }
            const subscription: HostBrokerSubscription = {
                target,
                ...(accountAudience ? { accountAudience: Object.freeze({ serverId: accountAudience.serverId, accountId: accountAudience.accountId }) } : {}),
                listener: subscriptionParams.listener,
                isCurrent: subscriptionParams.isCurrent,
                isEffectCapable:
                    subscriptionParams.isEffectCapable
                    ?? (() => true),
                queue: [],
                queueHead: 0,
                processing: false,
                disposed: false,
            };
            let bucket = hostSubscriptionsByEventId.get(target.eventId);
            if (!bucket) {
                bucket = new Set();
                hostSubscriptionsByEventId.set(target.eventId, bucket);
            }
            bucket.add(subscription);
            return Object.freeze({
                dispose() {
                    disposeHostSubscription(subscription);
                },
            });
        },
    });
}

type EventDeclarationMap = ReadonlyMap<string, readonly ParsedPluginEventContributionV1[]>;

export type PluginInvocationEventsHost = Readonly<{
    broker: StablePluginEventsBroker;
    installedHostEventAccount?: HostEventAccountAudience;
    declarationsByPluginId: EventDeclarationMap;
    activePluginIds: Pick<ReadonlySet<string>, 'has'>;
}>;

function readPublishedEvent(
    declarations: EventDeclarationMap,
    ref: PluginContributionRef,
): Extract<ParsedPluginEventContributionV1, Readonly<{ kind: 'event' }>> | null {
    const declaration = declarations.get(ref.pluginId)?.find((candidate) => (
        candidate.kind === 'event' && candidate.id === ref.localId
    ));
    return declaration?.kind === 'event' ? declaration : null;
}

function hasDeclaredSubscription(
    declarations: EventDeclarationMap,
    pluginId: string,
    ref: PluginContributionRef,
): boolean {
    return declarations.get(pluginId)?.some((candidate) => (
        candidate.kind === 'subscription'
        && candidate.target.kind === 'plugin'
        && (typeof candidate.target.event === 'string'
            ? pluginId === ref.pluginId && candidate.target.event === ref.localId
            : candidate.target.event.pluginId === ref.pluginId && candidate.target.event.localId === ref.localId)
    )) === true;
}

function readJsonPayload(payload: unknown): JsonValue {
    try {
        return clonePluginPlainData(payload, {
            path: 'payload',
            invalid: (message) => eventError('plugin_events_invalid_payload', message),
        }) as JsonValue;
    } catch (error) {
        if (isPluginError(error)) throw error;
        throw eventError('plugin_events_invalid_payload', 'Plugin event payload must contain bounded strict JSON data');
    }
}

export type DeclaredEventSubscriptionRegistration = Readonly<{
    pluginId: string;
    pluginVersion: string;
    occurrenceId: string;
    localId: string;
    handler(payload: JsonValue, context: PluginInvocationContext): unknown;
}>;

function resolveDeclaredSubscriptionRef(
    pluginId: string,
    declaration: Extract<ParsedPluginEventContributionV1, Readonly<{ kind: 'subscription' }>>,
): PluginContributionRef {
    if (declaration.target.kind !== 'plugin') {
        throw eventError('plugin_events_invalid_target', 'Plugin event subscription target is not a plugin event');
    }
    return typeof declaration.target.event === 'string'
        ? Object.freeze({ pluginId, localId: declaration.target.event })
        : Object.freeze({ ...declaration.target.event });
}

/** Bind committed manifest subscription registrations to the canonical daemon-local broker. */
export function bindDeclaredEventSubscriptions(params: Readonly<{
    host: PluginInvocationEventsHost;
    registrations: readonly DeclaredEventSubscriptionRegistration[];
    isOccurrenceCurrent(registration: DeclaredEventSubscriptionRegistration): boolean;
    isEffectCapable?(registration: DeclaredEventSubscriptionRegistration): boolean;
    createContext(input: Readonly<{
        pluginId: string;
        pluginVersion: string;
        occurrenceId: string;
        localId: string;
        sessionId?: string;
        hostEventAccountAudience?: HostEventAccountAudience;
        signal: AbortSignal;
    }>): Readonly<{
        context: PluginInvocationContext;
        complete(): void;
    }>;
}>): Disposable {
    const bindings: Array<Readonly<{ controller: AbortController; disposable: Disposable }>> = [];
    let disposed = false;

    try {
        for (const registration of params.registrations) {
            const declaration = params.host.declarationsByPluginId.get(registration.pluginId)?.find((candidate) => (
                candidate.kind === 'subscription' && candidate.id === registration.localId
            ));
            if (!declaration || declaration.kind !== 'subscription') {
                throw eventError(
                    'plugin_events_subscription_undeclared',
                    `Plugin subscription '${registration.pluginId}/${registration.localId}' is not declared`,
                );
            }
            if (declaration.target.kind === 'host') {
                const controller = new AbortController();
                const identity = Object.freeze({
                    pluginId: registration.pluginId,
                    pluginVersion: registration.pluginVersion,
                    contributionId: registration.localId,
                    contributionQualifiedId: `${registration.pluginId}/events/${encodeURIComponent(registration.localId)}`,
                    occurrenceId: registration.occurrenceId,
                    correlationId: `${registration.pluginId}/events/${registration.localId}`,
                    surface: 'cli' as const,
                });
                const isCurrent = (): boolean => (
                    !disposed
                    && !controller.signal.aborted
                    && params.isOccurrenceCurrent(registration)
                );
                const isEffectCapable = (): boolean => (
                    isCurrent()
                    && (params.isEffectCapable?.(registration) ?? true)
                );
                const accountAudience = declaration.target.eventId === HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1
                    ? params.host.installedHostEventAccount
                    : undefined;
                const disposable = params.host.broker.subscribeHost({
                    target: HostEventTargetV1Schema.parse({
                        eventId: declaration.target.eventId,
                        scope: declaration.target.scope,
                    }),
                    bindCurrentSessionToEvent: true,
                    ...(accountAudience ? { accountAudience } : {}),
                    isCurrent,
                    isEffectCapable,
                    async listener(event) {
                        if (!isEffectCapable()) return;
                        if (declaration.filterSchema) {
                            const filter = validatePluginEventPayloadSchema({
                                payloadSchema: declaration.filterSchema,
                                payload: event.payload,
                            });
                            if (!filter.success) return;
                        }
                        const invocation = params.createContext({
                            pluginId: registration.pluginId,
                            pluginVersion: registration.pluginVersion,
                            occurrenceId: registration.occurrenceId,
                            localId: registration.localId,
                            ...(accountAudience ? { hostEventAccountAudience: accountAudience } : {}),
                            ...(event.scope.kind === 'session'
                                ? { sessionId: event.scope.sessionId }
                                : {}),
                            signal: controller.signal,
                        });
                        try {
                            if (!isEffectCapable()) return;
                            await registration.handler(event.payload as JsonValue, invocation.context);
                        } finally {
                            invocation.complete();
                        }
                    },
                });
                bindings.push(Object.freeze({ controller, disposable }));
                continue;
            }
            const ref = resolveDeclaredSubscriptionRef(registration.pluginId, declaration);
            if (!readPublishedEvent(params.host.declarationsByPluginId, ref)) {
                if (declaration.target.optional) continue;
                throw eventError(
                    'plugin_events_target_unavailable',
                    `Plugin event target '${ref.pluginId}/${ref.localId}' is unavailable`,
                );
            }
            const controller = new AbortController();
            const identity = Object.freeze({
                pluginId: registration.pluginId,
                pluginVersion: registration.pluginVersion,
                contributionId: registration.localId,
                contributionQualifiedId: `${registration.pluginId}/events/${encodeURIComponent(registration.localId)}`,
                occurrenceId: registration.occurrenceId,
                correlationId: `${registration.pluginId}/events/${registration.localId}`,
                surface: 'cli' as const,
            });
            const isCurrent = (): boolean => (
                !disposed
                && !controller.signal.aborted
                && params.isOccurrenceCurrent(registration)
            );
            const isEffectCapable = (): boolean => (
                isCurrent()
                && (params.isEffectCapable?.(registration) ?? true)
            );
            const disposable = params.host.broker.subscribe({
                ref,
                identity,
                priority: declaration.priority ?? 0,
                orderKey: `${registration.pluginId}\u0000${registration.localId}`,
                isCurrent,
                isEffectCapable,
                async listener(event) {
                    if (!isEffectCapable()) return;
                    if (declaration.filterSchema) {
                        const filter = validatePluginEventPayloadSchema({
                            payloadSchema: declaration.filterSchema,
                            payload: event.payload,
                        });
                        if (!filter.success) return;
                    }
                    const invocation = params.createContext({
                        pluginId: registration.pluginId,
                        pluginVersion: registration.pluginVersion,
                        occurrenceId: registration.occurrenceId,
                        localId: registration.localId,
                        signal: controller.signal,
                    });
                    try {
                        if (!isEffectCapable()) return;
                        await registration.handler(event.payload, invocation.context);
                    } finally {
                        invocation.complete();
                    }
                },
            });
            bindings.push(Object.freeze({ controller, disposable }));
        }
    } catch (error) {
        disposed = true;
        for (const binding of bindings.reverse()) {
            binding.controller.abort();
            void binding.disposable.dispose();
        }
        throw error;
    }

    return Object.freeze({
        async dispose() {
            if (disposed) return;
            disposed = true;
            const errors: unknown[] = [];
            for (const binding of bindings.reverse()) {
                binding.controller.abort();
                try {
                    await binding.disposable.dispose();
                } catch (error) {
                    errors.push(error);
                }
            }
            if (errors.length === 1) throw errors[0];
            if (errors.length > 1) throw new AggregateError(errors, 'Plugin event subscription disposal failed');
        },
    });
}

export function createPluginInvocationPluginEventsService(params: Readonly<{
    seed: PluginInvocationServicesSeed;
}> & PluginInvocationEventsHost): PluginEvents {
    const ensureCurrent = (signal?: AbortSignal): void => {
        if (signal?.aborted || params.seed.signal.aborted || !params.seed.isOccurrenceCurrent()
            || !params.activePluginIds.has(params.seed.plugin.id)) {
            throw eventError('plugin_events_generation_retired', 'Plugin event invocation occurrenceId is no longer current');
        }
    };
    const identity = Object.freeze({
        pluginId: params.seed.plugin.id,
        pluginVersion: params.seed.plugin.version,
        contributionId: params.seed.contribution.id,
        contributionQualifiedId: params.seed.contribution.qualifiedId,
        occurrenceId: params.seed.occurrenceId,
        correlationId: params.seed.correlationId,
        surface: params.seed.surface,
    });
    return Object.freeze({
        async emit<T extends JsonValue>(
            eventId: string,
            payload: T,
            options?: { signal?: AbortSignal },
        ): Promise<PluginEventEmitResult> {
            ensureCurrent(options?.signal);
            if (typeof eventId !== 'string') {
                throw eventError('plugin_events_invalid_ref', 'Plugin event id is invalid');
            }
            if (eventId.startsWith(HAPPIER_HOST_EVENT_PREFIX_V1)) {
                throw eventError('plugin_events_reserved', `Plugin event '${eventId}' uses the reserved host namespace`);
            }
            if (RESERVED_RUNTIME_EVENT_IDS.has(eventId)) {
                throw eventError('plugin_events_reserved', `Plugin event '${eventId}' uses a reserved agent runtime event id`);
            }
            if (!PluginContributionLocalIdSchema.safeParse(eventId).success) {
                throw eventError('plugin_events_invalid_ref', 'Plugin event id is invalid');
            }
            const ref = Object.freeze({ pluginId: params.seed.plugin.id, localId: eventId });
            const declaration = readPublishedEvent(params.declarationsByPluginId, ref);
            if (!declaration) {
                throw eventError('plugin_events_undeclared', `Plugin event '${eventId}' is not declared by '${params.seed.plugin.id}'`);
            }
            const normalizedPayload = readJsonPayload(payload);
            if (declaration.payloadSchema) {
                const validation = validatePluginEventPayloadSchema({
                    payloadSchema: declaration.payloadSchema,
                    payload: normalizedPayload,
                });
                if (!validation.success) {
                    throw eventError('plugin_events_invalid_payload', validation.message);
                }
            }
            ensureCurrent(options?.signal);
            const originActionCaller = resolvePluginActionCaller(params.seed)?.initiatingCaller;
            return await params.broker.emit({ event: { ref, payload: normalizedPayload },
                identity: { ...identity, ...(originActionCaller ? { originActionCaller } : {}) } });
        },
        subscribe<T extends JsonValue>(
            ref: PluginContributionRef,
            listener: (event: Readonly<{ ref: PluginContributionRef; payload: T; sequence: number }>) => void | Promise<void>,
        ): Disposable {
            ensureCurrent();
            if (typeof listener !== 'function') {
                throw eventError('plugin_events_invalid_listener', 'Plugin event listener must be callable');
            }
            const normalizedRef = readEventRef(ref);
            if (RESERVED_RUNTIME_EVENT_IDS.has(normalizedRef.localId)) {
                throw eventError('plugin_events_reserved', `Plugin event '${normalizedRef.localId}' uses a reserved agent runtime event id`);
            }
            if (!readPublishedEvent(params.declarationsByPluginId, normalizedRef)) {
                throw eventError('plugin_events_target_unavailable', `Plugin event target '${normalizedRef.pluginId}/${normalizedRef.localId}' is unavailable`);
            }
            if (!hasDeclaredSubscription(params.declarationsByPluginId, params.seed.plugin.id, normalizedRef)) {
                throw eventError('plugin_events_subscription_undeclared', `Plugin subscription to '${normalizedRef.pluginId}/${normalizedRef.localId}' is not declared`);
            }
            const disposable = params.broker.subscribe({
                ref: normalizedRef,
                identity,
                listener: listener as (event: DeliveredPluginEvent) => void | Promise<void>,
                isCurrent: () => !params.seed.signal.aborted && params.seed.isOccurrenceCurrent(),
            });
            const abort = () => { void disposable.dispose(); };
            params.seed.signal.addEventListener('abort', abort, { once: true });
            if (params.seed.signal.aborted || !params.seed.isOccurrenceCurrent()) {
                params.seed.signal.removeEventListener('abort', abort);
                try {
                    void disposable.dispose();
                } catch {
                    // The occurrenceId fence is authoritative even if best-effort cleanup fails.
                }
                throw eventError('plugin_events_generation_retired', 'Plugin event invocation occurrenceId is no longer current');
            }
            let disposed = false;
            return Object.freeze({
                dispose() {
                    if (disposed) return;
                    disposed = true;
                    params.seed.signal.removeEventListener('abort', abort);
                    return disposable.dispose();
                },
            });
        },
    });
}

function readDiscussionSubscriptionAccount(
    seed: PluginInvocationServicesSeed,
    installedAccount: HostEventAccountAudience | undefined,
): HostEventAccountAudience | undefined {
    if (seed.readActiveTurnAdmissionWitness) {
        return seed.readActiveTurnAdmissionWitness()?.actionRequestAttributionV1?.requester ?? undefined;
    }
    const attribution = seed.actionRequestAttributionV1 ?? seed.approvalContext?.actionRequestAttributionV1;
    if (attribution) return attribution.requester ?? undefined;
    if (seed.hostEventAccountAudience) return seed.hostEventAccountAudience;
    if (seed.admittedRequesterAccountId !== undefined) {
        const accountId = seed.admittedRequesterAccountId;
        const serverId = seed.externalActionContext?.serverIdentityId
            ?? seed.approvalContext?.externalActionExecutionAuthorization?.binding.serverIdentityId
            ?? seed.approvalContext?.authenticatedLocalRootCustody?.serverIdentityId
            ?? seed.approvalContext?.serverIdentityId;
        return accountId && serverId ? { accountId, serverId } : undefined;
    }
    return seed.surface === 'background' ? installedAccount : undefined;
}

export function createPluginInvocationHostEventsService(params: Readonly<{
    seed: PluginInvocationServicesSeed;
    broker: StablePluginEventsBroker;
    installedHostEventAccount?: HostEventAccountAudience;
}>): HostEvents {
    return Object.freeze({
        subscribe<Id extends HostEventIdV1>(
            target: HostEventTargetV1<Id>,
            listener: (event: HostEventEnvelopeV1<Id>) => void | Promise<void>,
        ): Disposable {
            if (params.seed.signal.aborted || !params.seed.isOccurrenceCurrent()) {
                throw eventError('plugin_events_generation_retired', 'Plugin event invocation occurrenceId is no longer current');
            }
            if (typeof listener !== 'function') {
                throw eventError('plugin_host_events_invalid_listener', 'Host Event listener must be callable');
            }
            const accountAudience = target?.eventId === HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1
                ? readDiscussionSubscriptionAccount(params.seed, params.installedHostEventAccount)
                : undefined;
            const disposable = params.broker.subscribeHost({
                target,
                ...(accountAudience ? { accountAudience } : {}),
                ...(params.seed.session ? { currentSessionId: params.seed.session.id } : {}),
                listener: (event) => listener(event as HostEventEnvelopeV1<Id>),
                isCurrent: () => !params.seed.signal.aborted && params.seed.isOccurrenceCurrent(),
            });
            const abort = () => { void disposable.dispose(); };
            params.seed.signal.addEventListener('abort', abort, { once: true });
            if (params.seed.signal.aborted || !params.seed.isOccurrenceCurrent()) {
                params.seed.signal.removeEventListener('abort', abort);
                try {
                    void disposable.dispose();
                } catch {
                    // The occurrenceId fence is authoritative even if best-effort cleanup fails.
                }
                throw eventError('plugin_events_generation_retired', 'Plugin event invocation occurrenceId is no longer current');
            }
            let disposed = false;
            return Object.freeze({
                dispose() {
                    if (disposed) return;
                    disposed = true;
                    params.seed.signal.removeEventListener('abort', abort);
                    return disposable.dispose();
                },
            });
        },
    });
}

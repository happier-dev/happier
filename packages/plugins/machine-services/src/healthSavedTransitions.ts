import { HealthCheckResultV1ProtocolSchema, HealthCheckTransitionV1ProtocolSchema, SavedHealthTransitionSourceV1ProtocolSchema, createSavedHealthTransitionSourceInstanceIdV1,
    projectHealthCheckFailureFactV1, type SavedHealthTransitionSourceV1,
    computeCanonicalDomainSeparatedDigest, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createProtocolStoredReadSchema, defineProtocolArray, defineProtocolLiteral, defineProtocolNumber,
    defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { createPluginEventAutomationSetupResultV1JsonSchema, type HostEventEnvelope, type PluginEventObservationV1 } from '@happier-dev/plugin-sdk/events';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import type { BackgroundServiceContext, PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { HEALTH_RESULT_CHECKPOINT_PREFIX, healthResultCheckpointKey, healthResultProjectionSchema, healthResultSourceSchema } from './healthResultProjection.js';
import { HEALTH_CHECK_FAILED_EVENT, HEALTH_CHECK_RECOVERED_EVENT, MACHINE_SERVICES_PLUGIN_ID } from './healthSetup.js';

const ordinal = defineProtocolNumber({ integer: true, minimum: 0 });
const status = defineProtocolUnion([defineProtocolLiteral('up'), defineProtocolLiteral('down'), defineProtocolLiteral('degraded')]);
const transition = defineProtocolObject({ checkId: defineProtocolString(), ordinal,
    result: HealthCheckResultV1ProtocolSchema, receivedAt: ordinal,
    renewalFailureAt: ordinal.optional(),
}, { policy: 'closed' });
const renewalFailure = defineProtocolObject({ checkId: defineProtocolString(), attemptAt: ordinal,
    incumbentOutsideFingerprint: defineProtocolString({ minLength: 1 }).optional(),
}, { policy: 'closed' });
export const healthTransitionCursorSchema = defineProtocolObject({ basis: defineProtocolString(),
    checks: defineProtocolArray(defineProtocolObject({ checkId: defineProtocolString(), status, ordinal }, { policy: 'closed' })),
    current: healthResultProjectionSchema.optional(), pending: defineProtocolArray(transition).optional(),
    source: healthResultSourceSchema.optional(),
    renewalFailures: defineProtocolArray(renewalFailure).optional(),
    transitions: defineProtocolArray(transition).optional(),
}, { policy: 'closed' });
export type HealthTransitionCursor = ReturnType<typeof healthTransitionCursorSchema.parse>;
export const healthTransitionCursorStoredSchema = createProtocolStoredReadSchema(healthTransitionCursorSchema);

export function committedHealthStatus(value: ReturnType<typeof transition.parse>) {
    return value.renewalFailureAt === undefined ? value.result.status : 'down';
}

export function projectCommittedHealthTransition(
    sourceInstanceId: string,
    subject: ReturnType<typeof HealthCheckTransitionV1ProtocolSchema.parse>['subject'],
    value: ReturnType<typeof transition.parse>,
): ReturnType<typeof HealthCheckTransitionV1ProtocolSchema.parse> {
    const vantage = value.result.cause?.vantage;
    const recovered = committedHealthStatus(value) === 'up';
    const failureFact = recovered ? undefined : value.renewalFailureAt === undefined
        ? projectHealthCheckFailureFactV1(value.result.cause)
        : { kind: 'endpoint' as const, reason: 'certificate_renewal_failed' as const };
    return {
        sourceInstanceId,
        subject,
        checkId: value.checkId,
        transition: recovered ? 'recovered' : 'failed',
        observedAt: value.renewalFailureAt ?? value.result.observedAt,
        ...(value.result.status === 'degraded' ? { failureStatus: 'degraded' as const } : {}),
        ...(failureFact === undefined ? {} : { failureFact }),
        ...(vantage === undefined ? {} : { vantage }),
    };
}

const setup = defineProtocolObject({ v: defineProtocolLiteral(1), serverId: defineProtocolString({ minLength: 1 }),
    nativeSourceInstanceId: defineProtocolString().optional() }, { policy: 'closed' });
export const savedHealthTransitionSourceSchema = SavedHealthTransitionSourceV1ProtocolSchema;
export type SavedHealthTransitionSource = SavedHealthTransitionSourceV1;
export const savedHealthTransitionActions = Object.fromEntries([HEALTH_CHECK_FAILED_EVENT, HEALTH_CHECK_RECOVERED_EVENT].map(event => [`${event}/setup`, {
    title: { key: 'plugins.machineServices.text.chooseAHealthCheck', fallback: 'Choose a health check' }, execution: { target: 'daemon' as const }, scopes: ['global', 'machine'] as const,
    surfaces: ['plugin', 'ui', 'cli', 'agent', 'mcp'] as const, dangerLevel: 'safe' as const, readOnly: true, returnsContent: 'none' as const,
    inputHints: { submitLabel: { key: 'bundledPlugins.shared.useThisSource', fallback: 'Use this source' }, fields: [
        { path: 'serverId', title: { key: 'bundledPlugins.shared.home', fallback: 'Home' }, widget: 'select' as const,
            inputType: { hostType: 'homeId' as const }, required: true },
        { path: 'nativeSourceInstanceId', title: { key: 'plugins.machineServices.text.savedHealthCheck', fallback: 'Saved health check' }, widget: 'select' as const,
            inputType: { hostType: 'savedHealthSourceId' as const }, placeholder: { key: 'plugins.machineServices.text.anySavedHealthCheck', fallback: 'Any saved health check' } },
    ] },
    inputSchema: setup, resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, savedHealthTransitionSourceSchema.jsonSchema),
    async run(input: unknown, context: PluginInvocationContext) {
        const selected = setup.parse(input);
        const sourceConfig = savedHealthTransitionSourceSchema.parse({ ...selected, observingSince: context.invokedAtMs });
        return { v: 1 as const, sourceContractVersion: 1,
            sourceInstanceId: createSavedHealthTransitionSourceInstanceIdV1(event, sourceConfig),
            sourceConfig, displayLabel: selected.nativeSourceInstanceId === undefined ? 'Saved health checks' : 'Selected health check' };
    },
}]));

export type SavedHealthTransitionCheckpoint = Readonly<{ savedSource: string; seen: ReadonlyMap<string, string>;
    processed: ReadonlyMap<string, HealthTransitionCursor | undefined> }>;
type Listener = { seen: ReadonlyMap<string, string>; pendingKeys: Set<string>; nativeSourceInstanceId?: string; scopedKey?: string };

const WAKE_CONCURRENCY = 8;

async function wakeBounded(ids: readonly string[], wake: (sourceInstanceId?: string) => Promise<void>): Promise<void> {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(WAKE_CONCURRENCY, ids.length) }, async () => {
        while (next < ids.length) await wake(ids[next++]!);
    }));
}

function addToIndex(index: Map<string, Set<string>>, key: string, id: string): void {
    let bucket = index.get(key);
    if (!bucket) { bucket = new Set(); index.set(key, bucket); }
    bucket.add(id);
}

function removeFromIndex(index: Map<string, Set<string>>, key: string, id: string): void {
    const bucket = index.get(key);
    if (!bucket) return;
    bucket.delete(id);
    if (bucket.size === 0) index.delete(key);
}

/** One demanded Account health reader shared by selector groups. The saved
 * probe checkpoint remains the transition authority; this reader never probes. */
export function createSavedHealthTransitionReader(host?: BackgroundServiceContext['services']['events']['host']) {
    const rows = new Map<string, HealthTransitionCursor>();
    const keysByNativeSourceId = new Map<string, Set<string>>();
    const changedKeys = new Set<string>();
    const listeners = new Map<string, Listener>();
    const wildcardListeners = new Set<string>();
    const listenersByNativeSourceId = new Map<string, Set<string>>();
    const listenersByScopedKey = new Map<string, Set<string>>();
    let fullRead = true;
    let syncSubscriptions: (() => void) | undefined;
    const unindexListener = (id: string, listener: Listener) => {
        wildcardListeners.delete(id);
        if (listener.nativeSourceInstanceId) removeFromIndex(listenersByNativeSourceId, listener.nativeSourceInstanceId, id);
        if (listener.scopedKey) removeFromIndex(listenersByScopedKey, listener.scopedKey, id);
    };
    const indexListener = (id: string, listener: Listener) => {
        if (!listener.nativeSourceInstanceId) wildcardListeners.add(id);
        else {
            addToIndex(listenersByNativeSourceId, listener.nativeSourceInstanceId, id);
            if (listener.scopedKey) addToIndex(listenersByScopedKey, listener.scopedKey, id);
        }
    };
    const save = (checkpoint: SavedHealthTransitionCheckpoint) => {
        const state = listeners.get(checkpoint.savedSource);
        if (state) {
            state.seen = checkpoint.seen;
            for (const [key, row] of checkpoint.processed) if (rows.get(key) === row) state.pendingKeys.delete(key);
        }
    };
    return {
        async observe(context: BackgroundServiceContext, definition: PluginCheckpointedEventSourceDefinitionV1, source: SavedHealthTransitionSource) {
            const kv = requireAccountStorage(context, { code: 'health_check_storage_unavailable', message: 'Health status storage is unavailable' }).kv;
            const scopedKey = source.nativeSourceInstanceId ? healthResultCheckpointKey(source.nativeSourceInstanceId) : undefined;
            const existing = listeners.get(definition.sourceInstanceId);
            const state: Listener = existing ?? (() => {
                const pendingKeys = new Set<string>();
                if (source.nativeSourceInstanceId) {
                    if (scopedKey && rows.has(scopedKey)) pendingKeys.add(scopedKey);
                    const matching = keysByNativeSourceId.get(source.nativeSourceInstanceId);
                    if (matching) for (const key of matching) pendingKeys.add(key);
                } else {
                    for (const key of rows.keys()) pendingKeys.add(key);
                }
                return {
                    seen: new Map<string, string>(),
                    pendingKeys,
                    nativeSourceInstanceId: source.nativeSourceInstanceId,
                    scopedKey,
                };
            })();
            if (existing) unindexListener(definition.sourceInstanceId, existing);
            state.nativeSourceInstanceId = source.nativeSourceInstanceId;
            state.scopedKey = scopedKey;
            listeners.set(definition.sourceInstanceId, state);
            indexListener(definition.sourceInstanceId, state);
            syncSubscriptions?.();
            const apply = (key: string, value: unknown) => {
                const previousSourceId = rows.get(key)?.source?.sourceInstanceId;
                const parsed = healthTransitionCursorStoredSchema.safeParse(value);
                const nextSourceId = parsed.success ? parsed.data.source?.sourceInstanceId : undefined;
                if (previousSourceId && previousSourceId !== nextSourceId) {
                    removeFromIndex(keysByNativeSourceId, previousSourceId, key);
                }
                if (parsed.success && parsed.data.source) {
                    rows.set(key, parsed.data);
                    if (nextSourceId) addToIndex(keysByNativeSourceId, nextSourceId, key);
                } else {
                    rows.delete(key);
                }
                const markBucket = (bucket: ReadonlySet<string> | undefined) => {
                    if (!bucket) return;
                    for (const id of bucket) listeners.get(id)?.pendingKeys.add(key);
                };
                markBucket(wildcardListeners);
                markBucket(listenersByScopedKey.get(key));
                if (nextSourceId) markBucket(listenersByNativeSourceId.get(nextSourceId));
                if (previousSourceId && previousSourceId !== nextSourceId) {
                    markBucket(listenersByNativeSourceId.get(previousSourceId));
                }
            };
            if (fullRead) {
                fullRead = false;
                rows.clear();
                keysByNativeSourceId.clear();
                const keysAtStart = [...changedKeys];
                for (const key of keysAtStart) changedKeys.delete(key);
                try {
                    let cursor: string | undefined;
                    do {
                        const page = await kv.list({ prefix: HEALTH_RESULT_CHECKPOINT_PREFIX, ...(cursor ? { cursor } : {}), signal: context.signal });
                        context.signal.throwIfAborted();
                        for (const row of page.items) if (!('deleted' in row)) apply(row.key, row.value);
                        cursor = page.nextCursor;
                    } while (cursor);
                } catch (error) { fullRead = true; throw error; }
            } else {
                const keys = [...changedKeys];
                for (const key of keys) changedKeys.delete(key);
                if (keys.length > 0) {
                    try {
                        const fetched = await Promise.all(keys.map(async (key) => ({
                            key,
                            row: await kv.get(key, { signal: context.signal }),
                        })));
                        context.signal.throwIfAborted();
                        for (const { key, row } of fetched) {
                            apply(key, row && !('deleted' in row) ? row.value : undefined);
                        }
                    } catch (error) { for (const key of keys) changedKeys.add(key); throw error; }
                }
            }
            const seen = new Map(state.seen);
            const observations: PluginEventObservationV1[] = [];
            const processed = new Map([...state.pendingKeys].map(key => [key, rows.get(key)]));
            for (const [key, row] of processed) {
                if (!row) continue;
                const origin = row.source!;
                if (source.nativeSourceInstanceId && origin.sourceInstanceId !== source.nativeSourceInstanceId) continue;
                for (const value of row.transitions ?? []) {
                    if (value.receivedAt < source.observingSince) continue;
                    const committedStatus = committedHealthStatus(value);
                    const eventId = committedStatus === 'up' ? HEALTH_CHECK_RECOVERED_EVENT : HEALTH_CHECK_FAILED_EVENT;
                    if (definition.eventRef.localId !== eventId) continue;
                    const occurrenceId = computeCanonicalDomainSeparatedDigest('happier.health.transition.v1',
                        [origin.sourceInstanceId, row.basis, value.checkId, String(value.ordinal), committedStatus]);
                    const checkKey = `${key}:${value.checkId}`;
                    if (state.seen.get(checkKey) === occurrenceId) continue;
                    seen.set(checkKey, occurrenceId);
                    const payload = projectCommittedHealthTransition(origin.sourceInstanceId, origin.subject, value);
                    observations.push({ eventRef: definition.eventRef, sourceInstanceId: definition.sourceInstanceId,
                        sourceContractVersion: definition.sourceContractVersion, occurrenceId,
                        occurredAt: payload.observedAt, observationReceivedAt: value.receivedAt, observedDelta: 1,
                        payload,
                        subjectContexts: [{ role: 'operand', subject: { kind: 'healthCheck', serverId: source.serverId,
                            sourceInstanceId: origin.sourceInstanceId, checkId: value.checkId } },
                            { role: 'context', subject: origin.subject.kind === 'environment' ? { kind: 'environment', serverId: source.serverId, environmentId: origin.subject.environmentId }
                                : { kind: 'machine', serverId: source.serverId, machineId: origin.subject.machineId } }],
                    });
                }
            }
            const checkpoint = { savedSource: definition.sourceInstanceId, seen, processed } satisfies SavedHealthTransitionCheckpoint;
            if (!observations.length) save(checkpoint);
            return { observations, complete: true, nextEligibleAt: null,
                ...(observations.length ? { checkpoint } : {}) };
        },
        save,
        retire(definitions: readonly PluginCheckpointedEventSourceDefinitionV1[]) {
            const active = new Set(definitions.filter(definition => savedHealthTransitionSourceSchema.safeParse(definition.sourceConfig).success).map(definition => definition.sourceInstanceId));
            for (const [id, listener] of listeners) {
                if (!active.has(id)) {
                    unindexListener(id, listener);
                    listeners.delete(id);
                }
            }
            if (!active.size) { rows.clear(); keysByNativeSourceId.clear(); changedKeys.clear(); fullRead = true; }
            syncSubscriptions?.();
        },
        subscribeWake(wake: (sourceInstanceId?: string) => Promise<void>) {
            let account: { dispose(): void } | undefined;
            let reconnect: { dispose(): void } | undefined;
            const onAccount = async (event: HostEventEnvelope<'@happier/account/entities-invalidated'>) => {
                if (!listeners.size) return;
                let wakeAll = false;
                const invalidatedKeys = new Set<string>();
                for (const hint of event.payload.dataKvChanges ?? []) {
                    if (hint.pluginId !== MACHINE_SERVICES_PLUGIN_ID) continue;
                    if ('full' in hint) { fullRead = true; wakeAll = true; }
                    else for (const key of hint.keys) {
                        if (key.startsWith(HEALTH_RESULT_CHECKPOINT_PREFIX)) {
                            changedKeys.add(key);
                            invalidatedKeys.add(key);
                        }
                    }
                }
                if (!wakeAll && invalidatedKeys.size === 0) return;
                if (wakeAll) {
                    await wakeBounded([...listeners.keys()], wake);
                    return;
                }
                const matched = new Set<string>(wildcardListeners);
                for (const key of invalidatedKeys) {
                    const scoped = listenersByScopedKey.get(key);
                    if (scoped) for (const id of scoped) matched.add(id);
                    const nativeId = rows.get(key)?.source?.sourceInstanceId;
                    if (nativeId) {
                        const byNative = listenersByNativeSourceId.get(nativeId);
                        if (byNative) for (const id of byNative) matched.add(id);
                    }
                }
                if (matched.size > 0) await wakeBounded([...matched], wake);
            };
            const onSourceInvalidation = async (event: HostEventEnvelope<'@happier/automation/event-sources-invalidated'>) => {
                if (!listeners.size || event.payload.pluginIds && !event.payload.pluginIds.includes(MACHINE_SERVICES_PLUGIN_ID)) return;
                fullRead = true;
                await wakeBounded([...listeners.keys()], wake);
            };
            syncSubscriptions = () => {
                if (!listeners.size) { account?.dispose(); reconnect?.dispose(); account = undefined; reconnect = undefined; }
                else if (host && !account) {
                    account = host.subscribe({ eventId: '@happier/account/entities-invalidated', scope: { kind: 'account' } }, onAccount);
                    reconnect = host.subscribe({ eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' } }, onSourceInvalidation);
                }
            };
            syncSubscriptions();
            return { dispose() { account?.dispose(); reconnect?.dispose(); syncSubscriptions = undefined; } };
        },
    };
}

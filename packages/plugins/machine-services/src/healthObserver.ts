import { HealthCheckResultV1ProtocolSchema, HealthCheckSourceConfigV1ProtocolSchema,
    HealthCheckTransitionV1ProtocolSchema, SavedHealthCheckSelectorV1ProtocolSchema, HEALTH_CHECK_KINDS_V1,
    SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1, computeCanonicalDomainSeparatedDigest, createCanonicalJsonSigningInput, arePluginMachineMaterializationRefsEqual, readHealthCheckTransitionV1,
    type HealthCheckSourceConfigV1, type HealthCheckResultV1, type JsonValue, type PluginInvocationContext,
    type ReadEnvironmentHealthLastCheckedAt } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { defineProtocolArray, defineProtocolNumber, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/plugin-sdk/events';
import { runCheckpointedPluginEventObserverV1, processCheckpointedPluginEventAttemptV1, readCheckpointedPluginEventSourcesV1, type BackgroundServiceContext,
    type PluginCheckpointedEventSourceAdapterV1 } from '@happier-dev/plugin-sdk/background-services';

import { createDeploymentReceiptEventSourceAdapter, isTemporaryDeploymentEventFailure } from './deploymentEvents.js';
import { HEALTH_CHECK_NOW_ACTION_ID, savedBuiltinHealthCheckActionId } from './actionIds.js';
import { HEALTH_STATUS_EVENT, HEALTH_CHECK_FAILED_EVENT, HEALTH_CHECK_RECOVERED_EVENT, MACHINE_SERVICES_PLUGIN_ID } from './healthSetup.js';
import { healthResultCheckpointKey, healthResultProjectionSchema, healthResultProjectionIdentity, retainHealthResult } from './healthResultProjection.js';
import { fitHealthResultCheckpoint } from './healthResultCheckpoint.js';
import { isMonitorCheck, monitorDefinitions, monitorKinds, monitorObserved, type MonitorKind } from './monitorDefinitions.js';
export { HEALTH_STATUS_EVENT, HEALTH_CHECK_FAILED_EVENT, HEALTH_CHECK_RECOVERED_EVENT } from './healthSetup.js';
import { healthTransitionCursorSchema as cursorSchema, healthTransitionCursorStoredSchema as cursorStoredSchema,
    committedHealthStatus, createSavedHealthTransitionReader, projectCommittedHealthTransition, savedHealthTransitionSourceSchema,
    type SavedHealthTransitionSource,
    type SavedHealthTransitionCheckpoint } from './healthSavedTransitions.js';
export const healthTransition = HealthCheckTransitionV1ProtocolSchema;
type Cursor = ReturnType<typeof cursorSchema.parse>;
type Candidate = Readonly<{ key: string; expectedVersion: number | 'absent'; value: Cursor }>;
type Selector = ReturnType<typeof SavedHealthCheckSelectorV1ProtocolSchema.parse>;
type CheckNowRequest = Readonly<{
    checkId: string;
    wake?: (sourceInstanceId: string) => Promise<void>;
    read(): ReturnType<PluginInvocationContext['services']['healthChecks']['read']>;
    resolve(result: HealthCheckResultV1): void;
    reject(error: unknown): void;
}>;

function checkUnavailable(): PluginError {
    return new PluginError({ code: 'health_check_result_unavailable', message: 'The saved check did not return a result' });
}

/** Results belong to what is checked and from where. A new name, interval, threshold or recipient keeps them. */
function resultsAfterEdit(stored: Cursor | undefined, basis: string): Pick<Cursor, 'current'> {
    if (!stored?.current) return {};
    const checked = (saved: string) => {
        const { sourceConfig, materialization }: { sourceConfig: HealthCheckSourceConfigV1; materialization: JsonValue } = JSON.parse(saved);
        return new Map(sourceConfig.checks.map(({ checkId, kind, binding, config }) => [checkId,
            createCanonicalJsonSigningInput({ subject: sourceConfig.subject, kind, binding, config, materialization })]));
    };
    const before = checked(stored.basis);
    const after = checked(basis);
    const checks = stored.current.checks.filter(({ checkId }) => after.has(checkId) && after.get(checkId) === before.get(checkId));
    return checks.length ? { current: { ...stored.current, checks } } : {};
}

/** The shared SDK runner owns lifecycle/adoption/wakes/admission. This finite
 * adapter owns only due times, incomplete live streaks and transition custody. */
function createNativeHealthCheckSourceAdapter(now: () => number = Date.now,
    host?: BackgroundServiceContext['services']['events']['host'],
    pluginEvents?: BackgroundServiceContext['services']['events']['plugin']) {
    const live = new Map<string, { basis: string; source: HealthCheckSourceConfigV1;
        checksById: Map<string, HealthCheckSourceConfigV1['checks'][number]>;
        due: Map<string, number | null>; failures: Map<string, number>; pendingChecks: Set<string>; monitorResults: Map<string, string>;
        lastChecked?: Map<string, Readonly<{ observedAt: number; at: number }>>;
        stored?: { version: number | 'absent'; value: Cursor } }>();
    let syncSubscriptions: (() => void) | undefined;
    const readLastCheckedAt: ReadEnvironmentHealthLastCheckedAt = check => {
        const state = live.get(check.sourceInstanceId);
        if (state?.source.subject.kind !== 'environment' || state.source.subject.environmentId !== check.environmentId) return;
        const completed = state.lastChecked?.get(check.checkId);
        const current = state.stored?.value.current;
        if (!completed || completed.observedAt !== check.observedAt
            || !current?.members.some(member => member.automationId === check.automationId && member.triggerId === check.triggerId
                && member.triggerRevision === check.triggerRevision && member.sourceSelectorId === check.sourceSelectorId)) return;
        return completed.at;
    };
    return {
        readLastCheckedAt,
        observeWhileAdmissionPending: true,
        decode(definition) {
            const eventIds: readonly string[] = [HEALTH_STATUS_EVENT, HEALTH_CHECK_FAILED_EVENT, HEALTH_CHECK_RECOVERED_EVENT];
            if (!eventIds.includes(definition.eventRef.localId)) return null;
            const parsed = HealthCheckSourceConfigV1ProtocolSchema.safeParse(definition.sourceConfig);
            return parsed.success ? parsed.data : null;
        },
        async observe({ context, definition, definitions, source }, request?: CheckNowRequest) {
            const storage = requireAccountStorage(context, { code: 'health_check_storage_unavailable', message: 'Health status storage is unavailable' }).kv;
            const key = healthResultCheckpointKey(definition.sourceInstanceId);
            const basis = createCanonicalJsonSigningInput({ sourceInstanceId: definition.sourceInstanceId,
                sourceConfig: source, materialization: context.materialization ?? null });
            let state = live.get(definition.sourceInstanceId);
            if (state?.basis !== basis) {
                const checksById = new Map<string, HealthCheckSourceConfigV1['checks'][number]>();
                for (const check of source.checks) {
                    if (!checksById.has(check.checkId)) checksById.set(check.checkId, check);
                }
                state = { basis, source, checksById, due: new Map(), failures: new Map(), pendingChecks: new Set(), monitorResults: new Map() };
                live.set(definition.sourceInstanceId, state);
                syncSubscriptions?.();
            }
            const { due, failures, pendingChecks } = state;
            const savedSource = { sourceInstanceId: definition.sourceInstanceId, subject: source.subject };
            const time = now();
            // A finite manual pass ends on refusal. The installed observer can still run its due work.
            let manual: Awaited<ReturnType<CheckNowRequest['read']>>[number] | undefined;
            if (request) {
                try {
                    if (state.checksById.has(request.checkId)) {
                        manual = (await request.read()).find(result => result.checkId === request.checkId);
                    }
                    if (!manual) throw checkUnavailable();
                } catch (error) {
                    if (request.wake) throw error;
                    request.reject(error);
                }
            }
            const selected = source.checks.filter(check => {
                if (manual) return check.checkId === manual.checkId;
                const deadline = due.get(check.checkId);
                return pendingChecks.has(check.checkId) || deadline === undefined || deadline !== null && deadline <= time;
            });
            const consumedHints = selected.filter(check => pendingChecks.delete(check.checkId));
            const commit = async (useCached: boolean, results: Awaited<ReturnType<CheckNowRequest['read']>>) => {
                let parsed: Cursor | undefined;
                let version: number | 'absent';
                if (useCached && state!.stored) {
                    parsed = state!.stored.value;
                    version = state!.stored.version;
                } else {
                    const retained = await storage.get(key, { signal: context.signal });
                    parsed = retained && !('deleted' in retained) ? cursorStoredSchema.parse(retained.value) : undefined;
                    version = retained?.version ?? 'absent';
                }
                const previous: Cursor = { ...(parsed?.basis === basis ? parsed : { basis, checks: [], ...resultsAfterEdit(parsed, basis) }), source: savedSource };
                const sourceChanged = version === 'absent' || !parsed?.source || parsed.basis !== basis
                    || createCanonicalJsonSigningInput(parsed.source) !== createCanonicalJsonSigningInput(savedSource);
                const offeredChecks = new Map(previous.checks.map(value => [value.checkId, value]));
                const transitions = new Map((previous.transitions ?? []).map(value => [value.checkId, value]));
                const renewalFailures = new Map(previous.renewalFailures?.map(value => [value.checkId, value]));
                const pending = [...(previous.pending ?? [])];
                const replaying = pending.length > 0;
                let baselineChanged = false;
                let transitionsChanged = false;
                let renewalFailuresChanged = false;
                // Current results settle independently of transition admission and alert thresholds.
                const currentChecks = new Map((previous.current?.checks ?? []).map(value => [value.checkId, value]));
                const resultsByCheckId = new Map<string, (typeof results)[number]>();
                for (const observation of results) {
                    if (!resultsByCheckId.has(observation.checkId)) resultsByCheckId.set(observation.checkId, observation);
                    currentChecks.set(observation.checkId,
                        retainHealthResult(currentChecks.get(observation.checkId), observation.checkId, observation.result));
                }
                const current = healthResultProjectionSchema.parse({ v: 1,
                    members: definitions.map(member => ({ automationId: member.automationId, triggerId: member.triggerId,
                        triggerRevision: member.triggerRevision, sourceSelectorId: member.sourceSelectorId })),
                    checks: source.checks.flatMap(check => currentChecks.has(check.checkId) ? [currentChecks.get(check.checkId)!] : []),
                });
                const currentChanged = current.checks.length > 0 && (!previous.current
                    || healthResultProjectionIdentity(previous.current) !== healthResultProjectionIdentity(current));
                const shouldPersistCurrent = currentChanged || sourceChanged && current.checks.length > 0;
                const retainedCurrent = shouldPersistCurrent ? current : previous.current;
                const nextDue = new Map(due);
                const nextFailures = new Map(failures);
                const nextMonitorResults = new Map(state!.monitorResults);
                const deferredMonitorChecks: string[] = [];
                for (const check of selected) {
                    const identity = check.checkId;
                    const observation = resultsByCheckId.get(identity);
                    // Named heartbeat liveness reuses this due loop: null before
                    // the first ping; one true age deadline; person-chosen period
                    // observations until D5 settles, then null until a receipt or
                    // adoption/reconnect hint. No heartbeat means no extra idle work.
                    nextDue.set(identity, observation?.nextEligibleAt === undefined ? time + check.periodMs : observation.nextEligibleAt);
                    const result = observation?.result;
                    if (!result) {
                        if (shouldPersistCurrent) {
                            const checkpoint = fitHealthResultCheckpoint({ ...previous, current });
                            state!.stored = undefined;
                            const written = await storage.set(key, checkpoint, { expectedVersion: version, signal: context.signal });
                            state!.stored = { version: written.version, value: checkpoint };
                        }
                        due.clear(); for (const [k, v] of nextDue) due.set(k, v);
                        throw new PluginError({ code: 'health_check_result_unavailable', message: 'The saved check did not return a result' });
                    }
                    if (isMonitorCheck(check)) {
                        nextDue.set(identity, null);
                        // The shared runner parks this drain until pending admission settles.
                        if (replaying) deferredMonitorChecks.push(identity);
                        const identityOfResult = createCanonicalJsonSigningInput(result);
                        if (nextMonitorResults.get(identity) === identityOfResult) continue;
                        nextMonitorResults.set(identity, identityOfResult);
                    }
                    const offered = offeredChecks.get(identity);
                    const latest = transitions.get(identity);
                    const priorStatus = latest ? committedHealthStatus(latest) : offered?.status;
                    const renewal = check.binding.kind === 'domain'
                        && check.binding.condition === 'certificate_renewal_failed'
                        && check.kind.pluginId === MACHINE_SERVICES_PLUGIN_ID && check.kind.localId === 'certificate'
                        && result.certificateRenewal?.kind === 'observed' ? result.certificateRenewal : undefined;
                    const renewalFailureAt = renewal?.failureCode ? renewal.lastAttemptAt : null;
                    const openRenewal = renewalFailures.get(identity);
                    const outsideFingerprint = result.cause?.vantage === 'outside' ? result.cause.fingerprint256 : undefined;
                    const matchedReplacement = openRenewal?.incumbentOutsideFingerprint && result.status === 'up'
                        && renewal?.failureCode === null && renewal.lastAttemptAt !== null && renewal.lastAttemptAt > openRenewal.attemptAt
                        && outsideFingerprint && outsideFingerprint !== openRenewal.incumbentOutsideFingerprint
                        && outsideFingerprint === renewal.currentLeaf?.fingerprint256;
                    const effectiveStatus = renewalFailureAt !== null ? 'down'
                        : openRenewal && !matchedReplacement && result.status === 'up' ? 'unknown' : result.status;
                    const change = readHealthCheckTransitionV1({
                        status: effectiveStatus, previousStatus: priorStatus,
                        consecutiveFailures: nextFailures.get(identity) ?? 0,
                        threshold: check.consecutiveFailuresBeforeAlerting,
                    });
                    if (change.consecutiveFailures) nextFailures.set(identity, change.consecutiveFailures);
                    else nextFailures.delete(identity);
                    // A certificate can already be open for invalid TLS when a native failure arrives.
                    // Preserve the first outside leaf while advancing to a newer proved failure.
                    if (renewalFailureAt !== null && (change.settled || priorStatus === 'down' || priorStatus === 'degraded')
                        && (!openRenewal || renewalFailureAt > openRenewal.attemptAt)) {
                        if (openRenewal) {
                            renewalFailures.set(identity, { ...openRenewal, attemptAt: renewalFailureAt });
                        } else {
                            const precedingCause = previous.current?.checks.find(value => value.checkId === identity)?.result.cause;
                            const incumbent = outsideFingerprint ?? (precedingCause?.vantage === 'outside' ? precedingCause.fingerprint256 : undefined);
                            renewalFailures.set(identity, { checkId: identity, attemptAt: renewalFailureAt,
                                ...(incumbent ? { incumbentOutsideFingerprint: incumbent } : {}) });
                        }
                        renewalFailuresChanged = true;
                    }
                    if (matchedReplacement) {
                        renewalFailures.delete(identity);
                        renewalFailuresChanged = true;
                    }
                    if (!change.settled) continue;
                    if (!replaying && effectiveStatus !== 'up' && check.kind.localId === 'heartbeat') nextDue.set(identity, null);
                    const ordinal = (latest?.ordinal ?? offered?.ordinal ?? 0) + 1;
                    if (!priorStatus && effectiveStatus === 'up') {
                        offeredChecks.set(identity, { checkId: identity, status: effectiveStatus, ordinal });
                        baselineChanged = true;
                        continue;
                    }
                    if (!change.transition) continue;
                    transitions.set(identity, { checkId: identity, ordinal, result, receivedAt: time,
                        ...(renewalFailureAt === null ? {} : { renewalFailureAt }) });
                    transitionsChanged = true;
                }
                // Saved listeners read the latest transition even while the native
                // admission still owns an older occurrence. Once it acknowledges,
                // offer any newer retained transition to the native listener.
                if (!replaying) {
                    for (const value of transitions.values()) {
                        const status = committedHealthStatus(value);
                        if (status === 'unknown' || (offeredChecks.get(value.checkId)?.ordinal ?? 0) >= value.ordinal) continue;
                        offeredChecks.set(value.checkId, { checkId: value.checkId, status, ordinal: value.ordinal });
                        pending.push(value);
                    }
                }
                let cursor: Cursor = { ...previous, checks: [...offeredChecks.values()], transitions: [...transitions.values()],
                    ...(renewalFailuresChanged ? { renewalFailures: [...renewalFailures.values()] } : {}),
                    ...(pending.length ? { pending } : {}), ...(retainedCurrent ? { current: retainedCurrent } : {}) };
                const shouldPersistTransitions = transitionsChanged || renewalFailuresChanged
                    || (!replaying && pending.length) || (replaying && baselineChanged);
                if (shouldPersistCurrent || shouldPersistTransitions) {
                    cursor = fitHealthResultCheckpoint(cursor);
                    state!.stored = undefined;
                    const written = await storage.set(key, cursor, { expectedVersion: version, signal: context.signal });
                    version = written.version;
                }
                due.clear(); for (const [k, v] of nextDue) due.set(k, v);
                failures.clear(); for (const [k, v] of nextFailures) failures.set(k, v);
                state!.monitorResults.clear(); for (const [k, v] of nextMonitorResults) state!.monitorResults.set(k, v);
                for (const v of deferredMonitorChecks) pendingChecks.add(v);
                state!.stored = { version, value: cursor };
                return { cursor, version, pending, replaying, baselineChanged };
            };
            const hadCached = Boolean(state.stored);
            let settled: Awaited<ReturnType<typeof commit>>;
            try {
                const results = manual ? [manual] : selected.length ? await context.services.healthChecks.read({
                    sourceInstanceId: definition.sourceInstanceId, checkIds: selected.map(check => check.checkId),
                }, { signal: context.signal }) : [];
                const completedAt = now();
                try {
                    settled = await commit(true, results);
                } catch (error) {
                    state.stored = undefined;
                    if (!hadCached || !isPluginError(error) || error.code !== 'plugin_account_kv_conflict') throw error;
                    settled = await commit(false, results);
                }
                if (source.subject.kind === 'environment' && results.length > 0) {
                    const lastChecked = state.lastChecked ??= new Map();
                    for (const { checkId, result } of results) {
                        const check = state.checksById.get(checkId);
                        if (check && !isMonitorCheck(check)) lastChecked.set(checkId, { observedAt: result.observedAt, at: completedAt });
                    }
                }
            } catch (error) {
                for (const check of consumedHints) pendingChecks.add(check.checkId);
                throw error;
            }
            if (manual) request?.resolve(manual.result);
            const { cursor, version, pending, replaying, baselineChanged } = settled;
            const recoveredRefsMap = new Map<string, (typeof definitions)[number]['eventRef']>();
            const failedRefsMap = new Map<string, (typeof definitions)[number]['eventRef']>();
            if (pending.length) {
                for (const member of definitions) {
                    const id = member.eventRef.localId;
                    if (id === HEALTH_CHECK_RECOVERED_EVENT || id === HEALTH_STATUS_EVENT) recoveredRefsMap.set(id, member.eventRef);
                    if (id === HEALTH_CHECK_FAILED_EVENT || id === HEALTH_STATUS_EVENT) failedRefsMap.set(id, member.eventRef);
                }
            }
            const recoveredRefs = [...recoveredRefsMap.values()];
            const failedRefs = [...failedRefsMap.values()];
            const observations = pending.flatMap(value => {
                // The incumbent health-status enrollment remains readable. All
                // subscriptions share this producer, probe and occurrence cursor.
                const committedStatus = committedHealthStatus(value);
                const subscribedRefs = committedStatus === 'up' ? recoveredRefs : failedRefs;
                const payload = projectCommittedHealthTransition(definition.sourceInstanceId, source.subject, value);
                return subscribedRefs.map(eventRef => ({ eventRef,
                    sourceInstanceId: definition.sourceInstanceId, sourceContractVersion: definition.sourceContractVersion,
                    occurrenceId: computeCanonicalDomainSeparatedDigest('happier.health.transition.v1',
                        [definition.sourceInstanceId, basis, value.checkId, String(value.ordinal), committedStatus]),
                    occurredAt: payload.observedAt, observationReceivedAt: value.receivedAt, observedDelta: replaying ? 0 as const : 1 as const,
                    payload,
                }));
            });
            let minDeadline: number | null = null;
            if (!pendingChecks.size) {
                for (const check of source.checks) {
                    const value = due.has(check.checkId) ? due.get(check.checkId) : time;
                    if (typeof value === 'number' && (minDeadline === null || value < minDeadline)) minDeadline = value;
                }
            }
            return { observations, complete: true,
                nextEligibleAt: pendingChecks.size ? time : minDeadline,
                ...(baselineChanged || pending.length ? { checkpoint: { key, expectedVersion: version, value: cursor } } : {}),
            };
        },
        async save({ context, definition, checkpoint }) {
            const state = live.get(definition.sourceInstanceId);
            // Acknowledgement clears native custody while preserving the latest
            // current results and transitions committed during admission.
            const stored = state?.basis === checkpoint.value.basis ? state.stored : undefined;
            const { pending: _pending, ...acknowledged } = stored?.value ?? checkpoint.value;
            const value = fitHealthResultCheckpoint(acknowledged);
            if (state) state.stored = undefined;
            const written = await requireAccountStorage(context, { code: 'health_check_storage_unavailable', message: 'Health status storage is unavailable' }).kv.set(checkpoint.key, value,
                { expectedVersion: stored?.version ?? checkpoint.expectedVersion, signal: context.signal });
            if (state && stored) state.stored = { version: written.version, value };
        },
        async retire({ context, definitions }) {
            const own = context.materialization;
            const current = new Set(definitions.filter(definition => own !== undefined
                && definition.eventRef.pluginId === context.plugin.id
                && definition.observationTransport.kind === 'checkpointedPull'
                && arePluginMachineMaterializationRefsEqual(own, definition.observationTransport.watcherMaterializationRef))
                .map(definition => definition.sourceInstanceId));
            const size = live.size;
            for (const sourceInstanceId of live.keys()) if (!current.has(sourceInstanceId)) live.delete(sourceInstanceId);
            if (live.size !== size) syncSubscriptions?.();
            return { complete: true };
        },
        subscribeWake(wake) {
            type Subscription = { dispose(): void };
            const monitorSubscriptions = new Map<MonitorKind, Subscription>();
            let receiptSubscription: Subscription | undefined;
            let reconnectSubscription: Subscription | undefined;
            const listenMonitor = (kind: MonitorKind) => pluginEvents?.subscribe({
                pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: monitorDefinitions[kind].observedEventId,
            }, async event => {
                const hint = monitorObserved.parse(event.payload);
                const state = live.get(hint.sourceInstanceId);
                const candidate = state?.checksById.get(hint.checkId);
                const check = candidate && isMonitorCheck(candidate) && candidate.kind.localId === kind ? candidate : undefined;
                const config = check?.config;
                if (!state || !config || typeof config !== 'object' || Array.isArray(config)
                    || config.webhookEndpointId !== hint.webhookEndpointId) return;
                state.pendingChecks.add(hint.checkId);
                await wake(hint.sourceInstanceId);
            });
            const listenHeartbeat = () => host?.subscribe({ eventId: '@happier/health-check/heartbeat-received', scope: { kind: 'account' } }, async event => {
                const receipt = event.payload;
                const state = live.get(receipt.sourceInstanceId);
                const candidate = state?.checksById.get(receipt.checkId);
                const check = candidate && candidate.kind.localId === 'heartbeat' ? candidate : undefined;
                const config = check?.config;
                if (!state || !config || typeof config !== 'object' || Array.isArray(config)
                    || config.webhookEndpointId !== receipt.webhookEndpointId) return;
                state.pendingChecks.add(receipt.checkId);
                await wake(receipt.sourceInstanceId);
            });
            const listenReconnect = () => host?.subscribe({ eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' } }, async event => {
                if (!('reason' in event.payload) || event.payload.reason !== 'reconnect') return;
                if (event.payload.pluginIds && !event.payload.pluginIds.includes(MACHINE_SERVICES_PLUGIN_ID)) return;
                for (const state of live.values()) {
                    for (const check of state.source.checks) {
                        if (check.kind.localId === 'heartbeat' || isMonitorCheck(check)) state.pendingChecks.add(check.checkId);
                    }
                }
                await wake();
            });
            syncSubscriptions = () => {
                const monitors = new Set<MonitorKind>();
                let heartbeat = false;
                for (const { source } of live.values()) {
                    for (const check of source.checks) {
                        if (isMonitorCheck(check)) monitors.add(check.kind.localId);
                        else if (check.kind.localId === 'heartbeat') heartbeat = true;
                    }
                }
                for (const kind of monitorKinds) {
                    const subscription = monitorSubscriptions.get(kind);
                    if (!monitors.has(kind)) {
                        subscription?.dispose();
                        monitorSubscriptions.delete(kind);
                    } else if (!subscription) {
                        const listening = listenMonitor(kind);
                        if (listening) monitorSubscriptions.set(kind, listening);
                    }
                }
                if (heartbeat) receiptSubscription ??= listenHeartbeat();
                else { receiptSubscription?.dispose(); receiptSubscription = undefined; }
                if (heartbeat || monitors.size > 0) reconnectSubscription ??= listenReconnect();
                else { reconnectSubscription?.dispose(); reconnectSubscription = undefined; }
            };
            syncSubscriptions();
            return { dispose() {
                syncSubscriptions = undefined;
                receiptSubscription?.dispose();
                reconnectSubscription?.dispose();
                for (const subscription of monitorSubscriptions.values()) subscription.dispose();
            } };
        },
        retryAt({ definition, error, now: time }) {
            // Account KV deliberately exposes row contention to its author.
            // Re-observe on the chosen probe period, reading the winning cursor.
            if (isPluginError(error) && !error.retryable && error.code !== 'plugin_account_kv_conflict') return null;
            const parsed = HealthCheckSourceConfigV1ProtocolSchema.safeParse(definition?.sourceConfig);
            return parsed.success ? time + Math.min(...parsed.data.checks.map(check => check.periodMs)) : null;
        },
    } satisfies PluginCheckpointedEventSourceAdapterV1<HealthCheckSourceConfigV1, Candidate>
        & Readonly<{ readLastCheckedAt: ReadEnvironmentHealthLastCheckedAt }>;
}

type HealthSource = HealthCheckSourceConfigV1 | SavedHealthTransitionSource;
type HealthCheckpoint = { kind: 'probe'; value: Candidate } | { kind: 'saved'; value: SavedHealthTransitionCheckpoint };

/** Saved probes and saved-transition selection share the incumbent observer lifecycle. */
type RequestCheck = (selector: Selector, context: PluginInvocationContext, observerSignal: AbortSignal,
    wake?: CheckNowRequest['wake']) => Promise<HealthCheckResultV1>;
const activeObservers = new Map<string, Readonly<{ accountId: string | undefined; checkNow: RequestCheck;
    signal: AbortSignal; readLastCheckedAt: ReadEnvironmentHealthLastCheckedAt }>>();

export function createHealthCheckSourceAdapter(now: () => number = Date.now,
    host?: BackgroundServiceContext['services']['events']['host'],
    pluginEvents?: BackgroundServiceContext['services']['events']['plugin']): PluginCheckpointedEventSourceAdapterV1<HealthSource, HealthCheckpoint>
        & Readonly<{ checkNow: RequestCheck; readLastCheckedAt: ReadEnvironmentHealthLastCheckedAt }> {
    const probe = createNativeHealthCheckSourceAdapter(now, host, pluginEvents);
    const saved = createSavedHealthTransitionReader(host);
    const queued = new Map<string, Set<CheckNowRequest>>();
    let wakeSource: ((sourceInstanceId: string) => Promise<void>) | undefined;
    const wakeFirst = (sourceInstanceId: string) => {
        const waiting = queued.get(sourceInstanceId)?.values().next().value;
        if (!waiting) return;
        const wake = waiting.wake ?? wakeSource;
        if (!wake) {
            waiting.reject(checkUnavailable());
            return;
        }
        void wake(sourceInstanceId).then(() => {
            if (queued.get(sourceInstanceId)?.has(waiting)) waiting.reject(checkUnavailable());
        }, waiting.reject);
    };
    return {
        readLastCheckedAt: probe.readLastCheckedAt,
        async checkNow({ sourceInstanceId, checkId }, context, observerSignal, wake) {
            const signal = AbortSignal.any([context.signal, observerSignal]);
            signal.throwIfAborted();
            let resolve!: CheckNowRequest['resolve'];
            let reject!: CheckNowRequest['reject'];
            const promise = new Promise<HealthCheckResultV1>((resolveCheck, rejectCheck) => {
                resolve = resolveCheck;
                reject = rejectCheck;
            });
            const request: CheckNowRequest = { checkId, wake, resolve, reject,
                read: () => context.services.healthChecks.read({ sourceInstanceId, checkIds: [checkId] }, { signal }) };
            const checks = queued.get(sourceInstanceId) ?? new Set<CheckNowRequest>();
            queued.set(sourceInstanceId, checks);
            checks.add(request);
            const abort = () => reject(signal.reason);
            signal.addEventListener('abort', abort, { once: true });
            if (checks.size === 1) wakeFirst(sourceInstanceId);
            try {
                return await promise;
            } finally {
                signal.removeEventListener('abort', abort);
                const waiting = checks.delete(request);
                if (checks.size === 0) queued.delete(sourceInstanceId);
                else if (waiting) wakeFirst(sourceInstanceId);
            }
        },
        observeWhileAdmissionPending: true,
        decode(definition) {
            if (definition.eventRef.pluginId !== MACHINE_SERVICES_PLUGIN_ID) return null;
            if (definition.eventRef.localId === HEALTH_CHECK_FAILED_EVENT || definition.eventRef.localId === HEALTH_CHECK_RECOVERED_EVENT) {
                const parsed = savedHealthTransitionSourceSchema.safeParse(definition.sourceConfig);
                if (parsed.success) return parsed.data;
            }
            return probe.decode(definition);
        },
        async observe(input) {
            if ('checks' in input.source) {
                const id = input.definition.sourceInstanceId;
                const waiting = queued.get(id);
                const request = waiting?.values().next().value;
                if (request) waiting?.delete(request);
                try {
                    const { checkpoint, ...result } = await probe.observe({ ...input, source: input.source }, request);
                    return { ...result, ...(checkpoint ? { checkpoint: { kind: 'probe' as const, value: checkpoint } } : {}) };
                } catch (error) {
                    request?.reject(error);
                    throw error;
                } finally {
                    if (request) wakeFirst(id);
                }
            }
            const { checkpoint, ...result } = await saved.observe(input.context, input.definition, input.source);
            return { ...result, ...(checkpoint ? { checkpoint: { kind: 'saved' as const, value: checkpoint } } : {}) };
        },
        async save(input) {
            if (input.checkpoint.kind === 'saved') saved.save(input.checkpoint.value);
            else if ('checks' in input.source) await probe.save({ ...input, source: input.source, checkpoint: input.checkpoint.value });
        },
        async retire(input) {
            saved.retire(input.definitions);
            return await probe.retire!(input);
        },
        retryAt(input) { return probe.retryAt(input); },
        subscribeWake(wake) {
            wakeSource = wake;
            const native = probe.subscribeWake(wake);
            const transitions = saved.subscribeWake(wake);
            return { dispose() { wakeSource = undefined; native.dispose(); transitions.dispose(); } };
        },
    };
}

export async function runHealthCheckObserver(context: BackgroundServiceContext): Promise<void> {
    const source = createHealthCheckSourceAdapter(Date.now, context.services.events.host, context.services.events.plugin);
    const machineId = context.materialization?.machineId;
    const lifetime = new AbortController();
    if (machineId) activeObservers.set(machineId, { accountId: context.requesterAccount?.accountId, checkNow: source.checkNow,
        readLastCheckedAt: source.readLastCheckedAt, signal: AbortSignal.any([context.signal, lifetime.signal]) });
    try {
        await runCheckpointedPluginEventObserverV1({ context, source });
    } finally {
        lifetime.abort(checkUnavailable());
        if (machineId && activeObservers.get(machineId)?.checkNow === source.checkNow) activeObservers.delete(machineId);
    }
}

// Due times and incomplete failure streaks of other people's saved checks. Each pass is its own signed Action.
type RequesterSources = {
    health: ReturnType<typeof createHealthCheckSourceAdapter>;
    deploys: ReturnType<typeof createDeploymentReceiptEventSourceAdapter>;
    settled: Promise<void>;
};
const requesterSources = new Map<string, RequesterSources>();

export function readEnvironmentHealthLastCheckedAt(machineId: string, authorAccountId: string,
    check: Parameters<ReadEnvironmentHealthLastCheckedAt>[0]): number | undefined {
    const observer = activeObservers.get(machineId);
    if (observer?.accountId === authorAccountId && !observer.signal.aborted) {
        return observer.readLastCheckedAt(check);
    }
    return requesterSources.get(JSON.stringify([machineId, authorAccountId]))?.health.readLastCheckedAt(check);
}
const requesterPassInput = defineProtocolObject({
    /** Deployments of watched Environments that changed since the last pass; the newest one where the change is unknown. */
    deployments: defineProtocolArray(defineProtocolObject({ environmentId: defineProtocolString({ minLength: 1 }),
        deploymentId: defineProtocolString({ minLength: 1 }).optional() }, { policy: 'closed' })).optional(),
}, { policy: 'closed' });

async function observeRequesterHealthChecks(input: ReturnType<typeof requesterPassInput.parse>,
    context: PluginInvocationContext, selector?: Selector) {
    const { chosenMachine, requesterAccount } = context;
    if (!chosenMachine || !requesterAccount) throw checkUnavailable();
    const key = JSON.stringify([chosenMachine.machineId, requesterAccount.accountId]);
    const sources = requesterSources.get(key) ?? { health: createHealthCheckSourceAdapter(),
        deploys: createDeploymentReceiptEventSourceAdapter(context.services.events.host), settled: Promise.resolve() };
    requesterSources.set(key, sources);
    // Keep probes, checkpoints and Event admission in order for this requester's sources.
    const pass = sources.settled.then(() => observeRequesterHealthPass(input, context, chosenMachine.machineId, sources, selector));
    const settled = pass.then(() => {}, () => {});
    sources.settled = settled;
    const result = await pass;
    if (result.empty && sources.settled === settled) requesterSources.delete(key);
    return result;
}

/** One signed requester pass uses the same adapters and finite Event attempt for due and manual checks. */
async function observeRequesterHealthPass({ deployments = [] }: ReturnType<typeof requesterPassInput.parse>,
    context: PluginInvocationContext, machineId: string, sources: RequesterSources, selector?: Selector):
    Promise<{ nextEligibleAt: number | null; empty: boolean; manualResult?: HealthCheckResultV1 }> {
    context.signal.throwIfAborted();
    const catalog = await readCheckpointedPluginEventSourcesV1(context, { preservePluginErrors: Boolean(selector) });
    if (!catalog) throw new PluginError({ code: 'source_unavailable', message: 'The saved checks could not be read', retryable: true });
    const groups = new Map<string, (typeof catalog.definitions)[number][]>();
    let empty = true;
    for (const definition of catalog.definitions) {
        if (definition.eventRef.pluginId !== MACHINE_SERVICES_PLUGIN_ID || definition.observationTransport.kind !== 'checkpointedPull'
            || definition.observationTransport.watcherMaterializationRef.machineId !== machineId) continue;
        empty = false;
        if (selector && definition.sourceInstanceId !== selector.sourceInstanceId) continue;
        const group = groups.get(definition.sourceInstanceId);
        if (group) group.push(definition);
        else groups.set(definition.sourceInstanceId, [definition]);
    }
    for (const change of deployments) sources.deploys.receiptChanged(change);
    let nextEligibleAt: number | null = null;
    let unread: unknown;
    const observe = async <Source, Checkpoint>(adapter: PluginCheckpointedEventSourceAdapterV1<Source, Checkpoint>, source: Source,
        definitions: (typeof catalog.definitions)[number][]) => {
        const definition = definitions[0]!;
        const transport = definition.observationTransport;
        if (transport.kind !== 'checkpointedPull') return;
        const attempt = { definition, definitions, source, isCurrent: async () => !context.signal.aborted,
            context: { ...context, surface: 'background' as const, session: undefined, materialization: transport.watcherMaterializationRef } };
        let next: number | null;
        let status: { state: 'observing' | 'backingOff' | 'attention'; code: string };
        const deploys = adapter === sources.deploys as unknown;
        // A deploy has no next due time, so the pass itself has to be repeated while the Home can't be reached.
        const repeatDeploys = (error: unknown) => {
            if (!deploys || !isTemporaryDeploymentEventFailure(error)) return;
            sources.deploys.repeatUndelivered(definition.sourceInstanceId);
            unread = error;
        };
        try {
            const startedAt = Date.now();
            const result = await adapter.observe(attempt);
            const { kind, failure } = await processCheckpointedPluginEventAttemptV1({ ...attempt, observations: result.observations, complete: result.complete,
                save: async disposition => {
                    if (result.checkpoint) await adapter.save({ ...attempt, checkpoint: result.checkpoint, disposition });
                } });
            const retryAt = failure ? adapter.retryAt({ error: Object.assign(new Error(failure.code), failure), now: Date.now(), definition }) : null;
            // An unsettled pass can't ask for another one at once: it would repeat without progress.
            next = !failure ? kind !== 'checkpointSafe' && result.nextEligibleAt !== null && result.nextEligibleAt <= startedAt
                ? adapter.retryAt({ error: new Error('The saved check was not settled'), now: Date.now(), definition }) : result.nextEligibleAt : failure.retryable === false || retryAt === null ? null
                : Math.max(retryAt, result.nextEligibleAt ?? 0);
            status = !failure ? { state: 'observing', code: 'none' } : { state: next === null ? 'attention' : 'backingOff', code: failure.code };
            if (failure) repeatDeploys(new PluginError(failure));
        } catch (error) {
            context.signal.throwIfAborted();
            next = adapter.retryAt({ error, now: Date.now(), definition });
            status = { state: next === null ? 'attention' : 'backingOff', code: isPluginError(error) ? error.code : 'health_check_failed' };
            repeatDeploys(error);
        }
        if (next !== null && (nextEligibleAt === null || next < nextEligibleAt)) nextEligibleAt = next;
        for (const member of definitions) {
            try {
                await context.services.actions.execute('automation.event.source.status.report', { kind: 'source',
                    automationId: member.automationId, triggerId: member.triggerId, triggerRevision: member.triggerRevision,
                    eventRef: member.eventRef, sourceSelectorId: member.sourceSelectorId, ...status,
                    nextRetryAt: status.state === 'observing' ? null : next, observedDelta: 0, admittedDelta: 0, skippedDelta: 0,
                }, { signal: context.signal });
            } catch {
                // The observation is already saved; the next pass reports the current status again.
                context.signal.throwIfAborted();
            }
        }
    };
    if (selector) {
        const definitions = groups.get(selector.sourceInstanceId);
        const first = definitions?.[0];
        const source = first && sources.health.decode(first);
        if (!definitions || !source || !('checks' in source)) return { nextEligibleAt, empty };
        let attempt: Promise<void> | undefined;
        try {
            const manualResult = await sources.health.checkNow(selector, context, context.signal, () => {
                attempt = observe(sources.health, source, definitions);
                return attempt;
            });
            return { nextEligibleAt, empty, manualResult };
        } finally {
            // Event admission and status use this Action's services until it returns.
            await attempt?.catch(() => {});
        }
    }
    for (const definitions of groups.values()) {
        const definition = definitions[0]!;
        if (definition.eventRef.localId === DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded.localId) {
            const source = sources.deploys.decode(definition);
            if (source?.environmentId !== undefined) await observe(sources.deploys, source, definitions);
        } else {
            const source = sources.health.decode(definition);
            if (source && 'checks' in source) await observe(sources.health, source, definitions);
        }
    }
    if (unread !== undefined) throw unread;
    return { nextEligibleAt, empty };
}

export const observeRequesterHealthActions = {
    [SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1.localId]: {
        title: { key: 'plugins.machineServices.text.runDueSavedHealthChecks', fallback: 'Run due saved health checks' },
        scopes: ['machine', 'global'] as const, surfaces: ['cli'] as const,
        dangerLevel: 'safe' as const, readOnly: false, execution: { target: 'daemon' as const },
        inputSchema: requesterPassInput,
        resultSchema: defineProtocolObject({ nextEligibleAt: defineProtocolNumber({ integer: true, minimum: 0, maximum: Number.MAX_SAFE_INTEGER }).nullable() }, { policy: 'closed' }),
        async run(input: unknown, context: PluginInvocationContext) {
            const { nextEligibleAt } = await observeRequesterHealthChecks(requesterPassInput.parse(input), context);
            return { nextEligibleAt };
        },
    },
};

export const checkNowHealthActions = {
    [HEALTH_CHECK_NOW_ACTION_ID]: {
        title: { key: 'plugins.machine.services.actions.saved-check.run', fallback: 'Run saved health check now' },
        scopes: ['machine', 'global'] as const, surfaces: ['ui', 'plugin', 'agent'] as const,
        dangerLevel: 'safe' as const, readOnly: false, execution: { target: 'daemon' as const },
        inputSchema: SavedHealthCheckSelectorV1ProtocolSchema, resultSchema: HealthCheckResultV1ProtocolSchema,
        async run(value: unknown, context: PluginInvocationContext): Promise<HealthCheckResultV1> {
            const observer = context.chosenMachine && activeObservers.get(context.chosenMachine.machineId);
            if (!context.requesterAccount) throw checkUnavailable();
            const selector = SavedHealthCheckSelectorV1ProtocolSchema.parse(value);
            if (observer?.accountId === context.requesterAccount.accountId) return observer.checkNow(selector, context, observer.signal);
            const { manualResult } = await observeRequesterHealthChecks({}, context, selector);
            if (!manualResult) throw checkUnavailable();
            return manualResult;
        },
    },
};

export const savedHealthActions = Object.fromEntries(HEALTH_CHECK_KINDS_V1.map(kind => [savedBuiltinHealthCheckActionId(kind), {
    title: { key: `plugins.machine.services.actions.health.${kind}`, fallback: `Check saved ${kind === 'http' ? 'HTTP' : kind === 'dns' ? 'DNS' : kind === 'tcp' ? 'TCP' : kind}` },
    scopes: ['machine', 'global'] as const, surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'] as const,
    dangerLevel: 'safe' as const, readOnly: true, returnsContent: 'none' as const, execution: { target: 'daemon' as const },
    inputSchema: SavedHealthCheckSelectorV1ProtocolSchema, resultSchema: HealthCheckResultV1ProtocolSchema,
    async run(value: unknown, context: PluginInvocationContext): Promise<HealthCheckResultV1> {
        const selector = SavedHealthCheckSelectorV1ProtocolSchema.parse(value);
        const results = await context.services.healthChecks.read({ sourceInstanceId: selector.sourceInstanceId,
            checkIds: [selector.checkId] }, { signal: context.signal });
        const selected = results.find(check => check.checkId === selector.checkId);
        if (!selected) throw checkUnavailable();
        return selected.result;
    },
}]));

import type { UsageNativeSourceCoverage } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { AgentExternalSessionAccountingObservation, AgentExternalSessionsReadAccountingRequest, AgentExternalSessionsReadAccountingResult, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import type { UsageSourceDateRangeV1, UsageSourceDeleteLocalSettlementV1, UsageSourceV1 } from '@happier-dev/protocol/usage/usageSources';
import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import type { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { NATIVE_USAGE_UPLOAD_WINDOW_ROWS, isNativeUsageIngestRefusalCode, isNativeUsageIngestRowRefusalCode, type createUsageObservationPublisher } from '../createUsageObservationPublisher';
import type { NativeUsageCaptureAuthority, NativeUsageCaptureSource, NativeUsageCaptureStore } from './nativeUsageCaptureState';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { AsyncLock } from '@/utils/lock';
import { deterministicStringify } from '@/utils/deterministicJson';
import { isProvenPreDispatchConnectionFailure } from '@/api/client/classifyServerEndpointError';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { logger } from '@/ui/logger';
import { createNativeUsageAccountingIdentityCache } from './nativeUsageAccountingIdentity';
import type { NativeUsageSourceDescriptor } from './nativeUsageSourceDiscovery';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';

export type { NativeUsageSourceDescriptor } from './nativeUsageSourceDiscovery';

/** Discovery metadata is not part of the strict persisted accounting shape. */
function projectCaptureSourceDescriptor(descriptor: NativeUsageSourceDescriptor): NativeUsageSourceDescriptor {
    const { agent, source, sourceKey, root, supported, rootKind, error, accountingSources } = descriptor;
    return { agent, source, sourceKey, root, supported,
        ...(rootKind === undefined ? {} : { rootKind }), ...(error === undefined ? {} : { error }),
        ...(accountingSources === undefined ? {} : { accountingSources }) };
}
function applyCaptureSourceDescriptor(current: NativeUsageCaptureSource, descriptor: NativeUsageSourceDescriptor, rootChange = false) {
    const rootKind = current.rootKind;
    Object.assign(current, descriptor);
    if (descriptor.accountingSources === undefined) delete current.accountingSources;
    if (!descriptor.error && (current.error === 'source_unavailable' || current.error === 'agent_unavailable')) delete current.error;
    if (!rootChange && rootKind === 'override') current.rootKind = rootKind;
    else if (descriptor.rootKind === undefined) delete current.rootKind;
}
function isNativeIngestError(errorCode: string | undefined): boolean {
    return isNativeUsageIngestRefusalCode(errorCode) || errorCode?.startsWith('native_ingest_') === true
        || errorCode?.startsWith('native_project_') === true || errorCode === 'native_inference_identity_unavailable'
        || errorCode?.startsWith('native_session_link_') === true;
}

type PendingObservation = NativeUsageCaptureSource['pending'][number];
type SessionSourceFields = AgentExternalSessionAccountingObservation['sessionSourceFields'];
type SessionThread = Pick<AgentExternalSessionAccountingObservation, 'nativeSessionId' | 'sessionSourceFields'>;

type ChangedNativeInferences = AgentExternalSessionsReadAccountingRequest['changedNativeInferences'];

export type NativeUsageCollectorDependencies = Readonly<{
    store: NativeUsageCaptureStore;
    authority: NativeUsageCaptureAuthority;
    storage: DeviceLocalSecretStorage;
    discoverSources(signal: AbortSignal): Promise<readonly NativeUsageSourceDescriptor[]>;
    resolveRoot(source: NativeUsageCaptureSource, root: string | null): Promise<NativeUsageSourceDescriptor>;
    beginProjectResolution?(signal: AbortSignal): (project: NonNullable<AgentExternalSessionAccountingObservation['project']>) => Promise<{
        projectKey: string; workspaceId?: string;
    }>;
    readAccounting(source: NativeUsageCaptureSource, signal: AbortSignal, changedNativeSessionIds?: readonly string[],
        changedFiles?: readonly string[], changedNativeInferences?: ChangedNativeInferences): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAccountingResult>>;
    subscribeSource(source: NativeUsageCaptureSource, onChange: (changedNativeSessionIds?: readonly string[],
        changedNativeInferences?: ChangedNativeInferences) => void, signal: AbortSignal): Promise<{
        readonly retirementSignal?: AbortSignal;
        readonly readAccounting?: NativeUsageCollectorDependencies['readAccounting'];
        readObservation?(): Readonly<{ changedFiles?: readonly string[] }>;
        dispose(): void | Promise<void>;
    }>;
    publishNativeBatch: ReturnType<typeof createUsageObservationPublisher>['publishNativeBatch'];
    deleteHistory(source: NativeUsageCaptureSource, dateRange?: UsageSourceDateRangeV1): Promise<{ success: true; deletedEventCount: number }>;
    nativeSessionLinks?: Readonly<{
        waitForBackfill(): Promise<boolean>;
        resolve(source: NativeUsageCaptureSource, threads: ReadonlyMap<string, SessionThread>, signal: AbortSignal): Promise<{
            claims: ReadonlyMap<string, { sessionId: string; externalIdentityTag: string } | null>;
            failed: boolean;
        }>;
    }>;
    budgetRegistry: ExecutionBudgetRegistry;
    /** Content-free reader wake when the source view changes, including explicit import progress. */
    onSourceChanged?(): void;
}>;

class NativeUsageStateSaveError extends Error {
    constructor(cause: unknown) {
        super('native_usage_state_save_failed', { cause });
    }
}

function coverageStatus(source: NativeUsageCaptureSource): UsageNativeSourceCoverage['status'] {
    return source.supported && source.coverage?.complete === true && !source.error && source.pending.length === 0
        ? 'complete' : 'partial';
}

export function createNativeUsageCollector(input: NativeUsageCollectorDependencies) {
    let sources: NativeUsageCaptureSource[] = [];
    const stateLock = new AsyncLock();
    const effects = new AsyncLock();
    type ImportRun = {
        startedAtMs: number;
        sessions: Set<string>;
        dateRange?: { startMs: number; endMs: number };
    };
    type Lifetime = {
        sourceId: string; controller: AbortController; dirty: boolean; publish: boolean;
        refusedRows: Map<string, string>;
        changedNativeSessions?: Map<string, Set<string> | null>;
        readingViewObserved?: true;
        confirmedCoverageSequence?: number;
        unwrittenCheckpoint?: { rows: ReadonlySet<PendingObservation>; failure?: string };
        importRun?: ImportRun;
        subscription?: Awaited<ReturnType<NativeUsageCollectorDependencies['subscribeSource']>>; setup?: Promise<void>; task?: Promise<void>;
    };
    const active = new Map<string, Lifetime>();
    const lifetime = new AbortController();
    let initialization: Promise<void> | undefined;
    const requireSource = (id: string) => {
        const source = sources.find(candidate => candidate.sourceId === id);
        if (!source) throw new Error('usage_source_not_found');
        return source;
    };
    const isActive = (life: Lifetime) => !life.controller.signal.aborted;
    const identityCache = createNativeUsageAccountingIdentityCache({ authority: input.authority, storage: input.storage });
    const sourceRootKey = (source: NativeUsageSourceDescriptor) => identityCache.sourceRootKey(source.agent, source.sourceKey);
    const sessionKeyOf = (source: NativeUsageSourceDescriptor, observation: AgentExternalSessionAccountingObservation) =>
        identityCache.nativeSessionKey(source.agent, source.sourceKey, observation.nativeSessionId);
    const linkKeyOf = (sessionKey: string, fields: SessionSourceFields) =>
        fields ? deterministicStringify([sessionKey, fields]) : sessionKey;
    function* linkCandidates(sessionKey: string, row: PendingObservation) {
        yield [linkKeyOf(sessionKey, row.sessionSourceFields), row.sessionSourceFields] as const;
        for (const fields of row.alternateSessionSourceFields ?? []) {
            yield [linkKeyOf(sessionKey, fields ?? undefined), fields ?? undefined] as const;
        }
    }
    function retainLinkCandidates(sessionKey: string, incoming: PendingObservation, previous: PendingObservation) {
        const primary = linkKeyOf(sessionKey, incoming.sessionSourceFields);
        if (!previous.alternateSessionSourceFields && primary === linkKeyOf(sessionKey, previous.sessionSourceFields)) return incoming;
        const alternatives = [...linkCandidates(sessionKey, previous)]
            .filter(([key]) => key !== primary)
            .map(([, fields]) => fields ?? null);
        return alternatives.length ? { ...incoming, alternateSessionSourceFields: alternatives } : incoming;
    }
    function resolvedSessionLink(source: NativeUsageCaptureSource, row: PendingObservation, sessionKey: string) {
        const links = source.threadLinks;
        if (!links) return undefined;
        if (!row.alternateSessionSourceFields) return links[linkKeyOf(sessionKey, row.sessionSourceFields)] ?? undefined;
        let admitted: NonNullable<NativeUsageCaptureSource['threadLinks']>[string] = null;
        for (const [key] of linkCandidates(sessionKey, row)) {
            const claim = links[key];
            if (!claim) continue;
            if (admitted && claim.sessionId !== admitted.sessionId) return undefined;
            admitted = claim;
        }
        return admitted ?? undefined;
    }
    const externalKeyOf = (source: NativeUsageSourceDescriptor, observation: AgentExternalSessionAccountingObservation) =>
        identityCache.externalKey(source.agent, source.sourceKey, observation.nativeSessionId, observation.inferenceId ?? observation.observation.key ?? undefined);
    const checkSignal = (signal?: AbortSignal) => {
        if (lifetime.signal.aborted || signal?.aborted) throw new Error('usage_source_cancelled');
    };
    function retainPendingThreadLinks(source: NativeUsageCaptureSource): void {
        if (!source.threadLinks) return;
        const keys = new Set<string>();
        const seenNativeIds = new Set<string>();
        for (const row of source.pending) {
            if (!row.sessionSourceFields && !row.alternateSessionSourceFields) {
                if (seenNativeIds.has(row.nativeSessionId)) continue;
                seenNativeIds.add(row.nativeSessionId);
            }
            const sessionKey = sessionKeyOf(source, row);
            if (!sessionKey) continue;
            if (row.alternateSessionSourceFields) {
                for (const [key] of linkCandidates(sessionKey, row)) keys.add(key);
            } else keys.add(linkKeyOf(sessionKey, row.sessionSourceFields));
        }
        source.threadLinks = Object.fromEntries(Object.entries(source.threadLinks).filter(([key]) => keys.has(key)));
    }
    function advanceCoverageSequence(source: NativeUsageCaptureSource): void {
        source.coverageSequence = Math.max(Date.now(), (source.coverageSequence ?? 0) + 1);
    }

    async function commit(mutate: (next: NativeUsageCaptureSource[]) => boolean, retireAfterSave?: readonly string[],
        confirmedDrainSourceId?: string) {
        const retirements = await stateLock.inLock(async () => {
            const startedAtMs = performance.now();
            const next = sources.map(source => ({ ...source }));
            if (mutate(next)) {
                for (const [index, source] of next.entries()) {
                    if (!source.consented) continue;
                    const previous = sources[index];
                    if (source.coverageSequence === undefined || !previous) advanceCoverageSequence(source);
                    else if (source.coverageSequence === previous.coverageSequence && source.sourceId !== confirmedDrainSourceId
                        && (coverageStatus(previous) !== coverageStatus(source)
                            || previous.coverage?.complete !== source.coverage?.complete
                            || (source.error && !isNativeIngestError(source.error) && previous.error !== source.error))) {
                        advanceCoverageSequence(source);
                    }
                }
                // Swap the committed snapshot only after the atomic state write.
                try {
                    await input.store.save({ v: 1, authority: input.authority, sources: next }, startedAtMs);
                } catch (cause) {
                    throw new NativeUsageStateSaveError(cause);
                }
                sources = next;
            }
            // Abort stale capture before a waiting writer can use the saved state.
            return retireAfterSave?.map(retire);
        });
        // Retirement may need a task that is itself waiting for this lock.
        if (retirements) await Promise.all(retirements);
    }
    async function error(life: Lifetime, code: string) {
        if (!isActive(life)) return;
        await commit(next => {
            if (!isActive(life)) return false;
            const source = next.find(candidate => candidate.sourceId === life.sourceId)!;
            if (source.error === code) return false;
            source.error = code;
            return true;
        });
    }
    function importProgress(run: ImportRun) {
        return { startedAtMs: run.startedAtMs, sessionCount: run.sessions.size,
            ...(run.dateRange ? { dateRange: { ...run.dateRange } } : {}) };
    }
    async function settleImport(life: Lifetime) {
        const run = life.importRun;
        if (!run || !isActive(life)) return;
        await commit(next => {
            if (!isActive(life)) return false;
            const source = next.find(candidate => candidate.sourceId === life.sourceId)!;
            const previous = source.latestImport;
            source.latestImport = source.error
                ? { ...importProgress(run), status: 'failed', errorCode: source.error }
                : { ...importProgress(run), status: 'complete' };
            return !isDeepStrictEqual(previous, source.latestImport);
        });
        delete life.importRun;
    }
    type Publication = { failure?: string; stopped?: 'held' | 'transport' };
    function pendingWindowFull(source: NativeUsageCaptureSource) {
        if (source.pending.length >= NATIVE_USAGE_UPLOAD_WINDOW_ROWS) return true;
        const window = createServerHttpRequestBodyItemBudgetV1({ events: [] });
        return source.pending.some(row => !window.tryAdmit(row));
    }
    async function settlePublication(life: Lifetime, failure?: string, confirmed: ReadonlySet<PendingObservation> = new Set(),
        drainConfirmed = false, invalidatedSequence?: number) {
        try {
            await commit(next => {
                if (!isActive(life)) return false;
                const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
                const previousError = current.error;
                if (confirmed.size) {
                    current.pending = current.pending.filter(row => !confirmed.has(row));
                    retainPendingThreadLinks(current);
                    // A legacy singleton may invalidate the fact even if more
                    // rows wait. Reserve a newer sequence with this checkpoint.
                    if (invalidatedSequence !== undefined && current.coverageSequence === invalidatedSequence) {
                        advanceCoverageSequence(current);
                    }
                }
                if (!previousError || isNativeIngestError(previousError)) {
                    if (failure) current.error = failure;
                    else delete current.error;
                }
                return confirmed.size > 0 || previousError !== current.error;
            }, undefined, drainConfirmed ? life.sourceId : undefined);
        } catch (error) {
            if (confirmed.size) {
                life.unwrittenCheckpoint = { rows: confirmed, failure };
                logger.warn('[USAGE] Native usage acknowledgement checkpoint failed');
            }
            throw error;
        }
        if (confirmed.size) {
            delete life.unwrittenCheckpoint;
            const source = requireSource(life.sourceId);
            identityCache.prunePending(source.agent, source.sourceKey, source.pending);
        }
    }
    function nativeCoverageFact(source: NativeUsageCaptureSource, sequence: number, status: UsageNativeSourceCoverage['status']): UsageNativeSourceCoverage {
        return { machineId: input.authority.machineId, agent: source.agent, sourceRootKey: source.sourceId, sequence, status };
    }

    async function publishCoverage(life: Lifetime): Promise<void> {
        // A restored v1 source may not have a sequence yet. Drain its existing
        // custody first so an unwritable state file never prevents an upload.
        if (requireSource(life.sourceId).coverageSequence === undefined) {
            await commit(next => isActive(life) && next.some(source =>
                source.sourceId === life.sourceId && source.coverageSequence === undefined));
        }
        if (!isActive(life)) return;
        const source = requireSource(life.sourceId);
        const sequence = source.coverageSequence;
        if (sequence === undefined || sequence === life.confirmedCoverageSequence) return;
        const fact = nativeCoverageFact(source, sequence, coverageStatus(source));
        const result = await input.publishNativeBatch([], life.controller.signal, undefined, 0, fact);
        if (result.coverageConfirmed) life.confirmedCoverageSequence = sequence;
    }

    async function publish(life: Lifetime, mayFinishInBatch: boolean, heldSessionLinks: Set<string>): Promise<Publication> {
        const checkpoint = life.unwrittenCheckpoint;
        if (checkpoint) {
            // The failed save kept the old sequence, possibly after a
            // singleton acknowledgement. Reuse the normal durable checkpoint.
            await settlePublication(life, checkpoint.failure, checkpoint.rows, false, requireSource(life.sourceId).coverageSequence);
        }
        if (!isActive(life)) return { stopped: 'transport' };
        const source = requireSource(life.sourceId);
        const resolveProject = input.beginProjectResolution?.(life.controller.signal);
        const links = input.nativeSessionLinks;
        const refusedRows = life.refusedRows;
        const attemptedRefusals = new Set<PendingObservation>();
        if (!links || !source.pending.length) {
            const result = await publishRows(life, mayFinishInBatch, resolveProject, refusedRows, attemptedRefusals);
            await settlePublication(life, result.failure);
            return result;
        }
        const threadLinks = { ...source.threadLinks };
        const unresolved = new Map<string, SessionThread>();
        const claimsPresent = (row: PendingObservation) => {
            const sessionKey = sessionKeyOf(source, row);
            if (!sessionKey) return true;
            if (!row.alternateSessionSourceFields) return Object.hasOwn(threadLinks, linkKeyOf(sessionKey, row.sessionSourceFields));
            for (const [key] of linkCandidates(sessionKey, row)) if (!Object.hasOwn(threadLinks, key)) return false;
            return true;
        };
        let hasHeldLinks = false;
        for (const row of source.pending) {
            const sessionKey = sessionKeyOf(source, row);
            if (!sessionKey || (refusedRows.size > 0 && refusedRows.has(externalKeyOf(source, row) ?? ''))) continue;
            for (const [key, fields] of linkCandidates(sessionKey, row)) {
                if (Object.hasOwn(threadLinks, key)) continue;
                if (heldSessionLinks.has(key)) hasHeldLinks = true;
                else if (!unresolved.has(key)) unresolved.set(key, { nativeSessionId: row.nativeSessionId, sessionSourceFields: fields });
            }
        }
        // Ready rows can publish while Machine identity backfill is still unavailable.
        const ready = await publishRows(life, mayFinishInBatch, resolveProject, refusedRows, attemptedRefusals, claimsPresent);
        if (!isActive(life)) return ready;
        if (ready.stopped === 'transport' || !unresolved.size) {
            const failure = ready.failure ?? (hasHeldLinks ? 'native_session_link_unresolved' : undefined);
            await settlePublication(life, failure);
            return { ...ready, failure };
        }
        if (!await raceWithAbort(links.waitForBackfill(), life.controller.signal)) {
            const failure = ready.failure ?? 'native_session_link_backfill_unavailable';
            await settlePublication(life, failure);
            return { failure, stopped: 'transport' };
        }
        let claims: Awaited<ReturnType<NonNullable<NativeUsageCollectorDependencies['nativeSessionLinks']>['resolve']>>;
        try {
            claims = await links.resolve(source, unresolved, life.controller.signal);
        } catch {
            const failure = 'native_session_link_lookup_failed';
            await settlePublication(life, failure);
            return { failure, stopped: 'transport' };
        }
        if (!isActive(life)) return ready;
        let admittedLinks = false;
        for (const key of unresolved.keys()) {
            const claim = claims.claims.get(key);
            if (claim !== undefined) {
                threadLinks[key] = claim;
                admittedLinks = true;
            } else if (!claims.failed) {
                heldSessionLinks.add(key);
                hasHeldLinks = true;
            }
        }
        // Without any newly admitted claims the second scan cannot send a row.
        const linked = admittedLinks
            ? await publishRows(life, mayFinishInBatch, resolveProject, refusedRows, attemptedRefusals, claimsPresent, threadLinks, ready.failure)
            : { failure: ready.failure, stopped: 'held' } as const;
        const failure = linked.stopped === 'transport' ? linked.failure
            : claims.failed ? 'native_session_link_lookup_failed'
            : linked.failure ?? (hasHeldLinks ? 'native_session_link_unresolved' : undefined);
        await settlePublication(life, failure);
        if (claims.failed || linked.stopped === 'transport') return { failure, stopped: 'transport' };
        return ready.stopped === 'held' && linked.stopped === 'held' ? { failure, stopped: 'held' } : { failure };
    }
    async function publishRows(
        life: Lifetime,
        mayFinishInBatch: boolean,
        resolveProject: ReturnType<NonNullable<NativeUsageCollectorDependencies['beginProjectResolution']>> | undefined,
        refusedRows: Map<string, string>,
        attemptedRefusals: Set<PendingObservation>,
        admit: (row: PendingObservation) => boolean = () => true,
        threadLinks?: NativeUsageCaptureSource['threadLinks'],
        previousFailure?: string,
    ): Promise<Publication> {
        let source = requireSource(life.sourceId);
        let failure = previousFailure;
        type ProjectAttribution = { projectKey: string; workspaceId?: string };
        const projects = new Map<string, Promise<ProjectAttribution | null>>();
        for (const row of source.pending) {
            if (!row.project || !admit(row) || attemptedRefusals.has(row) || (refusedRows.size > 0 && refusedRows.has(externalKeyOf(source, row) ?? ''))) continue;
            const witness = row.project;
            const key = JSON.stringify(witness);
            if (!projects.has(key)) projects.set(key, (async () => {
                try { return await resolveProject?.(witness) ?? null; }
                catch { return null; }
            })());
        }
        const accepted = new Map(await Promise.all([...projects].map(async ([key, result]) => [key, await result] as const)));
        if (!isActive(life)) return {};
        const hasAttribution = Boolean(threadLinks || [...accepted.values()].some(value => value !== null));
        // A legacy backlog may fit v1 only before admitting its missing links.
        // The raw witnesses and cursor are already durable. Use the admitted
        // attribution for this drain and checkpoint only its confirmations.
        const deferAttributionSave = hasAttribution && pendingWindowFull(source);
        if (hasAttribution && !deferAttributionSave) {
            // Persist link admission before publication so replay uses the same witness.
            await commit(next => {
                if (!isActive(life)) return false;
                const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
                let changed = false;
                if (threadLinks) {
                    const previous = current.threadLinks;
                    current.threadLinks = threadLinks;
                    retainPendingThreadLinks(current);
                    changed = !isDeepStrictEqual(previous, current.threadLinks);
                }
                current.pending = current.pending.map(row => {
                    if (!row.project || !admit(row) || attemptedRefusals.has(row) || (refusedRows.size > 0 && refusedRows.has(externalKeyOf(source, row) ?? ''))) return row;
                    const project = accepted.get(JSON.stringify(row.project));
                    if (!project) return row;
                    const { project: _witness, ...resolved } = row;
                    changed = true;
                    return { ...resolved, ...project };
                });
                return changed;
            });
            source = requireSource(life.sourceId);
        }
        const linkSource = deferAttributionSave && threadLinks ? { ...source, threadLinks } : source;

        type PublishInput = Parameters<NativeUsageCollectorDependencies['publishNativeBatch']>[0][number];
        // Keep disk checkpoints at the measured legacy drain size while the
        // publisher bounds each Home transaction independently.
        const envelope = { events: [], ...(source.coverageSequence === undefined ? {}
            : { sourceCoverage: nativeCoverageFact(source, source.coverageSequence, 'partial') }) };
        let window = createServerHttpRequestBodyItemBudgetV1(envelope);
        let batch: Array<{ observation: PendingObservation; request: PublishInput }> = [];
        let confirmedAny = false;
        const sendWindow = async (): Promise<boolean> => {
            const requests = batch.map(row => row.request);
            const confirmed = new Set<PendingObservation>();
            let offset = 0;
            let stopped = false;
            let drainConfirmed = false;
            let invalidatedSequence: number | undefined;
            const confirm = (from: number, to: number) => {
                for (let i = from; i < to; i++) {
                    const row = batch[i];
                    if (!row) break;
                    confirmed.add(row.observation);
                    confirmedAny = true;
                    const run = life.importRun;
                    if (!run || !isActive(life)) continue;
                    run.sessions.add(row.request.subject.nativeSessionKey);
                    const observedAt = row.observation.observedAt;
                    run.dateRange = run.dateRange
                        ? { startMs: Math.min(run.dateRange.startMs, observedAt), endMs: Math.max(run.dateRange.endMs, observedAt) }
                        : { startMs: observedAt, endMs: observedAt };
                }
            };
            while (offset < batch.length && isActive(life)) {
                let checkpointed = 0;
                const canFinish = mayFinishInBatch && !life.dirty && offset === 0 && !failure && source.coverage?.complete
                    && (!source.error || isNativeIngestError(source.error))
                    && batch.length === requireSource(life.sourceId).pending.length;
                const sequence = requireSource(life.sourceId).coverageSequence;
                const fact = sequence === undefined ? undefined : nativeCoverageFact(source, sequence, canFinish ? 'complete' : 'partial');
                const result = await input.publishNativeBatch(requests, life.controller.signal,
                    async (acknowledgedCount, usedSingletonFallback) => {
                        confirm(offset + checkpointed, offset + acknowledgedCount);
                        await settlePublication(life, failure, confirmed, false, usedSingletonFallback ? sequence : undefined);
                        confirmed.clear();
                        checkpointed = acknowledgedCount;
                    }, offset, fact);
                if (fact && result.coverageConfirmed) {
                    life.confirmedCoverageSequence = fact.sequence;
                    drainConfirmed = fact.status === 'complete';
                }
                if (result.usedSingletonFallback) invalidatedSequence = sequence;
                confirm(offset + checkpointed, offset + result.acknowledgedCount);
                offset += result.acknowledgedCount;
                if (offset >= batch.length && !result.failure) break;
                const code = result.failure?.errorCode;
                const skipped = result.failure?.status === 'skipped';
                const rowRefused = skipped || isNativeUsageIngestRowRefusalCode(code);
                const cause = code ?? (skipped ? 'native_ingest_row_unbuildable'
                    : result.failure?.cause === 'batch-refused' ? 'native_ingest_batch_refused'
                        : result.failure?.status === 'unsupported' ? 'native_ingest_unsupported' : 'native_ingest_unavailable');
                if (!rowRefused) {
                    failure = cause;
                    stopped = true;
                    break;
                }
                failure ??= cause;
                const refused = batch[offset++];
                if (refused) {
                    attemptedRefusals.add(refused.observation);
                    const key = refused.request.externalKey;
                    if (code && key) refusedRows.set(key, cause);
                }
            }
            // Persist the confirmed prefix of each window even on a later scope failure.
            if (confirmed.size) await settlePublication(life, failure, confirmed, drainConfirmed, invalidatedSequence);
            batch = [];
            window = createServerHttpRequestBodyItemBudgetV1(envelope);
            return stopped;
        };
        for (const observation of source.pending) {
            if (!isActive(life)) break;
            const externalKey = externalKeyOf(source, observation);
            const knownRefusal = externalKey ? refusedRows.get(externalKey) : undefined;
            if (knownRefusal) {
                failure ??= knownRefusal;
                continue;
            }
            if (!admit(observation) || attemptedRefusals.has(observation)) continue;
            const admittedProject = deferAttributionSave && observation.project
                ? accepted.get(JSON.stringify(observation.project)) : undefined;
            if (observation.project && !admittedProject) {
                failure ??= 'native_project_identity_unavailable';
                attemptedRefusals.add(observation);
                continue;
            }
            const nativeSessionKey = sessionKeyOf(source, observation);
            if (!nativeSessionKey || !externalKey) {
                failure ??= 'native_inference_identity_unavailable';
                attemptedRefusals.add(observation);
                continue;
            }
            const overlap = identityCache.overlapIdentity(source.agent, source.sourceKey, observation.nativeSessionId, observation.inferenceId);
            const request: PublishInput = {
                subject: { kind: 'native', machineId: input.authority.machineId, agent: source.agent,
                    sourceRootKey: source.sourceId, nativeSessionKey },
                nativeSessionLink: resolvedSessionLink(linkSource, observation, nativeSessionKey),
                observation: observation.observation, observedAt: observation.observedAt, externalKey,
                projectKey: admittedProject?.projectKey ?? observation.projectKey,
                workspaceId: admittedProject?.workspaceId ?? observation.workspaceId,
                accounting: { ...observation.accounting, ...overlap, status: source.coverage?.complete ? 'available' : 'partial',
                    ...(source.coverage ? { historyComplete: source.coverage.complete } : {}),
                    ...(source.asOf !== undefined ? { asOfMs: source.asOf } : {}),
                    ...(observation.inferenceId ? { inferenceKey: externalKey } : {}) },
            };
            if (!window.tryAdmit(request)) {
                if (batch.length && await sendWindow()) return { failure, stopped: 'transport' };
                if (!window.tryAdmit(request)) {
                    failure ??= 'native_ingest_row_unbuildable';
                    attemptedRefusals.add(observation);
                    continue;
                }
            }
            batch.push({ observation, request });
        }
        if (batch.length && isActive(life) && await sendWindow()) return { failure, stopped: 'transport' };
        return confirmedAny ? { failure } : { failure, stopped: 'held' };
    }
    async function capture(life: Lifetime, changes: Lifetime['changedNativeSessions'], continuation: boolean, heldSessionLinks: ReadonlySet<string>):
        Promise<{ reading: boolean; publishableRows: boolean } | undefined> {
        let replayReplacement = true;
        let observedFiles = continuation ? undefined : life.subscription?.readObservation?.().changedFiles;
        while (isActive(life)) {
            const source = requireSource(life.sourceId);
            // Failed source reads leave the retained cursor uncertain; the next
            // admitted invalidation reconciles it rather than skipping evidence.
            const uncertain = source.error && !isNativeIngestError(source.error);
            const readAccounting = life.subscription?.readAccounting ?? input.readAccounting;
            const addressed = uncertain ? undefined : changes;
            const inferences = addressed ? [...addressed].flatMap(([nativeSessionId, ids]) =>
                ids ? [...ids].map(inferenceId => ({ nativeSessionId, inferenceId })) : []) : undefined;
            const result = await readAccounting(source, life.controller.signal,
                addressed ? [...addressed.keys()] : undefined, uncertain ? undefined : observedFiles,
                inferences?.length ? inferences : undefined);
            // After a replacement, replay the whole source rather than the changed file subset.
            observedFiles = undefined;
            changes = undefined;
            if (!isActive(life)) return;
            if (!result.ok) { await error(life, result.code === 'unavailable' ? 'source_unavailable' : result.code); return; }
            const value = result.value;
            if (value.outcome === 'unchanged') {
                if (source.error && !isNativeIngestError(source.error)) await commit(next => {
                    if (!isActive(life)) return false;
                    const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
                    if (!current.error || isNativeIngestError(current.error)) return false;
                    delete current.error;
                    return true;
                });
                return;
            }
            if (value.outcome === 'source_replaced' || value.outcome === 'gap_or_cursor_expired') {
                await commit(next => {
                    if (!isActive(life)) return false;
                    const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
                    if (current.cursor === undefined && current.coverage?.complete === false && current.coverage.reason === value.outcome) return false;
                    delete current.cursor;
                    current.coverage = { complete: false, reason: value.outcome };
                    return true;
                });
                if (replayReplacement) {
                    replayReplacement = false;
                    continue;
                }
                await error(life, value.outcome);
                return;
            }
            if (value.outcome !== 'advanced') { await error(life, value.outcome); return; }
            if (value.coverage.reason === 'reading' && value.nextCursor === source.cursor) { await error(life, 'accounting_cursor_not_advanced'); return; }
            let changedRows = false;
            let publishableRows = false;
            const noteChangedRow = (row: PendingObservation) => {
                changedRows = true;
                if (publishableRows) return;
                const key = heldSessionLinks.size ? sessionKeyOf(source, row) : undefined;
                if (key) {
                    for (const [candidate] of linkCandidates(key, row)) if (heldSessionLinks.has(candidate)) return;
                }
                publishableRows = true;
            };
            await commit(next => {
                if (!isActive(life)) return false;
                const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
                const { asOf, coverage, cursor, error: previousError } = current;
                if (value.observations.length) current.pending = [...current.pending];
                const retained = new Map(value.observations.length
                    ? current.pending.map((row, index) => [externalKeyOf(current, row), index] as const) : []);
                for (const row of value.observations) {
                    current.asOf = Math.max(current.asOf ?? row.observedAt, row.observedAt);
                    const key = externalKeyOf(current, row);
                    const index = key ? retained.get(key) : undefined;
                    if (index !== undefined) {
                        // One inference may be copied into another qualified Browse source.
                        // Preserve the claims until the existing resolver admits attribution.
                        const sessionKey = input.nativeSessionLinks ? sessionKeyOf(current, row) : undefined;
                        const previous = current.pending[index]!;
                        const replacement = sessionKey ? retainLinkCandidates(sessionKey, row, previous) : row;
                        if (!isDeepStrictEqual(previous, replacement)) {
                            current.pending[index] = replacement;
                            noteChangedRow(replacement);
                        }
                    } else {
                        current.pending.push(row);
                        if (key) retained.set(key, current.pending.length - 1);
                        noteChangedRow(row);
                    }
                }
                current.cursor = value.nextCursor;
                if (current.coverage?.reason !== 'source_replaced' && current.coverage?.reason !== 'gap_or_cursor_expired') current.coverage = value.coverage;
                if (!isNativeIngestError(current.error)) delete current.error;
                // New rows must outrank a terminal batch whose response may still be in flight.
                if (changedRows) advanceCoverageSequence(current);
                return changedRows || cursor !== current.cursor || asOf !== current.asOf
                    || previousError !== current.error || !isDeepStrictEqual(coverage, current.coverage);
            });
            return { reading: value.coverage.reason === 'reading', publishableRows };
        }
        return undefined;
    }
    function queue(life: Lifetime, read: boolean,
        changes?: Pick<AgentExternalSessionsReadAccountingRequest, 'changedNativeSessionIds' | 'changedNativeInferences'>,
        beforeActivation?: UsageSourceV1) {
        if (!isActive(life)) return Promise.resolve();
        if (read) {
            // Coalesce invalidations in the existing finite job. Any uncertain
            // change dominates correlated evidence and requests a coarse read.
            const { changedNativeSessionIds, changedNativeInferences } = changes ?? {};
            if (changedNativeSessionIds === undefined) life.changedNativeSessions = undefined;
            else {
                if (!life.dirty) life.changedNativeSessions = new Map();
                const pending = life.changedNativeSessions;
                if (pending) {
                    const bySession = new Map<string, Set<string>>();
                    for (const { nativeSessionId, inferenceId } of changedNativeInferences ?? []) {
                        const ids = bySession.get(nativeSessionId) ?? new Set<string>();
                        ids.add(inferenceId);
                        bySession.set(nativeSessionId, ids);
                    }
                    for (const id of changedNativeSessionIds) {
                        const exact = bySession.get(id);
                        const current = pending.get(id);
                        if (!exact) pending.set(id, null);
                        else if (current === undefined) pending.set(id, exact);
                        else if (current) for (const inferenceId of exact) current.add(inferenceId);
                    }
                }
            }
        }
        life.dirty ||= read;
        life.publish = true;
        if (life.task) return life.task;
        const before = input.onSourceChanged ? beforeActivation ?? projectSource(requireSource(life.sourceId), false, life.unwrittenCheckpoint) : undefined;
        const task = Promise.resolve().then(async () => {
            let continuation = false;
            let capturedPublish = false;
            let stoppedPublication: Lifetime['refusedRows'] | undefined;
            const heldSessionLinks = new Set<string>();
            while (isActive(life) && (life.publish || capturedPublish || continuation)) {
                const publishNow = life.publish || capturedPublish;
                // Only an external wake can change a claim omitted from an earlier lookup.
                if (life.publish) heldSessionLinks.clear();
                capturedPublish = false;
                const readNow = life.dirty;
                const sourceError = requireSource(life.sourceId).error;
                const reconcile = continuation || Boolean(sourceError && !isNativeIngestError(sourceError));
                const changes = reconcile ? undefined : life.changedNativeSessions;
                life.dirty = false;
                life.publish = false;
                life.changedNativeSessions = undefined;
                const beforeProgress = input.onSourceChanged && life.importRun ? importProgress(life.importRun) : undefined;
                if (requireSource(life.sourceId).pending.length) {
                    let transportStopped = stoppedPublication === life.refusedRows;
                    if (publishNow && !transportStopped) {
                        const attempt = life.refusedRows;
                        const publication = await publish(life, !readNow, heldSessionLinks);
                        transportStopped = publication.stopped === 'transport';
                        if (transportStopped && !life.publish) stoppedPublication = attempt;
                        // A held pass can finish entirely in microtasks. Give the daemon's
                        // socket and file watchers a turn before it reads the source again.
                        if (publication.stopped === 'held') await yieldToEventLoop();
                    }
                    if (transportStopped && pendingWindowFull(requireSource(life.sourceId))) {
                        // A later wake, including reconnect, can resume from the durable frontier.
                        life.dirty ||= readNow;
                        life.changedNativeSessions = undefined;
                        continuation = false;
                        continue;
                    }
                }
                if (!isActive(life)) break;
                if (readNow) {
                    const progress = await capture(life, changes, reconcile, heldSessionLinks);
                    continuation = progress?.reading === true;
                    life.dirty ||= continuation;
                    if (continuation && !requireSource(life.sourceId).pending.length) await publishCoverage(life);
                    capturedPublish = progress?.publishableRows === true && stoppedPublication !== life.refusedRows;
                }
                if (life.importRun && beforeProgress && !isDeepStrictEqual(beforeProgress, importProgress(life.importRun))) {
                    input.onSourceChanged?.();
                }
            }
            await settleImport(life);
            if (isActive(life) && !life.publish) await publishCoverage(life);
        }).catch(async cause => {
            // Retry durable work on the next real wake. An unsaved checkpoint
            // already carries its own failure and must not trigger another write.
            life.publish = false;
            if (isActive(life)) {
                life.dirty = true;
                life.changedNativeSessions = undefined;
                if (!(cause instanceof NativeUsageStateSaveError) && !life.unwrittenCheckpoint) {
                    await error(life, 'accounting_read_failed');
                    await settleImport(life);
                }
            }
        });
        life.task = task;
        const release = input.budgetRegistry.retainFiniteTask(task);
        void task.finally(() => {
            if (life.task === task) life.task = undefined;
            release();
            if (isActive(life) && life.publish) void queue(life, false);
            const readingViewObserved = life.readingViewObserved;
            delete life.readingViewObserved;
            // A reader that actually saw "reading" needs the settled view too,
            // even when the durable source projection did not change.
            if (isActive(life) && before
                && (readingViewObserved || !isDeepStrictEqual(before, projectSource(requireSource(life.sourceId), false, life.unwrittenCheckpoint)))) {
                input.onSourceChanged?.();
            }
        }).catch(() => {});
        if (life.importRun) input.onSourceChanged?.();
        return task;
    }
    async function activate(sourceId: string, explicitImport = false) {
        const source = requireSource(sourceId);
        if (lifetime.signal.aborted || !source.consented || (!source.supported && !source.pending.length) || active.has(sourceId)) return;
        const life: Lifetime = { sourceId, controller: new AbortController(), dirty: false, publish: false, refusedRows: new Map() };
        if (explicitImport) life.importRun = { startedAtMs: Date.now(), sessions: new Set() };
        active.set(sourceId, life);
        if (!source.supported) {
            // Captured numeric facts do not depend on a still-installed reader.
            void queue(life, false);
            return;
        }
        const beforeActivation = input.onSourceChanged ? projectSource(source, false) : undefined;
        life.setup = (async () => {
            try {
                const subscription = await input.subscribeSource(source, (changedNativeSessionIds, changedNativeInferences) => {
                    void queue(life, true, { changedNativeSessionIds, changedNativeInferences }).catch(() => {});
                }, life.controller.signal);
                if (!isActive(life)) await subscription.dispose();
                else life.subscription = subscription;
            } catch {
                // Pending custody must still replay when its original vendor input is gone.
                if (isActive(life)) await error(life, 'source_unavailable');
            }
        })();
        await life.setup;
        // Consent admits demand; it must not hold the effect lock for a harvest.
        // The incumbent finite task remains reachable by Stop and flushPending.
        void queue(life, true, undefined, beforeActivation);
    }
    async function retire(sourceId: string) {
        const life = active.get(sourceId);
        if (!life) return;
        active.delete(sourceId); life.controller.abort();
        await life.setup?.catch(() => {});
        try {
            await life.subscription?.dispose();
        } catch {
            // The observer owner retains failed cleanup. The saved source effect
            // and any remaining scoped Home delete still have to settle here.
            logger.warn('[USAGE] Native accounting observation release failed');
        }
        await life.task?.catch(() => {});
    }
    function projectSource(source: NativeUsageCaptureSource, reading: boolean, checkpoint?: Lifetime['unwrittenCheckpoint']): UsageSourceV1 {
        const errorCode = checkpoint ? 'native_ingest_checkpoint_failed' : source.error;
        const unavailable = errorCode === 'source_unavailable' || errorCode === 'agent_unavailable' || errorCode === 'unavailable';
        return {
            serverId: input.authority.serverId, machineId: input.authority.machineId, sourceId: source.sourceId,
            agent: source.agent, externalSessionSource: source.source,
            captureKind: 'from_logs',
            ...(source.accountingSources ? { accountingSources: source.accountingSources } : {}),
            root: { kind: source.rootKind ?? 'default', path: source.root },
            consent: source.consented ? 'enabled' : 'disabled',
            status: unavailable ? 'unavailable' : errorCode === 'unsupported' || errorCode === 'native_ingest_unsupported' ? 'unsupported'
                : errorCode ? 'error' : !source.supported ? 'unsupported' : reading ? 'reading' : source.consented ? 'ready' : source.cursor ? 'stopped' : 'found',
            coverage: !source.supported ? 'unsupported' : !source.coverage ? 'unknown' : source.coverage.complete ? 'complete' : 'partial',
            pendingCount: source.pending.length - (checkpoint?.rows.size ?? 0), asOfMs: source.asOf ?? null,
            ...(errorCode ? { errorCode } : {}),
            ...(source.latestImport ? { latestImport: source.latestImport } : {}),
        };
    }
    function view(source: NativeUsageCaptureSource): UsageSourceV1 {
        const life = active.get(source.sourceId);
        const result = projectSource(source, !!life?.task, life?.unwrittenCheckpoint);
        if (life?.importRun) result.latestImport = { ...importProgress(life.importRun), status: 'reading' };
        if (life && result.status === 'reading') life.readingViewObserved = true;
        return result;
    }
    function sourceReadSignal(signal?: AbortSignal): AbortSignal {
        return signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    }
    async function waitForSourceRead<T>(result: Promise<T>, signal: AbortSignal): Promise<T> {
        try {
            return await raceWithAbort(result, signal);
        } catch (error) {
            checkSignal(signal);
            throw error;
        }
    }
    async function initialize(signal?: AbortSignal) {
        checkSignal(signal);
        initialization ??= (async () => {
            sources = (await input.store.load()).sources;
            // These links are a lookup for pending rows. Persist the prune when custody next changes.
            for (const source of sources) retainPendingThreadLinks(source);
            await Promise.all(sources.filter(source => source.consented).map(source => activate(source.sourceId)));
        })();
        await waitForSourceRead(initialization, sourceReadSignal(signal));
    }
    async function setConsent(sourceId: string, enabled: boolean, signal?: AbortSignal) {
        await initialize(signal);
        return effects.inLock(async () => {
            checkSignal(signal);
            const wasConsented = requireSource(sourceId).consented;
            await commit(next => {
                checkSignal(signal);
                const source = next.find(candidate => candidate.sourceId === sourceId)!;
                const { consented, latestImport } = source;
                source.consented = enabled;
                const interrupted = active.get(sourceId)?.importRun;
                if (interrupted) source.latestImport = { ...importProgress(interrupted), status: 'failed', errorCode: 'cancelled' };
                return consented !== enabled || !isDeepStrictEqual(latestImport, source.latestImport);
            }, [sourceId]);
            if (enabled) await activate(sourceId, true);
            else if (wasConsented) input.onSourceChanged?.();
            return view(requireSource(sourceId));
        });
    }
    return {
        initialize,
        async discover(signal?: AbortSignal) {
            await initialize(signal);
            const readSignal = sourceReadSignal(signal);
            const result = effects.inLock(async () => {
                checkSignal(readSignal);
                const descriptors = await input.discoverSources(readSignal);
                checkSignal(readSignal);
                // A projection of this discovery only, never persisted or cached with capture custody.
                const fileCounts = new Map(descriptors.map(descriptor => [sourceRootKey(descriptor), descriptor.discoveredFileCount]));
                const currentById = new Map(sources.map(source => [source.sourceId, source]));
                const updates = new Map<string, NativeUsageSourceDescriptor>();
                for (const discovered of descriptors) {
                    const descriptor = projectCaptureSourceDescriptor(discovered);
                    const sourceId = sourceRootKey(descriptor);
                    const current = currentById.get(sourceId);
                    if (!current) updates.set(sourceId, descriptor);
                    else {
                        const proposed = { ...current };
                        applyCaptureSourceDescriptor(proposed, descriptor);
                        if (!isDeepStrictEqual(projectCaptureSourceDescriptor(current), projectCaptureSourceDescriptor(proposed))) {
                            updates.set(sourceId, descriptor);
                        }
                    }
                }
                const changedConsented = sources.filter(source => source.consented
                    && (updates.has(source.sourceId) || active.get(source.sourceId)?.subscription?.retirementSignal?.aborted))
                    .map(source => source.sourceId);
                if (updates.size) await commit(next => {
                    const nextById = new Map(next.map(source => [source.sourceId, source]));
                    for (const [sourceId, descriptor] of updates) {
                        const current = nextById.get(sourceId);
                        if (current) applyCaptureSourceDescriptor(current, descriptor);
                        else next.push({ ...descriptor, sourceId, consented: false, pending: [] });
                    }
                    return true;
                }, changedConsented);
                else await Promise.all(changedConsented.map(retire));
                // Inventory disappearance is not permission to drop custody or an override.
                await Promise.all(changedConsented.map(sourceId => activate(sourceId)));
                return sources.map(source => {
                    const discoveredFileCount = fileCounts.get(source.sourceId);
                    return { ...view(source), ...(discoveredFileCount === undefined ? {} : { discoveredFileCount }) };
                });
            });
            return waitForSourceRead(result, readSignal);
        },
        async get(sourceId?: string, signal?: AbortSignal) {
            await initialize(signal); checkSignal(signal);
            if (sourceId) return [view(requireSource(sourceId))];
            return sources.map(view);
        },
        setConsent,
        stop: (sourceId: string, signal?: AbortSignal) => setConsent(sourceId, false, signal),
        async setRoot(sourceId: string, root: string | null, signal?: AbortSignal) {
            await initialize(signal);
            return effects.inLock(async () => {
                checkSignal(signal);
                const old = requireSource(sourceId);
                const previous = sources.map(view);
                const descriptor = projectCaptureSourceDescriptor(await input.resolveRoot(old, root));
                checkSignal(signal);
                const replacementId = sourceRootKey(descriptor);
                await commit(next => {
                    const prior = next.find(source => source.sourceId === sourceId)!;
                    const wasConsented = prior.consented;
                    prior.consented = false;
                    const current = next.find(source => source.sourceId === replacementId);
                    if (!current) {
                        next.push({ ...descriptor, sourceId: replacementId, consented: false, pending: [] });
                        return true;
                    }
                    const before = projectCaptureSourceDescriptor(current);
                    const changedConsent = wasConsented || current.consented;
                    applyCaptureSourceDescriptor(current, descriptor, true);
                    current.consented = false;
                    return changedConsent || !isDeepStrictEqual(before, projectCaptureSourceDescriptor(current));
                }, replacementId === sourceId ? [sourceId] : [sourceId, replacementId]);
                // Disabled roots have no capture task to publish their settled metadata.
                if (!isDeepStrictEqual(previous, sources.map(view))) input.onSourceChanged?.();
                return view(requireSource(replacementId));
            });
        },
        async deleteHistory(sourceId: string, range?: UsageSourceDateRangeV1, signal?: AbortSignal) {
            await initialize(signal);
            return effects.inLock(async () => {
                checkSignal(signal);
                const previous = requireSource(sourceId);
                // Explicit deletion clears selected local pending before the outward delete.
                // A crash after server success must not resurrect it through pending replay.
                await commit(next => {
                    const current = next.find(candidate => candidate.sourceId === sourceId)!;
                    const { consented, pending } = current;
                    current.consented = false;
                    current.pending = pending.filter(row => (range?.startMs !== undefined && row.observedAt < range.startMs)
                        || (range?.endMs !== undefined && row.observedAt > range.endMs));
                    const dropped = pending.length !== current.pending.length;
                    if (dropped) {
                        retainPendingThreadLinks(current);
                        identityCache.prunePending(current.agent, current.sourceKey, current.pending);
                    }
                    return consented || dropped;
                }, [sourceId]);
                const current = requireSource(sourceId);
                if (previous.consented || previous.pending.length !== current.pending.length) input.onSourceChanged?.();
                try {
                    return await input.deleteHistory(current, range);
                } catch (error) {
                    const status = readHttpStatus(error);
                    // A missing acknowledgement can follow a committed Home delete.
                    const errorCode = status === 404 ? 'machine-not-found' : status === 400 ? 'invalid-params'
                        : status === 401 || status === 403 ? 'access_denied'
                        : isProvenPreDispatchConnectionFailure(error) ? 'usage_source_unavailable'
                        : 'usage_source_mutation_outcome_unknown';
                    const details: UsageSourceDeleteLocalSettlementV1 = {
                        consent: 'disabled', discardedPendingCount: previous.pending.length - current.pending.length,
                    };
                    return { ok: false as const, errorCode, error: errorCode, effectAttempted: true, details };
                }
            });
        },
        async flushPending() {
            await initialize();
            await Promise.all([...active.values()].map(life => life.task ?? queue(life, false)));
        },
        async retryPendingPublication() {
            await initialize();
            await Promise.all(sources.flatMap(source => {
                const life = active.get(source.sourceId);
                if (!life) return [];
                delete life.confirmedCoverageSequence;
                life.refusedRows = new Map();
                return [queue(life, false)];
            }));
        },
        async dispose() {
            lifetime.abort();
            for (const life of active.values()) life.controller.abort();
            await initialization?.catch(() => {});
            await Promise.all([...active.keys()].map(retire));
            identityCache.clear();
        },
    };
}

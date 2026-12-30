import { UsageEventIngestRequestSchema, type UsageNativeSourceCoverage } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { AgentExternalSessionAccountingObservation, AgentExternalSessionsReadAccountingRequest, AgentExternalSessionsReadAccountingResult, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import type { UsageSourceDateRangeV1, UsageSourceDeleteLocalSettlementV1, UsageSourceV1 } from '@happier-dev/protocol/usage/usageSources';
import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import type { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import { NATIVE_USAGE_UPLOAD_WINDOW_ROWS, isNativeUsageIngestRefusalCode, isNativeUsageIngestRowRefusalCode, type createUsageObservationPublisher } from '../createUsageObservationPublisher';
import { buildUsageEventIngestRequest } from '../buildUsageEventIngestRequest';
import type { NativeUsageCaptureAuthority, NativeUsageCaptureSource, NativeUsageCaptureStore, NativeUsagePendingEntry, NativeUsagePendingObservation, NativeUsagePendingWrite, NativeUsageThreadLink } from './nativeUsageCaptureState';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { AsyncLock } from '@happier-dev/agent-session-host/asyncLock';
import { isProvenPreDispatchConnectionFailure } from '@/api/client/classifyServerEndpointError';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { logger } from '@/ui/logger';
import { createNativeUsageAccountingIdentityCache, nativeUsageLinkCandidates as linkCandidates, nativeUsageLinkKey as linkKeyOf } from './nativeUsageAccountingIdentity';
import type { NativeUsageSourceDescriptor } from './nativeUsageSourceDiscovery';
import type { createNativeUsageProjectResolver } from './nativeUsageProjectResolver';
import { setImmediate as yieldToEventLoop, setTimeout as wait } from 'node:timers/promises';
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
    if (!descriptor.error && (current.error === 'source_unavailable' || current.error === 'agent_unavailable'
        || current.error === 'plugin_activation_failed')) delete current.error;
    if (!rootChange && rootKind === 'override') current.rootKind = rootKind;
    else if (descriptor.rootKind === undefined) delete current.rootKind;
}
function isNativeIngestError(errorCode: string | undefined): boolean {
    return isNativeUsageIngestRefusalCode(errorCode) || errorCode?.startsWith('native_ingest_') === true
        || errorCode?.startsWith('native_project_') === true || errorCode === 'native_inference_identity_unavailable'
        || errorCode?.startsWith('native_session_link_') === true;
}

type PendingObservation = NativeUsagePendingObservation;
type SessionThread = Pick<AgentExternalSessionAccountingObservation, 'nativeSessionId' | 'sessionSourceFields'>;

type ChangedNativeInferences = AgentExternalSessionsReadAccountingRequest['changedNativeInferences'];

export type NativeUsageCollectorDependencies = Readonly<{
    store: NativeUsageCaptureStore;
    authority: NativeUsageCaptureAuthority;
    storage: DeviceLocalSecretStorage;
    discoverSources(signal: AbortSignal): Promise<readonly NativeUsageSourceDescriptor[]>;
    resolveRoot(source: NativeUsageCaptureSource, root: string | null): Promise<NativeUsageSourceDescriptor>;
    beginProjectResolution?: ReturnType<typeof createNativeUsageProjectResolver>;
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
    workAttribution?: RequesterWorkAttributionV1;
    /** Content-free reader wake when the source view changes, including explicit import progress. */
    onSourceChanged?(): void;
}>;

class NativeUsageStateSaveError extends Error {
    constructor(cause: unknown) {
        super('native_usage_state_save_failed', { cause });
    }
}

/** This daemon's own schema accepts the refused record, so an older Home refused a field it does not know, not its content. */
function isUnknownToHome(request: Parameters<NativeUsageCollectorDependencies['publishNativeBatch']>[0][number] | undefined): boolean {
    const wire = request && buildUsageEventIngestRequest({ ...request, observedAt: request.observedAt ?? Date.now() });
    return Boolean(wire) && UsageEventIngestRequestSchema.safeParse(wire).success;
}

function coverageStatus(source: NativeUsageCaptureSource): UsageNativeSourceCoverage['status'] {
    return source.supported && source.coverage?.complete === true && !source.error && source.pendingCount === 0
        ? 'complete' : 'partial';
}

/** Each change costs a walk over the source's saved position and its waiting rows, which grow with its history.
 * While Agents keep writing, reading rests this many times as long as it took, so it uses a thirtieth of a core at most;
 * a cheaper read only comes more often. */
const READ_REST_FACTOR = 29;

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
        /** The refusals of a connection whose Home does not know this source's record shape. A reconnect replaces them. */
        unknownToHome?: Map<string, string>;
        changedNativeSessions?: Map<string, Set<string> | null>;
        readingViewObserved?: true;
        confirmedCoverageSequence?: number;
        unwrittenCheckpoint?: { rows: ReadonlySet<number>; drainConfirmed: boolean; invalidatedSequence?: number; failure?: string };
        importRun?: ImportRun;
        subscription?: Awaited<ReturnType<NativeUsageCollectorDependencies['subscribeSource']>>; setup?: Promise<void>; task?: Promise<void>;
        /** When a changed history may be read again. */ readableAt?: number;
        /** Set while the task waits for that time. */ resting?: boolean;
        /** Set while the task reads. */ releaseWork?: () => void;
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
    function retainLinkCandidates(sessionKey: string, incoming: PendingObservation, previous: PendingObservation) {
        const primary = linkKeyOf(sessionKey, incoming.sessionSourceFields);
        if (!previous.alternateSessionSourceFields && primary === linkKeyOf(sessionKey, previous.sessionSourceFields)) return incoming;
        const alternatives = [...linkCandidates(sessionKey, previous)]
            .filter(([key]) => key !== primary)
            .map(([, fields]) => fields ?? null);
        return alternatives.length ? { ...incoming, alternateSessionSourceFields: alternatives } : incoming;
    }
    function resolvedSessionLink(links: ReadonlyMap<string, NativeUsageThreadLink>, row: PendingObservation, sessionKey: string) {
        if (!row.alternateSessionSourceFields) return links.get(linkKeyOf(sessionKey, row.sessionSourceFields)) ?? undefined;
        let admitted: NativeUsageThreadLink = null;
        for (const [key] of linkCandidates(sessionKey, row)) {
            const claim = links.get(key);
            if (!claim) continue;
            if (admitted && claim.sessionId !== admitted.sessionId) return undefined;
            admitted = claim;
        }
        return admitted ?? undefined;
    }
    const checkSignal = (signal?: AbortSignal) => {
        if (lifetime.signal.aborted || signal?.aborted) throw new Error('usage_source_cancelled');
    };
    function advanceCoverageSequence(source: NativeUsageCaptureSource): void {
        source.coverageSequence = Math.max(Date.now(), (source.coverageSequence ?? 0) + 1);
    }

    type PendingChanges = Parameters<NativeUsageCaptureStore['save']>[1];
    type SourceMutation = boolean | NonNullable<PendingChanges>;
    async function commit(mutate: (next: NativeUsageCaptureSource[]) => SourceMutation | Promise<SourceMutation>,
        retireAfterSave?: readonly string[], confirmedDrainSourceId?: string) {
        const retirements = await stateLock.inLock(async () => {
            const next = sources.map(source => ({ ...source }));
            const mutation = await mutate(next);
            if (mutation) {
                for (const source of next) {
                    if (!source.consented) continue;
                    const previous = sources.find(candidate => candidate.sourceId === source.sourceId);
                    if (source.coverageSequence === undefined || !previous?.consented) advanceCoverageSequence(source);
                    else if (source.coverageSequence === previous.coverageSequence && source.sourceId !== confirmedDrainSourceId
                        && (coverageStatus(previous) !== coverageStatus(source)
                            || previous.coverage?.complete !== source.coverage?.complete
                            || (source.error && !isNativeIngestError(source.error) && previous.error !== source.error))) {
                        advanceCoverageSequence(source);
                    }
                }
                // Swap the committed snapshot only after the atomic state write.
                try {
                    await input.store.save({ v: 1, authority: input.authority, sources: next }, mutation === true ? undefined : mutation);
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
    async function saveReadPositions(atOnce: boolean) {
        await input.store.saveReadPositions(atOnce).catch(() => {
            logger.warn('[USAGE] How far the Agent logs were read could not be saved. After a restart their last records are read again');
        });
    }
    async function error(life: Lifetime, code: string, detail?: string) {
        if (!isActive(life)) return;
        await commit(next => {
            if (!isActive(life)) return false;
            const source = next.find(candidate => candidate.sourceId === life.sourceId)!;
            if (source.error === code) return false;
            logger.warn('[USAGE] A source could not be read', { sourceId: life.sourceId, agent: source.agent.localId, code, detail });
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
    async function pendingWindowFull(source: NativeUsageCaptureSource) {
        if (source.pendingCount >= NATIVE_USAGE_UPLOAD_WINDOW_ROWS) return true;
        const window = createServerHttpRequestBodyItemBudgetV1({ events: [] });
        const page = await input.store.readPendingPage(source.sourceId);
        return page.length < source.pendingCount || page.some(({ row }) => !window.tryAdmit(row));
    }
    async function settlePublication(life: Lifetime, failure?: string, confirmed: ReadonlySet<number> = new Set(),
        drainConfirmed = false, invalidatedSequence?: number) {
        try {
            await commit(next => {
                if (!isActive(life)) return false;
                const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
                const previousError = current.error;
                if (!previousError || isNativeIngestError(previousError)) {
                    if (failure) current.error = failure;
                    else delete current.error;
                }
                if (!confirmed.size) return previousError !== current.error;
                current.pendingCount -= confirmed.size;
                // The singleton route can invalidate the saved fact while other rows wait.
                if (invalidatedSequence !== undefined && current.coverageSequence === invalidatedSequence) {
                    advanceCoverageSequence(current);
                }
                return { sourceId: current.sourceId, remove: confirmed };
            }, undefined, drainConfirmed ? life.sourceId : undefined);
        } catch (error) {
            if (confirmed.size) {
                life.unwrittenCheckpoint = { rows: confirmed, failure, drainConfirmed, invalidatedSequence };
                logger.warn('[USAGE] Native usage acknowledgement checkpoint failed');
            }
            throw error;
        }
        if (confirmed.size) delete life.unwrittenCheckpoint;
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

    /** The Home waits for the rest of an allowed source. Tell it about each one the person stopped, again on the next connection if it can't hear it now. */
    async function publishStops(): Promise<void> {
        for (const { sourceId, coverageSequence: sequence } of sources.filter(source => !source.consented && source.coverageSequence !== undefined)) {
            const result = await input.publishNativeBatch([], lifetime.signal, undefined, 0,
                nativeCoverageFact(requireSource(sourceId), sequence!, 'stopped'));
            if (result.coverageConfirmed) await commit(next => {
                const source = next.find(candidate => candidate.sourceId === sourceId)!;
                if (source.consented || source.coverageSequence !== sequence) return false;
                delete source.coverageSequence;
                return true;
            });
        }
    }
    function queueStops(): Promise<void> {
        return publishStops().catch(() => { logger.debug('[USAGE] The Home could not be told about a stopped source yet'); });
    }

    async function publish(life: Lifetime, mayFinishInBatch: boolean, heldSessionLinks: Set<string>): Promise<Publication> {
        const checkpoint = life.unwrittenCheckpoint;
        if (checkpoint) {
            await settlePublication(life, checkpoint.failure, checkpoint.rows, checkpoint.drainConfirmed, checkpoint.invalidatedSequence);
        }
        if (!isActive(life)) return { stopped: 'transport' };
        const signal = life.controller.signal;
        const source = requireSource(life.sourceId);
        const projectsForPublication = input.beginProjectResolution?.(signal);
        const links = input.nativeSessionLinks;
        const refusedRows = life.refusedRows;
        let failure: string | undefined;
        let confirmedAny = false;
        let after = 0;
        let unresolvedAfter: number | undefined;
        let resolveLinks = Boolean(links && !await input.store.hasLinks(source.sourceId));
        let backfillReady: boolean | undefined;
        const ensureBackfill = links ? async () => backfillReady ??= await raceWithAbort(links.waitForBackfill(), signal) : undefined;
        const stopWithoutBackfill = async (): Promise<Publication> => {
            failure ??= 'native_session_link_backfill_unavailable';
            await settlePublication(life, failure);
            return { failure, stopped: 'transport' };
        };
        // Without a saved link no row can leave before the backfill. Ask first: opening
        // a page takes the main thread, and every history change comes through here.
        if (resolveLinks && ensureBackfill && source.pendingCount > 0 && !await ensureBackfill()) return stopWithoutBackfill();
        // A ready row can publish even while Machine identity backfill is unavailable.
        while (isActive(life) && requireSource(life.sourceId).pendingCount > 0) {
            const page = await input.store.readPendingPage(life.sourceId, after);
            if (!page.length) {
                if (unresolvedAfter === undefined || !ensureBackfill) break;
                if (!await ensureBackfill()) return stopWithoutBackfill();
                after = unresolvedAfter;
                unresolvedAfter = undefined;
                resolveLinks = true;
                continue;
            }

            // The cache lives for this page. Inference keys come from the pending index.
            const pageIdentity = createNativeUsageAccountingIdentityCache(input);
            const current = requireSource(life.sourceId);
            const sessionKeyFor = (row: PendingObservation) =>
                pageIdentity.nativeSessionKey(current.agent, current.sourceKey, row.nativeSessionId);
            const threads = new Map<string, SessionThread>();
            let hasHeldLinks = false;
            for (const { externalKey, row } of page) {
                if (externalKey && refusedRows.has(externalKey)) continue;
                const sessionKey = sessionKeyFor(row);
                if (!sessionKey) continue;
                for (const [key, fields] of linkCandidates(sessionKey, row)) {
                    if (heldSessionLinks.has(key)) hasHeldLinks = true;
                    else threads.set(key, { nativeSessionId: row.nativeSessionId, sessionSourceFields: fields });
                }
            }
            const savedLinks = threads.size ? await input.store.findLinks(current.sourceId, threads.keys()) : new Map<string, NativeUsageThreadLink>();
            for (const key of savedLinks.keys()) threads.delete(key);
            const linkClaims = new Map<string, NativeUsageThreadLink>();

            let lookupFailed = false;
            if (threads.size && resolveLinks && links) {
                try {
                    const result = await links.resolve(current, threads, signal);
                    lookupFailed = result.failed;
                    for (const key of threads.keys()) {
                        const claim = result.claims.get(key);
                        if (claim !== undefined) linkClaims.set(key, claim);
                        else if (!lookupFailed) {
                            heldSessionLinks.add(key);
                            hasHeldLinks = true;
                        }
                    }
                } catch {
                    lookupFailed = true;
                }
            } else if (threads.size && links) {
                unresolvedAfter ??= after;
            }

            const canSend = (row: PendingObservation) => {
                const sessionKey = sessionKeyFor(row);
                if (!links || !sessionKey) return true;
                for (const [key] of linkCandidates(sessionKey, row)) {
                    if (!savedLinks.has(key) && !linkClaims.has(key)) return false;
                }
                return true;
            };
            const resolveProject = projectsForPublication?.page();
            const attributed = await Promise.all(page.map(async entry => {
                const { externalKey, row } = entry;
                if (!resolveProject || !row.project || !canSend(row) || (externalKey && refusedRows.has(externalKey))) return entry;
                try {
                    const accepted = await resolveProject(row.project);
                    const { project: _witness, ...rest } = row;
                    return { ...entry, row: { ...rest, ...accepted } };
                } catch { return entry; }
            }));
            if (!isActive(life)) return { stopped: 'transport' };

            const write = attributed.filter((entry, index) => entry !== page[index]);
            const acceptedLinks = new Map<string, NativeUsageThreadLink>();
            if (linkClaims.size) for (const { externalKey, row } of attributed) {
                if (!externalKey || refusedRows.has(externalKey) || row.project || !canSend(row)) continue;
                const sessionKey = sessionKeyFor(row);
                if (!sessionKey) continue;
                for (const [key] of linkCandidates(sessionKey, row)) {
                    const link = linkClaims.get(key);
                    if (link !== undefined) {
                        acceptedLinks.set(key, link);
                    }
                }
            }
            if (acceptedLinks.size || write.length) {
                await commit(next => {
                    if (!isActive(life)) return false;
                    const target = next.find(candidate => candidate.sourceId === life.sourceId)!;
                    return { sourceId: target.sourceId, write, links: acceptedLinks };
                });
            }
            if (!isActive(life)) return { stopped: 'transport' };
            for (const [key, value] of acceptedLinks) savedLinks.set(key, value);

            const publication = await publishPage(life, attributed, mayFinishInBatch, canSend, savedLinks,
                pageIdentity, sessionKeyFor, refusedRows, failure);
            confirmedAny ||= publication.confirmedAny;
            failure = publication.failure;
            if (publication.stopped || lookupFailed) {
                if (lookupFailed && !publication.stopped) failure = 'native_session_link_lookup_failed';
                await settlePublication(life, failure);
                return { failure, stopped: 'transport' };
            }
            if (hasHeldLinks) failure ??= 'native_session_link_unresolved';
            after = page.at(-1)!.ordinal;
            await yieldToEventLoop();
        }
        await settlePublication(life, failure);
        return confirmedAny ? { failure } : { failure, stopped: 'held' };
    }
    async function publishPage(
        life: Lifetime,
        page: readonly NativeUsagePendingEntry[],
        mayFinishInBatch: boolean,
        admit: (row: PendingObservation) => boolean,
        links: ReadonlyMap<string, NativeUsageThreadLink>,
        identity: ReturnType<typeof createNativeUsageAccountingIdentityCache>,
        sessionKeyFor: (row: PendingObservation) => string | undefined,
        refusedRows: Lifetime['refusedRows'],
        previousFailure?: string,
    ): Promise<{ failure?: string; stopped: boolean; confirmedAny: boolean }> {
        const source = requireSource(life.sourceId);
        let failure = previousFailure;
        type PublishInput = Parameters<NativeUsageCollectorDependencies['publishNativeBatch']>[0][number];
        const sourceCoverage = source.coverageSequence === undefined
            ? undefined : nativeCoverageFact(source, source.coverageSequence, 'partial');
        const envelope = { events: [], ...(sourceCoverage ? { sourceCoverage } : {}) };
        let window = createServerHttpRequestBodyItemBudgetV1(envelope);
        let batch: Array<{ entry: NativeUsagePendingEntry; request: PublishInput }> = [];
        let confirmedAny = false;
        const sendWindow = async (): Promise<boolean> => {
            const requests = batch.map(item => item.request);
            const confirmed = new Set<number>();
            let offset = 0;
            let stopped = false;
            let drainConfirmed = false;
            let invalidatedSequence: number | undefined;
            const confirm = (from: number, to: number) => {
                for (let i = from; i < to; i++) {
                    const item = batch[i];
                    if (!item) break;
                    confirmed.add(item.entry.ordinal);
                    confirmedAny = true;
                    const run = life.importRun;
                    if (!run || !isActive(life)) continue;
                    run.sessions.add(item.request.subject.nativeSessionKey);
                    const { observedAt } = item.entry.row;
                    run.dateRange = run.dateRange
                        ? { startMs: Math.min(run.dateRange.startMs, observedAt), endMs: Math.max(run.dateRange.endMs, observedAt) }
                        : { startMs: observedAt, endMs: observedAt };
                }
            };
            while (offset < batch.length && isActive(life)) {
                let checkpointed = 0;
                const canFinish = mayFinishInBatch && !life.dirty && offset === 0 && !failure && source.coverage?.complete
                    && (!source.error || isNativeIngestError(source.error))
                    && batch.length === requireSource(life.sourceId).pendingCount;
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
                if (code === 'invalid-params' && isUnknownToHome(batch[offset]?.request)) {
                    // The next record has the same shape, so offering it would only repeat the refusal.
                    failure = 'native_ingest_home_update_required';
                    life.unknownToHome = refusedRows;
                    stopped = true;
                    break;
                }
                const refused = batch[offset++];
                if (refused && code && refused.request.externalKey) refusedRows.set(refused.request.externalKey, cause);
            }
            if (confirmed.size) await settlePublication(life, failure, confirmed, drainConfirmed, invalidatedSequence);
            batch = [];
            window = createServerHttpRequestBodyItemBudgetV1(envelope);
            return stopped;
        };
        for (const entry of page) {
            if (!isActive(life)) break;
            const { externalKey, row } = entry;
            const knownRefusal = externalKey ? refusedRows.get(externalKey) : undefined;
            if (knownRefusal) {
                failure ??= knownRefusal;
                continue;
            }
            if (!admit(row)) continue;
            if (row.project) {
                failure ??= 'native_project_identity_unavailable';
                continue;
            }
            const nativeSessionKey = sessionKeyFor(row);
            if (!nativeSessionKey || !externalKey) {
                failure ??= 'native_inference_identity_unavailable';
                continue;
            }
            // A source read to its end does not tell which models a running total holds.
            const isComplete = source.coverage?.complete === true && row.observation.scope !== 'session_cumulative';
            const overlap = identity.overlapIdentity(source.agent, source.sourceKey, row.nativeSessionId, row.inferenceId);
            const request: PublishInput = {
                subject: { kind: 'native', machineId: input.authority.machineId, agent: source.agent,
                    sourceRootKey: source.sourceId, nativeSessionKey },
                nativeSessionLink: resolvedSessionLink(links, row, nativeSessionKey),
                observation: row.observation, observedAt: row.observedAt, externalKey,
                projectKey: row.projectKey, workspaceId: row.workspaceId,
                accounting: { ...row.accounting, ...overlap, status: isComplete ? 'available' : 'partial',
                    ...(source.coverage ? { historyComplete: isComplete } : {}),
                    ...(source.asOf !== undefined ? { asOfMs: source.asOf } : {}),
                    ...(row.inferenceId ? { inferenceKey: externalKey } : {}) },
            };
            if (!window.tryAdmit(request)) {
                if (batch.length && await sendWindow()) return { failure, stopped: true, confirmedAny };
                if (!window.tryAdmit(request)) {
                    failure ??= 'native_ingest_row_unbuildable';
                    continue;
                }
            }
            batch.push({ entry, request });
        }
        const stopped = batch.length > 0 && isActive(life) && await sendWindow();
        return { failure, stopped, confirmedAny };
    }
    async function capture(life: Lifetime, changes: Lifetime['changedNativeSessions'], continuation: boolean,
        heldSessionLinks: ReadonlySet<string>): Promise<{ reading: boolean; publishableRows: boolean } | undefined> {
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
            if (!result.ok) { await error(life, result.code === 'unavailable' ? 'source_unavailable' : result.code, result.message); return; }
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
            let publishableRows = false;
            await commit(async next => {
                if (!isActive(life)) return false;
                const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
                const { asOf, coverage, cursor, error: previousError } = current;
                const identity = createNativeUsageAccountingIdentityCache(input);
                const arrivals = value.observations.map(row => ({ row,
                    externalKey: identity.externalKey(current.agent, current.sourceKey, row.nativeSessionId,
                        row.inferenceId ?? row.observation.key ?? undefined) ?? null }));
                const keys = new Set(arrivals.flatMap(({ externalKey }) => externalKey ? [externalKey] : []));
                const retained = await input.store.findPending(current.sourceId, keys);
                if (!isActive(life)) return false;
                const write: NativeUsagePendingWrite[] = [];
                const changedByKey = new Map<string, number>();
                for (const { row, externalKey } of arrivals) {
                    current.asOf = Math.max(current.asOf ?? row.observedAt, row.observedAt);
                    const changed = externalKey ? changedByKey.get(externalKey) : undefined;
                    const stored = externalKey ? retained.get(externalKey) : undefined;
                    const previous = changed === undefined ? stored : write[changed];
                    const sessionKey = previous && input.nativeSessionLinks
                        ? identity.nativeSessionKey(current.agent, current.sourceKey, row.nativeSessionId) : undefined;
                    const replacement = previous && sessionKey ? retainLinkCandidates(sessionKey, row, previous.row) : row;
                    if (previous && isDeepStrictEqual(previous.row, replacement)) continue;
                    const revised = { ordinal: previous?.ordinal, externalKey, row: replacement };
                    if (changed !== undefined) write[changed] = revised;
                    else {
                        if (!previous) current.pendingCount++;
                        if (externalKey) changedByKey.set(externalKey, write.length);
                        write.push(revised);
                    }
                }
                current.cursor = value.nextCursor;
                current.coverage = value.coverage;
                if (!isNativeIngestError(current.error)) delete current.error;
                if (write.length) {
                    publishableRows = !heldSessionLinks.size || write.some(({ row }) => {
                        const sessionKey = identity.nativeSessionKey(current.agent, current.sourceKey, row.nativeSessionId);
                        if (sessionKey) {
                            for (const [key] of linkCandidates(sessionKey, row)) if (heldSessionLinks.has(key)) return false;
                        }
                        return true;
                    });
                    // New rows must outrank a terminal batch whose response may still be in flight.
                    advanceCoverageSequence(current);
                    return { sourceId: current.sourceId, write };
                }
                return cursor !== current.cursor || asOf !== current.asOf
                    || previousError !== current.error || !isDeepStrictEqual(coverage, current.coverage);
            });
            return { reading: value.coverage.reason === 'reading', publishableRows };
        }
        return undefined;
    }
    /** Reading a history counts as this computer's work. Saying again what the Home may have missed, on every connection, does not:
     * the rows stay saved, and an unused computer would never reach its time to sleep. */
    function countAsWork(life: Lifetime) {
        if (life.task) life.releaseWork ??= input.budgetRegistry.retainFiniteTask(life.task, input.workAttribution);
    }
    function restAfter(life: Lifetime, startedAt: number) {
        const now = performance.now();
        life.readableAt = Math.max(life.readableAt ?? 0, now) + READ_REST_FACTOR * (now - startedAt);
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
        if (life.task) {
            if (read) countAsWork(life);
            return life.task;
        }
        const before = input.onSourceChanged ? beforeActivation ?? projectSource(requireSource(life.sourceId), false, life.unwrittenCheckpoint) : undefined;
        const task = Promise.resolve().then(async () => {
            let continuation = false;
            let capturedPublish = false;
            let stoppedPublication: Lifetime['refusedRows'] | undefined;
            const publicationStopped = () => stoppedPublication === life.refusedRows || life.unknownToHome === life.refusedRows;
            const heldSessionLinks = new Set<string>();
            while (isActive(life) && (life.publish || capturedPublish || continuation)) {
                const publishNow = life.publish || capturedPublish;
                // Only an external wake can change a claim omitted from an earlier lookup.
                if (life.publish) heldSessionLinks.clear();
                capturedPublish = false;
                if (life.dirty && !continuation && life.readableAt !== undefined) {
                    const rest = life.readableAt - performance.now();
                    // Changes that arrive meanwhile join this read. Stop ends the rest.
                    if (rest > 0) {
                        life.resting = true;
                        await wait(rest, undefined, { signal: life.controller.signal }).catch(() => {});
                        life.resting = false;
                    }
                    if (!isActive(life)) break;
                }
                const readNow = life.dirty;
                const sourceError = requireSource(life.sourceId).error;
                const reconcile = continuation || Boolean(sourceError && !isNativeIngestError(sourceError));
                const changes = reconcile ? undefined : life.changedNativeSessions;
                life.dirty = false;
                life.publish = false;
                life.changedNativeSessions = undefined;
                const beforeProgress = input.onSourceChanged && life.importRun ? importProgress(life.importRun) : undefined;
                if (requireSource(life.sourceId).pendingCount) {
                    let transportStopped = publicationStopped();
                    if (publishNow && !transportStopped) {
                        const attempt = life.refusedRows;
                        const startedAt = performance.now();
                        const waiting = requireSource(life.sourceId).pendingCount;
                        const publication = await publish(life, !readNow, heldSessionLinks);
                        // Looking through waiting rows for nothing costs as much as a read.
                        if (isActive(life) && requireSource(life.sourceId).pendingCount === waiting) restAfter(life, startedAt);
                        transportStopped = publication.stopped === 'transport';
                        if (transportStopped && !life.publish) stoppedPublication = attempt;
                        // A held pass can finish entirely in microtasks. Give the daemon's
                        // socket and file watchers a turn before it reads the source again.
                        if (publication.stopped === 'held') await yieldToEventLoop();
                    }
                    if (transportStopped && await pendingWindowFull(requireSource(life.sourceId))) {
                        // A later wake, including reconnect, can resume from the durable frontier.
                        life.dirty ||= readNow;
                        life.changedNativeSessions = undefined;
                        continuation = false;
                        continue;
                    }
                }
                if (!isActive(life)) break;
                if (readNow) {
                    const startedAt = performance.now();
                    const progress = await capture(life, changes, reconcile, heldSessionLinks);
                    continuation = progress?.reading === true;
                    if (continuation) life.readableAt = undefined;
                    else restAfter(life, startedAt);
                    life.dirty ||= continuation;
                    if (continuation && !requireSource(life.sourceId).pendingCount) await publishCoverage(life);
                    capturedPublish = progress?.publishableRows === true && !publicationStopped();
                }
                if (life.importRun && beforeProgress && !isDeepStrictEqual(beforeProgress, importProgress(life.importRun))) {
                    input.onSourceChanged?.();
                }
            }
            await settleImport(life);
            if (isActive(life) && !life.publish) await publishCoverage(life);
            await saveReadPositions(false);
        }).catch(async cause => {
            // Retry durable work on the next real wake. An unsaved checkpoint
            // already carries its own failure and must not trigger another write.
            life.publish = false;
            if (isActive(life)) {
                life.dirty = true;
                life.changedNativeSessions = undefined;
                if (!(cause instanceof NativeUsageStateSaveError) && !life.unwrittenCheckpoint) {
                    await error(life, 'accounting_read_failed', cause instanceof Error ? ('code' in cause ? String(cause.code) : cause.name) : undefined);
                    await settleImport(life);
                }
            }
        });
        life.task = task;
        if (read) countAsWork(life);
        void task.finally(() => {
            const releaseWork = life.releaseWork;
            life.releaseWork = undefined;
            life.task = undefined;
            releaseWork?.();
            if (isActive(life) && life.publish) {
                void queue(life, false);
                // A read that arrived at the very end goes on in the next task.
                if (releaseWork) countAsWork(life);
            }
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
        if (lifetime.signal.aborted || !source.consented || active.has(sourceId)) return;
        const life: Lifetime = { sourceId, controller: new AbortController(), dirty: false, publish: false, refusedRows: new Map() };
        if (explicitImport) life.importRun = { startedAtMs: Date.now(), sessions: new Set() };
        active.set(sourceId, life);
        if (!source.supported) {
            // Captured numeric facts do not depend on a still-installed reader. Without any,
            // the Home still hears that this allowed source is not read to its end.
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
            } catch (cause) {
                // Pending custody must still replay when its original vendor input is gone.
                if (isActive(life)) await error(life, 'source_unavailable', cause instanceof Error ? ('code' in cause ? String(cause.code) : cause.name) : undefined);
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
                : errorCode ? 'error' : !source.supported ? 'unsupported' : reading ? 'reading' : source.consented ? 'ready'
                    // A deletion forgets the position. The source was read all the same, and other days of it can still be at the Home.
                    : source.cursor || source.asOf !== undefined ? 'stopped' : 'found',
            coverage: !source.supported ? 'unsupported' : !source.coverage ? 'unknown' : source.coverage.complete ? 'complete' : 'partial',
            pendingCount: source.pendingCount - (checkpoint?.rows.size ?? 0), asOfMs: source.asOf ?? null,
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
            await Promise.all(sources.filter(source => source.consented).map(source => activate(source.sourceId)));
        })().catch(cause => {
            // An unreadable saved state can be repaired while the Machine runs: the next request loads it again.
            initialization = undefined;
            throw cause;
        });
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
            else if (wasConsented) {
                input.onSourceChanged?.();
                void queueStops();
            }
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
                // Looking again also reads an allowed source again whose last reading failed. It never waits for that reading's rest.
                const changedConsented = sources.filter(source => {
                    if (!source.consented) return false;
                    const life = active.get(source.sourceId);
                    return updates.has(source.sourceId) || life?.subscription?.retirementSignal?.aborted
                        || source.error !== undefined && (!life?.task || life.resting);
                }).map(source => source.sourceId);
                const importing = new Set(changedConsented.filter(sourceId => active.get(sourceId)?.importRun
                    || requireSource(sourceId).latestImport?.status === 'failed'));
                // A failed look names no folder. Once discovery stops reporting it, it is not a source with custody.
                const settledRefusals = new Set(sources.filter(source => source.error !== undefined && source.root === null
                    && !source.consented && !source.pendingCount && source.coverageSequence === undefined && !fileCounts.has(source.sourceId)).map(source => source.sourceId));
                if (updates.size || settledRefusals.size) await commit(next => {
                    const kept = next.filter(source => !settledRefusals.has(source.sourceId));
                    next.splice(0, next.length, ...kept);
                    const nextById = new Map(next.map(source => [source.sourceId, source]));
                    for (const [sourceId, descriptor] of updates) {
                        const current = nextById.get(sourceId);
                        if (current) applyCaptureSourceDescriptor(current, descriptor);
                        else next.push({ ...descriptor, sourceId, consented: false, pendingCount: 0 });
                    }
                    return true;
                }, changedConsented);
                else await Promise.all(changedConsented.map(retire));
                // Inventory disappearance is not permission to drop custody or an override.
                // Reading again after a failed or unfinished import is that import's next try, so its result is the import's.
                await Promise.all(changedConsented.map(sourceId => activate(sourceId, importing.has(sourceId))));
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
                const alreadyAllowed = sources.some(source => source.sourceId === replacementId && source.consented);
                await commit(next => {
                    const prior = next.find(source => source.sourceId === sourceId)!;
                    // The person allowed the source, not one folder: its new folder takes that over, and only it is read.
                    const consented = prior.consented || alreadyAllowed;
                    const priorChanged = prior.consented && replacementId !== sourceId;
                    prior.consented = false;
                    const current = next.find(source => source.sourceId === replacementId);
                    if (!current) {
                        next.push({ ...descriptor, sourceId: replacementId, consented, pendingCount: 0 });
                        return true;
                    }
                    const before = projectCaptureSourceDescriptor(current);
                    applyCaptureSourceDescriptor(current, descriptor, true);
                    current.consented = consented;
                    return priorChanged || !isDeepStrictEqual(before, projectCaptureSourceDescriptor(current));
                }, replacementId === sourceId ? [sourceId] : [sourceId, replacementId]);
                // Disabled roots have no capture task to publish their settled metadata.
                if (!isDeepStrictEqual(previous, sources.map(view))) input.onSourceChanged?.();
                await activate(replacementId, !alreadyAllowed);
                void queueStops();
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
                    const { consented, cursor, coverage } = current;
                    current.consented = false;
                    // Allowing it again reads from the beginning, as its question says: what was deleted comes back, and the Home knows the rest.
                    delete current.cursor;
                    delete current.coverage;
                    if (!current.pendingCount) return consented || cursor !== undefined || coverage !== undefined;
                    return { sourceId, discard: { range, signal: sourceReadSignal(signal) } };
                }, [sourceId]);
                const current = requireSource(sourceId);
                if (!isDeepStrictEqual(previous, current)) input.onSourceChanged?.();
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
                        consent: 'disabled', discardedPendingCount: previous.pendingCount - current.pendingCount,
                    };
                    return { ok: false as const, errorCode, error: errorCode, effectAttempted: true, details };
                } finally { void queueStops(); }
            });
        },
        async flushPending() {
            await initialize();
            await Promise.all([queueStops(), ...[...active.values()].map(life => life.task ?? queue(life, false))]);
        },
        async retryPendingPublication({ replayCoverage = true }: Readonly<{ replayCoverage?: boolean }> = {}) {
            await initialize();
            void queueStops();
            await Promise.all(sources.flatMap(source => {
                const life = active.get(source.sourceId);
                if (!life) return [];
                if (replayCoverage) delete life.confirmedCoverageSequence;
                life.refusedRows = new Map();
                return [queue(life, false)];
            }));
        },
        async dispose() {
            lifetime.abort();
            for (const life of active.values()) life.controller.abort();
            await initialization?.catch(() => {});
            await Promise.all([...active.keys()].map(retire));
            await saveReadPositions(true);
            identityCache.clear();
        },
    };
}

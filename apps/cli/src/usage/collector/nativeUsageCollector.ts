import type { AgentExternalSessionAccountingObservation, AgentExternalSessionsReadAccountingRequest, AgentExternalSessionsReadAccountingResult, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import type { UsageSourceDateRangeV1, UsageSourceDeleteLocalSettlementV1, UsageSourceV1 } from '@happier-dev/protocol/usage/usageSources';
import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import type { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { isNativeUsageIngestRefusalCode, type createUsageObservationPublisher } from '../createUsageObservationPublisher';
import type { NativeUsageCaptureAuthority, NativeUsageCaptureSource, NativeUsageCaptureStore } from './nativeUsageCaptureState';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { AsyncLock } from '@/utils/lock';
import { deterministicStringify } from '@/utils/deterministicJson';
import { isProvenPreDispatchConnectionFailure } from '@/api/client/classifyServerEndpointError';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { logger } from '@/ui/logger';
import { createNativeUsageAccountingIdentityCache } from './nativeUsageAccountingIdentity';
import type { NativeUsageSourceDescriptor } from './nativeUsageSourceDiscovery';
import { isDeepStrictEqual } from 'node:util';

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
    return isNativeUsageIngestRefusalCode(errorCode) || errorCode?.startsWith('native_ingest_') === true;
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
        resolve(source: NativeUsageCaptureSource, threads: ReadonlyMap<string, SessionThread>, signal: AbortSignal): Promise<
            ReadonlyMap<string, { sessionId: string; externalIdentityTag: string } | null>>;
    }>;
    budgetRegistry: ExecutionBudgetRegistry;
    /** Content-free reader wake when the source view changes, including explicit import progress. */
    onSourceChanged?(): void;
}>;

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
        changedNativeSessions?: Map<string, Set<string> | null>;
        readingViewObserved?: true;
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
        for (const key of Object.keys(source.threadLinks)) {
            if (!keys.has(key)) delete source.threadLinks[key];
        }
    }
    async function commit(mutate: (next: NativeUsageCaptureSource[]) => void, retireAfterSave?: readonly string[], shouldWrite?: () => boolean) {
        const retirements = await stateLock.inLock(async () => {
            if (shouldWrite && !shouldWrite()) return;
            const next = structuredClone(sources);
            mutate(next);
            // Never move the in-memory frontier ahead of durable pending custody.
            await input.store.save({ v: 1, authority: input.authority, sources: next });
            sources = next;
            // Abort stale capture before a waiting writer can use the saved state.
            return retireAfterSave?.map(retire);
        });
        // Retirement may need a task that is itself waiting for this lock.
        if (retirements) await Promise.all(retirements);
    }
    async function error(life: Lifetime, code: string) {
        if (!isActive(life)) return;
        await commit(next => {
            if (isActive(life)) next.find(source => source.sourceId === life.sourceId)!.error = code;
        });
    }
    function importProgress(run: ImportRun) {
        return { startedAtMs: run.startedAtMs, sessionCount: run.sessions.size,
            ...(run.dateRange ? { dateRange: { ...run.dateRange } } : {}) };
    }
    function recordImportOutcome(source: NativeUsageCaptureSource, run: ImportRun) {
        source.latestImport = source.error
            ? { ...importProgress(run), status: 'failed', errorCode: source.error }
            : { ...importProgress(run), status: 'complete' };
    }
    async function settleImport(life: Lifetime) {
        const run = life.importRun;
        if (!run || !isActive(life)) return;
        await commit(next => {
            if (!isActive(life)) return;
            const source = next.find(candidate => candidate.sourceId === life.sourceId)!;
            recordImportOutcome(source, run);
        });
        delete life.importRun;
    }
    type Publication = Readonly<{ acknowledged: ReadonlySet<string>; failure: string | undefined }>;
    function discardAcknowledged(source: NativeUsageCaptureSource, acknowledged: ReadonlySet<string>) {
        if (acknowledged.size) {
            source.pending = source.pending.filter(row => !acknowledged.has(externalKeyOf(source, row) ?? ''));
            retainPendingThreadLinks(source);
            identityCache.prunePending(source.agent, source.sourceKey, source.pending);
        }
    }
    async function settlePublication(
        life: Lifetime,
        last: Publication | undefined,
        ready?: Publication,
        backfillUnavailable = false,
    ) {
        if (!isActive(life) || (!last && !ready && !backfillUnavailable && !life.importRun)) return;
        // The passes admit disjoint rows. Preserve a typed refusal from
        // either pass ahead of generic failures while the refused row is pending.
        const readyFailure = ready?.failure;
        const linkedFailure = last?.failure;
        const pendingFailure = linkedFailure === 'invalid-params'
            || (isNativeUsageIngestRefusalCode(linkedFailure) && !isNativeUsageIngestRefusalCode(readyFailure))
            ? linkedFailure : readyFailure ?? linkedFailure;
        let nextError: string | undefined;
        let finishedImport: ImportRun | undefined;
        await commit(next => {
            const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
            if (last) discardAcknowledged(current, last.acknowledged);
            if (nextError === undefined) delete current.error;
            else current.error = nextError;
            if (finishedImport) recordImportOutcome(current, finishedImport);
        }, undefined, () => {
            if (!isActive(life)) return false;
            const current = requireSource(life.sourceId);
            finishedImport = !life.dirty && !life.publish ? life.importRun : undefined;
            if (!last && !ready && !backfillUnavailable) {
                nextError = current.error;
                return finishedImport !== undefined;
            }
            // Publication cannot hide a failed source read.
            nextError = current.error && !isNativeIngestError(current.error) && current.error !== 'native_project_identity_unavailable'
                ? current.error : (ready || last ? pendingFailure : current.error)
                    ?? (backfillUnavailable ? 'native_ingest_unavailable' : undefined);
            return Boolean(last?.acknowledged.size) || nextError !== current.error || finishedImport !== undefined;
        });
        if (finishedImport && life.importRun === finishedImport) delete life.importRun;
    }
    async function publish(life: Lifetime) {
        const source = requireSource(life.sourceId);
        const resolveProject = input.beginProjectResolution?.(life.controller.signal);
        const links = input.nativeSessionLinks;
        if (!links) {
            await settlePublication(life, await publishRows(life, resolveProject));
            return;
        }
        const threadLinks = { ...source.threadLinks };
        const unresolved = new Map<string, SessionThread>();
        for (const row of source.pending) {
            const sessionKey = sessionKeyOf(source, row);
            if (!sessionKey) continue;
            const key = linkKeyOf(sessionKey, row.sessionSourceFields);
            if (!Object.hasOwn(threadLinks, key)) unresolved.set(key, row);
            for (const fields of row.alternateSessionSourceFields ?? []) {
                const alternateKey = linkKeyOf(sessionKey, fields ?? undefined);
                if (!Object.hasOwn(threadLinks, alternateKey)) {
                    unresolved.set(alternateKey, { nativeSessionId: row.nativeSessionId, sessionSourceFields: fields ?? undefined });
                }
            }
        }
        if (!unresolved.size) {
            await settlePublication(life, await publishRows(life, resolveProject));
            return;
        }
        // The Machine backfill gates only admission of a previously unseen
        // external Session link. Publish ready rows first, including proven absences.
        const wasWaiting = (row: PendingObservation) => {
            const sessionKey = sessionKeyOf(source, row);
            return !!sessionKey && (unresolved.has(linkKeyOf(sessionKey, row.sessionSourceFields))
                || row.alternateSessionSourceFields?.some(fields => unresolved.has(linkKeyOf(sessionKey, fields ?? undefined))));
        };
        const ready = await publishRows(life, resolveProject, row => !wasWaiting(row));
        if (!isActive(life)) return;
        if (ready?.acknowledged.size) await commit(next => {
            if (isActive(life)) discardAcknowledged(next.find(candidate => candidate.sourceId === life.sourceId)!, ready.acknowledged);
        });
        if (!isActive(life)) return;
        if (!(await raceWithAbort(links.waitForBackfill(), life.controller.signal))) {
            await settlePublication(life, undefined, ready, true);
            return;
        }
        if (!isActive(life)) return;
        const claims = await links.resolve(source, unresolved, life.controller.signal).catch(() => undefined);
        if (!isActive(life)) return;
        let resolvedCount = 0;
        for (const key of unresolved.keys()) {
            const link = claims?.get(key);
            if (link === undefined) break;
            threadLinks[key] = link;
            resolvedCount++;
        }
        let linked: Publication | undefined;
        if (resolvedCount) {
            linked = await publishRows(life, resolveProject, row => {
                const sessionKey = sessionKeyOf(source, row);
                if (!sessionKey || !wasWaiting(row)) return false;
                return Object.hasOwn(threadLinks, linkKeyOf(sessionKey, row.sessionSourceFields))
                    && (row.alternateSessionSourceFields?.every(fields => Object.hasOwn(threadLinks, linkKeyOf(sessionKey, fields ?? undefined))) ?? true);
            }, threadLinks);
        }
        await settlePublication(life, linked, ready, resolvedCount !== unresolved.size);
    }
    async function publishRows(
        life: Lifetime,
        resolveProject: ReturnType<NonNullable<NativeUsageCollectorDependencies['beginProjectResolution']>> | undefined,
        admit?: (row: NativeUsageCaptureSource['pending'][number]) => boolean,
        threadLinks?: NativeUsageCaptureSource['threadLinks'],
    ): Promise<Publication | undefined> {
        let source = requireSource(life.sourceId);
        const pending = () => admit ? source.pending.filter(admit) : source.pending;
        const acknowledged = new Set<string>();
        let failure: string | undefined;
        // One Account admission per distinct local witness in this finite job,
        // never one request per inference or an independent Project cache.
        const projects = new Map<string, Promise<{ projectKey: string; workspaceId?: string } | null>>();
        for (const row of pending()) {
            const witness = row.project;
            if (!witness) continue;
            const key = JSON.stringify(witness);
            if (!projects.has(key)) projects.set(key, (async () => {
                try { return await resolveProject?.(witness) ?? null; }
                catch { return null; }
            })());
        }
        const accepted = new Map(await Promise.all([...projects].map(async ([key, result]) => [key, await result] as const)));
        if (!isActive(life)) return;
        if (threadLinks || [...accepted.values()].some(value => value !== null)) {
            // Claims and Project witnesses must both be durable before any
            // outward publication. Their acknowledgement is a later save.
            await commit(next => {
                if (!isActive(life)) return;
                const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
                if (threadLinks) {
                    current.threadLinks = threadLinks;
                    retainPendingThreadLinks(current);
                }
                for (const row of current.pending) {
                    if (!row.project || (admit && !admit(row))) continue;
                    const project = accepted.get(JSON.stringify(row.project));
                    if (!project) continue;
                    Object.assign(row, project);
                    delete row.project;
                }
            });
            source = requireSource(life.sourceId);
        }
        const batch: Array<Parameters<NativeUsageCollectorDependencies['publishNativeBatch']>[0][number] & { externalKey: string; observedAt: number }> = [];
        const sendBatch = async () => {
            const result = await input.publishNativeBatch(batch, life.controller.signal);
            for (const row of batch.slice(0, result.acknowledgedCount)) {
                acknowledged.add(row.externalKey);
                const run = life.importRun;
                if (!run || !isActive(life)) continue;
                run.sessions.add(row.subject.nativeSessionKey);
                const range = run.dateRange;
                run.dateRange = range ? { startMs: Math.min(range.startMs, row.observedAt), endMs: Math.max(range.endMs, row.observedAt) }
                    : { startMs: row.observedAt, endMs: row.observedAt };
            }
            if (result.failure) {
                failure = result.failure.errorCode
                    ?? (result.failure.status === 'unsupported' ? 'native_ingest_unsupported' : 'native_ingest_unavailable');
            }
            return !result.failure && result.acknowledgedCount === batch.length;
        };
        let retryHead = isNativeIngestError(source.error);
        for (const observation of pending()) {
            if (!isActive(life)) break;
            if (observation.project) {
                failure = 'native_project_identity_unavailable';
                if (retryHead) break;
                continue;
            }
            const nativeSessionKey = sessionKeyOf(source, observation);
            const externalKey = externalKeyOf(source, observation);
            if (!nativeSessionKey || !externalKey) { failure = 'native_inference_identity_unavailable'; break; }
            const overlap = identityCache.overlapIdentity(source.agent, source.sourceKey, observation.nativeSessionId, observation.inferenceId);
            batch.push({
                subject: { kind: 'native', machineId: input.authority.machineId, agent: source.agent,
                    sourceRootKey: source.sourceId, nativeSessionKey },
                nativeSessionLink: resolvedSessionLink(source, observation, nativeSessionKey),
                observation: observation.observation, observedAt: observation.observedAt, externalKey,
                projectKey: observation.projectKey, workspaceId: observation.workspaceId,
                accounting: { ...observation.accounting, ...overlap, status: source.coverage?.complete ? 'available' : 'partial',
                    ...(source.coverage ? { historyComplete: source.coverage.complete } : {}),
                    ...(source.asOf !== undefined ? { asOfMs: source.asOf } : {}),
                    ...(observation.inferenceId ? { inferenceKey: externalKey } : {}) },
            });
            if (retryHead) {
                // Acknowledging the isolated head unlocks the tail in this pass.
                if (!await sendBatch()) return isActive(life) ? { acknowledged, failure } : undefined;
                batch.length = 0;
                retryHead = false;
            }
        }
        if (batch.length && isActive(life)) await sendBatch();
        // A retired scope keeps pending even if its old in-flight request was acknowledged.
        // Replay is safe at the existing ingest idempotency owner.
        if (!isActive(life) || (!acknowledged.size && !failure)) return undefined;
        return { acknowledged, failure };
    }
    async function capture(life: Lifetime, changes: Lifetime['changedNativeSessions'], continuation: boolean): Promise<'reading' | 'done'> {
        let replayReplacement = true;
        let observedFiles = continuation ? undefined : life.subscription?.readObservation?.().changedFiles;
        while (isActive(life)) {
            const source = requireSource(life.sourceId);
            // Failed source reads leave the retained cursor uncertain; the next
            // admitted invalidation reconciles it rather than skipping evidence.
            const uncertain = source.error && !isNativeIngestError(source.error) && source.error !== 'native_project_identity_unavailable';
            const readAccounting = life.subscription?.readAccounting ?? input.readAccounting;
            const addressed = uncertain ? undefined : changes;
            const inferences = addressed ? [...addressed].flatMap(([nativeSessionId, ids]) =>
                ids ? [...ids].map(inferenceId => ({ nativeSessionId, inferenceId })) : []) : undefined;
            const result = await readAccounting(source, life.controller.signal,
                addressed ? [...addressed.keys()] : undefined, uncertain ? undefined : observedFiles,
                inferences?.length ? inferences : undefined);
            // A continuation or replacement replay resumes the whole frontier.
            observedFiles = undefined;
            if (!isActive(life)) return 'done';
            if (!result.ok) { await error(life, result.code === 'unavailable' ? 'source_unavailable' : result.code); return 'done'; }
            const value = result.value;
            if (value.outcome === 'unchanged') {
                if (source.error && !isNativeIngestError(source.error)) await commit(next => {
                    if (isActive(life)) delete next.find(candidate => candidate.sourceId === life.sourceId)!.error;
                });
                return 'done';
            }
            if (value.outcome === 'source_replaced' || value.outcome === 'gap_or_cursor_expired') {
                await commit(next => {
                    if (!isActive(life)) return;
                    const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
                    delete current.cursor;
                    current.coverage = { complete: false, reason: value.outcome };
                });
                if (replayReplacement) { replayReplacement = false; continue; }
                await error(life, value.outcome); return 'done';
            }
            if (value.outcome !== 'advanced') { await error(life, value.outcome); return 'done'; }
            if (value.coverage.reason === 'reading' && value.nextCursor === source.cursor) { await error(life, 'accounting_cursor_not_advanced'); return 'done'; }
            await commit(next => {
                if (!isActive(life)) return;
                const current = next.find(candidate => candidate.sourceId === life.sourceId)!;
                const retained = new Map(current.pending.map((row, index) => [externalKeyOf(current, row), index]));
                for (const row of value.observations) {
                    current.asOf = Math.max(current.asOf ?? row.observedAt, row.observedAt);
                    const key = externalKeyOf(current, row);
                    const index = key ? retained.get(key) : undefined;
                    if (index !== undefined) {
                        // One inference may be copied into another qualified Browse source.
                        // Preserve the claims until the existing resolver admits attribution.
                        const sessionKey = input.nativeSessionLinks ? sessionKeyOf(current, row) : undefined;
                        current.pending[index] = sessionKey ? retainLinkCandidates(sessionKey, row, current.pending[index]!) : row;
                    } else { current.pending.push(row); if (key) retained.set(key, current.pending.length - 1); }
                }
                current.cursor = value.nextCursor;
                if (current.coverage?.reason !== 'source_replaced' && current.coverage?.reason !== 'gap_or_cursor_expired') current.coverage = value.coverage;
                if (!isNativeIngestError(current.error)) delete current.error;
            });
            return value.coverage.reason === 'reading' ? 'reading' : 'done';
        }
        return 'done';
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
        const before = input.onSourceChanged ? beforeActivation ?? projectSource(requireSource(life.sourceId), false) : undefined;
        const task = Promise.resolve().then(async () => {
            let continuation = false;
            while (isActive(life) && (life.dirty || life.publish)) {
                const readNow = life.dirty;
                const changes: Lifetime['changedNativeSessions'] = continuation ? undefined : life.changedNativeSessions;
                life.dirty = false; life.publish = false;
                life.changedNativeSessions = undefined;
                if (readNow) {
                    continuation = (await capture(life, changes, continuation)) === 'reading';
                    if (continuation) {
                        life.dirty = true;
                        life.changedNativeSessions = undefined;
                    }
                } else {
                    continuation = false;
                }
                const beforeProgress = input.onSourceChanged && life.importRun ? importProgress(life.importRun) : undefined;
                if (isActive(life)) await publish(life);
                if (life.importRun && isActive(life) && beforeProgress && !isDeepStrictEqual(beforeProgress, importProgress(life.importRun))) {
                    input.onSourceChanged?.();
                }
            }
        }).catch(async () => {
            if (isActive(life)) {
                await error(life, 'accounting_read_failed');
                await settleImport(life);
            }
        });
        life.task = task;
        const release = input.budgetRegistry.retainFiniteTask(task);
        void task.finally(() => {
            if (life.task === task) life.task = undefined;
            release();
            const readingViewObserved = life.readingViewObserved;
            delete life.readingViewObserved;
            // A reader that actually saw "reading" needs the settled view too,
            // even when the durable source projection did not change.
            if (isActive(life) && before
                && (readingViewObserved || !isDeepStrictEqual(before, projectSource(requireSource(life.sourceId), false)))) {
                input.onSourceChanged?.();
            }
        }).catch(() => {});
        if (life.importRun) input.onSourceChanged?.();
        return task;
    }
    async function activate(sourceId: string, explicitImport = false) {
        const source = requireSource(sourceId);
        if (lifetime.signal.aborted || !source.consented || (!source.supported && !source.pending.length) || active.has(sourceId)) return;
        const life: Lifetime = { sourceId, controller: new AbortController(), dirty: false, publish: false };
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
    function projectSource(source: NativeUsageCaptureSource, reading: boolean): UsageSourceV1 {
        const unavailable = source.error === 'source_unavailable' || source.error === 'agent_unavailable' || source.error === 'unavailable';
        return {
            serverId: input.authority.serverId, machineId: input.authority.machineId, sourceId: source.sourceId,
            agent: source.agent, externalSessionSource: source.source,
            captureKind: 'from_logs',
            ...(source.accountingSources ? { accountingSources: source.accountingSources } : {}),
            root: { kind: source.rootKind ?? 'default', path: source.root },
            consent: source.consented ? 'enabled' : 'disabled',
            status: unavailable ? 'unavailable' : source.error === 'unsupported' || source.error === 'native_ingest_unsupported' ? 'unsupported'
                : source.error ? 'error' : !source.supported ? 'unsupported' : reading ? 'reading' : source.consented ? 'ready' : source.cursor ? 'stopped' : 'found',
            coverage: !source.supported ? 'unsupported' : !source.coverage ? 'unknown' : source.coverage.complete ? 'complete' : 'partial',
            pendingCount: source.pending.length, asOfMs: source.asOf ?? null,
            ...(source.error ? { errorCode: source.error } : {}),
            ...(source.latestImport ? { latestImport: source.latestImport } : {}),
        };
    }
    function view(source: NativeUsageCaptureSource): UsageSourceV1 {
        const life = active.get(source.sourceId);
        const result = projectSource(source, !!life?.task);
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
                source.consented = enabled;
                const interrupted = active.get(sourceId)?.importRun;
                if (interrupted) source.latestImport = { ...importProgress(interrupted), status: 'failed', errorCode: 'cancelled' };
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
                        if (!isDeepStrictEqual(current, proposed)) updates.set(sourceId, descriptor);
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
                    next.find(source => source.sourceId === sourceId)!.consented = false;
                    const current = next.find(source => source.sourceId === replacementId);
                    if (current) {
                        applyCaptureSourceDescriptor(current, descriptor, true);
                        current.consented = false;
                    }
                    else next.push({ ...descriptor, sourceId: replacementId, consented: false, pending: [] });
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
                    current.consented = false;
                    current.pending = current.pending.filter(row => (range?.startMs !== undefined && row.observedAt < range.startMs)
                        || (range?.endMs !== undefined && row.observedAt > range.endMs));
                    retainPendingThreadLinks(current);
                    identityCache.prunePending(current.agent, current.sourceKey, current.pending);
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
            await Promise.all([...active.values()].map(life => queue(life, false)));
        },
        async retryPendingPublication() {
            await initialize();
            await Promise.all(sources.flatMap(source => {
                const life = active.get(source.sourceId);
                return life && source.pending.length > 0 ? [queue(life, false)] : [];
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

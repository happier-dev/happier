import { buildWorkflowRunSystemRecordLocalId } from '@happier-dev/protocol/sessions/system/records/activity/activitySystemRecordKinds';
import type { SessionWorkflowRunSnapshotV1 } from '@happier-dev/protocol/sessions/work/workflow/sessionWorkflowRunSnapshotV1';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { openWorkflowRunSystemRecord } from '@/sync/domains/sessionActivity/sessionWorkflowActivityRecords';
import type { SessionSystemRecordQuery } from '@/sync/domains/sessionSystemRecords/repository';
import type { SessionSystemRecordRuntime } from '@/sync/syncEngine';
import type { OpenSessionSystemRecordResult } from '@/sync/domains/sessionSystemRecords/codec';
import { selectWorkflowSystemRecordQuery } from '@/sync/domains/sessionSystemRecords/compatibility/legacyHostTransport';
import type { HostSessionSystemRecordAddress, SessionSystemRecordFetchResult } from '@/sync/domains/sessionSystemRecords/transport';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';

type FetchFailure = Exclude<SessionSystemRecordFetchResult<never>, { status: 'ok' }>;
export type WorkflowRunSnapshotObservation =
    | Readonly<{ status: 'ready'; value: SessionWorkflowRunSnapshotV1; freshness: 'fresh' | 'stale'; lastError: FetchFailure | null }>
    | Exclude<OpenSessionSystemRecordResult<SessionWorkflowRunSnapshotV1>, { status: 'ready' }>
    | FetchFailure
    | Readonly<{ status: 'loading' }>;

type WorkflowLookup = Readonly<{ status: 'found'; localId: string }>
    | Exclude<WorkflowRunSnapshotObservation, { status: 'ready' | 'loading' }>;

async function findWorkflowRecord(
    runtime: SessionSystemRecordRuntime,
    session: SessionAddress,
    address: HostSessionSystemRecordAddress,
    toolUseId: string,
    cancelled: () => boolean,
): Promise<WorkflowLookup> {
    const { repository } = runtime;
    let cursor: string | null = null;
    let fallbackLocalId: string | undefined;
    let failure: Exclude<WorkflowLookup, { status: 'found' }> | undefined;
    do {
        const query: Extract<SessionSystemRecordQuery, { type: 'list' }> = { type: 'list', namespace: address.namespace, kind: address.kind, cursor };
        if (repository.getSnapshot(session, query).freshness === 'stale') await repository.refresh(session, query);
        if (cancelled() || !runtime.isCurrent()) return { status: 'forbidden' };
        const page = repository.getSnapshot(session, query);
        if (!page.data) return page.lastError ?? { status: 'invalid_response' };
        failure ??= page.lastError ?? undefined;
        const context = runtime.readContentContext();
        const opened = await Promise.all(page.data.records.map(async (record) => ({
            localId: record.address.localId,
            result: await openWorkflowRunSystemRecord({ record, context }),
        })));
        if (cancelled() || !runtime.isCurrent()) return { status: 'forbidden' };
        for (const { localId, result } of opened) {
            if (result.status !== 'ready') {
                failure ??= result;
                continue;
            }
            if (result.value.workflowToolUseId === toolUseId) return { status: 'found', localId };
            if (result.value.runId === toolUseId) fallbackLocalId = localId;
        }
        if (page.data.hasNext && (!page.data.nextCursor || page.data.nextCursor === cursor)) return { status: 'invalid_response' };
        cursor = page.data.hasNext ? page.data.nextCursor : null;
    } while (cursor !== null);
    return fallbackLocalId ? { status: 'found', localId: fallbackLocalId } : failure ?? { status: 'not_found' };
}

/** One repository observation, including predecessor workflow reads, under exact Home authority. */
export function observeWorkflowRunSnapshot(params: Readonly<{
    session: SessionAddress;
    onChange: (result: WorkflowRunSnapshotObservation) => void;
}> & (Readonly<{ runId: string; toolUseId?: never }> | Readonly<{ toolUseId: string; runId?: never }>)): () => void {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    const emit = (result: WorkflowRunSnapshotObservation) => { if (!cancelled) params.onChange(result); };
    const sync = getSyncSingleton();
    void sync.withSessionSystemRecordRuntime(params.session, async (runtime) => {
        const features = await getServerFeaturesSnapshot({ serverId: params.session.serverId });
        if (cancelled) return;
        if (!runtime.isCurrent()) { emit({ status: 'forbidden' }); return; }
        if (features.status === 'error') {
            emit(features.reason === 'network' || features.reason === 'timeout' ? { status: 'offline' } : { status: 'protocol_unavailable' });
            return;
        }
        if (features.status === 'unsupported' && features.reason !== 'endpoint_missing') {
            emit({ status: 'invalid_response' });
            return;
        }
        const localId = buildWorkflowRunSystemRecordLocalId({ runId: params.runId ?? params.toolUseId });
        // This is protocol negotiation, never catch-and-fallback from a failed strict read.
        const selected = selectWorkflowSystemRecordQuery({
            localId,
            protocolVersions: features.status === 'ready'
                ? features.features.capabilities.session.systemRecords?.protocolVersions ?? null
                : null,
        });
        if (selected.status !== 'ready') { emit(selected); return; }
        let query = selected.query;
        if (query.type === 'read' && params.toolUseId !== undefined) {
            const found = await findWorkflowRecord(runtime, params.session, query.address, params.toolUseId, () => cancelled);
            if (cancelled) return;
            if (found.status !== 'found') { emit(found); return; }
            query = { type: 'read', address: { ...query.address, localId: found.localId } };
        }
        const project = async () => {
            if (cancelled) return;
            if (!runtime.isCurrent()) { emit({ status: 'forbidden' }); return; }
            const snapshot = runtime.repository.getSnapshot(params.session, query);
            if (!snapshot.data) {
                emit(snapshot.lastError ?? { status: 'loading' });
                return;
            }
            const opened = await openWorkflowRunSystemRecord({
                record: snapshot.data,
                runId: params.runId,
                context: runtime.readContentContext(),
            });
            if (cancelled || runtime.repository.getSnapshot(params.session, query) !== snapshot) return;
            if (!runtime.isCurrent()) { emit({ status: 'forbidden' }); return; }
            emit(opened.status === 'ready' ? { ...opened, freshness: snapshot.freshness, lastError: snapshot.lastError } : opened);
        };
        const update = () => { void project().catch(() => emit({ status: 'invalid_response' })); };
        unsubscribe = runtime.repository.subscribe(params.session, query, update);
        update();
        // Metadata revision changes remount this observation. Refresh only this
        // workflow query; concurrent observations join its existing request.
        void runtime.repository.refresh(params.session, query);
    }).then((result) => {
        if (result.status !== 'ok') emit(result);
    }).catch(() => emit({ status: 'offline' }));
    return () => { cancelled = true; unsubscribe?.(); };
}

import { MEMORY_SESSION_SYSTEM_RECORD_KINDS, SESSION_SYSTEM_RECORD_MEMORY_NAMESPACE } from '@happier-dev/protocol/sessions/system/records/memory/memorySystemRecordKinds';
import { SessionSynopsisV1Schema, type SessionSynopsisV1 } from '@happier-dev/protocol/messages/structured/sessionSynopsisV1';
import type { SessionSystemRecordStored } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import type { SessionStoredContentContext } from '@happier-dev/sync-client';

import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { openSessionSystemRecord } from '@/sync/domains/sessionSystemRecords/codec';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import type { SessionSystemRecordRuntime } from '@/sync/syncEngine';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getAppliedActiveServerId } from '@/sync/runtime/orchestration/connectionManager';

const SYNOPSIS_KIND = MEMORY_SESSION_SYSTEM_RECORD_KINDS[1];
const SYNOPSIS_QUERY = { type: 'list', namespace: SESSION_SYSTEM_RECORD_MEMORY_NAMESPACE, kind: SYNOPSIS_KIND } as const;

export type SessionSynopsesRead = Readonly<{
    status: 'ready' | 'loading' | 'unavailable'; synopses: readonly SessionSynopsisV1[];
}>;

async function openSynopses(records: readonly SessionSystemRecordStored[], context: SessionStoredContentContext | null): Promise<SessionSynopsesRead> {
    const opened = await Promise.all(records.map(record => openSessionSystemRecord<SessionSynopsisV1>({ record,
        address: { owner: 'host', namespace: SESSION_SYSTEM_RECORD_MEMORY_NAMESPACE, kind: SYNOPSIS_KIND, localId: record.address.localId },
        context, decode: value => {
            const parsed = SessionSynopsisV1Schema.safeParse(value);
            return parsed.success ? { status: 'ready', value: parsed.data } : { status: 'malformed' };
        },
    })));
    return { status: opened.some(result => result.status !== 'ready') ? 'unavailable' : 'ready',
        synopses: opened.flatMap(result => result.status === 'ready' ? [result.value] : []) };
}

/** Finite Action read shares the observed repository, content codec and Account lifetime. */
export async function readSessionSynopses(session: SessionAddress): Promise<SessionSynopsesRead> {
    let result: SessionSynopsesRead = { status: 'unavailable', synopses: [] };
    const lifetime = captureActiveServerAccountScopeLifetime();
    const focused = areServerProfileIdentifiersEquivalent(getAppliedActiveServerId(), session.serverId);
    if (focused && !lifetime) return result;
    await getSyncSingleton().withSessionSystemRecordRuntime(session, async runtime => {
        if (!runtime.isCurrent() || (focused && (!lifetime?.isCurrent() || !areServerAccountScopesEqual(lifetime.scope, runtime.scope)))) return;
        const features = await getServerFeaturesSnapshot({ serverId: session.serverId });
        if (features.status !== 'ready' || !features.features.capabilities.session.systemRecords?.protocolVersions?.includes(1)) return;
        const release = runtime.repository.subscribe(session, SYNOPSIS_QUERY, () => {}, { ownerLifetime: focused ? lifetime : null });
        try {
            await runtime.repository.refresh(session, SYNOPSIS_QUERY);
            if (!runtime.isCurrent() || (focused && !lifetime?.isCurrent())) return;
            const snapshot = runtime.repository.getSnapshot(session, SYNOPSIS_QUERY);
            if (!snapshot.data || snapshot.lastError) return;
            const opened = await openSynopses(snapshot.data.records, runtime.readContentContext());
            if (runtime.isCurrent() && (!focused || lifetime?.isCurrent())) result = opened;
        } finally {
            release();
        }
    }).catch(() => undefined);
    return result;
}

/**
 * The memory worker's `session_synopsis.v1` records for one Session, read through the shared System
 * Record repository (the same owner the workflow snapshot reader uses) under the Session's exact Home.
 *
 * It emits every synopsis this viewer can open; the Recap resolver picks the latest. A Home that does
 * not serve System Records, a Session with memory off, or a read failure all emit nothing — the Recap
 * then falls back to the latest worker update, and nothing is shown as an error.
 */
export function observeSessionSynopses(params: Readonly<{
    session: SessionAddress;
    enabled?: boolean;
    onChange: (synopses: readonly SessionSynopsisV1[], status: SessionSynopsesRead['status']) => void;
}>): () => void {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    const featureWait = params.enabled === false ? undefined : new AbortController();
    const stop = () => {
        cancelled = true;
        featureWait?.abort();
        unsubscribe?.();
    };
    const emit = (synopses: readonly SessionSynopsisV1[], status: SessionSynopsesRead['status'] = 'unavailable') => {
        if (!cancelled) params.onChange(synopses, status);
    };
    const lifetime = captureActiveServerAccountScopeLifetime();
    // The focused Home remains applied while its runtime is unavailable; it must
    // not regain access through the retained repository's background-Home path.
    if (!lifetime && areServerProfileIdentifiersEquivalent(getAppliedActiveServerId(), params.session.serverId)) {
        emit([]);
        return () => { cancelled = true; };
    }
    const ownerLifetime = lifetime && areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, params.session.serverId) ? lifetime : null;
    const retirement = ownerLifetime?.onRetire(() => {
        emit([]);
        stop();
    });
    const sync = getSyncSingleton();
    type Observation = Pick<SessionSystemRecordRuntime, 'scope' | 'repository' | 'isCurrent' | 'readContentContext'>;
    const matchesAccount = (runtime: Observation) => !lifetime
        || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, params.session.serverId)
        || areServerAccountScopesEqual(lifetime.scope, runtime.scope);
    const project = async (runtime: Observation) => {
        if (cancelled) return;
        if (!runtime.isCurrent()) { emit([]); return; }
        const snapshot = runtime.repository.getSnapshot(params.session, SYNOPSIS_QUERY);
        const opened = snapshot.data ? await openSynopses(snapshot.data.records, runtime.readContentContext())
            : { status: snapshot.lastError ? 'unavailable' as const : 'loading' as const, synopses: [] };
        if (cancelled) return;
        if (!runtime.isCurrent()) { emit([]); return; }
        if (runtime.repository.getSnapshot(params.session, SYNOPSIS_QUERY) !== snapshot) return;
        emit(opened.synopses, opened.status);
    };
    if (params.enabled === false) {
        const held = sync.readSessionSystemRecordObservation(params.session);
        if (held && matchesAccount(held)) void project(held).catch(() => emit([]));
    } else {
        void sync.withSessionSystemRecordRuntime(params.session, async (runtime) => {
            if (cancelled) return;
            if (!matchesAccount(runtime)) { emit([]); return; }
            const features = await getServerFeaturesSnapshot({ serverId: params.session.serverId, signal: featureWait?.signal });
            if (cancelled || !runtime.isCurrent() || features.status !== 'ready') { emit([]); return; }
            if (!features.features.capabilities.session.systemRecords?.protocolVersions?.includes(1)) { emit([]); return; }
            const update = () => { void project(runtime).catch(() => emit([])); };
            unsubscribe = runtime.repository.subscribe(params.session, SYNOPSIS_QUERY, update, { cancelOnUnsubscribe: true, ownerLifetime });
            update();
        }).catch(() => emit([]));
    }
    return () => { stop(); retirement?.dispose(); };
}

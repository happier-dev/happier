import type { StoredCredentials } from '@/persistence';
import type { StorageTrackedSession } from '@/storage/categories/types';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { openSessionForRead } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionSnapshotsBatch } from '@/session/transport/http/sessionsHttp';
import { resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';

export async function readStorageStoppedSessions(input: Readonly<{
    credentials: StoredCredentials;
    machineId: string;
    sessionIds: readonly string[];
}>): Promise<ReadonlyMap<string, StorageTrackedSession>> {
    const { credentials, machineId, sessionIds } = input;
    const [snapshots, currentness] = await Promise.allSettled([
        fetchSessionSnapshotsBatch({ token: credentials.token, sessionIds, includeTurns: false }),
        readAccountEncryptionCurrentnessForRead({ token: credentials.token, credentials }),
    ]);
    const stopped = new Map<string, StorageTrackedSession>();
    if (snapshots.status !== 'fulfilled' || currentness.status !== 'fulfilled') return stopped;
    await Promise.allSettled([...snapshots.value].map(async ([sessionId, snapshot]) => {
        if (snapshot.detail?.status !== 200) return;
        const { ownerMetadata } = await openSessionForRead({ credentials, rawSession: snapshot.detail.body.session,
            accountEncryptionMode: currentness.value.mode });
        if (ownerMetadata?.machineId !== machineId || ownerMetadata.lifecycleState !== 'stopped'
            || typeof ownerMetadata.lifecycleStateSince !== 'number' || !Number.isFinite(ownerMetadata.lifecycleStateSince)
            || typeof ownerMetadata.path !== 'string') return;
        const cwd = resolveCanonicalAbsolutePath(ownerMetadata.path)?.path;
        if (cwd) stopped.set(sessionId, { sessionId, cwd, running: false, stoppedAt: ownerMetadata.lifecycleStateSince });
    }));
    return stopped;
}

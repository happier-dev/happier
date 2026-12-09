import { AsyncLock } from '@/utils/system/lock';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';

type SessionLockEntry = {
    lock: AsyncLock;
    refs: number;
};

const locksBySessionKey = new Map<string, SessionLockEntry>();

function acquireSessionAssignmentLock(serverId: string, sessionId: string): Readonly<{ key: string; entry: SessionLockEntry }> {
    const key = sessionAddressKey({ serverId: serverId.trim(), sessionId: sessionId.trim() });
    let entry = locksBySessionKey.get(key);
    if (!entry) {
        entry = { lock: new AsyncLock(), refs: 0 };
        locksBySessionKey.set(key, entry);
    }
    entry.refs += 1;
    return { key, entry };
}

function releaseSessionAssignmentLock(key: string, entry: SessionLockEntry): void {
    entry.refs -= 1;
    if (entry.refs <= 0 && locksBySessionKey.get(key) === entry) {
        locksBySessionKey.delete(key);
    }
}

export async function applyFolderAssignmentChange(params: Readonly<{
    serverId: string;
    sessionId: string;
    folderId: string | null;
    setSessionFolderAssignment: (assignment: Readonly<{
        serverId: string;
        sessionId: string;
        folderId: string | null;
    }>) => Promise<void>;
}>): Promise<void> {
    const { key, entry } = acquireSessionAssignmentLock(params.serverId, params.sessionId);
    try {
        await entry.lock.inLock(async () => {
            await params.setSessionFolderAssignment({
                serverId: params.serverId,
                sessionId: params.sessionId,
                folderId: params.folderId,
            });
        });
    } finally {
        releaseSessionAssignmentLock(key, entry);
    }
}

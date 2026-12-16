import type { NewSessionHostParams } from '@/components/sessions/new/navigation/newSessionHost';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { storage } from '@/sync/domains/state/storage';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { readSessionFolder } from '@/utils/sessions/recentPaths';

/** Seed keys that already say where a draft runs; a seed carrying one keeps its own place. */
const PLACEMENT_KEYS = ['machineId', 'path', 'directory', 'directoryKind'] as const;

/**
 * Where a new Side Chat draft starts (owner ruling 2026-12-15). Opened while a Session of this Home is
 * on screen, it starts in that Session's folder on its Machine (a no-folder Session gives its Machine and
 * no folder). Opened anywhere else, it starts with no folder, never the last-used one.
 */
export function placeSideChatDraft(
    scope: ServerAccountScope,
    source: SessionAddress | null,
    params: NewSessionHostParams = {},
): NewSessionHostParams {
    if (PLACEMENT_KEYS.some(key => params[key] !== undefined)) return params;
    const state = storage.getState();
    const session = source && areServerProfileIdentifiersEquivalent(source.serverId, scope.serverId)
        ? selectHomeQualifiedSession(state, source.sessionId, source.serverId, scope.serverId) : null;
    const folder = session ? readSessionFolder(session) : null;
    if (folder) return { machineId: folder.machineId, path: folder.path, ...params };
    // A Session with no folder of its own still names its Machine, as New Session here does.
    const machineId = session && source ? readMachineControlTargetForSession(source)?.machineId : undefined;
    return { ...(machineId ? { machineId } : {}), directoryKind: 'managed', ...params };
}

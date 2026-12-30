import { buildExistingSessionPermissionModeActionInput } from '@happier-dev/protocol/sessions/authoring/existingSessionActionInputs';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import { SESSION_PERMISSION_MODE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';

const pendingImmediateWrites = new Map<string, Promise<void>>();

function composerSelectionWriteKey(sessionId: string, serverId: string | null | undefined): string {
    return JSON.stringify([resolveServerProfileScopeIdForIdentifier(serverId ?? getActiveServerSnapshot().serverId), sessionId]);
}

/** A pending selection owns reporting its failure. The sender only needs to know whether it can proceed. */
export function waitForPendingComposerSelection(
    sessionId: string,
    serverId: string | null | undefined,
): Promise<boolean> | undefined {
    if (pendingImmediateWrites.size === 0) return undefined;
    return pendingImmediateWrites.get(composerSelectionWriteKey(sessionId, serverId))?.then(
        () => true,
        () => false,
    );
}

export async function applyPermissionModeSelection(params: Readonly<{
    sessionId: string;
    serverId: string | null;
    mode: PermissionMode;
    applyTiming: 'immediate' | 'next_prompt';
    executeAction: (...args: Parameters<FrontDoorActionExecute>) => ReturnType<FrontDoorActionExecute>;
}>): Promise<void> {
    const write = async () => {
        const result = await params.executeAction(SESSION_PERMISSION_MODE_SET_ACTION_ID_V1, buildExistingSessionPermissionModeActionInput({
            sessionId: params.sessionId,
            permissionMode: params.mode,
            applyTiming: params.applyTiming,
        }), { surface: 'ui', defaultSessionId: params.sessionId, ...(params.serverId ? { serverId: params.serverId } : {}) });
        requireActionSuccess(result);
    };
    if (params.applyTiming === 'next_prompt') return write();

    return applyOrderedComposerSelection(params.sessionId, params.serverId, write);
}

/** Keep an existing Session's immediate composer selections in order through their committed writes. */
export async function applyOrderedComposerSelection(
    sessionId: string,
    serverId: string | null | undefined,
    write: () => Promise<void>,
): Promise<void> {
    const key = composerSelectionWriteKey(sessionId, serverId);
    const previous = pendingImmediateWrites.get(key);
    const pending = previous ? previous.then(write, write) : write();
    pendingImmediateWrites.set(key, pending);
    try {
        await pending;
    } finally {
        if (pendingImmediateWrites.get(key) === pending) pendingImmediateWrites.delete(key);
    }
}

/** Raw projection/publication effect; only the Action executor supplies these dependencies. */
export async function applyPermissionModeSelectionEffect(params: {
    sessionId: string;
    mode: PermissionMode;
    applyTiming: 'immediate';
    updateSessionPermissionMode: (sessionId: string, mode: PermissionMode) => void;
    getSessionPermissionModeUpdatedAt: (sessionId: string) => number | null | undefined;
    publishSessionPermissionModeToMetadata: (params: {
        sessionId: string;
        permissionMode: PermissionMode;
        permissionModeUpdatedAt: number;
    }) => Promise<void>;
}): Promise<void> {
    const canonicalMode = (parsePermissionIntentAlias(params.mode) ?? 'default') as PermissionMode;
    params.updateSessionPermissionMode(params.sessionId, canonicalMode);

    const updatedAt = params.getSessionPermissionModeUpdatedAt(params.sessionId);
    if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return;

    await params.publishSessionPermissionModeToMetadata({
        sessionId: params.sessionId,
        permissionMode: canonicalMode,
        permissionModeUpdatedAt: updatedAt,
    });
}

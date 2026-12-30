import type { SessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

/** An inverse is valid only while this exact Home still exposes the accepted marker. */
export async function undoSessionBotChange(params: Readonly<{
    address: SessionAddress;
    accepted: SessionBotV1 | null;
    previous: SessionBotV1 | null;
    previousPausedAt: number | null;
}>) {
    // This already-bundled owner is evaluated only on an Undo invocation.
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const state = getStorage().getState();
    const session = state.sessions[params.address.sessionId];
    if (!session || !session.metadata || session.serverId !== params.address.serverId
        || session.access?.role !== 'owner' || session.access.capabilities.renameSession !== true) {
        return { ok: false as const, errorCode: 'session_not_current', error: 'Session is unavailable' };
    }
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const executeInverse = createFrontDoorActionExecute();
    return executeInverse('session.bot.set', {
        sessionId: params.address.sessionId,
        bot: params.previous,
        expectedBot: params.accepted,
        pausedAt: params.previousPausedAt,
    }, { surface: 'ui', serverId: params.address.serverId });
}

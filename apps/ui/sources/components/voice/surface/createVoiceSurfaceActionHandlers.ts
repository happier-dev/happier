import { fireAndForget } from '@/utils/system/fireAndForget';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

const executeScopedAction = createFrontDoorActionExecute();

/** Ordinary navigation to a Session through `session.open`. */
export function openVoiceSurfaceSession(address: Readonly<{ sessionId: string; serverId: string | null }>): void {
    const sessionId = address.sessionId.trim();
    if (!sessionId) return;
    const serverId = address.serverId;
    fireAndForget((async () => requireActionSuccess(await executeScopedAction(
        'session.open',
        { sessionId, ...(serverId ? { serverId } : {}) },
        { surface: 'ui', defaultSessionId: sessionId, ...(serverId ? { serverId } : {}) },
    )))(), { tag: 'VoiceSurface.openSession' });
}

import { observeServerScopedMachine } from '@/sync/domains/machines/observeServerScopedMachine';
import { readScopedRunningSessionInstallation } from '@/sync/ops/sessions/tellSessionsElsewhere';
import { getStorage } from '@/sync/domains/state/storage';

import type { LazyActionAccountContext } from './actionAccountContext';
import { createLazyDefaultActionExecutor } from './lazyDefaultActionExecutor';

/**
 * An encrypted person's Agent on another person's computer needs what they saved in a plugin, which only their App can
 * open. When their settings already allow that Action for that Agent, their open App answers and sends it along. The
 * decision's owner reads the settings; in every other case, and with the App closed, the question waits for the person.
 */
export function observeSavedDataAsks(account: LazyActionAccountContext): () => void {
    const { serverId, accountId, accountOnlyLifetime } = account;
    const storage = getStorage();
    const executor = createLazyDefaultActionExecutor();
    const tried = new Set<string>();
    const waiting = new Map<string, { sessionId: string; machineId: string; stop: () => void }>();
    const stopWaiting = (id: string) => {
        waiting.get(id)?.stop();
        waiting.delete(id);
    };
    const observe = () => {
        const open = storage.getState().artifactListedOpenApprovals;
        for (const id of waiting.keys()) if (!open[id]) stopWaiting(id);
        for (const { artifact } of Object.values(open)) {
            const header = artifact.header;
            const sessionId = header?.askingSessionId ?? header?.sessionId;
            const machineId = header?.machineId;
            const current = waiting.get(artifact.id);
            if (header?.askedForSavedData !== true || artifact.ownerAccountId !== accountId
                || typeof sessionId !== 'string' || !sessionId || typeof machineId !== 'string' || !machineId || tried.has(artifact.id)) {
                if (current) stopWaiting(artifact.id);
                continue;
            }
            if (current?.sessionId === sessionId && current.machineId === machineId) continue;
            if (current) stopWaiting(artifact.id);
            const answer = () => {
                if (!accountOnlyLifetime.isCurrent() || !readScopedRunningSessionInstallation(accountOnlyLifetime.scope, sessionId, machineId)) return;
                stopWaiting(artifact.id);
                tried.add(artifact.id);
                void executor.execute('approval.request.decide', { artifactId: artifact.id, decision: 'approve', bySettings: true },
                    { surface: 'ui', serverId, expectedAccountId: accountId }).catch(() => undefined);
            };
            const machine = observeServerScopedMachine(serverId, machineId, answer);
            const stopSession = storage.subscribe(answer, { sessions: [sessionId] });
            waiting.set(artifact.id, { sessionId, machineId, stop: () => { machine.stop(); stopSession(); } });
            answer();
        }
    };
    const stopApprovals = storage.subscribe(observe, { artifactListedOpenApprovals: true });
    observe();
    return () => {
        stopApprovals();
        for (const id of waiting.keys()) stopWaiting(id);
    };
}

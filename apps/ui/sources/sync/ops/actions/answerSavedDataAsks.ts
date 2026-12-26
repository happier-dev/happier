import { getStorage } from '@/sync/domains/state/storage';

import type { LazyActionAccountContext } from './actionAccountContext';
import { createLazyDefaultActionExecutor } from './lazyDefaultActionExecutor';

/**
 * An encrypted person's Agent on another person's computer needs what they saved in a plugin, which only their App can
 * open. When their settings already allow that Action for that Agent, their open App answers and sends it along. The
 * decision's owner reads the settings; in every other case, and with the App closed, the question waits for the person.
 */
export function observeSavedDataAsks(account: LazyActionAccountContext): () => void {
    const { serverId, accountId } = account;
    const executor = createLazyDefaultActionExecutor();
    const tried = new Set<string>();
    const answer = () => {
        for (const { artifact } of Object.values(getStorage().getState().artifactListedOpenApprovals)) {
            if (artifact.header?.askedForSavedData !== true || artifact.ownerAccountId !== accountId || tried.has(artifact.id)) continue;
            tried.add(artifact.id);
            void executor.execute('approval.request.decide', { artifactId: artifact.id, decision: 'approve', bySettings: true },
                { surface: 'ui', serverId, expectedAccountId: accountId }).catch(() => undefined);
        }
    };
    answer();
    return getStorage().subscribe(answer, { artifactListedOpenApprovals: true });
}

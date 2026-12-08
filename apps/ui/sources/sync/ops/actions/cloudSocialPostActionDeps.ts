import { executeSocialScheduledPostActionV1 } from '@happier-dev/protocol/growth/socialScheduledPostClientV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { LazyActionAccountContext } from './actionAccountContext';

/** Captured Home supplies Account credentials; the shared client keeps payloads out of Action results. */
export function createUiCloudSocialPostAction(account: Pick<LazyActionAccountContext, 'request'>):
    NonNullable<ActionExecutorDeps['cloudSocialPostAction']> {
    return async args => executeSocialScheduledPostActionV1({
        actionId: args.actionId, input: args.input, transfer: args.context.cloudSocialPost,
        request: async request => {
            const response = await account.request(request.path, {
                method: request.method,
                ...(request.body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.body) } : {}),
                ...(args.signal ? { signal: args.signal } : {}),
            });
            let body: unknown;
            try { body = await response.json(); } catch { body = null; }
            return { status: response.status, body };
        },
    });
}

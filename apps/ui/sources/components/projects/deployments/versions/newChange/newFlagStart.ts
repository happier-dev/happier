import { randomUUID } from '@/platform/randomUUID';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { buildDeploymentInsightsHref, deploymentInsightsPath } from '../../deploymentInsightsNavigation';

/** A flag somebody described elsewhere: the page it is about and what an agent should build. */
export type NewFlagStart = Readonly<{ pageAddress: string; wish: string }>;

/** The route parameter that names it: the words themselves stay in the App. */
export const NEW_FLAG_START_PARAM = 'flagStart';
const starts = new WeakMap<ServerAccountScopeLifetime, Map<string, NewFlagStart>>();

/** New flag at "Let an agent build it", with the page and the words already there. */
export function buildNewFlagStartHref(lifetime: ServerAccountScopeLifetime, { projectSourceId, environmentId }: Readonly<{ projectSourceId: string; environmentId: string }>, start: NewFlagStart) {
    const account = readServerAccountScopeOwnerLifetime(lifetime);
    const token = randomUUID();
    starts.set(account, (starts.get(account) ?? new Map<string, NewFlagStart>()).set(token, start));
    const { serverId } = lifetime.scope;
    return `${buildDeploymentInsightsHref({ serverId, projectSourceId, environmentId }, deploymentInsightsPath({ id: environmentId, projectSourceId }, 'newFlag'))}&${NEW_FLAG_START_PARAM}=${token}` as const;
}

export function readNewFlagStart(lifetime: ServerAccountScopeLifetime, token: unknown): NewFlagStart | null {
    return typeof token === 'string' ? starts.get(readServerAccountScopeOwnerLifetime(lifetime))?.get(token) ?? null : null;
}

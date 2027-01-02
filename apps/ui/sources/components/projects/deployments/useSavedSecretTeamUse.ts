import * as React from 'react';

import { readHostedWorkerSecretChoices } from '@/sync/api/account/apiSavedSecretCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { HOME_DEPLOY_TOKEN_CONSENT } from './DeploymentHostedCredentialField';

/** `shareable`: a Team may be let use this key. `shared`: this Team already is. `unknown`: neither is known, so nothing is claimed. */
export type SavedSecretTeamUse = 'unknown' | 'shareable' | 'shared';

/**
 * Whether the person's own saved deploy key can be used by others, or already is by one Team. It reads when the page
 * opens or comes back, and keeps its last answer meanwhile; a failed read claims nothing and holds nothing up.
 */
export function useSavedSecretTeamUse(input: Readonly<{
  scope: ServerAccountScope | null;
  resourceId: string | null;
  teamId?: string;
  enabled: boolean;
}>): SavedSecretTeamUse {
  const { resourceId, teamId, enabled } = input;
  const serverId = input.scope?.serverId ?? null;
  const accountId = input.scope?.accountId ?? null;
  const subject = JSON.stringify([serverId, accountId, resourceId, teamId ?? null]);
  const [answer, setAnswer] = React.useState<Readonly<{ subject: string; use: SavedSecretTeamUse }> | null>(null);
  React.useEffect(() => {
    if (!enabled || serverId === null || accountId === null || resourceId === null) return;
    const controller = new AbortController();
    void readHostedWorkerSecretChoices({ serverId, accountId }, HOME_DEPLOY_TOKEN_CONSENT, controller.signal, teamId).then((result) => {
      if (controller.signal.aborted || !result.ok) return;
      const choice = result.choices.find(entry => entry.resourceId === resourceId);
      setAnswer({ subject, use: !choice ? 'unknown' : choice.teamCredentialResourceId ? 'shared' : 'shareable' });
    }, () => undefined);
    return () => controller.abort();
  }, [accountId, enabled, resourceId, serverId, subject, teamId]);
  return answer?.subject === subject ? answer.use : 'unknown';
}

import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import {
  buildTeamCredentialUsageExportFromRecipientProjectionV1,
  TeamCredentialUsageQueryResultV1Schema,
} from '@happier-dev/protocol/teams';

import type { StoredCredentials } from '@/persistence';
import { openCliPrivateLabelForAccount } from '@/api/privateLabels';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';

type HomeDomainAction = NonNullable<ActionExecutorDeps['homeDomainAction']>;
type TeamCredentialUsageExportAction = NonNullable<ActionExecutorDeps['teamCredentialUsageExport']>;

const TEAM_RESOURCE_LABEL_READ_POLICY = { kind: 'team-resource' } as const;

/**
 * Headless CLI keeps the same admitted Home read and captured Account key that
 * its Action factory already owns. A connected UI remains a fallback only for
 * hosts without this local keyholder.
 */
export function createCliTeamCredentialUsageExportAction(params: Readonly<{
  credentials: StoredCredentials;
  serverBaseUrl: string;
  homeDomainAction: HomeDomainAction;
}>): TeamCredentialUsageExportAction {
  return async ({ input, context, signal }) => {
    const actionSignal = signal ?? context.signal;
    const exportUsage = (history?: Parameters<typeof openCliPrivateLabelForAccount>[0]['history']) =>
      buildTeamCredentialUsageExportFromRecipientProjectionV1({
        input,
        ...(actionSignal ? { signal: actionSignal } : {}),
        readPage: async query => {
          actionSignal?.throwIfAborted();
          const raw = await params.homeDomainAction({
            actionId: 'teams.credentials.usage.query',
            input: query,
            context,
            ...(actionSignal ? { signal: actionSignal } : {}),
          });
          actionSignal?.throwIfAborted();
          const failure = readActionFailureEnvelope(raw);
          if (failure) return failure;
          const page = TeamCredentialUsageQueryResultV1Schema.safeParse(raw);
          return page.success
            ? page.data
            : { ok: false as const, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
        },
        openLabel: async ({ binding, label }) => openCliPrivateLabelForAccount({
          binding,
          label,
          readPolicy: TEAM_RESOURCE_LABEL_READ_POLICY,
          encryption: params.credentials.encryption,
          history,
        }),
      });
    if (context.externalActionExecutionAuthorization) {
      // Signed requests require their own history authorization.
      return await exportUsage();
    }
    return await withCliReadRecoveryHistory({
      credentials: params.credentials, serverBaseUrl: params.serverBaseUrl, signal: actionSignal,
    }, exportUsage);
  };
}

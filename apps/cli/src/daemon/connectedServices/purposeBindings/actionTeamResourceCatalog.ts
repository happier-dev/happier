import type { ConnectedAccountPurposeTeamResource } from '@happier-dev/cli-common/connectedAccounts';
import { teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { createActionExecuteFailureError, parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readHomeRefusalCode } from '@/api/client/httpStatusError';
import { readSessionTeamCredentialResourceCatalog } from '@/session/services/sessionTeamCredentialCatalog';

/** Session-free Action forms use the same entitled, paginated Team catalog as launch. */
export function createConnectedAccountActionTeamResourceCatalogReader(input: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  privateLabelOpen: NonNullable<ActionExecutorDeps['privateLabelOpen']>;
}>) {
  return async (signal: AbortSignal): Promise<readonly ConnectedAccountPurposeTeamResource[]> => {
    // The catalog reader projects failures for Session launch. Action forms
    // carry the Home's public refusal across that projection.
    const home: { failure: ActionExecuteFailure | null } = { failure: null };
    try {
      const resources = await readSessionTeamCredentialResourceCatalog({ applications: [], signal, includeOwnBrokeredTeamShares: true,
        homeDomainAction: async request => {
          home.failure = null;
          try {
            const result = await input.homeDomainAction(request);
            home.failure = parseActionExecuteFailure(result);
            return result;
          } catch (error) {
            const errorCode = readHomeRefusalCode(error);
            home.failure = parseActionExecuteFailure(error) ?? (errorCode ? { ok: false, errorCode, error: errorCode } : null);
            throw error;
          }
        },
      });
      return await Promise.all(resources.map(async resource => ({ ...resource,
        displayName: await input.privateLabelOpen({ binding: teamCredentialDisplayNamePrivateLabelBindingV1(resource.id),
          label: resource.displayName, readPolicy: { kind: 'team-resource' }, signal }, { surface: 'cli', signal }),
      })));
    } catch (error) {
      signal.throwIfAborted();
      const homeFailure = home.failure;
      if (homeFailure) {
        const { errorCode } = homeFailure;
        if (errorCode === 'teams_unavailable' || errorCode === 'feature_disabled' || errorCode === 'unsupported_action') return [];
        throw createActionExecuteFailureError(homeFailure);
      }
      throw error;
    }
  };
}

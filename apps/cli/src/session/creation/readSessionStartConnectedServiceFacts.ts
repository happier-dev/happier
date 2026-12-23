import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ConnectedAccountCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import { readSessionSetupConnectedResourceIdsV1, usesRequesterSessionSetupConnectedAccountsV1, type SessionSetupConnectedAccountsV1,
  type SessionStartConnectedServiceFactsV1, type SessionStartConnectedServiceOverridesV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';
import { createAccountServerActionDeps, type AccountServerActionFixedHome } from '@/api/accountServerActionDeps';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { readSessionTeamCredentialResourceCatalog } from '@/session/services/sessionTeamCredentialCatalog';
import { readTeamCredentialLaunchFailureCode } from '@/session/services/sessionTeamCredentialLaunchError';
import { ConnectedServicesDefaultUnavailableError, readAgentPurposeDefaults, withSessionSpawnConnectedServicesDefaultContext } from '@/session/services/spawnConnectedServicesDefaults';

export async function readSessionStartConnectedServiceFacts(input: Readonly<{
  choices: SessionSetupConnectedAccountsV1;
  overrides?: SessionStartConnectedServiceOverridesV1;
  agentId: string;
  credentials: StoredCredentials;
  operationContext?: SavedSecretOperationContextV1;
  purposeCatalog?: ConnectedAccountCatalogSnapshotV1;
  context: ActionExecutorContext;
  executionMachineId?: string;
}> & Pick<Parameters<typeof createAccountServerActionDeps>[0],
  'serverIdentityId' | 'externalActionMachineInstallationId' | 'externalActionMachineRequestPrivateKey'> & AccountServerActionFixedHome):
Promise<SessionStartConnectedServiceFactsV1> {
  const { choices, agentId, credentials, operationContext, context } = input;
  const signal = context.signal;
  const purposes = await (async () => {
    const declared = readAgentPurposeDefaults({ agentId });
    if (!usesRequesterSessionSetupConnectedAccountsV1(choices, declared, input.overrides)) return declared;
    const admittedCatalog = input.purposeCatalog;
    if (admittedCatalog?.status === 'ready' && admittedCatalog.record.key === 'purposes') {
      return readAgentPurposeDefaults({ agentId, purposeCatalog: admittedCatalog });
    }
    try {
      return await withSessionSpawnConnectedServicesDefaultContext({ credentials, operationContext, signal },
        ({ purposeCatalog }) => readAgentPurposeDefaults({ agentId, purposeCatalog }));
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof ConnectedServicesDefaultUnavailableError)) throw error;
      throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.code,
        details: error.details, failureCause: error.failureCause.actionCause, effectAttempted: false });
    }
  })();
  const resourceIds = readSessionSetupConnectedResourceIdsV1(choices, purposes, input.overrides);
  if (!resourceIds.length) return { purposes };
  const fixedHome: AccountServerActionFixedHome = input.serverId === undefined ? {}
    : { serverId: input.serverId, serverHttpBaseUrl: input.serverHttpBaseUrl };
  const { homeDomainAction } = createAccountServerActionDeps({ credentials, token: credentials.token,
    ...fixedHome, serverIdentityId: input.serverIdentityId,
    externalActionMachineInstallationId: input.externalActionMachineInstallationId,
    externalActionMachineRequestPrivateKey: input.externalActionMachineRequestPrivateKey,
  });
  if (!homeDomainAction) throw createActionExecuteFailureError({ ok: false, errorCode: 'resource_unavailable',
    error: 'resource_unavailable', effectAttempted: false });
  try {
    const resources = await readSessionTeamCredentialResourceCatalog({ resourceIds, applications: [],
      homeDomainAction: request => homeDomainAction({ ...request, context }), executionMachineId: input.executionMachineId, signal });
    return { purposes, resources };
  } catch (error) {
    signal?.throwIfAborted();
    const code = readTeamCredentialLaunchFailureCode(error) ?? 'resource_unavailable';
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, effectAttempted: false });
  }
}

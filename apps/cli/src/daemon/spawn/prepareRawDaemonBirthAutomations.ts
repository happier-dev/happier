import { randomUUID } from 'node:crypto';

import { resolveInheritedApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { resolveSessionMetadataCryptoFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import { createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';

import { readAdmittedActionRequesterAccountId } from '../lifecycle/requesterWorkAttribution';

/** Bind the Workflow family's birth port to the Account already admitted for this daemon launch. */
export async function prepareRawDaemonBirthAutomations(input: Readonly<{
  credentials: StoredCredentials;
  options: SpawnSessionOptions;
  directory: string;
  initialTriggerDrafts: readonly SessionInitialTriggerV1[];
  signal?: AbortSignal;
}>) {
  const { options, credentials, signal } = input;
  const requester = options.requesterSessionBootstrap;
  const context = options.spawnActionContext;
  const attribution = requester?.attribution ?? options.requesterWorkAttributionV1;
  const expectedAccountId = attribution?.accountId ?? readAdmittedActionRequesterAccountId(context);
  if (expectedAccountId && expectedAccountId !== readAccountIdFromToken(credentials.token)) {
    throw Object.assign(new Error('requester_session_custody_unavailable'), { code: 'requester_session_custody_unavailable' });
  }
  const machineId = options.sessionCreationCorrespondence?.recipe.execution.machineId;
  const serverId = requester?.attribution.serverId ?? context?.serverId ?? configuration.activeServerId;
  const serverHttpBaseUrl = requester?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const serverIdentityId = requester?.homeServerIdentityId ?? context?.serverIdentityId
    ?? readServerIdentityIdFromFeaturesSnapshot(await fetchServerFeaturesSnapshot({ serverUrl: serverHttpBaseUrl, signal }));
  if (!machineId || !serverIdentityId) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
  const { createCliActionDeps } = await import('@/session/actions/createCliActionDeps');
  const requesterCustody = requester
    ? (await import('../workflows/requesterCustody')).createWorkflowSessionRequesterCustody(configuration.happyHomeDir, requester)
    : undefined;
  const operationContext = requester?.savedSecretOperationContext;
  const deps = createCliActionDeps({
    token: credentials.token, credentials, sessionId: '', ...resolveSessionMetadataCryptoFromCredentials(credentials),
    serverId, serverIdentityId, serverHttpBaseUrl,
    runtimeActionMachineId: machineId,
    ...(requester && operationContext ? {
      admittedAccountEncryptionMode: requester.accountEncryptionMode,
      savedSecretOperationContext: operationContext, isCredentialCurrent: () => requester.isCurrent(signal),
      actionsSettingsProvider: createSnapshotActionSettingsProvider(() => {
        const snapshot = operationContext.readSnapshot();
        if (!snapshot) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        return snapshot;
      }, operationContext),
      workflowRequesterCustody: requesterCustody,
    } : {}),
  });
  const preparedFinalSessionId = options.preparedFinalSessionId ?? requester?.preparedSessionId ?? randomUUID();
  const selectedApproval = options.sessionCreationCorrespondence?.recipe.approvalProfileId;
  return { preparedFinalSessionId, ...await deps.prepareSessionInitialAutomations({
    preparedFinalSessionId,
    project: { machineId, directory: input.directory }, initialTriggers: input.initialTriggerDrafts,
    caller: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, ...context,
      serverId, serverIdentityId, ...(signal ? { signal } : {}),
      approvalProfileId: resolveInheritedApprovalProfileIdV1(selectedApproval, context?.approvalProfileId),
    },
  }) };
}

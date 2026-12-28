import { WORKSPACE_FILE_UNSUPPORTED } from '@happier-dev/protocol/workspaces/manifestSchema';
import { readWorkspaceTransferUnsupportedMessage } from '@/scm/workspace/workspaceTransferErrors';
import { randomUUID } from 'node:crypto';

import { buildSessionProjectFilesSourceOpenInputV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { isWorkflowProjectFilesCopyRefusalV1, WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { proveMachineRpcAccountRequestV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { deriveArmedWorkflowProjectFilesCopySourceKeyV1, type WorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { MachineInstallationBindingV2 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';

import type { ApiMachineClient } from '@/api/apiMachine';
import { configuration } from '@/configuration';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { withInstallationXWingIdentity } from '@/daemon/externalActions/openInstalledControllerCodec';
import type { AutomationRunCredentials } from '@/daemon/automation/automationWorker';
import { logger } from '@/ui/logger';
import type { WorkspaceSyncMachineTunnelOpen } from '@/workspaces/sync/workspaceSyncMachineCarrierStream';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { receiveScheduledProjectFiles, scheduledProjectFilesUnavailable } from './scheduledProjectFilesTransfer';
import type { createProductionWorkflowRunCoordinator } from './production';

type CopyWorkspace = NonNullable<Parameters<typeof createProductionWorkflowRunCoordinator>[0]['copyScheduledProjectFiles']>;
type PreparedRequest = NonNullable<Parameters<ApiMachineClient['callScheduledProjectFilesCopy']>[0]['encrypted']>;

/** Called by the schedule's original workspace preparation; an accepted or resumed Run already owns its snapshot. */
export function createScheduledProjectWorkspaceCopy(input: Readonly<{
  client: Pick<ApiMachineClient, 'callScheduledProjectFilesCopy' | 'readOwnScheduledProjectFilesSource'>;
  homeId: string;
  accountId: string;
  machineId: string;
  installation: MachineInstallationIdentityV1;
  runCredentials: AutomationRunCredentials;
  openTunnel: WorkspaceSyncMachineTunnelOpen;
  hosted?: Readonly<{ binding: MachineInstallationBindingV2; managedId: string; launchFacts: WorkflowMaterializationLaunchFacts }>;
}>): CopyWorkspace {
  return async (claim, workspace): ReturnType<CopyWorkspace> => {
    const { signal } = workspace;
    const source = buildSessionProjectFilesSourceOpenInputV1(workspace.placement);
    const unavailable = { ok: false, code: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 } as const;
    if (!source || source.source.kind !== 'folder' || source.serverId !== input.homeId
      || workspace.executionTarget.serverId !== input.homeId || workspace.executionTarget.machineId !== input.machineId
      || input.runCredentials.kind === 'requester' && input.runCredentials.attribution.accountId !== input.accountId) return unavailable;
    const operand = { source, ...(workspace.projectFiles.contentPolicy ? { contentPolicy: workspace.projectFiles.contentPolicy } : {}) };
    const route = { v: 1 as const, runId: claim.runId, attempt: claim.attempt, operationId: randomUUID() };
    const admission = { ...route, receiverMachineId: input.machineId, receiverInstallationId: input.installation.installationId,
      ...(input.hosted ? { receiverManagedId: input.hosted.managedId } : {}) };
    const receive = (encrypted?: PreparedRequest, recipient?: Parameters<typeof receiveScheduledProjectFiles>[0]['recipient']) =>
      receiveScheduledProjectFiles({
        activeServerDir: configuration.activeServerDir, runId: claim.runId, operationId: route.operationId, sourceMachineId: source.machineId, receiverMachineId: input.machineId,
        recipient, openTunnel: input.openTunnel, signal,
        request: carrierPublicKey => input.client.callScheduledProjectFilesCopy({
          sourceMachineId: source.machineId, route: { ...route, carrierPublicKey }, receiver: admission, operand, encrypted, signal,
        }),
      });
    try {
      if (claim.accountCurrentness.mode === 'plain') {
        return { ok: true, directory: await receive() };
      }
      const directory = await withInstallationXWingIdentity(input.installation, async ({ recipient }) => {
        const receiverXWingPublicKey = encodeBase64(recipient.publicKey, 'base64url');
        const encrypted = await (async () => {
            if (input.hosted) {
              const { binding, launchFacts } = input.hosted;
              const { actionKeySeed, projectFilesCopySourceRecipient: sourcePin } = launchFacts;
              if (!actionKeySeed || !sourcePin) throw Object.assign(new Error('automation_rearm_required'), { code: 'automation_rearm_required' });
              if (sourcePin.machineId !== source.machineId || binding.installationXWingPk !== receiverXWingPublicKey) return null;
              const seed = decodeBase64(actionKeySeed);
              try {
                const actionKey = deriveArmedWorkflowProjectFilesCopySourceKeyV1(seed);
                try {
                  return { source: sourcePin, request: { kind: 'hosted', binding, operand,
                    actionKey: encodeBase64(actionKey, 'base64') } };
                } finally { actionKey.fill(0); }
              } finally { seed.fill(0); }
            }
            const credentials = input.runCredentials.credentials;
            const sourcePin = await input.client.readOwnScheduledProjectFilesSource({
              machineId: source.machineId, homeId: input.homeId, accountId: input.accountId, credentials, signal,
            });
            if (!sourcePin) return null;
            const request = proveMachineRpcAccountRequestV1({
              machineId: source.machineId, method: RPC_METHODS.DAEMON_WORKFLOW_PROJECT_FILES_COPY,
            }, { admission, operand, receiverXWingPublicKey }, resolveAccountProofKeys(credentials));
            return 'accountKeyProof' in request ? { source: sourcePin, request } : null;
          })();
        if (!encrypted) throw scheduledProjectFilesUnavailable();
        return await receive(encrypted, { keyPair: recipient,
          recipientPublicKeyBase64: encodeBase64(decodeBase64(receiverXWingPublicKey, 'base64url'), 'base64') });
      });
      return directory ? { ok: true, directory } : unavailable;
    } catch (error) {
      signal?.throwIfAborted();
      const code = readActionErrorCodeV1(error) ?? undefined;
      logger.warnLocalFile('[Workflow] Project files copy failed', { runId: claim.runId, sourceMachineId: source.machineId,
        errorName: error instanceof Error ? error.name : typeof error, ...(code ? { errorCode: code } : {}) });
      if (code === WORKSPACE_FILE_UNSUPPORTED) {
        return { ok: false, code, message: readWorkspaceTransferUnsupportedMessage(error) };
      }
      if (code === 'automation_rearm_required' || isWorkflowProjectFilesCopyRefusalV1(code)) {
        return { ok: false, code };
      }
      return unavailable;
    }
  };
}

import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';

import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createRunLentConnectedAccountsReader, openLentConnectedAccounts } from '@/daemon/connectedServices/sessionGrants/lentConnectedAccounts';
import type { StoredCredentials } from '@/persistence';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { runWithAdmittedScmRequesterCredentials, runWithPublicScmRepositoryRead, type ScmRequesterOperationSelection } from '@/scm/accountScope';
import { materializeProjectCheckout } from '@/workspaces/activation/materializeProjectCheckout';

import type { EnrolledRunAdmission } from './heldWorkflowAction';
import type { EnrolledWorkflowRepositoryClone } from './workflowRunRepository';

export async function cloneEnrolledWorkflowRepository(input: Readonly<{
  project: Parameters<EnrolledWorkflowRepositoryClone>[0];
  signal: AbortSignal;
  runId: string;
  credentials: StoredCredentials;
  admission: EnrolledRunAdmission;
  homeId: string | null;
  machineId: string;
}>): ReturnType<EnrolledWorkflowRepositoryClone> {
  const { project, signal, runId, credentials, admission, homeId, machineId } = input;
  const { machineAdmission, verifyMachineAdmissionCurrent } = admission;
  const requesterIdentity = selectHostRequesterExecutionIdentity({
    actionContext: { authority: 'account_automation', machineAdmission, verifyMachineAdmissionCurrent, signal },
    hostHomeServerIdentityId: homeId, hostCustodianAccountId: machineAdmission.custodianAccountId,
    hostExecutionTarget: { machineId, installationId: machineAdmission.installationId },
  });
  const { source, materialization } = project;
  const { gitAccount } = materialization;
  const signIns = credentials.heldWorkflowRun?.birth.signIns ?? credentials.pressedWorkflowRun?.signIns;
  const prepareOperationSelection: ScmRequesterOperationSelection | undefined = gitAccount && (async request => {
    const { owner } = await openLentConnectedAccounts({
      read: createRunLentConnectedAccountsReader(signIns),
      ownMachine: machineAdmission.actorAccountId === machineAdmission.custodianAccountId,
      requesterAccountId: machineAdmission.actorAccountId,
      connectedServices: { v: 2, bindingsByServiceId: {
        [buildQualifiedPluginContributionKey(gitAccount.service)]: {
          source: 'connected', selection: 'profile', profileId: gitAccount.accountId,
        },
      } },
      reloadController: pluginReloadController,
    });
    return await owner.prepareOperationSelection(request);
  });
  const clone = () => materializeProjectCheckout({
    materialization, selector: source.selector, requesterIdentity, signal,
    ...(gitAccount ? { cloneAccountSelection: { account: gitAccount, operationId: runId } } : {}),
  });
  return await (gitAccount || materialization.gitHubApp
    ? runWithAdmittedScmRequesterCredentials(null, clone, prepareOperationSelection)
    : runWithPublicScmRepositoryRead(clone));
}

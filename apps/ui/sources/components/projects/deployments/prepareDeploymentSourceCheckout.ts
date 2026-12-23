import type { DeploymentEnvironmentDetailV1, DeploymentSourceMethodV1 } from '@happier-dev/deployments/contracts/v1';
import { resolveDeploymentSourceMethodV1 } from '@happier-dev/deployments/contracts/v1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { isProjectWorkspaceSyncOpenActionV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { OpenProjectInputV1Schema, OpenProjectRefusalV1Schema, OpenProjectResultV1Schema, projectOpenProjectRefusalV1, type OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { projectDeploymentCheckoutDestinationOccupiedV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { readDeploymentRefusalRecoveryText } from './deploymentRecoveryText';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { selectSourceCheckoutWorkspaceRefs } from '@/sync/domains/workspaces/workspaceRefs';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { HappyError } from '@/utils/errors/errors';
import { buildProjectOpenDraft, buildProjectOpenInput, suggestProjectOpenDestination, type ProjectOpenChoiceState } from '../activation/projectOpenChoices';

export type DeploymentCheckoutLocationRequest = Readonly<{
  input: OpenProjectInputV1;
  title: string;
  createdResourceName?: string;
}>;
type CheckoutInteraction = Readonly<{
  confirm: NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>;
  chooseLocation: (request: DeploymentCheckoutLocationRequest) => Promise<OpenProjectInputV1 | null>;
  createdResourceName?: string;
}>;

/** The app's Deploy gesture prepares its Source through Open's ordinary destination review, never deploy authority. */
/**
 * What the checkout preparation reads of an Environment: its definition, its controller and its runtime target's source
 * method. A saved Environment's detail is one; Deploy an app's draft states the same facts for the Environment it has
 * just created, so its one press deploys through this same preparation.
 */
export type DeploymentSourceCheckoutSubject = Readonly<{
  content: Readonly<{ definition: Readonly<{ kind: 'repository'; ref: string }>
    | Readonly<{ kind: Exclude<NonNullable<DeploymentEnvironmentDetailV1['content']>['definition']['kind'], 'repository'> }> }> | null;
  environment: Pick<DeploymentEnvironmentDetailV1['environment'], 'controllerMachineId' | 'runtimeTargetLinkId'>;
  targetLinks: ReadonlyArray<Readonly<{
    targetLink: Readonly<{ id: string; source: Readonly<{ kind: DeploymentEnvironmentDetailV1['targetLinks'][number]['targetLink']['source']['kind'] }> }>;
    content?: Readonly<{ sourceMethod?: DeploymentSourceMethodV1 }> | null;
  }>>;
}>;

export async function prepareDeploymentSourceCheckout(
  lifetime: ServerAccountScopeLifetime,
  detail: DeploymentSourceCheckoutSubject,
  resolveSource: () => Promise<ProjectSourceV1 | null>,
  sourceMethod?: DeploymentSourceMethodV1,
  interaction?: CheckoutInteraction,
): Promise<void> {
  if (detail.content?.definition.kind !== 'repository') return;
  const machineId = detail.environment.controllerMachineId;
  if (machineId === null) return;
  const target = detail.targetLinks.find(row => row.targetLink.id === detail.environment.runtimeTargetLinkId);
  if (target?.targetLink.source.kind === 'plugin' && resolveDeploymentSourceMethodV1({
    explicit: sourceMethod, recorded: target.content?.sourceMethod,
  }) === 'gitIntegration') return;
  const source = await resolveSource();
  if (!lifetime.isCurrent()) throw new HappyError('action_account_scope_changed', false, { code: 'action_account_scope_changed' });
  const account = await captureLazyActionAccountContext(lifetime.scope.serverId);
  try {
    const hasMatchingCheckout = (checkouts: readonly WorkspaceRefV1[]) => source !== null
      && selectSourceCheckoutWorkspaceRefs(checkouts, source.id, lifetime.scope.serverId)
        .some(ref => ref.machineId === machineId && ref.source?.revision === source.revision);
    // A CLI Open can register the exact checkout before its update reaches this app's held rows.
    const { workspaceRefs: checkouts } = await createUiProjectAccountRowsClient(account).read(undefined,
      rows => source === null || hasMatchingCheckout(rows.workspaceRefs));
    if (hasMatchingCheckout(checkouts)) return;
    if (!source?.repository) throw new HappyError('deployment_source_unavailable', false, { code: 'deployment_source_unavailable' });
    const machineHomeDir = resolveServerScopedMachine(storage.getState(), lifetime.scope.serverId, machineId)?.metadata?.homeDir ?? null;
    const choice: ProjectOpenChoiceState = {
      serverId: lifetime.scope.serverId, machineId, machineHomeDir,
      subject: { kind: 'source', source }, ref: detail.content.definition.ref, use: 'clone',
      branch: '', destination: '', checkouts,
    };
    const input = buildProjectOpenInput(buildProjectOpenDraft({ ...choice, destination: suggestProjectOpenDestination(choice) }), checkouts);
    if (!input) throw new HappyError('invalid_parameters', false, { code: 'invalid_parameters' });
    await openRepositoryCheckout(lifetime, input, interaction);
  } finally { account.dispose(); }
}

/**
 * Deploy an app's folder source: the chosen Machine's folder becomes a WorkspaceRef through Open's ordinary attach, the
 * reference a folder definition names. Open owns admission and refusals; this returns the opened workspace's id.
 */
export async function openDeploymentFolderWorkspace(
  lifetime: ServerAccountScopeLifetime,
  input: Readonly<{ machineId: string; path: string }>,
): Promise<string> {
  const opened = await openThroughProjectOpen(lifetime, { serverId: lifetime.scope.serverId, machineId: input.machineId,
    source: { kind: 'folder', path: input.path }, materialization: { kind: 'attach' } });
  return opened.workspace.workspaceId;
}

/** Use the controller's recovery operands and let Projects Open carry its own review back to the wizard. */
export async function openDeploymentSourceCheckoutAfterRefusal(
  lifetime: ServerAccountScopeLifetime,
  failure: ActionExecuteFailure,
  controllerMachineId: string,
  interaction: CheckoutInteraction,
): Promise<boolean> {
  if (failure.errorCode !== 'deployment_source_checkout_required' || failure.effectAttempted === true) return false;
  const action = readRecord(readRecord(failure.details).nextAction);
  if (action.kind !== 'action' || typeof action.actionId !== 'string' || !isProjectWorkspaceSyncOpenActionV1(action.actionId)) return false;
  const parsed = OpenProjectInputV1Schema.safeParse(action.input);
  if (!parsed.success || parsed.data.machineId !== controllerMachineId
    || parsed.data.source.kind !== 'source' || parsed.data.materialization.kind !== 'clone') return false;
  await openRepositoryCheckout(lifetime, parsed.data, interaction);
  return true;
}

async function openRepositoryCheckout(lifetime: ServerAccountScopeLifetime, initial: OpenProjectInputV1,
  interaction?: CheckoutInteraction): Promise<void> {
  let input = initial;
  for (;;) {
    try {
      await openThroughProjectOpen(lifetime, input, interaction?.confirm);
      return;
    } catch (error) {
      if (!interaction || !(error instanceof HappyError) || !error.code) throw error;
      const recovery = readDeploymentRefusalRecoveryText(error.code, error.details);
      const checkout = recovery?.nextAction.openProject;
      if (!checkout) throw error;
      const replacement = await interaction.chooseLocation({ input: checkout, title: recovery.nextAction.label,
        ...(interaction.createdResourceName ? { createdResourceName: interaction.createdResourceName } : {}) });
      if (!replacement) throw new HappyError('approval_canceled', false, { code: 'approval_canceled', effectAttempted: false });
      input = replacement;
    }
  }
}

async function openThroughProjectOpen(lifetime: ServerAccountScopeLifetime, input: OpenProjectInputV1,
  presentUserActionConfirmation?: ActionExecutorDeps['presentUserActionConfirmation']) {
  const executed = await createFrontDoorActionExecute(undefined, { presentUserActionConfirmation })('projects.open', input, {
    surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
  });
  const refused = OpenProjectRefusalV1Schema.safeParse(executed.ok ? executed.result : executed.details);
  if (refused.success) {
    const failure = projectOpenProjectRefusalV1(refused.data);
    const code = refused.data.remediation?.kind === 'unsupported_provider' ? 'deployment_source_clone_failed' : failure.errorCode;
    const details = projectDeploymentCheckoutDestinationOccupiedV1(input, refused.data);
    throw new HappyError(code, false, { code, details, failureCause: failure.failureCause,
      effectAttempted: failure.effectAttempted, ...(!executed.ok && executed.requestId ? { requestId: executed.requestId } : {}) });
  }
  requireActionSuccess(executed, 'projects.open');
  const result = OpenProjectResultV1Schema.parse(executed.result);
  if (result.kind !== 'opened') {
    const code = result.kind === 'ambiguous' ? 'ambiguous' : 'outcome_unknown';
    throw new HappyError(code, false, { code, details: result });
  }
  return result;
}

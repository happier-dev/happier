import type { ActionSpec, SignedRootActionId } from '@happier-dev/protocol';
import { isApprovalRequestCreatedResult } from '@/cli/commands/session/shared/tryHandleApprovalRequestCreated';
import type { SessionControlExitCode } from '@/cli/output/jsonEnvelope';

export type FiniteActionOperationAddress = Readonly<{
  serverId: string;
  machineId: string;
  operationId: string;
  includeSetupReview?: true;
}>;

/** Actions whose CLI invocation can wait for a finite settlement (`--wait`). */
export function supportsFiniteActionOutcome(spec: ActionSpec | undefined): boolean {
  return spec !== undefined && (spec.operation !== undefined
    || spec.inputHints?.fields.some(field => field.path === 'waitForTerminal') === true);
}

/** Finite mode alone distinguishes an actionable hold from failure or uncertainty. */
export function finiteActionExitCode(code: string, unexpected = false): SessionControlExitCode {
  if (code === 'approval_waiting' || code === 'approval_required') return 3;
  if (code === 'machine_unavailable') return 4;
  if (['outcome_unknown', 'action_outcome_unknown', 'outcome_uncertain', 'indeterminate'].includes(code)) return 5;
  return unexpected ? 2 : 1;
}

/** Observe returned custody, never reconstruct a host from current placement. */
export async function readFiniteActionOperationAddress(
  input: unknown,
  result: unknown,
  completion?: ActionSpec['completion'],
): Promise<FiniteActionOperationAddress | null> {
  if (!result || typeof result !== 'object' || !('operation' in result)) return null;
  if (completion?.awaits === 'action_operations') {
    const { ProjectCommandActionOutputV1Schema } = await import('@happier-dev/protocol/actions/actionCompletion');
    const project = ProjectCommandActionOutputV1Schema.safeParse(result).data;
    if (project?.operation.domainRef?.kind === 'projectCommand') {
      const { operation } = project;
      if (operation.state !== 'accepted' && operation.state !== 'running') return null;
      const [address] = completion.launched(project, { serverId: project.operation.domainRef.serverId }).operations;
      if (!address) return null;
      const { serverId, machineId, operationId } = address;
      return { serverId, machineId, operationId, includeSetupReview: true };
    }
  }
  const [{ ActionOperationAddressV1Schema }, { isServerProfileHomeIdentity }] = await Promise.all([
    import('@happier-dev/protocol/actions/specs/actionOperations'),
    import('@/server/serverProfiles'),
  ]);
  const address = ActionOperationAddressV1Schema.safeParse(result.operation);
  if (!address.success || 'actionOperationId' in result && result.actionOperationId !== address.data.operationId
    || input && typeof input === 'object' && 'serverId' in input
      && (typeof input.serverId !== 'string' || !await isServerProfileHomeIdentity(input.serverId, address.data.serverId))) return null;
  return address.data;
}

/** Present only confirmed settlement. The operation transport owns all waiting. */
export async function readFiniteActionOutcome(params: Readonly<{
  actionId: SignedRootActionId;
  input: unknown;
  result: unknown;
}>): Promise<unknown> {
  const [
    { DeploymentReceiptResultV1Schema },
    { loadSignedRootActionSpecAsync },
    { ActionOperationGetV1ResponseSchema },
    { ProjectCommandActionOutputV1Schema },
    { readProjectSetupConsentHoldV1 },
    { throwCliActionFailure },
  ] = await Promise.all([
    import('@happier-dev/protocol/deployments/deploymentActionsV1'),
    import('@happier-dev/protocol/actions/actionSpecsAsync'),
    import('@happier-dev/protocol/actions/operations/v1'),
    import('@happier-dev/protocol/actions/actionCompletion'),
    import('@happier-dev/protocol/actions/projectActionFamily'),
    import('@/cli/commands/session/shared/normalizeActionExecuteResult'),
  ]);
  const refuse = (code: string, details: unknown, message: string): never =>
    throwCliActionFailure({ ok: false, errorCode: code, error: message, details });
  let data = params.result;
  if (isApprovalRequestCreatedResult(data)) {
    return refuse('approval_waiting', data, 'Action is waiting for approval. Open the approval in Happier.');
  }
  const isObservation = params.actionId === 'action.operations.get';
  const spec = isObservation ? undefined : await loadSignedRootActionSpecAsync(params.actionId);
  const observed = isObservation ? ActionOperationGetV1ResponseSchema.safeParse(data).data : undefined;
  const submitted = spec?.completion?.awaits === 'action_operations'
    ? ProjectCommandActionOutputV1Schema.safeParse(data).data?.operation : undefined;
  const operation = observed?.kind === 'found' ? observed.operation
    : submitted?.domainRef?.kind === 'projectCommand' ? submitted : undefined;
  if (isObservation) {
    if (!operation) {
      return refuse('outcome_unknown', { input: params.input },
        'Operation outcome is unavailable. Inspect the existing operation in Happier before retrying.');
    }
    const input = params.input && typeof params.input === 'object' ? params.input : {};
    if (!('operationId' in input) || operation.operationId !== input.operationId
      || 'machineId' in input && operation.scope.machineId !== input.machineId) {
      return refuse('outcome_unknown', { input: params.input }, 'Operation result does not match the requested address.');
    }
  }
  const hold = readProjectSetupConsentHoldV1(operation?.actionId ?? params.actionId, operation ? { operation } : data);
  if (operation) {
    if (operation.state === 'failed') {
      const { errorCode, error, failureCause } = operation.error!;
      return throwCliActionFailure({ ok: false, errorCode, error, details: { operation },
        ...(failureCause ? { failureCause } : {}) });
    }
    if (operation.state === 'cancelled') return refuse('cancelled', { operation }, 'Operation was cancelled.');
    if (operation.state !== 'succeeded') {
      if (hold || operation.progress?.kind === 'phase' && operation.progress.phase === 'waiting_for_approval') {
        return refuse('approval_waiting', { operation }, 'Operation is waiting for approval. Open the approval in Happier.');
      }
      return refuse('outcome_unknown', { operation }, 'Operation has not settled. Inspect the existing operation in Happier.');
    }
    if (isApprovalRequestCreatedResult(operation.result)) {
      return refuse('approval_waiting', { operation }, 'Action is waiting for approval. Open the approval in Happier.');
    }
    const action = await loadSignedRootActionSpecAsync(operation.actionId);
    if (action?.outputSchema !== DeploymentReceiptResultV1Schema) return data;
    data = operation.result;
  } else {
    if (hold) return refuse('approval_waiting', data, 'Action is waiting for approval. Open the approval in Happier.');
    if (spec?.outputSchema !== DeploymentReceiptResultV1Schema) return data;
  }
  const receipt = DeploymentReceiptResultV1Schema.safeParse(data);
  if (!receipt.success) return refuse('outcome_unknown', data, 'Deployment outcome is unavailable. Inspect its receipt in Happier before retrying.');
  if (!receipt.data.ok) return refuse(receipt.data.error, receipt.data, receipt.data.error);
  if (!('deploymentId' in receipt.data)) {
    return refuse('outcome_unknown', receipt.data, 'Deployment is pending. Inspect its operation in Happier before retrying.');
  }
  switch (receipt.data.state) {
    case 'succeeded':
    case 'running_unverified': return data;
    case 'failed': return refuse('deployment_failed', receipt.data, 'Deployment failed.');
    case 'cancelled': return refuse('cancelled', receipt.data, 'Deployment was cancelled.');
    default: return refuse('outcome_unknown', receipt.data,
      'Deployment has no confirmed settled result. Inspect its receipt in Happier before retrying.');
  }
}

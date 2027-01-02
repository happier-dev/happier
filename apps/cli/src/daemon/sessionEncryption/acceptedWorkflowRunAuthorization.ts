import type { ActionExecutorContext } from '@happier-dev/protocol';
import { readAdmittedLimitedTokenReviewWorkflowV1 } from '@happier-dev/protocol/actions/executor/hostRootInputCredentialAction';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

/**
 * Steps of an accepted Workflow Run act under the Run's stored root authority, which by design carries
 * only sealed requester custody and no unsealed Account material (`WorkflowAcceptedAuthorizationV1Schema`). The Run's acceptance
 * admitted them, so the per-call API-token custody rule does not re-decide them.
 */
const acceptedWorkflowRunAuthorizations = new WeakMap<object, string>();

/** Registers the accepted Run's stored root as admitted by the Run `runId`; returns it unchanged. */
export function admitAcceptedWorkflowRunAuthorization<T extends object | undefined>(authorization: T, runId: string): T {
  if (authorization) acceptedWorkflowRunAuthorizations.set(authorization, runId);
  return authorization;
}

/** An approved step works with its own copy of the Run's root. The copy stays admitted by the same Run. */
export function retainAcceptedWorkflowRunAuthorization(root: object | undefined, stepRoot: object | undefined): void {
  const runId = root && acceptedWorkflowRunAuthorizations.get(root);
  if (runId && stepRoot) acceptedWorkflowRunAuthorizations.set(stepRoot, runId);
}

export function readAcceptedLimitedTokenReviewWorkflow(context: ActionExecutorContext) {
  const root = context.externalActionExecutionAuthorization;
  const caller = context.actionCaller;
  if (!root || caller?.kind !== 'workflowRun' || acceptedWorkflowRunAuthorizations.get(root) !== caller.runId) return;
  return readAdmittedLimitedTokenReviewWorkflowV1(context)?.binding;
}

export function readAcceptedSealedReviewWorkflow(context: ActionExecutorContext) {
  const binding = readAcceptedLimitedTokenReviewWorkflow(context);
  return binding?.accountEncryptionMode === 'e2ee' ? binding : undefined;
}

export function isAcceptedWorkflowRunAuthorization(authorization: object): boolean {
  return acceptedWorkflowRunAuthorizations.has(authorization);
}

/** The Run a step's request to Home names, so that Home can see that it is still active. */
export function readAcceptedWorkflowRunId(authorization: ExternalActionExecutionAuthorizationV1): string | undefined {
  return authorization.binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
    ? acceptedWorkflowRunAuthorizations.get(authorization) : undefined;
}

/**
 * Steps of an accepted Workflow Run act under the Run's stored root authority, which by design carries
 * only sealed requester custody and no unsealed Account material (`WorkflowAcceptedAuthorizationV1Schema`). The Run's acceptance
 * admitted them, so the per-call API-token custody rule does not re-decide them.
 */
const acceptedWorkflowRunAuthorizations = new WeakSet<object>();

/** Registers the accepted Run's stored root as admitted by that Run; returns it unchanged. */
export function admitAcceptedWorkflowRunAuthorization<T extends object | undefined>(authorization: T): T {
  if (authorization) acceptedWorkflowRunAuthorizations.add(authorization);
  return authorization;
}

export function isAcceptedWorkflowRunAuthorization(authorization: object): boolean {
  return acceptedWorkflowRunAuthorizations.has(authorization);
}

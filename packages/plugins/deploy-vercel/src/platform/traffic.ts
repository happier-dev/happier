import { readDeploymentPlatformKeyRefusalV1 } from '@happier-dev/plugin-sdk';
import { type VercelRoleInput } from './selection.js';
import { projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { PluginError, isPluginError, type DeploymentTargetRoleFailureV1, type DeploymentTargetObserveInputV1, type DeploymentTargetRollbackInputV1,
  type DeploymentTargetRoleResultV1 } from '@happier-dev/plugin-sdk';
import { createVercelDeployment, observeVercelDeployment, requestVercelDeployment, readVercelProjectTraffic, readVercelServingTarget, requestVercelTrafficChange,
  type VercelPlatformContext } from './operations.js';
import type { HttpResponse } from '@happier-dev/plugin-sdk/http';
import { projectVercelDeploymentAddresses } from './addresses.js';

type Operation = 'promote' | 'rollback';
type Selection = Pick<DeploymentTargetObserveInputV1, 'providerIdentity' | 'providerDeploymentId'>;
const fail = (code: DeploymentTargetRoleFailureV1['code'], phase: DeploymentTargetRoleFailureV1['phase'] = 'observe',
  cause?: Readonly<{ error: unknown }>): never => {
  const error = new PluginError({ code, retryable: false, details: { phase },
    ...(cause || code === 'deployment_unavailable'
      ? { failureCause: projectActionFailureCauseV1(cause ? cause.error : { code }, 'deployment.vercel.traffic') } : {}) });
  throw code === 'deployment_unavailable' ? withActionFailureDiagnostic(error, { phase: 'deployment.vercel.traffic', causeKind: 'not_found' }) : error;
};
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }

async function readTrafficResponse(read: () => Promise<HttpResponse>, context: VercelPlatformContext, phase: 'observe' | 'send') {
  let response: HttpResponse;
  try { response = await read(); }
  catch (error) {
    context.signal.throwIfAborted();
    if (isPluginError(error)) throw error;
    return fail('provider_request_failed', phase, { error });
  }
  if (response.status < 200 || response.status >= 300) return fail(readDeploymentPlatformKeyRefusalV1(response.status) ?? (response.status === 404 ? 'deployment_unavailable' : 'provider_request_failed'), phase,
    { error: { name: 'Error', status: response.status } });
  return response;
}

/** Production traffic settles from the alias job or the project's current production target.
 * openapi.vercel.sh requestPromote (v10), requestRollback (v1), getProject (v9), inspected 2026-11-10.
 * An exact deployment read can confirm alias assignment for the current Production rebuild.
 */
export async function observeVercelTraffic(input: Selection, operation: Operation, context: VercelPlatformContext): Promise<DeploymentTargetRoleResultV1> {
  if (!input.providerDeploymentId) return fail('outcome_unknown');
  const { job, production } = await readVercelProjectTraffic(input.providerIdentity, context);
  let state: DeploymentTargetRoleResultV1['state'] = 'outcome_unknown';
  if (object(job) && job.type === operation && job.toDeploymentId === input.providerDeploymentId) {
    switch (job.jobStatus) {
      case 'pending': state = 'queued'; break;
      case 'in-progress': state = 'running'; break;
      case 'succeeded': state = 'succeeded'; break;
      case 'failed': state = 'failed'; break;
    }
  }
  // Vercel can clear lastAliasRequest once the job completes (live, 2026-11-15). The project's current
  // production target, with its aliases assigned and no alias error, is then the settled traffic fact.
  const currentProduction = production?.id === input.providerDeploymentId ? production : null;
  if (state === 'outcome_unknown' && readVercelServingTarget(production, input.providerDeploymentId)) state = 'succeeded';
  if (state === 'outcome_unknown' && operation === 'promote') {
    const deployment = await observeVercelDeployment(input, context, { promotion: true });
    if ('code' in deployment) return { v: 1, state, providerDeploymentId: input.providerDeploymentId, observedAtMs: context.now(),
      failureCause: projectActionFailureCauseV1(deployment, 'deployment.vercel.traffic') };
    if (deployment.state !== 'outcome_unknown'
      && (deployment.state !== 'succeeded' || (currentProduction && currentProduction.aliasError == null))) return deployment;
  }
  return { v: 1, state, providerDeploymentId: input.providerDeploymentId, observedAtMs: context.now(),
    ...(state === 'succeeded' && currentProduction ? projectVercelDeploymentAddresses(currentProduction, true) : {}) };
}

export async function changeVercelTraffic(input: VercelRoleInput<DeploymentTargetRollbackInputV1>, operation: Operation, context: VercelPlatformContext)
  : Promise<DeploymentTargetRoleResultV1 | DeploymentTargetRoleFailureV1> {
  context.signal.throwIfAborted();
  if (input.providerEnvironment.selection.kind !== 'production') return fail('unsupported_action', 'admission');
  if (input.providerDeploymentId) return observeVercelTraffic(input, operation, context);
  const providerDeploymentId = input.priorDeployment.providerDeploymentId;
  if (operation === 'promote') {
    const response = await readTrafficResponse(() => requestVercelDeployment(input.providerIdentity, providerDeploymentId, context), context, 'send');
    let source: unknown;
    try { source = JSON.parse(new TextDecoder().decode(response.body)); } catch { return fail('provider_response_invalid', 'send'); }
    if (!object(source) || source.id !== providerDeploymentId || source.projectId !== input.providerIdentity.providerResourceId) {
      return fail('provider_response_invalid', 'send');
    }
    // Vercel's CLI uses v13 deployment creation for Preview and v10 alias promotion for Production.
    if (source.target !== 'production') {
      if (typeof source.name !== 'string' || source.name.trim().length === 0) return fail('provider_response_invalid', 'send');
      const deployment = await createVercelDeployment({ providerIdentity: input.providerIdentity,
        providerEnvironment: input.providerEnvironment, projectName: source.name },
        { deploymentId: providerDeploymentId, meta: { action: 'promote' } }, context);
      if ('code' in deployment) return deployment;
      // Persist the returned native id even when the build is already READY. Traffic still needs observation.
      return deployment.state === 'succeeded' ? { ...deployment, state: 'running' } : deployment;
    }
  }
  try {
    const response = await requestVercelTrafficChange(input.providerIdentity, operation, providerDeploymentId, context);
    if ('code' in response) return response;
  } catch (error) {
    const cause = isPluginError(error) ? error.data.failureCause : undefined;
    if (operation !== 'rollback' || cause?.httpStatus !== 422 || cause.errorCode !== 'unprocessable_entity') throw error;
    // A refused rollback can already be satisfied by an external promotion.
    const traffic = await readVercelProjectTraffic(input.providerIdentity, context).catch(() => null);
    const target = readVercelServingTarget(traffic?.production ?? null, providerDeploymentId);
    if (!target) throw error;
    return { v: 1, state: 'succeeded', providerDeploymentId, observedAtMs: context.now(),
      ...projectVercelDeploymentAddresses(target, true) };
  }
  // The write was acknowledged. A failed following read must retain the exact native id for recovery.
  try { return await observeVercelTraffic({ ...input, providerDeploymentId }, operation, context); }
  catch (error) {
    return { v: 1, state: 'outcome_unknown', providerDeploymentId, observedAtMs: context.now(),
      failureCause: projectActionFailureCauseV1(error, 'deployment.vercel.traffic') };
  }
}

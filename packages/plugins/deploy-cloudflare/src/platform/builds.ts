import { isPluginError, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentTargetRoleFailureV1, DeploymentTargetRoleResultV1 } from '@happier-dev/plugin-sdk';
import { isObject } from '../connectedAccounts/probe.js';
import { failure, type DeploymentContext } from './deploymentHttp.js';

type ServingProof = (buildId: string, build: Readonly<Record<string, unknown>>) => Promise<boolean | DeploymentTargetRoleFailureV1>;

/** Workers and native Previews share Builds state, but each product owns proof
 * that a successful build is actually serving its exact deployment scope. */
export async function observeBuild(value: unknown, context: DeploymentContext,
  phase: DeploymentTargetRoleFailureV1['phase'], expectedId: string | undefined,
  serving: ServingProof,
): Promise<DeploymentTargetRoleResultV1 | DeploymentTargetRoleFailureV1> {
  if (!isObject(value) || typeof value.build_uuid !== 'string' || value.build_uuid.trim().length === 0
    || expectedId !== undefined && value.build_uuid !== expectedId) {
    return failure(phase === 'send' || phase === 'cancel' ? 'outcome_unknown' : 'provider_response_invalid', phase);
  }
  const providerDeploymentId = value.build_uuid;
  // Native cancel supplies build_outcome without status. Identity is checked
  // once above, retaining the uncertain cancel outcome when it does not match.
  let state: DeploymentTargetRoleResultV1['state'];
  switch (phase === 'cancel' ? 'stopped' : value.status) {
    case 'queued': state = 'queued'; break;
    case 'initializing': case 'running': state = 'running'; break;
    case 'stopped':
      switch (value.build_outcome) {
        case 'fail': state = 'failed'; break;
        case 'cancelled': case 'terminated': state = 'cancelled'; break;
        case 'success': {
          // A failed follow-up read leaves the acknowledged write available for recovery.
          const unconfirmed = (error: Readonly<{ code: string }>): DeploymentTargetRoleResultV1 => {
            const failureCause = projectActionFailureCauseV1(error, 'deployment.cloudflare.observe');
            return { v: 1, state: 'outcome_unknown', providerDeploymentId, observedAtMs: context.now(),
              failureCause: { ...failureCause, errorCode: failureCause.errorCode ?? error.code } };
          };
          let proof: Awaited<ReturnType<ServingProof>>;
          try { proof = await serving(providerDeploymentId, value); }
          catch (error) {
            if (phase === 'observe' || !isPluginError(error)) throw error;
            return unconfirmed(error);
          }
          if (typeof proof !== 'boolean') return phase === 'observe' ? proof : unconfirmed(proof);
          state = proof ? 'succeeded' : 'outcome_unknown';
          break;
        }
        default: state = 'outcome_unknown';
      }
      break;
    default: return failure(phase === 'send' ? 'outcome_unknown' : 'provider_response_invalid', phase);
  }
  return { v: 1, state, providerDeploymentId, observedAtMs: context.now() };
}

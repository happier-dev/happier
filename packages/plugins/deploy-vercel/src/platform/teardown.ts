import { isPluginError, PluginError, projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { readDeploymentPlatformKeyRefusalV1, settleDeploymentTargetResourceRemovalV1, type DeploymentTargetTeardownInputV1, type DeploymentTargetRoleResultV1 } from '@happier-dev/plugin-sdk';
import type { HttpResponse } from '@happier-dev/plugin-sdk/http';
import { deleteVercelManagedPreviewDeployment, listVercelManagedPreviewDeploymentIds, requireVercelManagedPreviewBranch,
  vercelEndpoint, vercelRequest, type VercelPlatformContext } from './operations.js';
import type { VercelRoleInput } from './selection.js';
import { settleVercelPreviewVariables } from './variables.js';

type Selection = VercelRoleInput<Pick<DeploymentTargetTeardownInputV1,
  'environmentId' | 'providerIdentity' | 'providerEnvironment' | 'providerDeploymentId' | 'preparedNative' | 'previewCleanup'>>;
type Operation = readonly ['read', 'GET'] | readonly ['write', 'DELETE'];

function unknownOutcome(error: unknown, operation: Operation): never {
  const phase = `deployment.vercel.teardown.${operation[0] === 'write' ? 'send' : 'observe'}`;
  throw withActionFailureDiagnostic(new PluginError({ code: 'outcome_unknown', retryable: false,
    details: { phase: 'teardown' }, failureCause: projectActionFailureCauseV1(error, phase) }),
  { phase, causeKind: 'native_failure', error });
}

/** The existing HTTP owner supplies credentials and native causes; only this role interprets absence. */
async function requestProject(input: Selection, operation: Operation, context: VercelPlatformContext) {
  let response: HttpResponse;
  try {
    response = await vercelRequest(context, vercelEndpoint(
      `/v9/projects/${encodeURIComponent(input.providerIdentity.providerResourceId)}`,
      input.providerIdentity.providerAccountId), operation, undefined, 'teardown');
  } catch (error) {
    if (isPluginError(error)) {
      const status = error.data.failureCause?.httpStatus;
      if (status === 404) return undefined;
      if (status != null && status >= 400 && status < 500) throw error;
    }
    if (operation[0] === 'read') throw error;
    return unknownOutcome(error, operation);
  }
  if (response.status === 404) return undefined;
  if (response.status >= 200 && response.status < 300) return response;
  if (operation[0] === 'read' || (response.status >= 400 && response.status < 500)) {
    throw new PluginError({ code: readDeploymentPlatformKeyRefusalV1(response.status) ?? (response.status === 409 ? 'deployment_conflict' : 'provider_request_failed'), retryable: false,
    details: { phase: 'teardown' }, failureCause: projectActionFailureCauseV1(response,
      operation[0] === 'read' ? 'deployment.vercel.teardown.observe' : 'deployment.vercel.teardown.send') });
  }
  return unknownOutcome(response, operation);
}

function removal(input: Selection, context: VercelPlatformContext, observeOnly: boolean): Promise<DeploymentTargetRoleResultV1> {
  const cleanup = input.previewCleanup;
  const marker = input.preparedNative?.managedPreviewEnvironmentId;
  if (marker !== undefined && marker !== cleanup?.environmentId) {
    throw new PluginError({ code: 'unsupported_action', details: { reason: 'managed_preview_cleanup_scope_required' } });
  }
  if (cleanup) {
    const branch = requireVercelManagedPreviewBranch(input, cleanup.environmentId);
    const list = () => listVercelManagedPreviewDeploymentIds(input.providerIdentity, branch, cleanup.environmentId, context);
    return settleDeploymentTargetResourceRemovalV1({
      ...(observeOnly ? {} : { remove: async () => {
        const ids = await list();
        try {
          for (const id of ids) await deleteVercelManagedPreviewDeployment(input.providerIdentity, id, context);
          return await settleVercelPreviewVariables(input, cleanup.environmentId, context, false);
        } catch (error) {
          if (isPluginError(error)) throw error;
          context.signal.throwIfAborted();
          return unknownOutcome(error, ['write', 'DELETE']);
        }
      } }),
      observeAbsent: async () => (await list()).length === 0
        && await settleVercelPreviewVariables(input, cleanup.environmentId, context, true),
      now: context.now,
      providerDeploymentId: input.providerDeploymentId,
    });
  }
  return settleDeploymentTargetResourceRemovalV1({
    ...(observeOnly ? {} : { remove: async () => await requestProject(input, ['write', 'DELETE'], context) === undefined }),
    observeAbsent: async () => await requestProject(input, ['read', 'GET'], context) === undefined,
    now: context.now,
    providerDeploymentId: input.providerDeploymentId,
  });
}

/** Read the admitted scope; the host owns recovery and decides when to observe again. */
export async function observeVercelTeardown(input: Selection, context: VercelPlatformContext): Promise<DeploymentTargetRoleResultV1> {
  return removal(input, context, true);
}

/**
 * DELETE /v9/projects/{idOrName} acknowledges removal with 204. Require GET 404 as proof;
 * an already-404 DELETE also proves absence. Never retry an ambiguous mutation.
 * https://vercel.com/docs/rest-api/projects/delete-a-project (inspected 2026-11-15)
 */
export async function teardownVercelTarget(input: Selection, context: VercelPlatformContext): Promise<DeploymentTargetRoleResultV1> {
  context.signal.throwIfAborted();
  return removal(input, context, false);
}

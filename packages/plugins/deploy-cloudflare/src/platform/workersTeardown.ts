import { PluginError, settleDeploymentTargetResourceRemovalV1, type DeploymentTargetTeardownInputV1, type DeploymentTargetRoleResultV1 } from '@happier-dev/plugin-sdk';
import { requestTeardownResource, type DeploymentContext } from './deploymentHttp.js';
import { type CloudflareRoleInput, type WorkerSelection } from './targetSelection.js';
import { removeWorkerTelemetryDestinations } from './variables.js';

type Selection = Pick<CloudflareRoleInput<DeploymentTargetTeardownInputV1, WorkerSelection>, 'providerIdentity' | 'providerEnvironment' | 'preparedNative' | 'targetLinkId' | 'ownedTelemetryDestinations'>;

/** Native Worker IDs survive renames. A Preview has its own identity and never
 * selects the parent Worker or its shared routes/domains for removal.
 * https://developers.cloudflare.com/api/resources/workers/subresources/beta/subresources/workers/methods/delete/
 * GET uses the same resource path. Worker and Preview ID operands and ACKs:
 * cloudflare/api-schemas 8b1a451819bc546d410e41cca71a86bcc2779808,
 * openapi.json (checked 2026-11-15). Legacy scripts.tag is that immutable
 * Worker ID (also named "Worker script tag (worker ID)" by Spectrum's API).
 */
function resourcePath(input: Selection): string {
  const root = `/workers/workers/${encodeURIComponent(input.providerIdentity.providerResourceId)}`;
  if (input.providerEnvironment.selection.kind === 'script') return root;
  const previewId = input.preparedNative?.previewId;
  if (!previewId) throw new PluginError({ code: 'deployment_content_unavailable', details: { phase: 'teardown' } });
  return `${root}/previews/${encodeURIComponent(previewId)}`;
}

/** Observation is read-only recovery; no retry or DELETE replay. Deleting a
 * Worker does not remove its Workers Builds trigger, so an owned trigger is
 * deleted explicitly (treating 404 as idempotent) while preserving the shared
 * repo connection. No Account inventory is swept.
 */
export async function teardownWorker(input: Selection, context: DeploymentContext, observeOnly = false): Promise<DeploymentTargetRoleResultV1> {
  const path = resourcePath(input);
  const accountId = input.providerIdentity.providerAccountId;
  const triggerUuid = input.providerEnvironment.selection.kind === 'script'
    ? input.preparedNative?.triggerUuid?.trim() || undefined
    : undefined;
  return settleDeploymentTargetResourceRemovalV1({
    ...(observeOnly ? {} : { remove: async () => {
      const { failures: [failure] } = await removeWorkerTelemetryDestinations(context, accountId, input.targetLinkId, input.ownedTelemetryDestinations ?? []);
      if (failure) throw new PluginError({ code: failure.code, retryable: false });
      if (triggerUuid) {
        // https://developers.cloudflare.com/api/resources/workers_builds/subresources/triggers/methods/delete/
        await requestTeardownResource(context, accountId, `/builds/triggers/${encodeURIComponent(triggerUuid)}`, ['write', 'DELETE']);
      }
      return (await requestTeardownResource(context, accountId, path, ['write', 'DELETE'])).kind === 'absent';
    } }),
    observeAbsent: async () => (await requestTeardownResource(context, accountId, path, ['read', 'GET'])).kind === 'absent',
    now: context.now,
  });
}

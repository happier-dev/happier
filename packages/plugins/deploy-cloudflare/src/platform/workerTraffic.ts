import { DeploymentTargetRoleInputProtocolSchemasV1 as inputs, DeploymentTargetRoleResultV1ProtocolSchema as output,
  type DeploymentTargetRollbackInputV1, type DeploymentTargetRoleResultV1, type DeploymentTargetRoleFailureV1, type JsonValue } from '@happier-dev/plugin-sdk';
import { isObject } from '../connectedAccounts/probe.js';
import { request, failure, type CloudflareAccountIo, type DeploymentContext } from './deploymentHttp.js';
import { uploadedWorkerReference, uploadedWorkerVersion, readWorkerVersionsForBuild, withWorkerAddress } from './workers.js';
import { isUploadedPreviewReference } from './previewDeploy.js';
import { workersAddressCommon, workersIo, workersResult } from './workersActions.js';
import { cloudflareRoleSchema, type CloudflareRoleInput, type WorkerSelection } from './targetSelection.js';

type Outcome = DeploymentTargetRoleResultV1 | DeploymentTargetRoleFailureV1;

/** A Git receipt names a Build, not a version. Resolve only a unique deployable version of that exact script.
 * Versions deployable=true returns the deployable inventory without pagination.
 * Official Cloudflare versions.list, workers_builds.get_builds_by_version, deployments.create; inspected 2026-11-10.
 */
async function changeTraffic(input: CloudflareRoleInput<DeploymentTargetRollbackInputV1, WorkerSelection>, context: DeploymentContext): Promise<Outcome> {
  if (input.providerEnvironment.selection.kind !== 'script') return failure('unsupported_action', 'admission');
  const accountId = input.providerIdentity.providerAccountId;
  const scriptRoot = `/workers/scripts/${encodeURIComponent(input.providerEnvironment.selection.scriptName)}`;
  const priorId = input.priorDeployment.providerDeploymentId;
  if (isUploadedPreviewReference(priorId)) return failure('unsupported_action', 'admission');
  let versionId = uploadedWorkerVersion(priorId);
  if (!versionId) {
    const reply = await request(context, accountId, `${scriptRoot}/versions?deployable=true`, 'observe');
    if ('code' in reply) return reply;
    if (!isObject(reply.value) || !Array.isArray(reply.value.items)) return failure('provider_response_invalid', 'observe');
    const versionIds: string[] = [];
    for (const version of reply.value.items) {
      if (!isObject(version) || typeof version.id !== 'string' || !version.id) return failure('provider_response_invalid', 'observe');
      versionIds.push(version.id);
    }
    const matches = await readWorkerVersionsForBuild(accountId, versionIds, priorId, context);
    if ('code' in matches) return matches;
    if (matches.length > 1) return failure('deployment_conflict', 'admission');
    [versionId] = matches;
    if (!versionId) return failure('deployment_unavailable', 'admission');
  }
  const providerDeploymentId = uploadedWorkerReference(versionId);
  // Do not force past Cloudflare's changed-secret/binding refusal.
  const reply = await request(context, accountId, `${scriptRoot}/deployments`, 'send', ['write', 'POST'],
    { strategy: 'percentage', versions: [{ version_id: versionId, percentage: 100 }] });
  if ('code' in reply) return reply;
  const value = reply.value;
  const confirmed = isObject(value) && typeof value.id === 'string' && value.id.length > 0 && value.strategy === 'percentage'
    && Array.isArray(value.versions) && value.versions.length === 1 && isObject(value.versions[0])
    && value.versions[0].version_id === versionId && value.versions[0].percentage === 100;
  const result: DeploymentTargetRoleResultV1 = { v: 1, state: confirmed ? 'succeeded' : 'outcome_unknown',
    providerDeploymentId, observedAtMs: context.now() };
  return confirmed ? withWorkerAddress(result, input, context) : result;
}

export const workerTrafficActions = {
  'workers-promote': { ...workersAddressCommon, title: { key: 'bundledPlugins.deployCloudflare.text.promoteTheSelectedCloudflareWorkerVersion', fallback: 'Promote the selected Cloudflare Worker version' }, dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: { key: 'bundledPlugins.deployCloudflare.text.sendAllTrafficToThisCloudflareWorkerQuestion', fallback: 'Send all traffic to this Cloudflare Worker version?' } }, inputSchema: cloudflareRoleSchema(inputs.promote.jsonSchema, 'workers'), resultSchema: output.jsonSchema,
    run: async (raw: JsonValue, context: CloudflareAccountIo) => workersResult(await changeTraffic(raw as unknown as CloudflareRoleInput<DeploymentTargetRollbackInputV1, WorkerSelection>, workersIo(context))) },
  'workers-rollback': { ...workersAddressCommon, title: { key: 'bundledPlugins.deployCloudflare.text.restoreTheSelectedCloudflareWorkerVersion', fallback: 'Restore the selected Cloudflare Worker version' }, dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: { key: 'bundledPlugins.deployCloudflare.text.restoreAllTrafficToThisCloudflareWorkerQuestion', fallback: 'Restore all traffic to this Cloudflare Worker version?' } }, inputSchema: cloudflareRoleSchema(inputs.rollback.jsonSchema, 'workers'), resultSchema: output.jsonSchema,
    run: async (raw: JsonValue, context: CloudflareAccountIo) => workersResult(await changeTraffic(raw as unknown as CloudflareRoleInput<DeploymentTargetRollbackInputV1, WorkerSelection>, workersIo(context))) },
} as const;

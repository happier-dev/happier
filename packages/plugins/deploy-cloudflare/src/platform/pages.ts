import { DeploymentTargetFindPreviewResultV1ProtocolSchema, DeploymentTargetRoleResultV1ProtocolSchema,
  type DeploymentTargetFindPreviewInputV1, type DeploymentTargetFindPreviewMatchV1, type DeploymentTargetFindPreviewResultV1, type DeploymentTargetObserveInputV1,
  type DeploymentTargetRoleResultV1, type DeploymentTargetRoleFailureV1 } from '@happier-dev/plugin-sdk';
import { isObject } from '../connectedAccounts/probe.js';
import { failure, request, type DeploymentContext } from './deploymentHttp.js';
import type { CloudflareRoleInput, PagesSelection } from './targetSelection.js';

type PagesObservation = Pick<CloudflareRoleInput<DeploymentTargetObserveInputV1, PagesSelection>,
  'providerIdentity' | 'providerEnvironment' | 'preparedNative' | 'providerDeploymentId' | 'operation'>
  & Partial<Pick<DeploymentTargetObserveInputV1, 'actionOperationId'>>;
type PagesFindPreviewInput = Pick<CloudflareRoleInput<DeploymentTargetFindPreviewInputV1, PagesSelection>,
  'providerIdentity' | 'preparedNative' | 'headBranch' | 'headSha' | 'pullRequests'>;

/** A compact, reserved message for direct uploads, independent of the source commit. */
export async function pagesUploadOperationMessage(actionOperationId: string): Promise<string> {
  // The Account runtime loads this file too, and it has no Node modules.
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(actionOperationId)));
  return `Happier deploy ${Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

function nextPagesDeploymentPage(info: unknown, page: number, entryCount: number): number | null | undefined {
  if (info == null) return null;
  if (!isObject(info)) return undefined;
  const { page: currentPage, total_pages: totalPages } = info;
  if (currentPage === undefined && totalPages === undefined) return null;
  if (currentPage !== page || typeof totalPages !== 'number' || !Number.isSafeInteger(totalPages) || totalPages < 0) return undefined;
  if (page >= totalPages) return null;
  return entryCount === 0 ? undefined : page + 1;
}

function pagesDeploymentState(value: Record<string, unknown>): DeploymentTargetRoleResultV1['state'] | undefined {
  if (!isObject(value.latest_stage)) return undefined;
  const stage = value.latest_stage;
  switch (value.is_skipped === true ? 'skipped' : stage.status) {
    case 'failure': return 'failed';
    case 'canceled': return 'cancelled';
    case 'skipped': return 'outcome_unknown';
    case 'success': case 'active': case 'idle':
      switch (stage.name) {
        case 'queued': return 'queued';
        case 'initialize': case 'clone_repo': case 'build': return 'running';
        case 'deploy': return stage.status === 'success' ? 'succeeded' : 'running';
        default: return 'outcome_unknown';
      }
    default: return 'outcome_unknown';
  }
}

function projectPagesPreviewMatch(matches: readonly Record<string, unknown>[]): DeploymentTargetFindPreviewMatchV1 {
  if (matches.length !== 1) return { v: 1, kind: 'unmatched' };
  const match = matches[0];
  if (typeof match.id !== 'string' || typeof match.url !== 'string') return { v: 1, kind: 'unmatched' };
  const state = pagesDeploymentState(match);
  const parsed = DeploymentTargetFindPreviewResultV1ProtocolSchema.safeParse({
    v: 1,
    kind: 'matched',
    providerDeploymentId: match.id,
    url: match.url,
    ...(state ? { state } : {}),
  });
  return parsed.success && parsed.data.kind === 'matched' ? parsed.data : { v: 1, kind: 'unmatched' };
}

/** Read-only single or keyed-batch branch + commit SHA preview lookup via GET /pages/projects/:project_name/deployments with pagination completeness. */
export async function findPagesPreviewDeployment(input: PagesFindPreviewInput, context: DeploymentContext)
  : Promise<DeploymentTargetFindPreviewResultV1 | DeploymentTargetRoleFailureV1> {
  if (!input.preparedNative) return failure('deployment_content_unavailable', 'observe');
  const isBatch = input.pullRequests !== undefined;
  const targets = isBatch
    ? input.pullRequests!.map(ref => ({
      key: ref.key,
      expectedBranch: ref.headBranch ?? null,
      expectedSha: ref.headSha === undefined ? null : ref.headSha.toLowerCase(),
      matches: [] as Record<string, unknown>[],
    }))
    : [{
      key: '__single__',
      expectedBranch: input.headBranch ?? null,
      expectedSha: input.headSha === undefined ? null : input.headSha.toLowerCase(),
      matches: [] as Record<string, unknown>[],
    }];

  const eligible = targets.filter(target => target.expectedBranch !== null && target.expectedSha !== null);
  if (eligible.length === 0) {
    if (!isBatch) return { v: 1, kind: 'unmatched' };
    return {
      v: 1,
      kind: 'batch',
      results: targets.map(target => ({ key: target.key, result: { v: 1, kind: 'unmatched' as const } })),
    };
  }

  const basePath = `/pages/projects/${encodeURIComponent(input.preparedNative.projectName)}/deployments`;
  let page = 1;
  let failedClosed = false;

  while (true) {
    const path = page === 1 ? basePath : `${basePath}?page=${page}`;
    const reply = await request(context, input.providerIdentity.providerAccountId, path, 'observe');
    if ('code' in reply) return reply;
    if (!Array.isArray(reply.value)) return failure('provider_response_invalid', 'observe');

    for (const deployment of reply.value) {
      if (!isObject(deployment) || deployment.environment !== 'preview') continue;
      if (!isObject(deployment.deployment_trigger) || !isObject(deployment.deployment_trigger.metadata)) continue;
      const { branch, commit_hash: commitHash } = deployment.deployment_trigger.metadata;
      if (typeof branch !== 'string' || typeof commitHash !== 'string') continue;
      const sha = commitHash.toLowerCase();
      for (const target of eligible) {
        if (target.matches.length > 1) continue;
        if (target.expectedBranch === branch && target.expectedSha === sha) {
          target.matches.push(deployment);
        }
      }
    }

    if (eligible.every(target => target.matches.length > 1)) break;

    const next = nextPagesDeploymentPage(reply.resultInfo, page, reply.value.length);
    if (next === undefined) { failedClosed = true; break; }
    if (next === null) break;
    page = next;
  }

  if (!isBatch) {
    return failedClosed ? { v: 1, kind: 'unmatched' } : projectPagesPreviewMatch(targets[0].matches);
  }
  return {
    v: 1,
    kind: 'batch',
    results: targets.map(target => ({
      key: target.key,
      result: failedClosed || target.expectedBranch === null || target.expectedSha === null
        ? { v: 1, kind: 'unmatched' as const }
        : projectPagesPreviewMatch(target.matches),
    })),
  };
}

/** Pages lists the direct upload's commit_message verbatim in deployment_trigger.metadata. */
async function recoverPagesDeployment(input: PagesObservation & { actionOperationId: string }, path: string, context: DeploymentContext)
  : Promise<DeploymentTargetRoleResultV1 | DeploymentTargetRoleFailureV1> {
  const message = await pagesUploadOperationMessage(input.actionOperationId);
  let page = 1;
  let match: (Record<string, unknown> & { id: string }) | undefined;
  for (;;) {
    const reply = await request(context, input.providerIdentity.providerAccountId, page === 1 ? path : `${path}?page=${page}`, 'observe');
    if ('code' in reply) return reply;
    if (!Array.isArray(reply.value)) return failure('provider_response_invalid', 'observe');
    for (const value of reply.value) {
      if (!isObject(value) || value.project_id !== input.providerIdentity.providerResourceId
        || value.environment !== input.providerEnvironment.selection.kind
        || !isObject(value.deployment_trigger) || !isObject(value.deployment_trigger.metadata)
        || value.deployment_trigger.metadata.commit_message !== message) continue;
      if (typeof value.id !== 'string' || (match && match.id !== value.id)) return failure('outcome_unknown', 'observe');
      match = { ...value, id: value.id };
    }
    const next = nextPagesDeploymentPage(reply.resultInfo, page, reply.value.length);
    if (next === undefined) return failure('outcome_unknown', 'observe');
    if (next === null) return match ? pagesDeploymentResult(match, { ...input, providerDeploymentId: match.id }, context, 'observe')
      : failure('outcome_unknown', 'observe');
    page = next;
  }
}

/** Observe by retained ID or recover a direct upload from its exact create marker.
 * https://developers.cloudflare.com/api/resources/pages/subresources/projects/subresources/deployments/methods/get/
 */
export async function observePagesDeployment(input: PagesObservation, context: DeploymentContext): Promise<DeploymentTargetRoleResultV1 | DeploymentTargetRoleFailureV1> {
  if (!input.preparedNative) return failure('deployment_content_unavailable', 'observe');
  const path = `/pages/projects/${encodeURIComponent(input.preparedNative.projectName)}/deployments`;
  if (!input.providerDeploymentId) {
    return input.operation === 'deploy' && input.actionOperationId
      ? recoverPagesDeployment({ ...input, actionOperationId: input.actionOperationId }, path, context)
      : failure('outcome_unknown', 'observe');
  }
  const reply = await request(context, input.providerIdentity.providerAccountId,
    `${path}/${encodeURIComponent(input.providerDeploymentId)}`, 'observe');
  if ('code' in reply) return reply;
  return pagesDeploymentResult(reply.value, input, context, 'observe');
}

export function pagesDeploymentResult(value: unknown, input: Omit<PagesObservation, 'actionOperationId' | 'operation'>, context: DeploymentContext,
  phase: DeploymentTargetRoleFailureV1['phase']): DeploymentTargetRoleResultV1 | DeploymentTargetRoleFailureV1 {
  const environment = input.providerEnvironment.selection;
  if (!isObject(value) || value.id !== input.providerDeploymentId || value.environment !== environment.kind
    || !isObject(value.latest_stage)) return failure('provider_response_invalid', phase);
  if (environment.kind === 'preview' && 'gitBranch' in environment && environment.gitBranch
    && (!isObject(value.deployment_trigger) || !isObject(value.deployment_trigger.metadata)
      || value.deployment_trigger.metadata.branch !== environment.gitBranch)) return failure('provider_response_invalid', phase);
  const state = pagesDeploymentState(value) ?? 'outcome_unknown';
  // The canonical role-result parser is also the public URL boundary; provider
  // config/secret fields never enter the projected result.
  const metadata = isObject(value.deployment_trigger) && isObject(value.deployment_trigger.metadata)
    ? value.deployment_trigger.metadata : undefined;
  const result = DeploymentTargetRoleResultV1ProtocolSchema.safeParse({ v: 1, state,
    providerDeploymentId: input.providerDeploymentId, observedAtMs: context.now(),
    ...(state === 'failed' ? { failureCause: { phase: `deployment.cloudflare.${phase}`, errorClass: 'Error',
      errorCode: 'deployment_failed', httpStatus: null,
      ...(typeof value.latest_stage.name === 'string' ? { nativeErrorCode: value.latest_stage.name } : {}),
    } } : {}),
    ...(typeof metadata?.commit_hash === 'string' && metadata.commit_hash ? { builtSha: metadata.commit_hash } : {}),
    ...(typeof value.url === 'string' ? { urls: [value.url] } : {}) });
  return result.success ? result.data : failure('provider_response_invalid', phase);
}

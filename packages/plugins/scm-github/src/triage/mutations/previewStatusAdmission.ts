import type { GithubTriageInvocationContext } from '../invocation.js';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { isPluginActionApprovalRequestCreated, type DeploymentsActionResultById } from '@happier-dev/plugin-sdk/actions';
import {
  isOwnServerPreviewTargetV1, pluginJsonValuesEqual, projectDeploymentPreviewPublicationStatusV1, projectDeploymentPreviewStateV1,
} from '@happier-dev/plugin-sdk/protocol';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/plugin-sdk/scm';

import { admitGithubEntryInvocation } from '../admission.js';
import type { GithubAdmittedInvocationV1 } from '../admission.js';
import { GITHUB_TRIAGE_DEPLOYMENT_BASE_URL_V1 } from '../configuration.js';
import { readGithubPreviewEnvironments } from '../previewEnvironments.js';
import { buildGithubEntryLocalRef } from '../identity.js';
import { parseGithubRoutingToken } from '../locator.js';
import { createGithubApiClient } from '../../observations/githubApiClient.js';
import { parseGithubRepositorySourceConfig } from '../../observations/githubProviderContracts.js';
import {
  GithubPullRequestPreviewStatusActionInputV1Schema,
  type GithubPullRequestPreviewStatusInputV1, type GithubPullRequestPreviewStatusResultV1,
} from './contracts.js';
import { publishGithubPullRequestPreviewStatus } from './previewStatus.js';

type Request = GithubPullRequestPreviewStatusInputV1;
type ReceiptRequest = Exclude<ReturnType<typeof GithubPullRequestPreviewStatusActionInputV1Schema.parse>, Request>;
type Refusal = Extract<GithubPullRequestPreviewStatusResultV1, { kind: 'refused' | 'failed' }>;
type Environment = Extract<DeploymentsActionResultById['deployments.environments.get'], { ok: true }>;
type Receipt = Extract<DeploymentsActionResultById['deployments.receipts.get'], { ok: true }>;
type PreviewDeployment = (Refusal | Readonly<{ kind: 'deployment'; environment: Environment['environment'];
  deployment: Receipt['deployment']; provenance: NonNullable<Receipt['previewStatus']>;
  servingSha: string; targetUrl: string | null;
  state: ReturnType<typeof projectDeploymentPreviewStateV1> }>) & Pick<Environment, 'controller'>;

export function readGithubPreviewPublicationStatus(preview: Extract<PreviewDeployment, { kind: 'deployment' }>): Request['status'] | null {
  return projectDeploymentPreviewPublicationStatusV1(preview.deployment, preview.targetUrl);
}

export function classifyGithubPreviewReadFailure(fallbackCode: string, requestId?: string, cause?: unknown): TriageSourceFailureV1 {
  const code = isPluginError(cause) ? cause.code : fallbackCode;
  return { class: code.endsWith('access_denied') ? 'permission' : 'unknown', code,
    ...(requestId === undefined ? {} : { requestId }) };
}

function fail(code: string, requestId?: string, cause?: unknown): Refusal {
  return { kind: 'failed', failure: classifyGithubPreviewReadFailure(code, requestId, cause) };
}

function changed(): Refusal { return { kind: 'refused', reason: 'preview_context_changed' }; }

async function readEnvironment(environmentId: string, request: Pick<Request, 'serverId'>, context: GithubTriageInvocationContext) {
  const value = await context.services.actions.execute('deployments.environments.get', {
    serverId: request.serverId, environmentId,
  }, { signal: context.signal });
  if (isPluginActionApprovalRequestCreated(value)) return fail('deployment_unavailable', context.requestId);
  if (!value.ok) return fail(value.error, context.requestId);
  return value;
}

function isEnvironment(value: Environment | Refusal): value is Environment { return 'ok' in value; }

/** Bind the Account host's exact publication evidence to the selected GitHub repository and PR. */
export async function readGithubPreviewDeployment(request: Pick<Request, 'serverId' | 'environmentId'>,
  admitted: Pick<Extract<GithubAdmittedInvocationV1, { ok: true }>, 'route'> & { entryNumber?: string },
  context: GithubTriageInvocationContext): Promise<PreviewDeployment> {
  let child: Environment | Refusal;
  let receiptRaw;
  try {
    [child, receiptRaw] = await Promise.all([
      readEnvironment(request.environmentId, request, context),
      context.services.actions.execute('deployments.receipts.list', { serverId: request.serverId,
        environmentId: request.environmentId, limit: 1 }, { signal: context.signal }),
    ]);
  } catch (error) { context.signal.throwIfAborted(); return fail('deployment_unavailable', context.requestId, error); }
  if (!isEnvironment(child)) return child;
  const controller = child.controller ? { controller: child.controller } : {};
  if (isPluginActionApprovalRequestCreated(receiptRaw)) return { ...fail('deployment_unavailable', context.requestId), ...controller };
  if (!receiptRaw.ok) return { ...fail(receiptRaw.error, context.requestId), ...controller };
  const deployment = receiptRaw.items[0];
  if (!deployment) return { ...fail('deployment_unavailable', context.requestId), ...controller };
  const environment = child.environment;
  // Cleanup tombstones the ordinary Environment before its Workflow publishes
  // removal. Its retained successful receipt is still the effect authority.
  const removed = deployment.operation === 'teardown' && deployment.state === 'succeeded';
  if (environment.id !== request.environmentId || environment.serverId !== request.serverId
    || environment.purpose !== 'preview' || !removed && environment.deletedAtMs !== undefined
    || !environment.previewTemplateEnvironmentId
    || deployment.environmentId !== environment.id
    || deployment.targetLinkId !== environment.runtimeTargetLinkId) return changed();
  const link = child.targetLinks.find(value => value.id === environment.runtimeTargetLinkId && value.environmentId === environment.id);
  if (!link || link.role !== 'runtime' || !removed && (link.deletedAtMs !== undefined || link.detachedAtMs !== undefined)) return changed();
  if (!isOwnServerPreviewTargetV1(link))
    return { kind: 'refused', reason: 'provider_native_preview' };
  const { contentArtifactId } = deployment;
  if (contentArtifactId === null) return { ...fail('deployment_content_unavailable', context.requestId), ...controller };
  let template: Environment | Refusal;
  let sourceResult;
  let receipt;
  try {
    [template, sourceResult, receipt] = await Promise.all([
      readEnvironment(environment.previewTemplateEnvironmentId, request, context),
      context.services.actions.execute('projects.sources.read', { serverId: request.serverId, sourceId: environment.projectSourceId }, { signal: context.signal }),
      context.services.actions.execute('deployments.receipts.get', { serverId: request.serverId,
        environmentId: environment.id, deploymentId: deployment.id, projection: 'previewStatus' }, { signal: context.signal }),
    ]);
  } catch (error) { context.signal.throwIfAborted(); return fail('deployment_content_unavailable', context.requestId, error); }
  if (!isEnvironment(template)) return template;
  if (isPluginActionApprovalRequestCreated(sourceResult)) return fail('source_unavailable', context.requestId);
  if (!sourceResult.ok) return fail(sourceResult.error, context.requestId);
  if (isPluginActionApprovalRequestCreated(receipt)) return fail('deployment_unavailable', context.requestId);
  if (!receipt.ok) return fail(receipt.error, context.requestId);
  if (receipt.deployment.id !== deployment.id || receipt.deployment.revision !== deployment.revision
    || receipt.deployment.environmentId !== deployment.environmentId || receipt.deployment.targetLinkId !== deployment.targetLinkId) return changed();
  const provenance = receipt.previewStatus;
  if (!provenance) return changed();
  const source = sourceResult.source;
  const repository = source.repository && normalizeScmHostingRepositoryIdentity({ kind: source.repository.provider.kind,
    deployment: source.repository.provider.baseUrl, repository: source.repository.repository.nameWithOwner });
  const routeRepository = normalizeScmHostingRepositoryIdentity({ kind: 'github', deployment: GITHUB_TRIAGE_DEPLOYMENT_BASE_URL_V1,
    repository: `${admitted.route.owner}/${admitted.route.name}` });
  if (source.id !== environment.projectSourceId || source.owner === undefined || !pluginJsonValuesEqual(source.owner, environment.owner)
    || template.environment.id !== environment.previewTemplateEnvironmentId || template.environment.serverId !== request.serverId
    || template.environment.purpose !== 'standard' || template.environment.deletedAtMs !== undefined
    || template.environment.projectSourceId !== environment.projectSourceId
    || !pluginJsonValuesEqual(template.environment.owner, environment.owner)
    || provenance.templateEnvironmentId !== template.environment.id
    || provenance.runtimeTargetLinkId !== environment.previewTargetLinkId
    || provenance.pullRequestId !== environment.previewPullRequestId
    || admitted.entryNumber !== undefined && provenance.pullRequestNumber !== Number(admitted.entryNumber)
    || !repository || !routeRepository || !sameScmHostingRepositoryIdentity(provenance.repository, repository)
    || !sameScmHostingRepositoryIdentity(repository, routeRepository)) return changed();
  const templateLink = template.targetLinks.find(value => value.id === provenance.runtimeTargetLinkId);
  if (!templateLink || templateLink.environmentId !== template.environment.id || templateLink.role !== 'runtime'
    || templateLink.deletedAtMs !== undefined || templateLink.detachedAtMs !== undefined) return changed();
  if (!isOwnServerPreviewTargetV1(templateLink))
    return { kind: 'refused', reason: 'provider_native_preview' };

  const { targetUrl, deployedSha: servingSha } = provenance;
  return { kind: 'deployment' as const, environment, deployment, provenance, servingSha,
    state: projectDeploymentPreviewStateV1(deployment, targetUrl), targetUrl, ...controller };
}

/** Caller text can assert an address, but only the shared private owner supplies it. */
export async function publishGithubPullRequestPreviewStatusAction(input: unknown, context: GithubTriageInvocationContext): Promise<GithubPullRequestPreviewStatusResultV1> {
  const parsed = GithubPullRequestPreviewStatusActionInputV1Schema.safeParse(input);
  if (!parsed.success) return fail('github_mutation_input_invalid', context.requestId);
  const request = parsed.data;
  if ('sourceConfig' in request) {
    const result = await publishReceiptPreviewStatus(request, context);
    if (result.kind === 'applied') return result;
    const code = result.kind === 'refused' ? result.reason : result.kind === 'failed'
      ? result.failure.code : 'github_preview_status_outcome_uncertain';
    throw new PluginError({ code, details: result });
  }
  return publishReviewedPreviewStatus(request, context);
}

async function publishReceiptPreviewStatus(request: ReceiptRequest,
  context: GithubTriageInvocationContext): Promise<GithubPullRequestPreviewStatusResultV1> {
  let repository;
  try { repository = parseGithubRepositorySourceConfig(request.sourceConfig.repository); }
  catch { return fail('github_mutation_input_invalid', context.requestId); }
  const route = parseGithubRoutingToken(repository.nameWithOwner);
  if (!route) return changed();
  const preview = await readGithubPreviewDeployment(request, { route }, context);
  if (preview.kind !== 'deployment') return preview.kind === 'failed'
    ? { kind: preview.kind, failure: preview.failure } : { kind: preview.kind, reason: preview.reason };
  const localRef = buildGithubEntryLocalRef({ kindId: 'pull-request', repositoryId: repository.repositoryId,
    nativeItemId: String(preview.provenance.pullRequestNumber) });
  if (!localRef) return changed();
  const admitted = { ok: true as const, localRef, route, entryNumber: localRef.entryId, kindId: 'pull-request' as const,
    client: await createGithubApiClient(context, request.sourceConfig.credentialRef), signal: context.signal };
  if (preview.provenance.templateEnvironmentId !== request.templateEnvironmentId || preview.deployment.id !== request.deploymentId) return changed();
  const status = readGithubPreviewPublicationStatus(preview);
  if (status === null) return changed();
  return publishAdmittedPreview({ ...request, targetLinkId: preview.environment.runtimeTargetLinkId!,
    expectedHeadSha: preview.servingSha, status, targetUrl: status === 'ready' ? preview.targetUrl : null }, preview, admitted, context);
}

async function publishReviewedPreviewStatus(request: Request,
  context: GithubTriageInvocationContext): Promise<GithubPullRequestPreviewStatusResultV1> {
  if (request.status !== 'ready' && request.targetUrl !== null) return { kind: 'refused', reason: 'preview_url_unavailable' };
  const admitted = await admitGithubEntryInvocation({ ...request, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return { kind: 'failed', failure: admitted.failure };
  const preview = await readGithubPreviewDeployment(request, admitted, context);
  if (preview.kind !== 'deployment') return preview.kind === 'failed'
    ? { kind: preview.kind, failure: preview.failure } : { kind: preview.kind, reason: preview.reason };
  return publishAdmittedPreview(request, preview, admitted, context);
}

async function publishAdmittedPreview(request: Pick<Request, 'serverId' | 'environmentId' | 'templateEnvironmentId' | 'targetLinkId'
  | 'deploymentId' | 'expectedHeadSha' | 'status' | 'targetUrl'>, preview: Extract<PreviewDeployment, { kind: 'deployment' }>,
  admitted: Extract<GithubAdmittedInvocationV1, { ok: true }>, context: GithubTriageInvocationContext): Promise<GithubPullRequestPreviewStatusResultV1> {
  const environments = await readGithubPreviewEnvironments(request.serverId, admitted.route, preview.provenance.pullRequestId, context);
  if (!environments.ok) return fail(environments.error, context.requestId);
  if (!environments.items.some(environment => environment.id === request.environmentId)) return changed();
  if (preview.environment.previewTemplateEnvironmentId !== request.templateEnvironmentId
    || preview.environment.runtimeTargetLinkId !== request.targetLinkId || preview.deployment.id !== request.deploymentId
    || preview.servingSha !== request.expectedHeadSha) return changed();
  if (request.status === 'ready' && preview.targetUrl === null) return { kind: 'refused', reason: 'preview_url_unavailable' };
  if (readGithubPreviewPublicationStatus(preview) !== request.status) return changed();
  if (request.targetUrl !== null && request.targetUrl !== preview.targetUrl) return { kind: 'refused', reason: 'preview_url_unavailable' };
  return publishGithubPullRequestPreviewStatus({ ...request, targetUrl: request.status === 'ready' ? preview.targetUrl : null,
    localRef: admitted.localRef, route: admitted.route, templateTargetLinkId: preview.provenance.runtimeTargetLinkId },
  { client: admitted.client, now: Date.now, signal: admitted.signal });
}

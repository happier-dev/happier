import type { GithubTriageInvocationContext } from '../invocation.js';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { isPluginError, PluginError, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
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
  activeDeploymentId?: string | null;
  state: ReturnType<typeof projectDeploymentPreviewStateV1>;
  machineId?: string; health?: 'healthy' | 'unhealthy'; services?: readonly string[]; }>) & Pick<Environment, 'controller'>;

export function readGithubPreviewPublicationStatus(preview: Extract<PreviewDeployment, { kind: 'deployment' }>): Request['status'] | null {
  const { domainless, domainFailed } = preview.provenance;
  return projectDeploymentPreviewPublicationStatusV1(preview.deployment, preview.targetUrl, domainless, domainFailed);
}

export function classifyGithubPreviewReadFailure(fallbackCode: string, requestId?: string, cause?: unknown): TriageSourceFailureV1 {
  const code = isPluginError(cause) ? cause.code : fallbackCode;
  return { class: code.endsWith('access_denied') ? 'permission' : 'unknown', code,
    ...(requestId === undefined ? {} : { requestId }) };
}

function fail(code: string, requestId?: string, cause?: unknown,
  causeKind: 'not_found' | 'native_failure' | 'incomplete' = cause === undefined ? 'not_found' : 'native_failure'): Refusal {
  const result: Refusal = { kind: 'failed', failure: classifyGithubPreviewReadFailure(code, requestId, cause) };
  return code === 'deployment_unavailable' ? withActionFailureDiagnostic(result, { phase: 'deployment.github.preview.read',
    causeKind, error: cause }) : result;
}

function changed(): Refusal { return { kind: 'refused', reason: 'preview_context_changed' }; }

async function readEnvironment(environmentId: string, request: Pick<Request, 'serverId'>, context: GithubTriageInvocationContext) {
  const value = await context.services.actions.execute('deployments.environments.get', {
    serverId: request.serverId, environmentId,
  }, { signal: context.signal });
  if (isPluginActionApprovalRequestCreated(value)) return fail('deployment_unavailable', context.requestId, undefined, 'incomplete');
  if (!value.ok) return fail(value.error, context.requestId, value);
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
  if (isPluginActionApprovalRequestCreated(receiptRaw)) return Object.assign(fail('deployment_unavailable', context.requestId, undefined, 'incomplete'), controller);
  if (!receiptRaw.ok) return Object.assign(fail(receiptRaw.error, context.requestId, receiptRaw), controller);
  const deployment = receiptRaw.items[0];
  if (!deployment) return Object.assign(fail('deployment_unavailable', context.requestId), controller);
  const environment = child.environment;
  if (environment.id !== request.environmentId || environment.serverId !== request.serverId
    || environment.purpose !== 'preview' || !environment.previewTemplateEnvironmentId) return changed();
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
  if (isPluginActionApprovalRequestCreated(receipt)) return Object.assign(fail('deployment_unavailable', context.requestId, undefined, 'incomplete'), controller);
  if (!receipt.ok) return Object.assign(fail(receipt.error, context.requestId, receipt), controller);
  // The list selects the latest receipt identity. Its exact detail owns current operation and state.
  const current = receipt.deployment;
  if (current.id !== deployment.id || current.revision < deployment.revision || current.environmentId !== environment.id
    || current.environmentId !== deployment.environmentId || current.targetLinkId !== deployment.targetLinkId) return changed();
  if (current.contentArtifactId === null) return Object.assign(fail('deployment_content_unavailable', context.requestId), controller);
  // Only the native Account projection decides whether the receipt owns this child's runtime.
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

  const { targetUrl, domainless, deployedSha: servingSha, machineId, health, services } = provenance;
  return { kind: 'deployment' as const, environment, deployment: current, provenance, servingSha,
    state: projectDeploymentPreviewStateV1(current, targetUrl, domainless), targetUrl, ...controller,
    activeDeploymentId: child.targetLinks.find(value => value.id === current.targetLinkId)?.activeDeploymentId,
    ...(machineId ? { machineId } : {}), ...(health ? { health } : {}), ...(services?.length ? { services } : {}) };
}

/** A deploy that failed or still runs leaves the one before it running. The same private projection says which commit that is, and where. */
export async function readGithubStillServingPreview(preview: Extract<PreviewDeployment, { kind: 'deployment' }>,
  context: GithubTriageInvocationContext): Promise<Readonly<{ sha: string; targetUrl: string }> | null> {
  const { activeDeploymentId, deployment, environment } = preview;
  if (preview.state !== 'failed' && preview.state !== 'deploying' && preview.state !== 'outcome_unknown') return null;
  if (deployment.operation === 'teardown' || !activeDeploymentId || activeDeploymentId === deployment.id) return null;
  const receipt = await context.services.actions.execute('deployments.receipts.get', { serverId: environment.serverId,
    environmentId: environment.id, deploymentId: activeDeploymentId, projection: 'previewStatus' }, { signal: context.signal });
  if (isPluginActionApprovalRequestCreated(receipt) || !receipt.ok || !receipt.previewStatus?.targetUrl) return null;
  return { sha: receipt.previewStatus.deployedSha, targetUrl: receipt.previewStatus.targetUrl };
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
    ? withActionFailureDiagnostic({ kind: preview.kind, failure: preview.failure },
      { phase: 'deployment.github.preview.admission', causeKind: 'native_failure', error: preview })
    : { kind: preview.kind, reason: preview.reason };
  const localRef = buildGithubEntryLocalRef({ kindId: 'pull-request', repositoryId: repository.repositoryId,
    nativeItemId: String(preview.provenance.pullRequestNumber) });
  if (!localRef) return changed();
  const admitted = { ok: true as const, localRef, route, entryNumber: localRef.entryId, kindId: 'pull-request' as const,
    client: await createGithubApiClient(context, request.sourceConfig.credentialRef), signal: context.signal };
  if (preview.provenance.templateEnvironmentId !== request.templateEnvironmentId || preview.deployment.id !== request.deploymentId) return changed();
  const status = readGithubPreviewPublicationStatus(preview);
  if (status === null) return changed();
  return publishAdmittedPreview({ ...request, targetLinkId: preview.deployment.targetLinkId,
    expectedHeadSha: preview.servingSha, status, targetUrl: status === 'ready' ? preview.targetUrl : null }, preview, admitted, context);
}

async function publishReviewedPreviewStatus(request: Request,
  context: GithubTriageInvocationContext): Promise<GithubPullRequestPreviewStatusResultV1> {
  if (request.status !== 'ready' && request.targetUrl !== null) return { kind: 'refused', reason: 'preview_url_unavailable' };
  const admitted = await admitGithubEntryInvocation({ ...request, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return { kind: 'failed', failure: admitted.failure };
  const preview = await readGithubPreviewDeployment(request, admitted, context);
  if (preview.kind !== 'deployment') return preview.kind === 'failed'
    ? withActionFailureDiagnostic({ kind: preview.kind, failure: preview.failure },
      { phase: 'deployment.github.preview.admission', causeKind: 'native_failure', error: preview })
    : { kind: preview.kind, reason: preview.reason };
  return publishAdmittedPreview(request, preview, admitted, context);
}

async function publishAdmittedPreview(request: Pick<Request, 'serverId' | 'environmentId' | 'templateEnvironmentId' | 'targetLinkId'
  | 'deploymentId' | 'expectedHeadSha' | 'status' | 'targetUrl'>, preview: Extract<PreviewDeployment, { kind: 'deployment' }>,
  admitted: Extract<GithubAdmittedInvocationV1, { ok: true }>, context: GithubTriageInvocationContext): Promise<GithubPullRequestPreviewStatusResultV1> {
  const environments = await readGithubPreviewEnvironments(request.serverId, admitted.route, preview.provenance.pullRequestId, context);
  if (!environments.ok) return fail(environments.error, context.requestId, environments);
  if (!environments.items.some(environment => environment.id === request.environmentId)) return changed();
  if (preview.environment.previewTemplateEnvironmentId !== request.templateEnvironmentId
    || preview.deployment.targetLinkId !== request.targetLinkId || preview.deployment.id !== request.deploymentId
    || preview.servingSha !== request.expectedHeadSha) return changed();
  if (readGithubPreviewPublicationStatus(preview) !== request.status) return changed();
  if (request.targetUrl !== null && request.targetUrl !== preview.targetUrl) return { kind: 'refused', reason: 'preview_url_unavailable' };
  return publishGithubPullRequestPreviewStatus({ ...request, targetUrl: request.status === 'ready' ? preview.targetUrl : null,
    localRef: admitted.localRef, route: admitted.route, templateTargetLinkId: preview.provenance.runtimeTargetLinkId,
    pullRequestId: preview.provenance.pullRequestId, domainFailed: preview.provenance.domainFailed },
  { client: admitted.client, now: Date.now, signal: admitted.signal });
}

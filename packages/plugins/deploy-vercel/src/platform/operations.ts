import { VERCEL_DEPLOYMENT_HOSTED_HTTP_SCOPE_V1 } from '@happier-dev/plugin-sdk/deployment-targets';
import { projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { readDeploymentPlatformKeyRefusalV1, projectDeploymentTargetHttpFailureV1, projectPluginFailureText } from '@happier-dev/plugin-sdk';
import type {
  DeploymentTargetDeployInputV1, DeploymentTargetFindPreviewInputV1, DeploymentTargetFindPreviewMatchV1,
  DeploymentTargetFindPreviewResultV1,
  DeploymentTargetUploadDeployInputV1, DeploymentTargetProviderIdentityV1,
  DeploymentTargetRepositoryAccessV1,
  DeploymentTargetRoleFailureV1, DeploymentTargetRoleResultV1,
} from '@happier-dev/plugin-sdk';
import { parseProviderResetAt } from '@happier-dev/plugin-sdk/connected-accounts';
import { ScmCommitOidSchema } from '@happier-dev/plugin-sdk/scm';
import type { HttpMethod, HttpResponse, HttpService } from '@happier-dev/plugin-sdk/http';
import { projectVercelDeploymentAddresses, readVercelDeploymentUrl } from './addresses.js';
import { sleepWithSignal } from '@happier-dev/plugin-sdk/async';
import { readVercelDeploymentStatusIntervalMs } from '../identity.js';
import type { VercelEnvironment, VercelSelection } from './selection.js';

const { origin, purpose } = VERCEL_DEPLOYMENT_HOSTED_HTTP_SCOPE_V1;
const deploymentOperationMetaKey = 'happierDeploymentOperationId';
const previewOwnerMetaKey = 'happierPreviewEnvironmentId';
const previewVariableCommentPrefix = `${previewOwnerMetaKey}:`;

export function vercelPreviewVariableComment(environmentId: string): string {
  return `${previewVariableCommentPrefix}${environmentId}`;
}

export function readVercelPreviewVariableOwner(comment: unknown): string | undefined {
  if (typeof comment !== 'string' || !comment.startsWith(previewVariableCommentPrefix)) return undefined;
  const ownerId = comment.slice(previewVariableCommentPrefix.length);
  return ownerId && ownerId === ownerId.trim() ? ownerId : undefined;
}
export const githubAppGrantUrl = 'https://github.com/apps/vercel/installations/new';
type Repository = DeploymentTargetRepositoryAccessV1['repository'];
type ProjectCoordinates = Pick<DeploymentTargetProviderIdentityV1, 'providerAccountId' | 'providerResourceId'>;
type Selection = Readonly<{
  providerIdentity: ProjectCoordinates;
  providerEnvironment: VercelEnvironment;
  repository?: Repository;
  purpose: 'publish' | 'link';
  sourceMethod?: (DeploymentTargetDeployInputV1 | DeploymentTargetUploadDeployInputV1)['sourceMethod'];
}>;
type ObservationInput = Readonly<{ providerIdentity: DeploymentTargetProviderIdentityV1; providerDeploymentId?: string; actionOperationId?: string }>;
export type VercelPlatformContext = Readonly<{
  http: Pick<HttpService, 'request'>;
  signal: AbortSignal;
  now(): number;
}>;
export type VercelAccountIo = Readonly<{
  signal: AbortSignal;
  services: Readonly<{ http?: VercelPlatformContext['http'] }>;
  now?(): number;
}>;

export function vercelAccountIo(context: VercelAccountIo): VercelPlatformContext {
  if (!context.services.http) throw new PluginError({ code: 'client_required' });
  return { http: context.services.http, signal: context.signal, now: context.now ?? Date.now };
}
export type VercelProjectPreparation = Readonly<{
  providerIdentity: DeploymentTargetProviderIdentityV1;
  providerEnvironment: VercelEnvironment;
  repositoryAccess?: DeploymentTargetRepositoryAccessV1;
  projectName: string;
  reviewNotice?: string;
  gitSource?: VercelGitSource;
  gitBranch?: string;
  previewsAutoDeploy?: boolean;
}>;
type Outcome = DeploymentTargetRoleResultV1 | DeploymentTargetRoleFailureV1;
type VercelRequestOperation = readonly [intent: 'read' | 'write', method: HttpMethod];
type Phase = DeploymentTargetRoleFailureV1['phase'];

function failure(code: DeploymentTargetRoleFailureV1['code'], phase: Phase,
  cause?: Readonly<{ error: unknown } | { status: number }>): DeploymentTargetRoleFailureV1 {
  const result: DeploymentTargetRoleFailureV1 = { v: 1, code, phase, retryable: false };
  const transportFailure = cause && 'error' in cause;
  const diagnosed = code === 'deployment_unavailable' ? withActionFailureDiagnostic(result, { phase: `deployment.vercel.${phase}`,
    causeKind: transportFailure ? 'native_failure' : 'not_found', error: transportFailure ? cause.error : undefined }) : result;
  if (cause) Object.defineProperty(diagnosed, 'failureCause', {
    value: projectActionFailureCauseV1('error' in cause ? cause.error : { name: 'Error', status: cause.status },
      `deployment.provider.${phase}`),
  });
  return diagnosed;
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
type VercelGitSource = NonNullable<NonNullable<DeploymentTargetDeployInputV1['preparedNative']>['gitSource']>;

export const vercelGitIntegrations = [
  { kind: 'github', deployment: 'https://github.com' },
  { kind: 'gitlab', deployment: 'https://gitlab.com' },
  { kind: 'bitbucket', deployment: 'https://bitbucket.org' },
] as const;

/** Vercel supports the public hosted forges; self-managed hosts remain upload-only. */
export function supportsVercelGitRepository(repository: Repository): boolean {
  return vercelGitIntegrations.some(provider => provider.kind === repository.kind && provider.deployment === repository.deployment);
}

/** Vercel Account Authentication owns GitLab/Bitbucket login connection grants.
 * https://vercel.com/docs/accounts#login-methods-and-connections
 */
export function vercelGitGrantUrl(kind: Repository['kind']): string {
  return kind === 'github' ? githubAppGrantUrl : 'https://vercel.com/account/settings/authentication';
}

/** One reader for the documented POST /v11/projects and GET /v9/projects link union.
 * https://openapi.vercel.sh (2026-11-16). Match URL paths, never human display names.
 */
function idText(value: unknown): string | undefined {
  if (text(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return undefined;
}

export function readVercelGitLink(link: unknown, repository: Repository)
  : Readonly<{ repo: string; repoId: string; gitSource: VercelGitSource; namespaceId?: string; installationId?: string }> | null {
  if (!record(link) || link.type !== repository.kind) return null;
  if (link.type === 'github' && text(link.org) && text(link.repo)
    && (text(link.repoId) || typeof link.repoId === 'number' && Number.isSafeInteger(link.repoId))
    && `${link.org}/${link.repo}`.toLowerCase() === repository.repository) {
    const repoId = String(link.repoId);
    const namespaceId = idText(link.repoOwnerId) ?? idText(link.namespaceId);
    const installationId = idText(link.installationId);
    return { repo: link.repo, repoId, gitSource: { type: 'github', repoId },
      ...(namespaceId ? { namespaceId } : {}), ...(installationId ? { installationId } : {}) };
  }
  if (link.type === 'gitlab' && text(link.projectUrl) && text(link.projectId)) {
    let url: URL;
    try { url = new URL(link.projectUrl); } catch { return null; }
    if (url.origin !== repository.deployment || url.pathname.slice(1).toLowerCase() !== repository.repository) return null;
    return { repo: repository.repository.slice(repository.repository.lastIndexOf('/') + 1), repoId: link.projectId,
      gitSource: { type: 'gitlab', projectId: link.projectId } };
  }
  if (link.type === 'bitbucket' && text(link.owner) && text(link.slug) && text(link.uuid) && text(link.workspaceUuid)
    && `${link.owner}/${link.slug}`.toLowerCase() === repository.repository) {
    return { repo: link.slug, repoId: link.uuid,
      gitSource: { type: 'bitbucket', repoUuid: link.uuid, workspaceUuid: link.workspaceUuid } };
  }
  return null;
}

/** Options consume partial drafts; preparation consumes the admitted native-or-complete selection. */
export function readVercelProjectCoordinates(input: Readonly<{ providerIdentity: ProjectCoordinates }>
  | Readonly<{ providerAccountId: string; projectId: string }>): ProjectCoordinates;
export function readVercelProjectCoordinates(input: Readonly<Record<string, unknown>>)
  : Readonly<{ providerAccountId: unknown; providerResourceId: unknown }>;
export function readVercelProjectCoordinates(input: Readonly<Record<string, unknown>>) {
  const identity = record(input.providerIdentity) ? input.providerIdentity : undefined;
  return { providerAccountId: identity ? identity.providerAccountId : input.providerAccountId,
    providerResourceId: identity ? identity.providerResourceId : input.projectId };
}
function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function body(response: HttpResponse): unknown {
  try { return JSON.parse(new TextDecoder().decode(response.body)); } catch { return null; }
}
function endpoint(path: string, accountId: string) {
  const url = new URL(path, origin);
  // Vercel's teamId query is a Team scope; personal projects use the token's User scope.
  if (accountId.startsWith('team_')) url.searchParams.set('teamId', accountId);
  return url.href;
}

async function send(context: VercelPlatformContext, url: string, operation: VercelRequestOperation,
  content?: Readonly<{ headers: Readonly<Record<string, string>>; body: Uint8Array }>, phase?: Phase | 'branch', repositoryKind: Repository['kind'] = 'github') {
  context.signal.throwIfAborted();
  const [intent, method] = operation;
  let response: HttpResponse;
  try {
    response = await context.http.request({ url, method, redirect: 'error',
      credentialBinding: { kind: 'connectedAccountPurpose', purpose, origin, method,
        headerNames: ['authorization'] },
      ...content,
    }, { signal: context.signal });
  } catch (error) {
    throw projectDeploymentTargetHttpFailureV1(error, intent, phase ?? 'send');
  }
  // A received response remains evidence even if cancellation arrives with it.
  const value = response.status < 200 || response.status >= 300 ? body(response) : null;
  const nativeError = record(value) && record(value.error) ? value.error : undefined;
  if (intent === 'read' && phase === 'observe' && response.status === 429) {
    const limit = nativeError && record(nativeError.limit) ? nativeError.limit : undefined;
    const { resetAtMs } = parseProviderResetAt({ headers: response.headers, nowMs: context.now(),
      body: { resetAtMs: limit?.resetMs }, timestampEvidence: [limit?.reset] });
    throw new PluginError({ code: 'provider_request_failed', retryable: true,
      details: { phase, ...(resetAtMs === null ? {} : { resetAtMs }) },
      failureCause: { phase: 'deployment.provider.observe', errorClass: 'Error', errorCode: 'rate_limited', httpStatus: 429 } });
  }
  // A server error after dispatch can describe the response failure even when the effect committed.
  const uncertainWrite = intent === 'write' && response.status >= 500;
  if (uncertainWrite || nativeError) {
    // Vercel owns repository access and the one-time provider connection grant.
    const needsGitAccess = !uncertainWrite && (nativeError?.action === 'Install GitHub App'
      || nativeError?.action === 'Add a Login Connection' || nativeError?.code === 'repo_not_found'
      || nativeError?.code === 'installation_not_found');
    // Vercel's own words for a key that was not granted the Team that owns the resource.
    const needsTeamAccess = response.status === 403 && nativeError?.code === 'forbidden' && nativeError.invalidToken !== true
      && /resource under scope/iu.test(text(nativeError.message) ? nativeError.message : '');
    const keyRefusal = readDeploymentPlatformKeyRefusalV1(response.status);
    throw withActionFailureDiagnostic(new PluginError({ code: uncertainWrite ? 'outcome_unknown' : needsGitAccess ? 'needsGitAccess'
      : needsTeamAccess ? 'vercel_permissions_update_required'
      : keyRefusal ?? (response.status === 404 ? 'deployment_unavailable' : 'provider_request_failed'), retryable: false,
      ...(phase === 'send' && !uncertainWrite && !keyRefusal && text(nativeError?.message)
        ? { message: projectPluginFailureText(new Error(nativeError.message)) } : {}),
      details: { ...(phase === undefined ? {} : { phase }),
        ...(needsGitAccess ? { reason: repositoryKind === 'github' ? 'vercel_github_app_required' : 'vercel_git_connection_required', grantUrl: vercelGitGrantUrl(repositoryKind) } : {}) },
      failureCause: { phase: phase === undefined ? 'deployment.provider' : `deployment.provider.${phase}`, errorClass: 'Error',
        errorCode: text(nativeError?.code) ? nativeError.code : null, httpStatus: response.status } }), { phase: `deployment.vercel.provider.${phase ?? 'request'}`, causeKind: response.status === 404 ? 'not_found' : keyRefusal ? 'access_denied' : 'native_failure' });
  }
  return response;
}
export { endpoint as vercelEndpoint, send as vercelRequest };

/** A lost deployment or traffic reply leaves the effect uncertain. Retain the observed cause for the Action adapter. */
export async function sendVercelDeploymentMutation(context: VercelPlatformContext, url: string,
  content?: Parameters<typeof send>[3], repositoryKind?: Repository['kind']): Promise<HttpResponse | DeploymentTargetRoleFailureV1> {
  try { return await send(context, url, ['write', 'POST'], content, 'send', repositoryKind); }
  catch (error) {
    if (isPluginError(error) && error.code !== 'outcome_unknown') throw error;
    return failure('outcome_unknown', 'send', { error });
  }
}

export function requestVercelDeployment(providerIdentity: ProjectCoordinates, id: string, context: VercelPlatformContext, phase?: 'observe') {
  const url = new URL(endpoint(`/v13/deployments/${encodeURIComponent(id)}`, providerIdentity.providerAccountId));
  if (phase === 'observe') url.searchParams.set('withGitRepoInfo', 'true');
  return send(context, url.href, ['read', 'GET'], undefined, phase);
}
function rejected(response: HttpResponse, phase: Phase): DeploymentTargetRoleFailureV1 | null {
  if (response.status >= 200 && response.status < 300) return null;
  return failure(readDeploymentPlatformKeyRefusalV1(response.status) ?? (response.status === 404 ? 'deployment_unavailable' : 'provider_request_failed'), phase, { status: response.status });
}

/** A managed Preview has no project-wide or unscoped Preview fallback. */
export function requireVercelManagedPreviewBranch(input: Pick<VercelProjectPreparation, 'providerIdentity' | 'providerEnvironment'>
  & { environmentId?: string }, ownerEnvironmentId: string): string {
  const environment = input.providerEnvironment.selection;
  if (input.environmentId !== ownerEnvironmentId || environment.kind !== 'preview' || !text(environment.gitBranch)
    || input.providerIdentity.providerEnvironment !== scope(environment)) {
    throw new PluginError({ code: 'unsupported_action', details: { reason: 'managed_preview_branch_required' } });
  }
  return environment.gitBranch;
}

/** The project setting controls automatic Preview builds; GitHub deployment-status posting is separate. */
export function vercelProjectPreviewsAutoDeploy(project: Record<string, unknown>, linked: VercelGitLink | null): boolean | undefined {
  if (!linked) return undefined;
  return project.previewDeploymentsDisabled !== true;
}

function scope(environment: VercelSelection): string {
  switch (environment.kind) {
    case 'production': return 'production';
    case 'preview': return environment.gitBranch === undefined ? 'preview' : `preview:${JSON.stringify(environment.gitBranch)}`;
    case 'custom': return `custom:${JSON.stringify(environment.id)}`;
  }
}

/**
 * Exact existing-project inspection; no link or receipt persistence occurs here.
 * Primary contract, checked 2026-10-30:
 * https://vercel.com/docs/rest-api/projects/find-a-project-by-id-or-name
 * The documented link union identifies the selected provider repository.
 */
export async function prepareVercelProject(input: Selection, context: VercelPlatformContext)
  : Promise<VercelProjectPreparation | DeploymentTargetRoleFailureV1> {
  context.signal.throwIfAborted();
  let environment = input.providerEnvironment.selection;
  const repository = input.repository;
  const gitRepository = input.sourceMethod === 'upload' ? undefined : repository;
  if (input.sourceMethod !== 'upload' && (!gitRepository || !supportsVercelGitRepository(gitRepository))) {
    return failure('unsupported_action', 'link');
  }
  let response: HttpResponse;
  try { response = await send(context, endpoint(`/v9/projects/${encodeURIComponent(input.providerIdentity.providerResourceId)}`,
    input.providerIdentity.providerAccountId), ['read', 'GET'], undefined, 'link', gitRepository?.kind); }
  catch (error) {
    if (isPluginError(error)) throw error;
    context.signal.throwIfAborted();
    return failure('deployment_unavailable', 'link', { error });
  }
  const denied = rejected(response, 'link');
  if (denied) return denied;
  const project = body(response);
  if (!record(project) || !text(project.id) || !text(project.accountId) || !text(project.name)) {
    return failure('provider_response_invalid', 'link');
  }
  if (project.id !== input.providerIdentity.providerResourceId || project.accountId !== input.providerIdentity.providerAccountId) {
    return failure('deployment_conflict', 'link');
  }
  const link = project.link;
  // The project's configured production branch cannot be reviewed as Preview.
  // Decide during Inspect, before either Git or uploaded-source work is admitted.
  if (environment.kind === 'preview' && environment.gitBranch && record(link)
    && environment.gitBranch === link.productionBranch) {
    throw new PluginError({ code: 'unsupported_action', retryable: false,
      message: `Preview branch "${environment.gitBranch}" is the Vercel project's production branch. Choose Production or a different Preview branch.`,
      details: { phase: 'link', reason: 'preview_branch_is_production', gitBranch: environment.gitBranch,
        productionBranch: environment.gitBranch } });
  }
  // Checking a saved Environment prepares the exact link. First Publish also
  // reviews the Production consequence of deploying to an untouched project.
  const productionRead = environment.kind === 'preview' && input.purpose === 'publish'
    ? readVercelProductionDeploymentExists({ providerAccountId: project.accountId, providerResourceId: project.id }, 'link', context)
    : undefined;
  const linked = gitRepository ? readVercelGitLink(link, gitRepository) : null;
  const repositoryRead = linked && gitRepository
    // This read is independent of the Production check. Observe rejection now,
    // even when the Production result settles Inspect before we consume it.
    ? Promise.allSettled([send(context,
      buildVercelSearchRepoUrl(project.accountId, gitRepository.kind, linked.repo, linked.namespaceId, linked.installationId),
      ['read', 'GET'], undefined, 'link', gitRepository.kind)] as const)
    : undefined;
  let reviewNotice: string | undefined;
  if (productionRead) {
    const hasProduction = await productionRead;
    if (typeof hasProduction !== 'boolean') return hasProduction;
    if (!hasProduction) {
      environment = { kind: 'production' };
      reviewNotice = "Vercel will make this the project's first Production deployment.";
    }
  }
  const identity = { providerAccountId: project.accountId, providerResourceId: project.id, providerEnvironment: scope(environment) };
  // Upload is admitted against Happier's exact Source, independently of the provider's Git integration.
  if (!gitRepository) {
    reviewNotice = [reviewNotice, 'Vercel builds uploaded source remotely; the controller only materializes and uploads the reviewed files.']
      .filter(Boolean).join(' ');
    return { providerIdentity: identity, providerEnvironment: { kind: 'native', selection: environment }, projectName: project.name, reviewNotice };
  }
  let ready = false;
  if (linked && repositoryRead) {
    const access = await resolveVercelLinkedRepositoryAccess(project.accountId, gitRepository, linked, repositoryRead, context);
    if (typeof access !== 'boolean') return access;
    ready = access;
  }
  const gitBranch = (environment.kind === 'preview' ? environment.gitBranch : undefined)
    ?? (record(link) && text(link.productionBranch) ? link.productionBranch : undefined);
  const previewsAutoDeploy = vercelProjectPreviewsAutoDeploy(project, linked);
  return { providerIdentity: identity,
    providerEnvironment: { kind: 'native', selection: environment }, projectName: project.name,
    ...(previewsAutoDeploy === undefined ? {} : { previewsAutoDeploy }),
    ...(reviewNotice ? { reviewNotice } : {}),
    // The provider owns its connection grant; a Vercel team id is not a forge scope.
    repositoryAccess: ready ? { status: 'ready', repository: gitRepository }
      : { status: 'needsGitAccess', repository: gitRepository,
        grantUrl: vercelGitGrantUrl(gitRepository.kind) },
    ...(ready && linked ? { gitSource: linked.gitSource,
      ...(gitBranch ? { gitBranch } : {}) } : {}),
  };
}

type VercelGitLink = NonNullable<ReturnType<typeof readVercelGitLink>>;

function buildVercelSearchRepoUrl(accountId: string, repositoryKind: Repository['kind'], repo: string,
  namespaceId?: string, installationId?: string): string {
  const url = new URL(endpoint('/v1/integrations/search-repo', accountId));
  url.searchParams.set('provider', repositoryKind);
  // Vercel searches repository names; owner/repo can return an empty list.
  // Qualify the identity using the namespace and repository id below.
  url.searchParams.set('query', repo);
  if (namespaceId) url.searchParams.set('namespaceId', namespaceId);
  if (installationId) url.searchParams.set('installationId', installationId);
  return url.href;
}

function isInstallationNotFoundError(error: unknown): boolean {
  return isPluginError(error)
    && error.code === 'needsGitAccess'
    && error.data.failureCause?.errorCode === 'installation_not_found'
    && (error.data.failureCause.httpStatus === 400 || error.data.failureCause.httpStatus === 404);
}

function hasInstallationNotFoundBody(response: HttpResponse): boolean {
  if (response.status < 200 || response.status >= 300) return false;
  const result = body(response);
  return record(result) && record(result.error) && result.error.code === 'installation_not_found';
}

async function resolveVercelGitHubNamespaceId(owner: string, triedNamespaceId: string,
  context: VercelPlatformContext): Promise<string | DeploymentTargetRoleFailureV1 | undefined> {
  // Vercel rejects teamId on GET /v1/integrations/git-namespaces with 400 bad_request.
  const url = new URL('/v1/integrations/git-namespaces', origin);
  url.searchParams.set('provider', 'github');
  let response: HttpResponse;
  try {
    response = await send(context, url.href, ['read', 'GET'], undefined, 'link', 'github');
  } catch (error) {
    if (isPluginError(error)) throw error;
    context.signal.throwIfAborted();
    return failure('deployment_unavailable', 'link', { error });
  }
  const denied = rejected(response, 'link');
  if (denied) return denied;
  const payload = body(response);
  const namespaces = Array.isArray(payload) ? payload
    : record(payload) && Array.isArray(payload.namespaces) ? payload.namespaces : null;
  if (!namespaces) return failure('provider_response_invalid', 'link');
  const targetOwner = owner.toLowerCase();
  const matchField = (entry: unknown, field: 'slug' | 'name'): string | undefined => {
    if (!record(entry)) return undefined;
    if (entry.provider !== undefined && entry.provider !== 'github') return undefined;
    const candidate = entry[field];
    if (!text(candidate) || candidate.trim().toLowerCase() !== targetOwner) return undefined;
    const id = idText(entry.id);
    return id && id !== triedNamespaceId ? id : undefined;
  };
  for (const entry of namespaces) {
    const id = matchField(entry, 'slug');
    if (id) return id;
  }
  for (const entry of namespaces) {
    const id = matchField(entry, 'name');
    if (id) return id;
  }
  return undefined;
}

function evaluateVercelSearchRepoSettled(settled: PromiseSettledResult<HttpResponse>, repository: Repository,
  linked: VercelGitLink, context: VercelPlatformContext, allowProjectScoped404Fallback: boolean): boolean | DeploymentTargetRoleFailureV1 {
  if (settled.status === 'rejected') {
    if (isPluginError(settled.reason)) {
      // Project-scoped tokens can read GET /v9/projects/<id> (confirming project.link)
      // while GET /v1/integrations/search-repo returns 404. Reuse the authoritative
      // project.link fact unless Vercel returned an explicit Git access or scope refusal.
      if (allowProjectScoped404Fallback
        && settled.reason.code === 'deployment_unavailable'
        && settled.reason.data.failureCause?.httpStatus === 404) {
        return true;
      }
      throw settled.reason;
    }
    context.signal.throwIfAborted();
    return failure('deployment_unavailable', 'link', { error: settled.reason });
  }
  const access = settled.value;
  if (allowProjectScoped404Fallback && access.status === 404) return true;
  const deniedAccess = rejected(access, 'link');
  if (deniedAccess) return deniedAccess;
  const result = body(access);
  if (!record(result)) return failure('provider_response_invalid', 'link');
  if (record(result.error) && result.error.code === 'installation_not_found') return false;
  if (!Array.isArray(result.repos)) return failure('provider_response_invalid', 'link');
  return result.repos.some(repo => record(repo) && String(repo.id) === linked.repoId
    && repo.provider === repository.kind && text(repo.namespace) && text(repo.slug)
    && `${repo.namespace}/${repo.slug}`.toLowerCase() === repository.repository);
}

async function resolveVercelLinkedRepositoryAccess(accountId: string, repository: Repository, linked: VercelGitLink,
  initialRead: Promise<[PromiseSettledResult<HttpResponse>]>, context: VercelPlatformContext): Promise<boolean | DeploymentTargetRoleFailureV1> {
  let [settled] = await initialRead;
  // GET /v9/projects returns GitHub's repoOwnerId without an installationId; Vercel's
  // GitHub integration namespaceId can differ. On installation_not_found, resolve the
  // namespace once via /v1/integrations/git-namespaces (without teamId) and retry once.
  const canResolveGitHubNamespace = repository.kind === 'github'
    && linked.namespaceId !== undefined && !linked.installationId
    && (settled.status === 'rejected'
      ? isInstallationNotFoundError(settled.reason)
      : hasInstallationNotFoundBody(settled.value));
  let isRetry = false;
  if (canResolveGitHubNamespace && linked.namespaceId) {
    const slash = repository.repository.indexOf('/');
    const owner = slash > 0 ? repository.repository.slice(0, slash) : undefined;
    const discoveredNamespaceId = owner
      ? await resolveVercelGitHubNamespaceId(owner, linked.namespaceId, context)
      : undefined;
    if (discoveredNamespaceId && typeof discoveredNamespaceId !== 'string') {
      return discoveredNamespaceId;
    }
    if (typeof discoveredNamespaceId === 'string') {
      isRetry = true;
      [settled] = await Promise.allSettled([send(context,
        buildVercelSearchRepoUrl(accountId, repository.kind, linked.repo, discoveredNamespaceId),
        ['read', 'GET'], undefined, 'link', repository.kind)] as const);
    }
  }
  return evaluateVercelSearchRepoSettled(settled, repository, linked, context, !isRetry);
}

/** Vercel treats an untouched project's first deployment as Production. One native row is enough. */
async function readVercelProductionDeploymentExists(project: ProjectCoordinates, phase: Phase, context: VercelPlatformContext)
  : Promise<boolean | DeploymentTargetRoleFailureV1> {
  const url = new URL(endpoint('/v7/deployments', project.providerAccountId));
  url.searchParams.set('projectId', project.providerResourceId);
  url.searchParams.set('target', 'production');
  url.searchParams.set('limit', '1');
  let response: HttpResponse;
  try { response = await send(context, url.href, ['read', 'GET']); }
  catch (error) {
    if (isPluginError(error)) throw error;
    context.signal.throwIfAborted();
    return failure('deployment_unavailable', phase, { error });
  }
  const denied = rejected(response, phase);
  if (denied) return denied;
  const result = body(response);
  if (!record(result) || !Array.isArray(result.deployments)
    || result.deployments.some(deployment => !record(deployment) || !text(deployment.uid) || deployment.target !== 'production')) {
    return failure('provider_response_invalid', phase);
  }
  return result.deployments.length > 0;
}

/** Preserve a saved Preview scope even when no Production deployment has been created or retained. */
export async function admitVercelPreviewDeployment(input: Pick<VercelProjectPreparation, 'providerIdentity' | 'providerEnvironment'>,
  context: VercelPlatformContext): Promise<DeploymentTargetRoleFailureV1 | undefined> {
  if (input.providerEnvironment.selection.kind !== 'preview') return;
  const hasProduction = await readVercelProductionDeploymentExists(input.providerIdentity, 'source', context);
  if (typeof hasProduction !== 'boolean') return hasProduction;
  if (!hasProduction) throw new PluginError({ code: 'unsupported_action', retryable: false,
    message: 'Vercel requires a separately reviewed first Production deployment before deploying a Preview.',
    details: { phase: 'source', reason: 'preview_requires_first_production' } });
}

function observation(response: HttpResponse, context: VercelPlatformContext, phase: Phase,
  expected: Readonly<{ id?: string; project?: string; environment: string; promotion?: boolean; hosted?: boolean; buildOnly?: boolean }>): Outcome {
  const denied = rejected(response, phase);
  if (denied) return denied;
  const value = body(response);
  if (!record(value) || !text(value.id)) return failure(phase === 'send' ? 'outcome_unknown' : 'provider_response_invalid', phase);
  if (expected.id !== undefined && value.id !== expected.id
    || expected.project !== undefined && value.projectId !== undefined && value.projectId !== expected.project) {
    return failure('provider_response_invalid', phase);
  }
  const production = value.target === 'production' || (value.target === undefined && expected.environment === 'production');
  let state: DeploymentTargetRoleResultV1['state'];
  switch (value.readyState) {
    case 'QUEUED': state = 'queued'; break;
    case 'INITIALIZING': case 'BUILDING': state = 'running'; break;
    case 'READY':
      if (expected.promotion && (value.target !== 'production' || !record(value.meta) || value.meta.action !== 'promote')) {
        state = 'outcome_unknown';
      } else if (production && value.aliasError != null) {
        // The build is ready, but Vercel failed to assign its serving aliases.
        state = 'failed';
      } else if (!expected.buildOnly && production && (value.aliasAssigned === false
        || expected.hosted && value.aliasAssigned !== true && typeof value.aliasAssigned !== 'number')) {
        state = 'running';
      } else if (expected.promotion && (value.projectId !== expected.project
        || (value.aliasAssigned !== true && typeof value.aliasAssigned !== 'number'))) {
        state = 'outcome_unknown';
      } else state = 'succeeded';
      break;
    case 'ERROR': case 'BLOCKED': state = 'failed'; break;
    case 'CANCELED': state = 'cancelled'; break;
    default: state = 'outcome_unknown';
  }
  const reported = record(value.aliasError) ? value.aliasError.code : value.errorCode;
  const commit = record(value.gitSource) ? ScmCommitOidSchema.safeParse(value.gitSource.sha) : undefined;
  return { v: 1, state, providerDeploymentId: value.id, observedAtMs: context.now(),
    ...(commit?.success ? { builtSha: commit.data } : {}),
    ...(state === 'failed' ? { failureCause: { phase: 'deployment.vercel.observe', errorClass: 'Error', errorCode: 'deployment_failed',
      httpStatus: null, nativeErrorCode: text(reported) ? reported : String(value.readyState) } } : {}),
    ...projectVercelDeploymentAddresses(value, production) };
}

export type VercelFindPreviewInput = Pick<DeploymentTargetFindPreviewInputV1,
  'providerIdentity' | 'repository' | 'pullRequestNumber' | 'headBranch' | 'headSha' | 'pullRequests'>;

function normalizeVercelPreviewUrl(value: unknown): string | undefined {
  if (!text(value)) return undefined;
  const trimmed = value.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) {
        return parsed.pathname === '/' && !parsed.search && !parsed.hash ? parsed.origin : parsed.href;
      }
    } catch { return undefined; }
    return undefined;
  }
  return readVercelDeploymentUrl(trimmed);
}

function vercelPreviewState(value: unknown): Extract<DeploymentTargetFindPreviewResultV1, { kind: 'matched' }>['state'] {
  switch (value) {
    case 'QUEUED': return 'queued';
    case 'INITIALIZING': case 'BUILDING': return 'running';
    case 'READY': return 'succeeded';
    case 'ERROR': case 'BLOCKED': return 'failed';
    case 'CANCELED': return 'cancelled';
    default: return undefined;
  }
}

const MAX_PREVIEW_SEARCH_PAGES = 20;

function projectVercelPreviewMatch(matches: readonly Record<string, unknown>[]): DeploymentTargetFindPreviewMatchV1 {
  if (matches.length !== 1) return { v: 1, kind: 'unmatched' };
  const match = matches[0];
  if (!text(match.uid)) return { v: 1, kind: 'unmatched' };
  const previewUrl = normalizeVercelPreviewUrl(match.url);
  if (!previewUrl) return { v: 1, kind: 'unmatched' };
  const state = vercelPreviewState(match.readyState ?? match.state);
  return { v: 1, kind: 'matched', providerDeploymentId: match.uid, url: previewUrl, ...(state ? { state } : {}) };
}

/** Read-only single or keyed-batch PR + commit SHA preview lookup via GET /v6/deployments with pagination completeness. */
export async function findVercelPreviewDeployment(input: VercelFindPreviewInput, context: VercelPlatformContext)
  : Promise<DeploymentTargetFindPreviewResultV1 | DeploymentTargetRoleFailureV1> {
  context.signal.throwIfAborted();
  const isBatch = input.pullRequests !== undefined;
  const targets = isBatch
    ? input.pullRequests!.map(ref => ({
      key: ref.key,
      expectedPrId: ref.pullRequestNumber === undefined ? null : String(ref.pullRequestNumber),
      expectedSha: ref.headSha === undefined ? null : ref.headSha.toLowerCase(),
      matches: [] as Record<string, unknown>[],
    }))
    : [{
      key: '__single__',
      expectedPrId: input.pullRequestNumber === undefined ? null : String(input.pullRequestNumber),
      expectedSha: input.headSha === undefined ? null : input.headSha.toLowerCase(),
      matches: [] as Record<string, unknown>[],
    }];

  const eligible = targets.filter(target => target.expectedPrId !== null && target.expectedSha !== null);
  if (eligible.length === 0) {
    if (!isBatch) return { v: 1, kind: 'unmatched' };
    return {
      v: 1,
      kind: 'batch',
      results: targets.map(target => ({ key: target.key, result: { v: 1, kind: 'unmatched' as const } })),
    };
  }

  const distinctShas = [...new Set(eligible.map(target => target.expectedSha!))];
  const shaFilter = distinctShas.length === 1 ? distinctShas[0] : undefined;
  const pageLimit = isBatch ? '100' : '10';
  const seenCursors = new Set<number>();
  let until: number | undefined;
  let pagesRead = 0;
  let failedClosed = false;

  while (true) {
    const url = new URL(endpoint('/v6/deployments', input.providerIdentity.providerAccountId));
    url.searchParams.set('projectId', input.providerIdentity.providerResourceId);
    url.searchParams.set('target', 'preview');
    if (shaFilter) url.searchParams.set('sha', shaFilter);
    url.searchParams.set('limit', pageLimit);
    if (until !== undefined) url.searchParams.set('until', String(until));
    let response: HttpResponse;
    try {
      response = await send(context, url.href, ['read', 'GET'], undefined, 'observe');
    } catch (error) {
      if (isPluginError(error)) throw error;
      context.signal.throwIfAborted();
      return failure('deployment_unavailable', 'observe', { error });
    }
    const denied = rejected(response, 'observe');
    if (denied) return denied;
    const value = body(response);
    if (!record(value) || !Array.isArray(value.deployments)) return failure('provider_response_invalid', 'observe');
    pagesRead += 1;

    for (const deployment of value.deployments) {
      if (!record(deployment) || deployment.target === 'production' || !record(deployment.meta)) continue;
      if (text(deployment.meta[previewOwnerMetaKey])) continue;
      const prId = idText(deployment.meta.githubPrId);
      const sha = typeof deployment.meta.githubCommitSha === 'string' ? deployment.meta.githubCommitSha.toLowerCase() : null;
      if (!prId || !sha) continue;
      for (const target of eligible) {
        if (target.matches.length > 1) continue;
        if (target.expectedPrId === prId && target.expectedSha === sha) {
          target.matches.push(deployment);
        }
      }
    }

    if (eligible.every(target => target.matches.length > 1)) break;

    if (value.pagination === undefined || value.pagination === null) break;
    if (!record(value.pagination)) { failedClosed = true; break; }
    const next = value.pagination.next;
    if (next === undefined || next === null) break;
    if (typeof next !== 'number' || !Number.isFinite(next) || !Number.isSafeInteger(next) || next <= 0
      || seenCursors.has(next) || pagesRead >= MAX_PREVIEW_SEARCH_PAGES) {
      failedClosed = true;
      break;
    }
    seenCursors.add(next);
    until = next;
  }

  if (!isBatch) {
    return failedClosed ? { v: 1, kind: 'unmatched' } : projectVercelPreviewMatch(targets[0].matches);
  }
  return {
    v: 1,
    kind: 'batch',
    results: targets.map(target => ({
      key: target.key,
      result: failedClosed || target.expectedPrId === null || target.expectedSha === null
        ? { v: 1, kind: 'unmatched' as const }
        : projectVercelPreviewMatch(target.matches),
    })),
  };
}

async function readVercelDeploymentObservation(input: ObservationInput & { providerDeploymentId: string },
  context: VercelPlatformContext, options?: { promotion?: true; hosted?: true; buildOnly?: true }) {
  return observation(await requestVercelDeployment(input.providerIdentity, input.providerDeploymentId, context, 'observe'),
    context, 'observe', { id: input.providerDeploymentId, project: input.providerIdentity.providerResourceId,
      environment: input.providerIdentity.providerEnvironment, ...options });
}

// rollbackInfo enables Vercel's last rollback and alias-job fields in the project response.
export async function readVercelProjectTraffic(identity: ProjectCoordinates, context: VercelPlatformContext) {
  const url = new URL(endpoint(`/v9/projects/${encodeURIComponent(identity.providerResourceId)}`, identity.providerAccountId));
  url.searchParams.set('rollbackInfo', 'true');
  const response = await send(context, url.href, ['read', 'GET'], undefined, 'observe');
  const denied = rejected(response, 'observe');
  if (denied) throw new PluginError({ code: denied.code, retryable: denied.retryable, details: { phase: denied.phase },
    failureCause: projectActionFailureCauseV1({ name: 'Error', status: response.status }, 'deployment.vercel.traffic') });
  const project = body(response);
  if (!record(project) || project.id !== identity.providerResourceId || project.accountId !== identity.providerAccountId) {
    throw new PluginError({ code: 'provider_response_invalid', details: { phase: 'observe' } });
  }
  return {
    autoAssignCustomDomains: project.autoAssignCustomDomains,
    job: record(project.lastAliasRequest) ? project.lastAliasRequest : null,
    production: record(project.targets) && record(project.targets.production) ? project.targets.production : null,
  };
}

export function readVercelServingTarget(production: Awaited<ReturnType<typeof readVercelProjectTraffic>>['production'], id: string | undefined) {
  return id && production?.id === id && production.aliasError == null
    && (production.aliasAssigned === true || typeof production.aliasAssigned === 'number') ? production : null;
}

async function confirmVercelProductionTraffic(identity: ProjectCoordinates, result: DeploymentTargetRoleResultV1,
  context: VercelPlatformContext): Promise<DeploymentTargetRoleResultV1> {
  const { autoAssignCustomDomains, production, job } = await readVercelProjectTraffic(identity, context);
  const target = readVercelServingTarget(production, result.providerDeploymentId);
  if (target) return { ...result, ...projectVercelDeploymentAddresses(target, true) };
  const { urls: _urls, builtInUrls: _builtInUrls, ...pending } = result;
  const promotionStatus = job?.type === 'promote' && job.toDeploymentId === result.providerDeploymentId ? job.jobStatus : undefined;
  // After an Instant Rollback, Deploy promotes the build itself. Vercel can still name the rollback, or a
  // finished promotion, before the address follows.
  if (autoAssignCustomDomains === false && job?.type !== 'rollback'
    && (promotionStatus === undefined || promotionStatus === 'failed')) {
    return { ...pending, state: 'failed', failureCause: {
      phase: 'deployment.vercel.traffic', errorClass: 'Error', errorCode: 'vercel_auto_assign_custom_domains_disabled', httpStatus: null,
    } };
  }
  if (promotionStatus === 'failed') {
    return { ...pending, state: 'failed', failureCause: projectActionFailureCauseV1({ code: 'deployment_failed' }, 'deployment.vercel.traffic') };
  }
  return { ...pending, state: 'running' };
}

/** List v7 filters by the metadata set by the create request. Confirm the returned marker and project. */
async function findVercelDeploymentForOperation(identity: ProjectCoordinates, actionOperationId: string, context: VercelPlatformContext)
  : Promise<string | DeploymentTargetRoleFailureV1> {
  const url = new URL(endpoint('/v7/deployments', identity.providerAccountId));
  url.searchParams.set('projectId', identity.providerResourceId);
  url.searchParams.set(`meta-${deploymentOperationMetaKey}`, actionOperationId);
  const cursors = new Set<number>();
  let id: string | undefined;
  for (;;) {
    const response = await send(context, url.href, ['read', 'GET'], undefined, 'observe');
    const refused = rejected(response, 'observe');
    if (refused) return refused;
    const value = body(response);
    if (!record(value) || !Array.isArray(value.deployments) || !record(value.pagination)) {
      return failure('provider_response_invalid', 'observe');
    }
    for (const deployment of value.deployments) {
      if (!record(deployment) || deployment.projectId !== identity.providerResourceId
        || !record(deployment.meta) || deployment.meta[deploymentOperationMetaKey] !== actionOperationId) continue;
      const match = deployment.uid;
      if (!text(match) || (id && match !== id)) return failure('outcome_unknown', 'observe');
      id = match;
    }
    const next = value.pagination.next;
    if (next === null) return id ?? failure('outcome_unknown', 'observe');
    if (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= 0 || cursors.has(next)) {
      return failure('provider_response_invalid', 'observe');
    }
    cursors.add(next);
    url.searchParams.set('until', String(next));
  }
}

/** Observe by retained deployment ID or recover it from the exact create marker. */
export async function observeVercelDeployment(input: ObservationInput, context: VercelPlatformContext,
  options?: Readonly<{ promotion?: true; hosted?: true }>): Promise<Outcome> {
  context.signal.throwIfAborted();
  try {
    const providerDeploymentId = input.providerDeploymentId ?? (input.actionOperationId && !options?.promotion
      ? await findVercelDeploymentForOperation(input.providerIdentity, input.actionOperationId, context)
      : failure('outcome_unknown', 'observe'));
    if (typeof providerDeploymentId !== 'string') return providerDeploymentId;
    const result = await readVercelDeploymentObservation({ ...input, providerDeploymentId }, context,
      input.providerIdentity.providerEnvironment === 'production' && !options?.promotion ? { buildOnly: true } : options);
    if ('code' in result || result.state !== 'succeeded' || input.providerIdentity.providerEnvironment !== 'production'
      || options?.promotion) return result;
    return await confirmVercelProductionTraffic(input.providerIdentity, result, context);
  } catch (error) {
    if (isPluginError(error)) throw error;
    context.signal.throwIfAborted();
    return failure('deployment_unavailable', 'observe', { error });
  }
}

/**
 * https://vercel.com/docs/rest-api/deployments/create-a-new-deployment
 * POST v13 starts a remote build; acceptance is not successful settlement.
 * Retained ids recover by GET. Transport ambiguity never replays the POST.
 */
export async function deployVercelCommit(input: VercelProjectPreparation & Pick<DeploymentTargetDeployInputV1, 'sourceIntent'>
  & Readonly<{ providerDeploymentId?: string; environmentId?: string; managedPreviewEnvironmentId?: string; actionOperationId?: string }>,
  context: VercelPlatformContext): Promise<Outcome> {
  context.signal.throwIfAborted();
  const ownerId = input.managedPreviewEnvironmentId;
  const managedBranch = ownerId === undefined ? undefined : requireVercelManagedPreviewBranch(input, ownerId);
  if (input.providerDeploymentId) return observeVercelDeployment(input, context);
  if (input.sourceIntent.kind !== 'repository' && input.sourceIntent.kind !== 'repositoryRef') {
    return failure('unsupported_action', 'source');
  }
  // Connect/Check again owns repository inspection. Consume its admitted facts;
  // the provider request itself decides current write permissions.
  if (input.repositoryAccess?.status !== 'ready' || !input.gitSource) return failure('needsGitAccess', 'source');
  const previewBranch = input.providerEnvironment.selection.kind === 'preview' ? input.providerEnvironment.selection.gitBranch : undefined;
  const source = input.sourceIntent;
  const sha = source.kind === 'repository' ? source.sha : source.commitSha;
  const ref = source.kind === 'repository' ? previewBranch ?? sha
    : source.branch ?? previewBranch ?? sha ?? input.gitBranch;
  if (!ref || (managedBranch && (!sha || ref !== managedBranch || input.gitSource.type !== 'github'))
    || (source.kind === 'repositoryRef' && previewBranch && source.branch && source.branch !== previewBranch)) {
    return failure('unsupported_action', 'source');
  }
  const refused = await admitVercelPreviewDeployment(input, context);
  if (refused) return refused;
  return deployVercelRelease(input, {
    gitSource: { ...input.gitSource, ref, ...(sha ? { sha } : {}) },
    ...(ownerId === undefined ? {} : { meta: { [previewOwnerMetaKey]: ownerId } }),
  }, context, input.gitSource.type);
}

/** Vercel List Deployments v7 accepts exact project, branch and meta filters with a timestamp cursor. */
export async function listVercelManagedPreviewDeploymentIds(identity: ProjectCoordinates, branch: string, ownerId: string,
  context: VercelPlatformContext): Promise<readonly string[]> {
  const url = new URL(endpoint('/v7/deployments', identity.providerAccountId));
  url.searchParams.set('projectId', identity.providerResourceId);
  url.searchParams.set('branch', branch);
  url.searchParams.set('target', 'preview');
  url.searchParams.set(`meta-${previewOwnerMetaKey}`, ownerId);
  const ids = new Set<string>();
  const cursors = new Set<number>();
  for (;;) {
    const response = await send(context, url.href, ['read', 'GET'], undefined, 'observe');
    const refused = rejected(response, 'observe');
    if (refused) throw new PluginError({ code: refused.code,
      failureCause: projectActionFailureCauseV1(response, 'deployment.vercel.teardown.observe') });
    const value = body(response);
    if (!record(value) || !Array.isArray(value.deployments) || !record(value.pagination)) {
      throw new PluginError({ code: 'provider_response_invalid' });
    }
    for (const deployment of value.deployments) {
      if (!record(deployment) || !record(deployment.meta) || deployment.meta[previewOwnerMetaKey] !== ownerId
        || deployment.customEnvironment != null || deployment.deleted != null
        || (deployment.target != null && deployment.target !== 'preview')) continue;
      const ref = record(deployment.gitSource) && text(deployment.gitSource.ref)
        ? deployment.gitSource.ref : deployment.meta.githubCommitRef;
      const id = deployment.uid ?? deployment.id;
      if (!text(deployment.projectId) || !text(ref) || !text(id)) {
        throw new PluginError({ code: 'provider_response_invalid' });
      }
      if (deployment.projectId === identity.providerResourceId && ref === branch) ids.add(id);
    }
    const next = value.pagination.next;
    if (next === null) return [...ids];
    if (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= 0 || cursors.has(next)) {
      throw new PluginError({ code: 'provider_response_invalid' });
    }
    cursors.add(next);
    url.searchParams.set('until', String(next));
  }
}

/** Vercel DELETE v13 acknowledges the removed ID and its final state. A 404 also proves absence. */
export async function deleteVercelManagedPreviewDeployment(identity: ProjectCoordinates, id: string, context: VercelPlatformContext) {
  let response: HttpResponse;
  try {
    response = await send(context, endpoint(`/v13/deployments/${encodeURIComponent(id)}`, identity.providerAccountId),
      ['write', 'DELETE'], undefined, 'teardown');
  } catch (error) {
    if (isPluginError(error) && error.data.failureCause?.httpStatus === 404) return;
    throw error;
  }
  if (response.status === 404) return;
  const refused = rejected(response, 'teardown');
  if (refused) throw new PluginError({ code: refused.code,
    failureCause: projectActionFailureCauseV1(response, 'deployment.vercel.teardown.send') });
  const removed = body(response);
  if (!record(removed) || removed.uid !== id || removed.state !== 'DELETED') {
    throw new PluginError({ code: 'outcome_unknown', details: { phase: 'teardown' } });
  }
}

export type VercelUploadedFile = Readonly<{ file: string; sha: string; size: number; mode: number }>;
type UploadSelection = Pick<VercelProjectPreparation, 'providerIdentity' | 'providerEnvironment' | 'projectName'>
  & Readonly<{ actionOperationId?: string }>;

/** Raw bytes and file modes follow the REST upload contract and official Vercel client. */
export async function uploadVercelSourceFile(bytes: Uint8Array, sha: string,
  accountId: string, context: VercelPlatformContext): Promise<DeploymentTargetRoleFailureV1 | null> {
  try {
    return rejected(await send(context, endpoint('/v2/files', accountId), ['write', 'POST'], {
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength), 'x-vercel-digest': sha },
      body: bytes,
    }), 'source');
  } catch (error) {
    if (isPluginError(error)) throw error;
    context.signal.throwIfAborted();
    return failure('provider_request_failed', 'source');
  }
}

/** The files arm starts a remote build and shares Git deployment normalization/recovery. */
export async function deployVercelFiles(input: UploadSelection & Readonly<{
  files: readonly VercelUploadedFile[]; sha?: string;
}>, context: VercelPlatformContext): Promise<Outcome> {
  // commitRef preserves Vercel's branch-specific Preview environment selection
  // for non-Git uploads; it never asks Vercel to fetch or move the reviewed SHA.
  const branch = input.providerEnvironment.selection.kind === 'preview' ? input.providerEnvironment.selection.gitBranch : undefined;
  return deployVercelRelease(input, { files: input.files,
    ...(input.sha ? { gitMetadata: { commitSha: input.sha, ...(branch ? { commitRef: branch } : {}) } } : {}) }, context);
}

/**
 * Instant Rollback pauses automatic alias assignment. Complete that extra write inside
 * Deploy's admitted write operation. The Observe role only reads build and traffic state.
 */
async function deployVercelRelease(input: UploadSelection, source: Readonly<Record<string, unknown>>, context: VercelPlatformContext,
  repositoryKind?: Repository['kind']): Promise<Outcome> {
  const identity = input.providerIdentity;
  let traffic: Awaited<ReturnType<typeof readVercelProjectTraffic>> | null = null;
  if (input.providerEnvironment.selection.kind === 'production') {
    try { traffic = await readVercelProjectTraffic(identity, context); }
    catch (error) {
      if (isPluginError(error)) throw error;
      context.signal.throwIfAborted();
      // Nothing was sent yet, so this is a failure and not an unknown outcome.
      return failure('deployment_unavailable', 'source', { error });
    }
  }
  const needsPromotion = traffic?.autoAssignCustomDomains === false
    && traffic.job?.type === 'rollback';
  const accepted = await createVercelDeployment(input, source, context, repositoryKind, traffic ? true : undefined);
  if (!traffic || 'code' in accepted || !accepted.providerDeploymentId) return accepted;
  if (!needsPromotion && accepted.state !== 'succeeded') return accepted;
  const providerDeploymentId = accepted.providerDeploymentId;
  let result = accepted;
  try {
    if (needsPromotion) {
      while (result.state === 'running' || result.state === 'queued') {
        await sleepWithSignal(readVercelDeploymentStatusIntervalMs(context.now() - accepted.observedAtMs), context.signal);
        const next = await readVercelDeploymentObservation({ providerIdentity: identity, providerDeploymentId }, context, { buildOnly: true });
        if ('code' in next) return { ...result, state: 'outcome_unknown',
          failureCause: projectActionFailureCauseV1(next, 'deployment.vercel.observe') };
        result = next;
      }
      if (result.state !== 'succeeded') return result;
      const response = await requestVercelTrafficChange(identity, 'promote', providerDeploymentId, context);
      if ('code' in response) return { ...result, state: response.code === 'outcome_unknown' ? 'outcome_unknown' : 'failed',
        failureCause: projectActionFailureCauseV1(response, 'deployment.vercel.traffic') };
    }
  } catch (error) {
    return { ...result, state: 'outcome_unknown', failureCause: projectActionFailureCauseV1(error, 'deployment.vercel.traffic') };
  }
  try {
    return await confirmVercelProductionTraffic(identity, result, context);
  } catch {
    // The accepted build is known; only its address isn't. The next observation confirms it.
    const { urls: _urls, builtInUrls: _builtInUrls, ...pending } = result;
    return { ...pending, state: 'running' };
  }
}

/** Manual Promote and post-rollback Deploy use the same provider mutation. */
export async function requestVercelTrafficChange(identity: ProjectCoordinates, operation: 'promote' | 'rollback', id: string,
  context: VercelPlatformContext): Promise<HttpResponse | DeploymentTargetRoleFailureV1> {
  const response = await sendVercelDeploymentMutation(context, endpoint(
    `/v${operation === 'promote' ? '10' : '1'}/projects/${encodeURIComponent(identity.providerResourceId)}/${operation}/${encodeURIComponent(id)}`,
    identity.providerAccountId));
  if ('code' in response) return response;
  if (response.status === 409) return failure('deployment_conflict', 'send', { status: response.status });
  return rejected(response, 'send') ?? response;
}

export async function createVercelDeployment(input: UploadSelection, source: Readonly<Record<string, unknown>>, context: VercelPlatformContext,
  repositoryKind?: Repository['kind'], buildOnly?: true): Promise<Outcome> {
  const environment = input.providerEnvironment.selection;
  const target = environment.kind === 'production' ? { target: 'production' }
    : environment.kind === 'custom' ? { customEnvironmentSlugOrId: environment.id } : {};
  // A project's first deployment otherwise needs explicit projectSettings (400 missing_project_settings).
  // Vercel's documented opt-in keeps its framework auto-detection, as the Vercel CLI does with --yes.
  const url = new URL(endpoint('/v13/deployments', input.providerIdentity.providerAccountId));
  url.searchParams.set('skipAutoDetectionConfirmation', '1');
  const response = await sendVercelDeploymentMutation(context, url.href,
    { headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({
      name: input.projectName, project: input.providerIdentity.providerResourceId, ...target,
      ...source,
      ...(input.actionOperationId === undefined ? {} : { meta: {
        ...(record(source.meta) ? source.meta : {}), [deploymentOperationMetaKey]: input.actionOperationId,
      } }),
    })) }, repositoryKind);
  if ('code' in response) return response;
  return observation(response, context, 'send', { project: input.providerIdentity.providerResourceId,
    environment: input.providerIdentity.providerEnvironment, buildOnly });
}

/**
 * https://vercel.com/docs/rest-api/deployments/cancel-a-deployment
 * PATCH v12 returns CANCELED, or 400 when already terminal. An exact read
 * reconciles that terminal response or response loss; no cancel retry occurs.
 */
export async function cancelVercelDeployment(input: ObservationInput, context: VercelPlatformContext): Promise<Outcome> {
  context.signal.throwIfAborted();
  if (!input.providerDeploymentId) return failure('outcome_unknown', 'cancel');
  let response: HttpResponse;
  try {
    response = await send(context, endpoint(`/v12/deployments/${encodeURIComponent(input.providerDeploymentId)}/cancel`,
      input.providerIdentity.providerAccountId), ['write', 'PATCH'], undefined, 'cancel');
  } catch (error) {
    // A terminal 400 or uncertain write can be reconciled by the same exact read while the operation is live.
    if (isPluginError(error) && (context.signal.aborted
      || (error.code !== 'outcome_unknown' && error.data.failureCause?.httpStatus !== 400))) throw error;
    if (context.signal.aborted) return failure('outcome_unknown', 'cancel');
    return observeVercelDeployment(input, context);
  }
  if (response.status === 400) return observeVercelDeployment(input, context);
  return observation(response, context, 'cancel', { id: input.providerDeploymentId, environment: input.providerIdentity.providerEnvironment });
}

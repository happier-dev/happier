import type { ScmComparisonSource } from './comparison.js';
import { ScmHostingProviderKindSchema } from './hostingProviderKind.js';
import type { ScmHostingProviderRef } from './pullRequests.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { encodeBase64 } from '../crypto/base64.js';

const GITHUB_COLLISION_SCOPE_PREFIX = 'github:';
const PULL_REQUEST_WEB_SEGMENT = {
  github: 'pull',
  gitlab: 'merge_requests',
  bitbucket: 'pull-requests',
  'azure-devops': 'pullrequest',
} as const;

/** Namespace shared by GitHub repository setup and Triage entries. */
export function githubRepositoryCollisionScope(repositoryId: string): string {
  return `${GITHUB_COLLISION_SCOPE_PREFIX}${repositoryId}`;
}

export function readGithubRepositoryCollisionScopeId(scope: string): string | null {
  return scope.startsWith(GITHUB_COLLISION_SCOPE_PREFIX)
    ? scope.slice(GITHUB_COLLISION_SCOPE_PREFIX.length)
    : null;
}

/** Repository event namespace; baseUrl is the forge owner's canonical deployment URL. */
export function gitlabRepositoryEventSourceInstanceId(baseUrl: string, repositoryId: string): string {
  return `gitlab:${encodeBase64(new TextEncoder().encode(baseUrl), 'base64url')}:${repositoryId}`;
}

export const ScmHostingRepositoryIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  kind: ScmHostingProviderKindSchema,
  deployment: z.string().check(z.minLength(1)),
  repository: z.string().check(z.minLength(1)),
}).check(z.refine(value => normalizeScmHostingRepositoryIdentity(value) !== null)));

export const ScmHostingRepositoryIdentityV1ProtocolSchema = projectZodProtocolSchema(ScmHostingRepositoryIdentityV1Schema);

/**
 * The joinable identity of one repository on one forge deployment.
 *
 * It is derived from an already RESOLVED `ScmHostingProviderRef` — the SCM
 * owner's own answer for a working copy — and never from a git remote URL, a
 * local path, or a display label. Two observers that resolved the same
 * repository produce equal identities; nothing else does.
 */
export type ScmHostingRepositoryIdentityV1<
  TKind extends ScmHostingProviderRef['kind'] = ScmHostingProviderRef['kind'],
> = Readonly<{
  kind: TKind;
  /** The forge deployment: origin plus the deployment's own base path. */
  deployment: string;
  /** The forge's source-canonical comparable repository identity. */
  repository: string;
}>;

const CASE_INSENSITIVE_REPOSITORY_KINDS = new Set<ScmHostingProviderRef['kind']>([
  'github',
  'gitlab',
  'bitbucket',
]);

function stripSurroundingSlashes(value: string): string {
  return value.replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * Reads the joinable identity, or `null` when the ref cannot prove one.
 *
 * A ref without `nameWithOwner` is a forge binding that never resolved a
 * repository. It yields `null` rather than a deployment-only identity, because
 * a deployment-only identity would match every repository on that forge.
 */
export function normalizeScmHostingRepositoryIdentity<TKind extends ScmHostingProviderRef['kind']>(
  value: Readonly<{
    kind: TKind;
    deployment?: unknown;
    repository?: unknown;
  }>,
): ScmHostingRepositoryIdentityV1<TKind> | null;
export function normalizeScmHostingRepositoryIdentity(
  value: Readonly<{
    kind?: unknown;
    deployment?: unknown;
    repository?: unknown;
  }> | null | undefined,
): ScmHostingRepositoryIdentityV1 | null;
export function normalizeScmHostingRepositoryIdentity(
  value: Readonly<{
    kind?: unknown;
    deployment?: unknown;
    repository?: unknown;
  }> | null | undefined,
): ScmHostingRepositoryIdentityV1 | null {
  if (!value) return null;
  const kind = ScmHostingProviderKindSchema.safeParse(value.kind);
  const deployment = typeof value.deployment === 'string' ? value.deployment.trim() : '';
  const repository = typeof value.repository === 'string'
    ? stripSurroundingSlashes(value.repository.trim())
    : '';
  if (!kind.success || !deployment || !repository) return null;

  let parsed: URL;
  try {
    parsed = new URL(deployment);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;

  const basePath = stripSurroundingSlashes(parsed.pathname);
  return Object.freeze({
    kind: kind.data,
    deployment: basePath ? `${parsed.origin}/${basePath}` : parsed.origin,
    repository: CASE_INSENSITIVE_REPOSITORY_KINDS.has(kind.data)
      ? repository.toLowerCase()
      : repository,
  });
}

export function readScmHostingRepositoryIdentity(
  hostingProvider: Readonly<{
    kind?: unknown;
    baseUrl?: unknown;
    nameWithOwner?: unknown;
  }> | null | undefined,
): ScmHostingRepositoryIdentityV1 | null {
  return normalizeScmHostingRepositoryIdentity(hostingProvider
    ? {
        kind: hostingProvider.kind,
        deployment: hostingProvider.baseUrl,
        repository: hostingProvider.nameWithOwner,
      }
    : hostingProvider);
}

/**
 * Builds a pull-request web URL on an SCM-resolved deployment. An explicit repository
 * path is relative to that deployment, including the project on Azure.
 */
export function buildScmHostingPullRequestWebUrl(
  identity: ScmHostingRepositoryIdentityV1,
  number: number,
  repositoryPath?: string,
): string | null {
  if (!Number.isSafeInteger(number) || number < 1) return null;
  try {
    const deployment = new URL(identity.deployment);
    if (deployment.protocol !== 'https:' || deployment.username || deployment.password
      || deployment.search || deployment.hash) return null;
    const base = `${deployment.origin}${deployment.pathname.replace(/\/+$/u, '')}`;
    const segments = (repositoryPath ?? identity.repository).split('/');
    if (segments.some(segment => !segment || segment === '.' || segment === '..' || /[\\?#]/u.test(segment))) return null;
    const path = segments.map(segment => encodeURIComponent(segment)).join('/');
    switch (identity.kind) {
      case 'github':
        return segments.length === 2 ? `${base}/${path}/${PULL_REQUEST_WEB_SEGMENT.github}/${number}` : null;
      case 'gitlab':
        return segments.length >= 2 ? `${base}/${path}/-/${PULL_REQUEST_WEB_SEGMENT.gitlab}/${number}` : null;
      case 'bitbucket':
        return segments.length === 2 ? `${base}/${path}/${PULL_REQUEST_WEB_SEGMENT.bitbucket}/${number}` : null;
      case 'azure-devops': {
        // A checkout identity includes the organization already named by the deployment.
        const projectAndRepository = repositoryPath === undefined ? segments.slice(1) : segments;
        if (projectAndRepository.length !== 2) return null;
        const [project, repository] = projectAndRepository.map(segment => encodeURIComponent(segment));
        return `${base}/${project}/_git/${repository}/${PULL_REQUEST_WEB_SEGMENT['azure-devops']}/${number}`;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

type PullRequestAddress = Pick<Extract<ScmComparisonSource, { kind: 'pullRequest' }>['locator'], 'providerId' | 'repository' | 'number'>;

function readScmHostingPullRequestAddress(value: string): PullRequestAddress | null {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    const rawSegments = stripSurroundingSlashes(url.pathname).split('/');
    const segments = rawSegments.map(decodeURIComponent);
    if (segments.some(segment => !segment || /[\\/]/u.test(segment))) return null;
    const numberText = segments.at(-1);
    if (!numberText || !/^[1-9][0-9]*$/u.test(numberText)) return null;
    const number = Number(numberText);
    if (!Number.isSafeInteger(number)) return null;

    const path = segments.slice(0, -2);
    switch (segments.at(-2)) {
      case PULL_REQUEST_WEB_SEGMENT.github:
      case PULL_REQUEST_WEB_SEGMENT.bitbucket:
        if (path.length < 2) return null;
        return { providerId: segments.at(-2) === PULL_REQUEST_WEB_SEGMENT.github ? 'github' : 'bitbucket',
          repository: path.slice(-2).join('/'), number };
      case PULL_REQUEST_WEB_SEGMENT.gitlab:
        if (path.length < 3 || path.at(-1) !== '-') return null;
        // GitLab's comparison locator includes the origin and any deployment path.
        return { providerId: 'gitlab', repository: `${url.origin}/${rawSegments.slice(0, -3).join('/')}`, number };
      case PULL_REQUEST_WEB_SEGMENT['azure-devops']: {
        const repository = path.at(-1);
        if (!repository || path.at(-2) !== '_git') return null;
        const prefix = path.slice(0, -2);
        // Azure Services can put the organization in the host and omit an eponymous project.
        const legacyOrganization = /^([^.]+)\.visualstudio\.com$/u.exec(url.hostname)?.[1];
        const services = url.hostname === 'dev.azure.com' || legacyOrganization !== undefined;
        const defaultProject = services && prefix.length === (legacyOrganization ? 0 : 1);
        const project = defaultProject ? repository : prefix.pop();
        if (!project) return null;
        const organization = prefix.at(-1) ?? legacyOrganization ?? url.host;
        return { providerId: 'azure-devops', repository: `${organization}/${project}/${repository}`, number };
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Compares the repository and number in a browser URL to a saved SCM comparison locator. */
export function matchScmHostingPullRequestWebUrl(locator: PullRequestAddress, value: string): boolean | null {
  if (!Object.hasOwn(PULL_REQUEST_WEB_SEGMENT, locator.providerId)) return null;
  const address = readScmHostingPullRequestAddress(value);
  if (!address) return null;
  if (address.providerId !== locator.providerId || address.number !== locator.number) return false;

  if (locator.providerId === 'github' || locator.providerId === 'bitbucket') {
    return address.repository.toLowerCase() === locator.repository.toLowerCase();
  }
  if (address.repository === locator.repository) return true;
  // GitLab's locator lowercases the repository path but preserves the deployment prefix.
  // The key does not mark that boundary, so case alone cannot prove a different address.
  if (locator.providerId === 'gitlab' && address.repository.toLowerCase() === locator.repository.toLowerCase()) return null;
  return false;
}

/** Reads a project or pull-request URL against a known forge deployment. */
export function readScmHostingRepositoryIdentityFromWebUrl(
  identity: ScmHostingRepositoryIdentityV1,
  value: string,
  kind: 'project' | 'pullRequest',
): ScmHostingRepositoryIdentityV1 | null {
  try {
    const url = new URL(value);
    const base = new URL(identity.deployment);
    const prefix = `${base.pathname.replace(/\/$/, '')}/`;
    if (url.origin !== base.origin || url.username || url.password || !url.pathname.startsWith(prefix)) return null;
    const path = url.pathname.slice(prefix.length).replace(/\/$/, '');
    const segments = path.split('/');
    const repositorySegments = identity.repository.split('/');
    // The deployment already identifies the organization (or server collection).
    // Azure puts only the project and repository on the web route below it.
    if (identity.kind === 'azure-devops' && segments[1] === '_git') {
      const [project, , name, ...suffix] = segments;
      if (!project || !name || (kind === 'pullRequest' ? suffix.length === 0 : suffix.length !== 0)) return null;
      const decoded = [project, name].map(segment => decodeURIComponent(segment));
      if (decoded.some(segment => segment.includes('/'))) return null;
      return normalizeScmHostingRepositoryIdentity({ ...identity, repository: [repositorySegments[0], ...decoded].join('/') });
    }
    const repository = kind === 'project'
      ? path.replace(/\.git$/, '')
      : segments.length > repositorySegments.length ? segments.slice(0, repositorySegments.length).join('/') : null;
    return normalizeScmHostingRepositoryIdentity({ ...identity, repository });
  } catch {
    return null;
  }
}

/**
 * Whether two resolved identities address the same repository.
 *
 * Every component is compared exactly. Repository case rules are source-owned:
 * the source publishes its canonical comparable repository identity and the
 * working snapshot publishes the corresponding canonical identity. Applying a
 * universal case fold here would silently apply one forge's addressing rules to
 * every other forge, including custom/self-hosted deployments whose repository
 * paths may be case-sensitive.
 */
export function sameScmHostingRepositoryIdentity(
  left: ScmHostingRepositoryIdentityV1 | null | undefined,
  right: ScmHostingRepositoryIdentityV1 | null | undefined,
): boolean {
  if (!left || !right) return false;
  return left.kind === right.kind
    && left.deployment === right.deployment
    && left.repository === right.repository;
}

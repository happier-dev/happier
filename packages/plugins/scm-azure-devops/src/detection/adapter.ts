import type { HostingProviderRoutingCapability, ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';

import {
  AZURE_DEVOPS_PLUGIN_ID,
  AZURE_DEVOPS_SCM_HOSTING_PROVIDER_LOCAL_ID,
} from '../azureDevopsContracts.js';
import { readVisualStudioOrganization } from '../parsing/visualStudioOrganization.js';
import { encodeCompareRef, parseScmRemoteUrl, stripTrailingSlash, withoutAzureUserName } from './remoteUrl.js';

export { AZURE_DEVOPS_SCM_HOSTING_PROVIDER_LOCAL_ID };
export const AZURE_DEVOPS_SCM_HOSTING_PROVIDER_ID = `${AZURE_DEVOPS_PLUGIN_ID}/${AZURE_DEVOPS_SCM_HOSTING_PROVIDER_LOCAL_ID}`;
export const AZURE_DEVOPS_REMOTE_HOST_MATCHERS = Object.freeze({
  exactHosts: Object.freeze(['dev.azure.com', 'ssh.dev.azure.com']),
  suffixHosts: Object.freeze(['.visualstudio.com']),
});
export const AZURE_DEVOPS_URL_SAFETY = Object.freeze({
  allowedSchemes: Object.freeze(['https:']),
  allowedBaseUrls: Object.freeze(['https://dev.azure.com']),
  allowedOrigins: Object.freeze(['https://dev.azure.com']),
});

export type ScmHostingProviderDetectionInput = Readonly<{
  remoteName: string | null;
  remoteUrl: string;
  connectedAccountBases?: readonly string[];
}>;

export type ScmHostingProviderCompareUrlInput = Readonly<{
  provider: ScmHostingProviderRef;
  base: string;
  head: string;
}>;

export type AzureDevopsScmHostingProviderAdapter = HostingProviderRoutingCapability & Readonly<{
  detectRemote(input: ScmHostingProviderDetectionInput): ScmHostingProviderRef | null;
  buildCompareUrl(input: ScmHostingProviderCompareUrlInput): string | null;
}>;

type AzureRemoteProject = Readonly<{
  organization: string;
  project: string;
  repository: string;
  baseUrl: string;
  webOrigin: string;
}>;

type AzureProviderBaseContext = Readonly<{
  organization: string;
  baseUrl: string;
  webOrigin: string;
}>;

function isAzureServicesHost(host: string): boolean {
  return AZURE_DEVOPS_REMOTE_HOST_MATCHERS.exactHosts.some((candidate) => candidate === host)
    || AZURE_DEVOPS_REMOTE_HOST_MATCHERS.suffixHosts.some((suffix) => host.endsWith(suffix));
}

/** Azure drops the project from the address of a repository that carries its project's name. */
export function withProjectSegment(host: string, segments: readonly string[]): readonly string[] {
  const at = host === 'dev.azure.com' ? 1 : readVisualStudioOrganization(host) ? 0 : -1;
  const repository = segments[at + 1];
  return at < 0 || segments[at] !== '_git' || segments.length !== at + 2 || !repository
    ? segments : [...segments.slice(0, at), repository, ...segments.slice(at)];
}

function readCurrentHttpsProject(host: string, segments: readonly string[]): AzureRemoteProject | null {
  if (host !== 'dev.azure.com' || segments.length !== 4 || segments[2] !== '_git') return null;
  const [organization, project, , repository] = segments;
  if (!organization || !project || !repository) return null;
  return {
    organization,
    project,
    repository,
    baseUrl: `https://dev.azure.com/${organization}`,
    webOrigin: 'https://dev.azure.com',
  };
}

function readCurrentSshProject(host: string, segments: readonly string[]): AzureRemoteProject | null {
  if (host !== 'ssh.dev.azure.com' || segments.length !== 4 || segments[0] !== 'v3') return null;
  const [, organization, project, repository] = segments;
  if (!organization || !project || !repository) return null;
  return {
    organization,
    project,
    repository,
    baseUrl: `https://dev.azure.com/${organization}`,
    webOrigin: 'https://dev.azure.com',
  };
}

function readLegacyHttpsProject(host: string, segments: readonly string[]): AzureRemoteProject | null {
  const organization = readVisualStudioOrganization(host);
  if (!organization || segments.length !== 3 || segments[1] !== '_git') return null;
  const [project, , repository] = segments;
  if (!project || !repository) return null;
  const baseUrl = `https://${host}`;
  return {
    organization,
    project,
    repository,
    baseUrl,
    webOrigin: baseUrl,
  };
}

function readLegacySshProject(host: string, segments: readonly string[]): AzureRemoteProject | null {
  const hostOrganization = readVisualStudioOrganization(host);
  if (!hostOrganization || segments.length !== 4 || segments[0] !== 'v3') return null;
  const [, organization, project, repository] = segments;
  if (!organization || organization !== hostOrganization || !project || !repository) return null;
  const baseUrl = `https://${host}`;
  return {
    organization,
    project,
    repository,
    baseUrl,
    webOrigin: baseUrl,
  };
}

/**
 * Azure DevOps Server has no product-owned hostname. Its HTTPS clone URL identifies itself by the
 * source-owned `.../{collection}/{project}/_git/{repository}` route instead, with any configured
 * virtual-directory segments retained ahead of the collection.
 */
function readServerHttpsProject(webOrigin: string, segments: readonly string[]): AzureRemoteProject | null {
  if (segments.length < 4 || segments[segments.length - 2] !== '_git') return null;
  const repository = segments[segments.length - 1];
  const project = segments[segments.length - 3];
  const baseSegments = segments.slice(0, -3);
  const organization = baseSegments[baseSegments.length - 1];
  if (!organization || !project || !repository) return null;
  return {
    organization,
    project,
    repository,
    baseUrl: `${webOrigin}/${baseSegments.map(encodeURIComponent).join('/')}`,
    webOrigin,
  };
}

function readAzureRemoteProject(
  scheme: 'https:' | 'ssh:' | 'scp:',
  host: string,
  path: string,
  port: number | null,
): AzureRemoteProject | null {
  const segments = path.split('/').filter(Boolean);
  if (port !== null) {
    if (scheme !== 'https:' || isAzureServicesHost(host)) return null;
    return readServerHttpsProject(`https://${host}:${port}`, segments);
  }
  if (scheme === 'https:') {
    const named = withProjectSegment(host, segments);
    return readCurrentHttpsProject(host, named)
      ?? readLegacyHttpsProject(host, named)
      ?? readServerHttpsProject(`https://${host}`, segments);
  }
  if (scheme === 'ssh:' || scheme === 'scp:') {
    return readCurrentSshProject(host, segments) ?? readLegacySshProject(host, segments);
  }
  return null;
}

/**
 * Happier writes a repository as its deployment followed by `organization/project/repository`, and that text comes back
 * as an address. A server's is read only below a connected collection: elsewhere it could be another service's group path.
 */
function readHappierProject(
  host: string,
  port: number | null,
  path: string,
  connectedAccountBases: readonly string[],
): AzureRemoteProject | null {
  const segments = path.split('/').filter(Boolean);
  const services = host === 'dev.azure.com' && segments[0] ? [`https://${host}/${encodeURIComponent(segments[0])}`]
    : readVisualStudioOrganization(host) ? [`https://${host}`] : [];
  for (const base of [...services, ...connectedAccountBases]) {
    const context = readAzureDevopsProviderBaseContext(base);
    if (!context || context.webOrigin !== `https://${host}${port === null ? '' : `:${port}`}`) continue;
    const baseSegments = decodeURIComponent(new URL(context.baseUrl).pathname).split('/').filter(Boolean);
    const [organization, project, repository, ...rest] = segments.slice(baseSegments.length);
    if (!project || !repository || rest.length > 0 || project === '_git' || repository === '_git'
      || organization?.toLowerCase() !== context.organization.toLowerCase()
      || baseSegments.some((segment, index) => segment.toLowerCase() !== segments[index]?.toLowerCase())) continue;
    return { organization: context.organization, project, repository, baseUrl: context.baseUrl, webOrigin: context.webOrigin };
  }
  return null;
}

function buildNameWithOwner(project: AzureRemoteProject): string {
  return `${project.organization}/${project.project}/${project.repository}`;
}

function buildRepositoryWebUrl(project: AzureRemoteProject): string {
  return `${stripTrailingSlash(project.baseUrl)}/${encodeURIComponent(project.project)}/_git/${encodeURIComponent(project.repository)}`;
}

function isSafeNameWithOwnerSegment(value: string): boolean {
  return value.length > 0
    && value !== '.'
    && value !== '..'
    && !value.includes('?')
    && !value.includes('#');
}

export function readAzureDevopsProviderBaseContext(baseUrl: string): AzureProviderBaseContext | null {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;

  const host = parsed.hostname.toLowerCase();
  if (parsed.port && isAzureServicesHost(host)) return null;
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (host === 'dev.azure.com') {
    if (segments.length !== 1 || !isSafeNameWithOwnerSegment(segments[0])) return null;
    return {
      organization: segments[0],
      baseUrl: `https://dev.azure.com/${segments[0]}`,
      webOrigin: parsed.origin,
    };
  }

  const organization = readVisualStudioOrganization(host);
  if (organization && segments.length === 0) {
    return {
      organization,
      baseUrl: `https://${host}`,
      webOrigin: parsed.origin,
    };
  }

  if (segments.length === 0) return null;
  let serverCollection: string;
  try {
    serverCollection = decodeURIComponent(segments[segments.length - 1] ?? '');
  } catch {
    return null;
  }
  if (!isSafeNameWithOwnerSegment(serverCollection)) return null;
  return {
    organization: serverCollection,
    baseUrl: `${parsed.origin}${stripTrailingSlash(parsed.pathname)}`,
    webOrigin: parsed.origin,
  };
}

export const azureDevopsHostingProviderAdapter: AzureDevopsScmHostingProviderAdapter = Object.freeze({
  listDeployments({ connectedAccountBases }) {
    const deployments = new Map<string, ScmHostingProviderRef>();
    for (const base of connectedAccountBases ?? []) {
      const context = readAzureDevopsProviderBaseContext(base);
      if (!context || deployments.has(context.baseUrl)) continue;
      deployments.set(context.baseUrl, {
        id: AZURE_DEVOPS_SCM_HOSTING_PROVIDER_ID,
        kind: 'azure-devops',
        displayName: 'Azure DevOps',
        baseUrl: context.baseUrl,
        urlSafety: {
          allowedSchemes: ['https:'],
          allowedBaseUrls: [context.baseUrl],
          allowedOrigins: [context.webOrigin],
        },
      });
    }
    return [...deployments.values()];
  },
  detectRemote(input) {
    const parsed = parseScmRemoteUrl(withoutAzureUserName(input.remoteUrl));
    if (!parsed) return null;
    const scheme = parsed.syntax === 'scp' ? ('scp:' as const) : parsed.protocol;
    const port = parsed.syntax === 'scp' ? null : parsed.port;
    let path = parsed.path;
    if (scheme === 'scp:') {
      try { path = decodeURIComponent(path); } catch { return null; }
      if (path.includes('?') || path.includes('#')) return null;
    }
    const project = readAzureRemoteProject(scheme, parsed.host, path, port)
      ?? (scheme === 'https:' ? readHappierProject(parsed.host, port, path, input.connectedAccountBases ?? []) : null);
    if (!project) return null;
    return {
      id: AZURE_DEVOPS_SCM_HOSTING_PROVIDER_ID,
      kind: 'azure-devops',
      displayName: 'Azure DevOps',
      baseUrl: project.baseUrl,
      nameWithOwner: buildNameWithOwner(project),
      repositoryWebUrl: buildRepositoryWebUrl(project),
      remoteName: input.remoteName ?? undefined,
      urlSafety: {
        allowedSchemes: ['https:'],
        allowedBaseUrls: [project.baseUrl],
        allowedOrigins: [project.webOrigin],
      },
    };
  },
  buildCompareUrl(input) {
    const { provider } = input;
    if (
      provider.id !== AZURE_DEVOPS_SCM_HOSTING_PROVIDER_ID
      || provider.kind !== 'azure-devops'
      || !provider.nameWithOwner
    ) {
      return null;
    }
    const context = readAzureDevopsProviderBaseContext(provider.baseUrl);
    if (!context) return null;
    const parts = provider.nameWithOwner.split('/');
    if (parts.length !== 3) return null;
    const [organization, project, repository] = parts;
    if (organization !== context.organization) return null;
    if (!parts.every(isSafeNameWithOwnerSegment)) return null;
    const baseUrl = stripTrailingSlash(context.baseUrl);
    const repositoryWebUrl = `${baseUrl}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repository)}`;
    if (provider.repositoryWebUrl !== repositoryWebUrl) return null;
    return `${baseUrl}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repository)}/branchCompare?baseVersion=GB${encodeCompareRef(input.base)}&targetVersion=GB${encodeCompareRef(input.head)}`;
  },
});

import type { ScmRepositoryCloneTarget } from '@happier-dev/plugin-sdk/scm';
import type { HostingProviderRepositoryCloneCapability } from '@happier-dev/plugin-sdk/scm/hosting';

import { encodeAzureDevOpsPatAuthorization } from '../auth/azureDevopsConnectedAccountRuntime.js';
import { azureDevopsHostingProviderAdapter } from '../detection/adapter.js';
import { buildAzureRepositoryWebUrl, readAzureDevopsRepositoryCoordinates } from '../parsing/azureDevopsCoordinates.js';
import { createAzureDevOpsApiClient } from '../triage/client.js';
import { normalizeAzureDevOpsBaseUrl } from '../triage/origin.js';
import { createAzureAuthRequiredError, createAzureCommandFailedError, createAzureInvalidRequestError, createAzureNotFoundError } from './errors.js';
import { mapAzureRepositorySummary } from './mapping.js';

type CloneAuthentication = NonNullable<HostingProviderRepositoryCloneCapability['resolveCloneAuthentication']>;

/** The connected account's token, in the one form Azure accepts for its API and for Git. */
const resolveCloneAuthentication: CloneAuthentication = async ({ provider, runtimeServices }) => {
  const material = await runtimeServices?.resolveScmHostingBasicAuthMaterialization?.({
    kind: 'scm_hosting_basic_auth', providerId: provider.id, host: new URL(provider.baseUrl).host, provider,
  });
  return material?.kind === 'available'
    ? { kind: 'available', authorizationHeader: encodeAzureDevOpsPatAuthorization(material.password) }
    : { kind: 'missing' };
};

function decodePath(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

export const azureDevopsRepositoryClone: HostingProviderRepositoryCloneCapability = Object.freeze({
  resolveCloneAuthentication,
  async describeCloneTargets(input) {
    const provider = { ...input.provider, nameWithOwner: input.repository.nameWithOwner };
    const coordinates = readAzureDevopsRepositoryCoordinates(provider);
    const base = normalizeAzureDevOpsBaseUrl(coordinates.organizationUrl);
    if (!base.ok) throw createAzureInvalidRequestError('Azure DevOps deployment address is unavailable');
    const authentication = await resolveCloneAuthentication(input);
    if (authentication.kind !== 'available') throw createAzureAuthRequiredError('Connect an Azure DevOps account for this organization');
    const client = createAzureDevOpsApiClient({
      origin: base.origin, authorization: { headers: { Authorization: authentication.authorizationHeader } }, now: () => Date.now(),
      transport: async ({ url, method, headers, signal }) => {
        // Azure can answer a rejected token with a sign-in redirect; the token must not follow it.
        const response = await fetch(url, { method, headers: { ...headers }, redirect: 'manual', signal });
        return { status: response.status, headers: Object.fromEntries(response.headers), bodyText: await response.text() };
      },
    });
    const answer = await client.request({
      route: { resource: 'repositories', project: coordinates.project, repositoryId: coordinates.repository },
      signal: input.signal ?? new AbortController().signal,
    });
    if (!answer.ok) {
      switch (answer.failure.class) {
        case 'unauthorized':
        case 'forbidden':
        case 'unexpectedRedirect':
          throw createAzureAuthRequiredError('Azure DevOps did not accept the connected account for this repository');
        case 'notFoundOrForbidden':
          throw createAzureNotFoundError('Azure DevOps repository was not found');
        default:
          throw createAzureCommandFailedError(answer.failure.detail);
      }
    }
    // Only Azure DevOps Services has public projects, and it says so.
    const repository = mapAzureRepositorySummary({ provider, coordinates, raw: answer.body,
      repositoryName: coordinates.repository, visibility: 'private' });
    if (!repository) throw createAzureCommandFailedError('Azure DevOps returned an invalid repository payload');
    // The repository's own web address is also its HTTPS clone address.
    const [, , repositoryName = coordinates.repository] = repository.nameWithOwner.split('/');
    const cloneUrl = buildAzureRepositoryWebUrl({ ...coordinates, repository: repositoryName });
    const ssh = repository.sshUrl
      ? azureDevopsHostingProviderAdapter.detectRemote({ remoteName: null, remoteUrl: repository.sshUrl }) : null;
    const targets: ScmRepositoryCloneTarget[] = [
      { protocol: 'https', url: cloneUrl, isDefault: true },
      ...(repository.sshUrl && ssh?.baseUrl === coordinates.organizationUrl
        && decodePath(ssh.nameWithOwner ?? '') === repository.nameWithOwner ? [{ protocol: 'ssh' as const, url: repository.sshUrl }] : []),
    ];
    return { auth: { state: 'authenticated', profileKind: 'connected_account' }, repository: { ...repository, cloneUrl }, targets };
  },
} satisfies HostingProviderRepositoryCloneCapability);

import { SCM_OPERATION_ERROR_CODES, type ScmHostingRepositorySummary, type ScmRepositoryCloneTarget } from '@happier-dev/plugin-sdk/scm';
import type { HostingProviderRepositoryCloneCapability, ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { gitlabHostingProviderAdapter } from './adapter.js';
import { authorizeGitlabHosting, createGitlabAccountRequiredError, GitlabHostingError } from './hostingRequest.js';
import { parseScmRemoteUrl } from './remoteUrl.js';
import { readGitlabRepository } from './repositoryPublishing.js';

function leadsToRepository(provider: ScmHostingProviderRef, repository: ScmHostingRepositorySummary, protocol: 'https' | 'ssh', url: string): boolean {
  if (protocol === 'https') {
    const detected = gitlabHostingProviderAdapter.detectRemote({ remoteName: null, remoteUrl: url, connectedAccountBases: [provider.baseUrl] });
    return url.startsWith('https://') && detected?.baseUrl === provider.baseUrl && detected.nameWithOwner === repository.nameWithOwner;
  }
  // SSH uses neither the HTTPS port nor the path prefix of a self-managed deployment.
  const parsed = parseScmRemoteUrl(url);
  return parsed !== null && (parsed.syntax === 'scp' || parsed.protocol === 'ssh:')
    && parsed.host === new URL(provider.baseUrl).hostname && parsed.path === repository.nameWithOwner;
}

export const gitlabRepositoryClone: HostingProviderRepositoryCloneCapability = {
  async resolveCloneAuthentication({ provider, runtimeServices }) {
    const material = await runtimeServices?.resolveScmHostingTokenMaterialization?.({ kind: 'scm_hosting_token', boundAccountOnly: true,
      providerId: provider.id, host: new URL(provider.baseUrl).host, provider });
    if (material?.kind !== 'available') return { kind: 'missing' };
    // Any user name is accepted beside a token: https://docs.gitlab.com/topics/git/clone/#clone-using-a-token
    return { kind: 'available', authorizationHeader: `Basic ${encodeBase64(new TextEncoder().encode(`oauth2:${material.token}`))}` };
  },
  async describeCloneTargets(input) {
    const { provider, repository: { nameWithOwner } } = input;
    const separator = nameWithOwner.lastIndexOf('/');
    const lookup = { provider, owner: nameWithOwner.slice(0, separator), repositoryName: nameWithOwner.slice(separator + 1),
      ...(input.runtimeServices ? { runtimeServices: input.runtimeServices } : {}), ...(input.signal ? { signal: input.signal } : {}) };
    const auth = await authorizeGitlabHosting(lookup, true);
    const repository = await readGitlabRepository(lookup, auth);
    if (!repository && auth.withoutSignIn) throw createGitlabAccountRequiredError();
    if (!repository) throw new GitlabHostingError('GitLab repository was not found.', SCM_OPERATION_ERROR_CODES.REMOTE_NOT_FOUND, true);
    const targets: ScmRepositoryCloneTarget[] = [];
    if (repository.cloneUrl && leadsToRepository(provider, repository, 'https', repository.cloneUrl)) {
      targets.push({ protocol: 'https', url: repository.cloneUrl, isDefault: true });
    }
    if (repository.sshUrl && leadsToRepository(provider, repository, 'ssh', repository.sshUrl)) {
      targets.push({ protocol: 'ssh', url: repository.sshUrl });
    }
    if (!targets.length) {
      throw new GitlabHostingError('GitLab did not give a clone address for this repository on the connected deployment.',
        SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, true);
    }
    return { auth: { state: 'authenticated', profileKind: auth.withoutSignIn ? 'no_auth' : 'connected_account' }, repository, targets };
  },
};

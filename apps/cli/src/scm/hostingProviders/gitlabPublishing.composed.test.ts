import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { runGit } from '../../../../../packages/plugins/scm-git/src/operations/repositoryCloneOperations.test-support';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { GITLAB_PLUGIN } from '@happier-dev/plugins-scm-gitlab/manifest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { resolvePublishTargetRecommendation, OWN_SERVER_DEPLOYMENT_TARGET_V1, projectDeploymentSuggestionTargetsV1 } from '@happier-dev/deployments';
import { createScmHostingProviderRegistry } from './registry';

async function withGitlabRegistry<T>(
  bases: readonly string[],
  run: (registry: ReturnType<typeof createScmHostingProviderRegistry>) => Promise<T>,
): Promise<T> {
  const kit = await createPluginTestkit({ manifest: GITLAB_PLUGIN.manifest, module: { activate: GITLAB_PLUGIN.activate } });
  try {
    const contribution = GITLAB_PLUGIN.manifest.contributes.scmHostingProviders[0];
    if (!contribution) throw new Error('Missing GitLab declaration');
    const adapter = kit.registration('scmHostingProviders', contribution.id);
    if (!adapter) throw new Error('Missing GitLab registration');
    const pluginId = GITLAB_PLUGIN.manifest.id;
    const registry = createScmHostingProviderRegistry({
      providers: [{ ...contribution, pluginId, displayName: 'GitLab' }],
      configuredDeploymentsByProviderId: new Map([[`${pluginId}/${contribution.id}`, { bases, status: 'complete' }]]),
      runtimeRegistrations: [{ pluginId, occurrenceId: 'gitlab-publishing-test', registration: { id: contribution.id, ...adapter } }],
    });
    return await run(registry);
  } finally { await kit.dispose(); }
}

it('exposes the activated GitLab publisher through the registry and recommends its own-server pairing', async () => {
  await withGitlabRegistry([], async registry => {
    const publishers = registry.providers.filter(row => registry.getRepositoryPublishing(row.id));
    expect(publishers.map(row => row.kind)).toContain('gitlab');
    const own = OWN_SERVER_DEPLOYMENT_TARGET_V1;
    expect(resolvePublishTargetRecommendation({ definition: null, deploy: { framework: 'html', output: 'static' },
      repositoryProviderKind: 'gitlab', publishProviderKinds: publishers.map(row => row.kind),
      targets: projectDeploymentSuggestionTargetsV1([own]).targets,
    }).offeredTargetIds).toContain(own.id);
  });
});

const publicGitlab = { baseUrl: 'https://gitlab.com', owner: 'public-team' };
const selfManagedGitlab = { baseUrl: 'https://forge.example.test:8443/gitlab', owner: 'private-team' };

it.each([
  { location: 'directory with only self-managed GitLab', deployments: [selfManagedGitlab], hasRemote: false },
  { location: 'directory with both GitLab connections', deployments: [publicGitlab, selfManagedGitlab], hasRemote: false },
  { location: 'repository with a configured GitLab remote', deployments: [publicGitlab, selfManagedGitlab], hasRemote: true },
])('lists connected GitLab publishing namespaces once from a $location', async ({ deployments, hasRemote }) => {
  const bases = deployments.map(({ baseUrl }) => baseUrl);
  const cwd = await mkdtemp(join(tmpdir(), 'happier-gitlab-publish-'));
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url);
    const deployment = deployments.find(({ baseUrl }) => url.startsWith(`${baseUrl}/api/v4/`));
    if (!deployment) throw new Error(`Unexpected GitLab deployment ${url}`);
    const { owner } = deployment;
    if (url.endsWith('/user')) return Response.json({ username: owner });
    if (url.endsWith('/namespaces?per_page=100')) return Response.json([{ id: 1, kind: 'group', full_path: owner }]);
    throw new Error(`Unexpected GitLab request ${url}`);
  });
  try {
    await withGitlabRegistry(bases, async hosting => {
      if (hasRemote) {
        runGit(cwd, ['init', '-b', 'main']);
        runGit(cwd, ['remote', 'add', 'origin', `${selfManagedGitlab.baseUrl}/${selfManagedGitlab.owner}/existing.git`]);
      }
      const registration = createGitScmBackendRuntimeRegistration();
      if (!registration.runtime) throw new Error('Git SCM test runtime is unavailable');
      const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
        definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
        executableDefinition: registration.runtime, registration,
        hostingProviderRuntimeServices: {
          resolveScmHostingProviderRegistry: async () => hosting,
          resolveScmHostingTokenMaterialization: async () => ({ kind: 'available', token: 'fixture-token' }),
        },
      })]);
      const result = await executeScmActionOperation({
        actionId: 'scm.hostingRepository.describePublishTargets',
        input: { cwd, providerKind: 'gitlab' }, workingDirectory: cwd, registry,
      });
      expect(result).toMatchObject({
        success: true,
        targets: expect.arrayContaining(deployments.map(({ baseUrl, owner }) =>
          expect.objectContaining({ owner, provider: expect.objectContaining({ baseUrl }) }),
        )),
      });
      expect(requests.sort()).toEqual(bases.flatMap(base => [
        `${base}/api/v4/namespaces?per_page=100`, `${base}/api/v4/user`,
      ]).sort());
    });
  } finally {
    vi.unstubAllGlobals();
    await rm(cwd, { recursive: true, force: true });
  }
});

import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { TriagePrepareReviewWorkspaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { expect, it } from 'vitest';

import { createScmHostingProviderRegistry } from '@/scm/hostingProviders/registry';
import { startPrivateReviewWorkspaceFixture } from '@/testkit/scm/privateReviewWorkspaceFixture';
import { gitlabHostingProviderAdapter, GITLAB_SCM_HOSTING_PROVIDER_ID } from '../../../../../packages/plugins/scm-gitlab/src/adapter';
import { GITLAB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../../../../packages/plugins/scm-gitlab/src/hostingIdentity';
import { gitlabRepositoryClone } from '../../../../../packages/plugins/scm-gitlab/src/repositoryClone';
import { prepareGitlabReviewWorkspaceAction } from '../../../../../packages/plugins/scm-gitlab/src/triage/operations';
import { createStubGitlabTransport, gitlabTestConfiguredInstance, GITLAB_TEST_ACCOUNT } from '../../../../../packages/plugins/scm-gitlab/src/triage/testkit/gitlabTriage.test-support';

it('prepares a private self-managed GitLab Review on a Machine without Git sign-in', async () => {
    const origin = 'https://gitlab.example.test:8443/gitlab';
    const repository = 'group/project';
    const cloneUrl = `${origin}/${repository}.git`;
    const branch = 'topic';
    const token = 'fixture-review-token';
    const pluginId = GITLAB_TEST_ACCOUNT.service.pluginId;
    const providerId = GITLAB_SCM_HOSTING_PROVIDER_ID;
    const registry = createScmHostingProviderRegistry({
        providers: [{ pluginId, id: GITLAB_SCM_HOSTING_PROVIDER_LOCAL_ID,
            kind: 'gitlab', displayName: 'GitLab', capabilities: [] }],
        runtimeRegistrations: [{ pluginId, occurrenceId: 'gitlab-review',
            registration: { id: GITLAB_SCM_HOSTING_PROVIDER_LOCAL_ID, adapter: {
                routing: gitlabHostingProviderAdapter, repositoryClone: gitlabRepositoryClone,
            } } }],
        configuredDeploymentsByProviderId: new Map([[providerId, { status: 'complete', bases: [origin] }]]),
    });
    const fixture = await startPrivateReviewWorkspaceFixture({
        cloneUrl, branch,
        account: { providerId, account: GITLAB_TEST_ACCOUNT },
        authorizationHeader: `Basic ${Buffer.from(`oauth2:${token}`).toString('base64')}`,
        hostingServices: {
            resolveScmHostingProviderRegistry: async () => registry,
            resolveScmHostingTokenMaterialization: async () => ({ kind: 'available', token, profileKey: 'fixture' }),
        },
    });
    try {
        const { baseSha, headSha, rootPath } = fixture;
        const instance = gitlabTestConfiguredInstance({ localInstanceKey: origin });
        const transport = createStubGitlabTransport({ origin, respond(request) {
            if (request.url === `${origin}/api/v4/projects/group%2Fproject/merge_requests/7`) {
                return { status: 200, body: { project_id: 3, iid: 7, references: { full: `${repository}!7` },
                    sha: headSha, diff_refs: { base_sha: baseSha, head_sha: headSha },
                    source_branch: branch, source_project_id: 3, target_project_id: 3 } };
            }
            if (request.url === `${origin}/api/v4/projects/3`) {
                return { status: 200, body: { id: 3, path_with_namespace: repository, http_url_to_repo: cloneUrl } };
            }
        } });
        const request = TriagePrepareReviewWorkspaceInputV1Schema.parse({
            v: 1, instance,
            entryRef: { source: instance.instance.source, kindId: 'merge-request',
                collisionScope: `gitlab:${Buffer.from(origin).toString('base64url')}:3`, entryId: '7' },
            lastKnownLocator: { v: 1, routingToken: repository },
            observed: { baseSha, headSha, nativeRevision: headSha, observedAtMs: 1_764_000_000_000 },
            workspace: { serverId: 'server-1', machineId: 'machine-1', rootPath },
        });
        const prepared = await prepareGitlabReviewWorkspaceAction(request, {
            ...transport.context,
            services: { ...transport.context.services, actions: { execute: fixture.execute as ActionsService['execute'] } },
        });
        expect(prepared, JSON.stringify({ prepared, git: fixture.requests, api: transport.requests.map(request => request.url) })).toMatchObject({
            kind: 'prepared', currentness: { kind: 'currentAtObservedHead' },
        });
        if (prepared.kind !== 'prepared') throw new Error('Review workspace was not prepared');
        expect(fixture.headAt(prepared.repositoryPath)).toBe(headSha);
        expect(fixture.requests).toEqual(expect.arrayContaining([
            expect.objectContaining({ path: '/repository.git/git-upload-pack', status: 200, hadAuthorizationHeader: true }),
        ]));
        expect(fixture.requests.some(request => request.status === 401)).toBe(false);
    } finally { await fixture.close(); }
});

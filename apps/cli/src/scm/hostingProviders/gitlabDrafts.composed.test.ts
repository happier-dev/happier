import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ScmHostingProviderRef } from '@happier-dev/protocol';
import { expect, it, vi } from 'vitest';

import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { GIT_PLUGIN, GIT_SCM_BACKEND_CONTRIBUTION } from '../../../../../packages/plugins/scm-git/src/manifest';
import { activate as activateAccount } from '../../../../../packages/plugins/scm-gitlab/src/accountRuntime';
import { gitlabHostingProviderAdapter, GITLAB_SCM_HOSTING_PROVIDER_ID } from '../../../../../packages/plugins/scm-gitlab/src/adapter';
import { GITLAB_HOSTING_OPERATION_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-gitlab/src/hostingActionIds';
import { GITLAB_PLUGIN } from '../../../../../packages/plugins/scm-gitlab/src/manifest';
import { gitlabRestPullRequestAdapter } from '../../../../../packages/plugins/scm-gitlab/src/pullRequests';
import { GITLAB_TRIAGE_MUTATION_ACTION_IDS } from '../../../../../packages/plugins/scm-gitlab/src/triage/contribution';
import {
    createStubGitlabTransport, gitlabTestConfiguredInstance, GITLAB_TEST_COLLISION_SCOPE, GITLAB_TEST_PROJECT_ID,
} from '../../../../../packages/plugins/scm-gitlab/src/triage/testkit/gitlabTriage.test-support';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { createScmHostingProviderRegistry } from './registry';

it('lists GitLab drafts through both Actions and reads the same draft after reopening', async () => {
    const origin = 'https://gitlab.com';
    const repository = 'group/project';
    const head = 'feature';
    const api = `${origin}/api/v4/projects/${encodeURIComponent(repository)}/merge_requests`;
    const draftId = 7;
    const draftUrl = `${api}/${draftId}`;
    const continuation = `${api}?page=2`;
    function row(iid: number) {
        return { iid, title: 'Review', web_url: `${origin}/${repository}/-/merge_requests/${iid}`, state: 'opened',
            source_branch: head, target_branch: 'main', project_id: GITLAB_TEST_PROJECT_ID };
    }
    const draft = { ...row(draftId), work_in_progress: true };
    let draftState = 'opened';
    const forge = createStubGitlabTransport({ respond: request => {
        if (request.url !== draftUrl) return undefined;
        if (request.method === 'PUT') {
            expect(JSON.parse(request.body ?? '')).toEqual({ state_event: 'reopen' });
            draftState = 'opened';
        }
        return { status: 200, body: { ...draft, state: draftState } };
    } });
    vi.stubGlobal('fetch', async (url: string) => {
        if (url === draftUrl) return Response.json({ ...draft, state: draftState });
        if (url === continuation) return Response.json([{ ...row(8), draft: true }]);
        const target = new URL(url);
        expect(`${target.origin}${target.pathname}`).toBe(api);
        expect(target.searchParams.get('state')).toBe('opened');
        return Response.json([draft, { ...row(9), draft: false, work_in_progress: true }], {
            headers: { Link: `<${continuation}>; rel="next"` },
        });
    });
    const root = await mkdtemp(join(tmpdir(), 'happier-gitlab-drafts-'));
    const kit = await createPluginTestkit({ manifest: GITLAB_PLUGIN.manifest,
        module: { activate: GITLAB_PLUGIN.activate, activateAccount },
        services: { ...forge.context.services, connectedAccounts: { ...forge.context.services.connectedAccounts,
            materialize: async () => ({ kind: 'httpHeaders', headers: { Authorization: 'Bearer test-only-placeholder' } }),
        } } });
    try {
        execFileSync('git', ['init', '--quiet'], { cwd: root });
        execFileSync('git', ['remote', 'add', 'origin', `${origin}/${repository}.git`], { cwd: root });
        const provider = {
            id: GITLAB_SCM_HOSTING_PROVIDER_ID,
            kind: 'gitlab',
            displayName: 'GitLab',
            baseUrl: origin,
            nameWithOwner: repository,
            urlSafety: { allowedSchemes: ['https:'] },
        } satisfies ScmHostingProviderRef;
        const hosting = createScmHostingProviderRegistry({
            providers: [{ id: 'gitlab', pluginId: GITLAB_PLUGIN.manifest.id, kind: 'gitlab', displayName: 'GitLab', capabilities: ['pullRequest'] }],
            runtimeRegistrations: [{ pluginId: GITLAB_PLUGIN.manifest.id, occurrenceId: 'draft-fixture',
                registration: { id: 'gitlab', adapter: { routing: gitlabHostingProviderAdapter, pullRequests: gitlabRestPullRequestAdapter } } }],
        });
        const registration = createGitScmBackendRuntimeRegistration();
        const executableDefinition = registration.runtime;
        if (!executableDefinition) throw new Error('Git executable definition is unavailable');
        const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: GIT_SCM_BACKEND_CONTRIBUTION,
            qualifiedId: `${GIT_PLUGIN.manifest.id}/${registration.id}`,
            executableDefinition,
            registration,
            hostingProviderRuntimeServices: {
                resolveScmHostingProviderRegistry: async () => hosting,
                resolveScmHostingTokenMaterialization: async () => ({ kind: 'available', token: 'test-only-placeholder' }),
            },
        })]);
        const list = (state: 'draft' | 'open') => executeScmActionOperation({
            actionId: 'scm.pullRequest.list', input: { cwd: root, head, state }, workingDirectory: root, registry,
        });
        const accountList = (state: 'draft' | 'open') => kit.invokeAction(GITLAB_HOSTING_OPERATION_ACTION_IDS_V1.listPullRequests, { provider, head, state });
        const drafts = [{ number: draftId, state: 'draft' }, { number: 8, state: 'draft' }];
        const open = [drafts[0], { number: 9, state: 'open' }, drafts[1]];
        const observations = [await list('draft'), await accountList('draft'), await list('open'), await accountList('open')];
        expect(observations).toMatchObject([
            { success: true, pullRequests: drafts }, drafts, { success: true, pullRequests: open }, open,
        ]);

        const get = (reference: { headBranch: string } | { number: number }) =>
            kit.invokeAction(GITLAB_HOSTING_OPERATION_ACTION_IDS_V1.getPullRequest, { provider, reference });
        const listed = await get({ headBranch: head });
        expect(listed).toMatchObject({ number: draftId, state: 'draft' });
        draftState = 'closed';
        await expect(get({ number: draftId })).resolves.toMatchObject({ number: draftId, state: 'closed' });
        await expect(kit.invokeAction(GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestReopen, {
            v: 1, instance: gitlabTestConfiguredInstance(),
            localRef: { kindId: 'merge-request', entryId: String(draftId), collisionScope: GITLAB_TEST_COLLISION_SCOPE },
            routingToken: repository,
        })).resolves.toMatchObject({ kind: 'reopened', item: { state: 'opened', draft: true } });
        await expect(get({ number: draftId })).resolves.toMatchObject({ number: draftId, state: 'draft' });
    } finally {
        vi.unstubAllGlobals();
        await kit.dispose();
        await rm(root, { force: true, recursive: true });
    }
});

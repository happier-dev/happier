import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
    SCM_OPERATION_ERROR_CODES,
    type ScmPullRequestOpenOrReuseRequest,
    type ScmPullRequestOpenOrReuseResponse,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { describe, expect, it } from 'vitest';

import { createScmHostingProviderRegistry } from '@/scm/hostingProviders/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { createGitScmBackendRuntimeRegistration } from '../../../../../../packages/plugins/scm-git/src/backend';
import { createGithubScmHostingProviderAdapter } from '../../../../../../packages/plugins/scm-github/src/adapter';
import { createTestRpcManager, runGit as git } from './testRpcHarness';

function createGitRegistryWithGithub(providerCalls: string[]) {
    const hosting = createScmHostingProviderRegistry({
        providers: [{ id: 'github', pluginId: 'happier.scm.forge.github', kind: 'github', displayName: 'GitHub', capabilities: ['detect', 'pullRequest'] }],
        runtimeRegistrations: [{ pluginId: 'happier.scm.forge.github', occurrenceId: 'pull-request', registration: { id: 'github', adapter: {
            routing: createGithubScmHostingProviderAdapter(),
            // The forge's network answers are the external boundary.
            pullRequests: {
                getPullRequestAuthProfileKey: () => 'fixture-profile',
                listPullRequests: async () => { providerCalls.push('list'); return []; },
                getPullRequest: async () => { providerCalls.push('get'); return null; },
                createPullRequest: async () => { providerCalls.push('create'); throw new Error('not used'); },
            },
        } } }],
    });
    const registration = createGitScmBackendRuntimeRegistration();
    return createScmBackendRegistry([createRegisteredScmBackendAdapter({
        definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.backend.git/git',
        executableDefinition: registration.runtime!, registration,
        hostingProviderRuntimeServices: { resolveScmHostingProviderRegistry: async () => hosting },
    })]);
}

describe('git RPC handlers (pull request open or reuse)', () => {
    it('routes open-or-reuse through the backend and enforces default-branch safety before provider mutation', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-git-pr-open-rpc-'));
        git(workspace, ['init', '-b', 'main']);
        git(workspace, ['config', 'user.email', 'test@example.com']);
        git(workspace, ['config', 'user.name', 'Test User']);
        writeFileSync(join(workspace, 'base.txt'), 'base\n');
        git(workspace, ['add', 'base.txt']);
        git(workspace, ['commit', '-m', 'base']);
        git(workspace, ['remote', 'add', 'origin', 'https://github.com/happier-dev/happier.git']);
        writeFileSync(join(workspace, 'change.txt'), 'change\n');
        git(workspace, ['add', 'change.txt']);
        git(workspace, ['commit', '-m', 'change on default branch']);

        const providerCalls: string[] = [];
        const { call } = createTestRpcManager({ registry: createGitRegistryWithGithub(providerCalls), workingDirectory: workspace });
        const response = await call<ScmPullRequestOpenOrReuseResponse, ScmPullRequestOpenOrReuseRequest>(
            RPC_METHODS.SCM_PULL_REQUEST_OPEN_OR_REUSE,
            {
                cwd: '.',
                base: 'main',
                title: 'Change on default branch',
            },
        );

        // The default-branch policy gate, not provider resolution or another request check.
        expect(response).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            error: 'Create a feature branch before opening a pull request from the default branch',
        });
        expect(providerCalls).toEqual([]);
    });
});

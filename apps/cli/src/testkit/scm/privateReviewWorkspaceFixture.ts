import { realpath } from 'node:fs/promises';
import { join } from 'node:path';

import { runWithBackendRuntimeServices, type BackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { runWithHostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting/runtime';
import type { HostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting';
import { ScmReviewWorkspaceMaterializePreparedRequestSchema,
    type ScmReviewWorkspaceMaterializePreparedRequest,
    type ScmReviewWorkspaceMaterializePreparedResponse } from '@happier-dev/protocol/scm/reviewWorkspace';
import { vi } from 'vitest';

import { runAuthenticatedScmRepositoryCommand } from '@/scm/repositoryTransport';
import { runScmCommand } from '@/scm/runtime';
import { prepareGitReviewWorkspaceAtSelectedRoot, verifyGitPreparedReviewWorkspace } from '../../../../../packages/plugins/scm-git/src/workspaceIntegration';
import { createRealGitScmBackendRuntimeServices } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { startGitSmartHttpFixture } from './gitSmartHttpFixture';
import { runScmExecutable } from './scmBackendContractFixtures';

/** The provider Action calls the real Git owner through the host's Action service boundary. */
export async function startPrivateReviewWorkspaceFixture(input: Readonly<{
    cloneUrl: string;
    branch: string;
    authorizationHeader: string;
    hostingServices: HostingProviderRuntimeServices;
    account: NonNullable<ScmReviewWorkspaceMaterializePreparedRequest['connectedAccount']>;
}>) {
    const forge = await startGitSmartHttpFixture({ authorization: input.authorizationHeader, branch: input.branch });
    try {
        const rootPath = join(await realpath(forge.rootDirectory), 'checkout');
        const git = (cwd: string, ...args: string[]) => runScmExecutable(cwd, 'git', args).trim();
        const result = await runAuthenticatedScmRepositoryCommand({
            repositories: [{ url: forge.url, authorizationHeader: input.authorizationHeader }],
            command: { bin: 'git', cwd: forge.rootDirectory,
                args: ['clone', '--single-branch', '--branch', 'main', forge.url, rootPath] },
        });
        if (!result.success) throw new Error(`Fixture clone failed: ${result.stderr}`);
        git(rootPath, 'remote', 'set-url', 'origin', input.cloneUrl);
        git(rootPath, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
        git(rootPath, 'config', 'credential.helper', '');
        git(rootPath, 'config', 'http.extraHeader', '');
        // Ordinary Git reaches the same server anonymously. The authenticated relay uses
        // a longer rewrite for the full URL and keeps the selected token out of Git.
        git(rootPath, 'config', `url.${forge.url.slice(0, -1)}.insteadOf`, input.cloneUrl.slice(0, -1));
        forge.requests.length = 0;

        const backendServices: BackendRuntimeServices = {
            ...createRealGitScmBackendRuntimeServices(),
            // The test Git server shares this event loop and uses loopback HTTP.
            runCommand: ({ command, args, ...options }) => runScmCommand({
                ...options,
                bin: command,
                args: [...args],
                env: { ...options.env, GIT_ALLOW_PROTOCOL: 'http:https:ssh:git:file' },
            }),
        };
        const run = <T>(callback: () => T): T => runWithBackendRuntimeServices(backendServices,
            () => runWithHostingProviderRuntimeServices(input.hostingServices, callback));
        const execute = async (_actionId: string, raw: ScmReviewWorkspaceMaterializePreparedRequest):
            Promise<ScmReviewWorkspaceMaterializePreparedResponse> => {
            const request = ScmReviewWorkspaceMaterializePreparedRequestSchema.parse(raw);
            const context = { cwd: rootPath, projectKey: rootPath,
                detection: { isRepo: true as const, rootPath, mode: '.git' as const } };
            const invocation = { request, context, signal: new AbortController().signal };
            const verification = request.verification;
            if (verification !== undefined) {
                return run(() => verifyGitPreparedReviewWorkspace({ ...invocation, request: { ...request, verification } }));
            }

            // The test host's account store serves one exact selection. Another selection
            // cannot use the test Machine's real credentials or inherit the admitted token.
            const selected = request.connectedAccount;
            if (selected !== undefined && (selected.providerId !== input.account.providerId
                || selected.account.accountId !== input.account.account.accountId
                || selected.account.service.pluginId !== input.account.account.service.pluginId
                || selected.account.service.localId !== input.account.account.service.localId)) {
                return { success: false, errorCode: 'REMOTE_AUTH_REQUIRED', error: 'Fixture account unavailable' };
            }
            const networkFetch = globalThis.fetch;
            const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation((resource, init) => {
                const url = String(resource);
                if (!url.startsWith(`${input.cloneUrl}/`)) throw new Error('Unexpected Git transport destination');
                return networkFetch(forge.url + url.slice(input.cloneUrl.length), init);
            });
            try {
                return await run(() => prepareGitReviewWorkspaceAtSelectedRoot(invocation));
            } finally { outbound.mockRestore(); }
        };

        return { rootPath, execute, requests: forge.requests, close: forge.close,
            baseSha: git(rootPath, 'rev-parse', 'HEAD'),
            headSha: git(forge.sourceRepositoryPath, 'rev-parse', 'HEAD'),
            headAt: (path: string) => git(path, 'rev-parse', 'HEAD') };
    } catch (error) {
        await forge.close();
        throw error;
    }
}

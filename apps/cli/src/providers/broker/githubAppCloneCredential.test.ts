import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import tweetnacl from 'tweetnacl';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import * as installationStore from '@/daemon/identity/store';
import { machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { GITHUB_APP_CLONE_CREDENTIAL_PATH_V1 } from '@happier-dev/protocol/identity/githubApps';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';

import { acquireGitHubAppCloneToken, readGitHubAppCloneCredential } from './githubAppCloneCredential';

vi.mock('@/daemon/identity/currentMachineInstallation', () => ({ readCurrentMachineInstallation: async () => null }));
vi.mock('@/persistence', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/persistence')>(),
    readStoredCredentials: async () => null,
}));

describe('GitHub App clone credential transport', () => {
    it('accepts a matching signed Session birth selection before opening controller custody', async () => {
        const selection = { installationId: 'installation', repositoryId: 99 };
        const input = { executionTarget: { serverId: 'srv_test', machineId: 'machine-1' },
            directory: { kind: 'path', path: '/workspace/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            sessionPlacement: { kind: 'machine', target: { serverId: 'srv_test', machineId: 'machine-1' },
                projectFiles: { kind: 'git_clone', gitHubApp: selection } } };
        const authorization = { token: 'signed-action', binding: { actionId: 'session.spawn_new', requestId: 'request-1',
            gitHubAppCloneSelection: selection } } as ExternalActionExecutionAuthorizationV1;
        await expect(acquireGitHubAppCloneToken({ selection, admittedAction: { authorization, input },
            signal: new AbortController().signal })).rejects.toMatchObject({ code: 'github_credential_unavailable' });
    });
    it('refuses a substituted repository before opening controller credential custody', async () => {
        const original = { serverId: 'srv_test', machineId: 'machine-1',
            source: { kind: 'repository', selector: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'Acme/repository' }, protocol: 'https' } },
            materialization: { kind: 'clone', destinationParentPath: '/workspaces', destinationDirectoryName: 'repository',
                authentication: 'connected_account', gitHubApp: { installationId: 'installation', repositoryId: 99 } } };
        // The broker reads only these signed fields before the HTTP boundary; other Action fields are irrelevant here.
        const authorization = { token: 'signed-action', binding: { actionId: 'projects.open', requestId: 'request-1',
            gitHubAppCloneSelection: { installationId: 'installation', repositoryId: 99 } } } as ExternalActionExecutionAuthorizationV1;
        await expect(acquireGitHubAppCloneToken({ selection: { installationId: 'installation', repositoryId: 100 },
            admittedAction: { authorization, input: original }, signal: new AbortController().signal }))
            .rejects.toMatchObject({ code: 'requester_unavailable' });
        const sessionAuthorization = { ...authorization, binding: { ...authorization.binding,
            actionId: 'session.spawn_new' } } as ExternalActionExecutionAuthorizationV1;
        await expect(acquireGitHubAppCloneToken({ selection: { installationId: 'installation', repositoryId: 100 },
            admittedAction: { authorization: sessionAuthorization, input: original }, signal: new AbortController().signal }))
            .rejects.toMatchObject({ code: 'requester_unavailable' });
        await expect(acquireGitHubAppCloneToken({ selection: { installationId: 'installation', repositoryId: 99 },
            admittedAction: { authorization: { ...authorization, binding: { ...authorization.binding,
                gitHubAppCloneSelection: undefined } }, input: original }, signal: new AbortController().signal }))
            .rejects.toMatchObject({ code: 'requester_unavailable' });
    });
    it('sends the original requester proof to Home and opens the sealed token only on the controller', async () => {
        const pair = tweetnacl.sign.keyPair();
        const destination = await machineSecretGrantTestKeys(pair.secretKey.subarray(0, 32));
        const kem = await loadXWingDraft11();
        const storedSeed = vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        onTestFinished(() => storedSeed.mockRestore());
        const installation = { machineId: 'controller-machine', identity: { version: 1 as const,
            installationId: 'controller-installation', createdAt: 1,
            publicKey: Buffer.from(pair.publicKey).toString('base64url'),
            privateKey: Buffer.from(pair.secretKey).toString('base64url') } };
        const credential = { token: 'installation-clone-secret', expiresAtMs: Date.now() + 60_000,
            githubInstallationId: '123', botLogin: 'acme[bot]' };
        const requests: Array<{ path: string | undefined; body: unknown; signature: string | undefined }> = [];
        const server = createServer(async (request, response) => {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            requests.push({ path: request.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
                signature: request.headers[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1] as string | undefined });
            const sealedCredential = sealXWingBoxV1({ plaintext: new TextEncoder().encode(JSON.stringify(credential)),
                recipientPublicKey: destination.xWingPublicKey, kem, randomBytes,
                purpose: 'team-credential', context: new TextEncoder().encode(GITHUB_APP_CLONE_CREDENTIAL_PATH_V1) });
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ ok: true, sealedCredential: Buffer.from(sealedCredential).toString('base64') }));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        try {
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Missing fixture address');
            const result = await readGitHubAppCloneCredential({ serverHttpBaseUrl: `http://127.0.0.1:${address.port}`,
                custodyToken: 'controller-custody', installation, selection: { installationId: 'app-installation', repositoryId: 77 },
                targetMachineId: 'controller-machine', requesterOperation: { authorizationToken: 'signed-action', requestId: 'request-1' },
                signal: new AbortController().signal });
            expect(result).toEqual({ ok: true, credential });
            expect(requests).toMatchObject([{ path: GITHUB_APP_CLONE_CREDENTIAL_PATH_V1,
                body: { selection: { installationId: 'app-installation', repositoryId: 77 },
                    controllerMachineId: 'controller-machine', targetMachineId: 'controller-machine',
                    requesterOperation: { authorizationToken: 'signed-action', requestId: 'request-1' } },
                signature: expect.any(String) }]);
            expect(JSON.stringify(requests)).not.toContain(credential.token);
        } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
    });
});

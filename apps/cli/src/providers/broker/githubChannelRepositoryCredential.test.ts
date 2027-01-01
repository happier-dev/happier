import { verifyMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createConnectedAccountPurposeMaterializer } from '@happier-dev/cli-common/connectedAccounts';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { CONVERSATION_CORE_PLUGIN_ID_V1, CONVERSATION_MANAGEMENT_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountConfigurationSnapshotV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import * as installationStore from '@/daemon/identity/store';
import { machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { GITHUB_CHANNEL_ACTION_IDS, GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID, GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1 } from '@happier-dev/protocol/identity/githubApps';
import { PluginConnectedAccountDescriptorContributionV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import {
    createPluginInstallationManifestPublisherSigningInputV1,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    PluginInstallationManifestPublisherHeaderV1Schema,
    stringifyPluginInstallationManifestCanonicalJsonV1,
} from '@happier-dev/protocol/plugins/installations/manifests';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import * as machineIdentity from '@/daemon/identity/currentMachineInstallation';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import * as persistence from '@/persistence';
import { createConnectedAccountHostRuntimeInvoker } from '@/plugins/runtime/connectedAccounts/runtimeInvoker';
import { createStablePluginConnectedAccountsHost } from '@/plugins/runtime/invocation/services/connectedAccounts';
import { createPluginInvocationServiceBinding, createUnavailablePluginServicesFactory } from '@/plugins/runtime/invocation/services/factory';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { githubConnectedAccountRuntime } from '../../../../../packages/plugins/scm-github/src/auth/connectedAccountRuntime';
import { deliverGithubChannelMessage, setupGithubChannels, pollGithubChannelObservations } from '../../../../../packages/plugins/scm-github/src/githubChannelActions';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/scm-github/src/manifest';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { readGitHubChannelRepositoryCredential } from './githubChannelRepositoryCredential';

async function machine() {
    const pair = installationKeyPairFixture();
    const recipient = await machineSecretGrantTestKeys(pair.secretKey.subarray(0, 32));
    return {
        pair,
        recipientPublicKey: recipient.xWingPublicKey,
        installation: {
            machineId: 'owner-daemon',
            identity: {
                version: 1 as const, installationId: 'owner-placement', createdAt: 1,
                publicKey: Buffer.from(pair.ed25519PublicKey).toString('base64url'),
                privateKey: Buffer.from(pair.secretKey).toString('base64url'),
            },
        },
    };
}

describe('GitHub Channel repository credential transport', () => {
    it('sets up the App bot through the native purpose owner and drops its own polled comment', async () => {
        const owner = await machine();
        const kem = await loadXWingDraft11();
        const storedSeed = vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        onTestFinished(() => storedSeed.mockRestore());
        const service = GITHUB_CONNECTED_ACCOUNT_SERVICE;
        const account = { service, accountId: 'selected-app' };
        const selection = { installationId: 'registered-fixture', repositoryId: 77 };
        const credential = { token: 'ephemeral-fixture', expiresAtMs: Date.now() + 60_000,
            githubInstallationId: '12', botLogin: 'acme[bot]' };
        const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.connectedAccountDescriptors![0]);
        const lease = { ref: service, descriptor, runtime: githubConnectedAccountRuntime,
            occurrenceId: createPluginRuntimeOccurrenceId(service.pluginId),
            sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'fixture-built-plugin', installSource: 'npm' as const },
            isCurrent: () => true };
        const invoker = createConnectedAccountHostRuntimeInvoker({
            resolveRuntime: async () => lease, resolvePlugin: () => ({ version: '1.0.0', hostAccessRequests: [] }),
            resolveHostPolicy: () => ({ hostAccess: [], serviceBinding: createPluginInvocationServiceBinding('fixture', 'github') }),
            createServices: () => ({}) as PluginInvocationContext['services'],
            registerRawForRedaction: () => {},
        });
        const registry = { resolveConnectedAccountRuntime: async () => lease, connectedAccountRuntimeInvoker: invoker };
        const envelope = (kind: 'credential' | 'configuration', payload: unknown) =>
            sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'plain', payload, randomBytes });
        const revisions = { authenticationModeId: GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID, revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: 'app-selection' };
        const credentialSnapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ...revisions, ref: account,
            content: envelope('credential', { v: 1, values: {} }), metadata: { scopes: [] } });
        const configurationSnapshot = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({ ...revisions,
            target: { kind: 'account', ref: account }, configurationContent: envelope('configuration', {
                values: selection, secretRefs: {}, secretValues: {},
            }) });
        const custody = { token: 'fixture-home-token', encryption: null };
        const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({
            // These are runtime publication, persistence and device-key boundaries.
            reloadController: { acquireRuntimeRegistry: async () => ({ registry, source: 'active', release: async () => {} }),
                isRuntimeRegistryCurrent: () => true } as unknown as Pick<PluginReloadController, 'acquireRuntimeRegistry' | 'isRuntimeRegistryCurrent'>,
            credentials: custody, getAccountEncryptionMode: async () => 'plain',
            readCredential: async () => credentialSnapshot, readConfiguration: async () => configurationSnapshot,
            configuration: { read: async () => null, secrets: { admit: async () => {}, has: async () => false, read: async () => null } },
        });
        const storedIdentity = vi.spyOn(machineIdentity, 'readCurrentMachineInstallation').mockResolvedValue(owner.installation);
        const storedCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(custody);
        const materialization = { pluginId: service.pluginId, machineId: owner.installation.machineId, materializationId: 'Github-loaded' };
        const homes: unknown[] = [];
        const home = createServer(async (request, response) => {
            const parts: Buffer[] = [];
            for await (const part of request) parts.push(Buffer.from(part));
            homes.push([request.url, request.headers.authorization, JSON.parse(Buffer.concat(parts).toString('utf8'))]);
            const sealedCredential = sealXWingBoxV1({ plaintext: new TextEncoder().encode(JSON.stringify(credential)),
                recipientPublicKey: owner.recipientPublicKey, kem, randomBytes,
                purpose: 'team-credential', context: new TextEncoder().encode(GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1) });
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ ok: true, sealedCredential: Buffer.from(sealedCredential).toString('base64') }));
        });
        const hosts: ReturnType<typeof createStablePluginConnectedAccountsHost>[] = [];
        const requests: string[] = [];
        const postedComments: unknown[] = [];
        let includeHuman = false;
        const http = createPluginHttpFixture({ async request(request) {
            const pathname = new URL(request.url).pathname;
            requests.push(pathname);
            expect(request.headers).toMatchObject({ Authorization: `Bearer ${credential.token}` });
            const comment = (id: number, user: { id: number; login: string; type: string }) => ({ id, body: 'A comment',
                created_at: '2026-08-10T12:00:01Z', updated_at: '2026-08-10T12:00:01Z', user,
                issue_url: 'https://api.github.com/repos/acme/widgets/issues/1' });
            const botComment = comment(1, { id: 230, login: 'acme[bot]', type: 'Bot' });
            if (request.method === 'POST' && pathname === '/repositories/77/issues/1/comments') {
                postedComments.push(JSON.parse(new TextDecoder().decode(request.body)));
                return { status: 201, headers: {}, finalUrl: request.url, body: new TextEncoder().encode(JSON.stringify(botComment)) };
            }
            const value = pathname === '/repos/acme/widgets' ? { id: 77, name: 'widgets', full_name: 'acme/widgets', owner: { login: 'acme' } }
                : pathname === '/users/acme%5Bbot%5D' ? { id: 230, login: 'acme[bot]', type: 'Bot' }
                    : pathname === '/repositories/77/issues/1' ? { id: 5, number: 1, title: 'Issue' }
                        : pathname === '/repositories/77/issues/comments' ? [...(postedComments.length ? [botComment] : []),
                            ...(includeHuman ? [comment(2, { id: 231, login: 'member', type: 'User' })] : [])] : undefined;
            if (value === undefined) throw new Error(`Unexpected GitHub request ${pathname}`);
            return { status: 200, headers: {}, finalUrl: request.url, body: new TextEncoder().encode(JSON.stringify(value)) };
        } });
        const context = (id: string): PluginInvocationContext => {
            const { owner: bindings } = createForegroundPurposeOwnerFixture({ consumer: { pluginId: service.pluginId, localId: id },
                service, accountId: account.accountId, purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
                materializeAccount: createConnectedAccountPurposeMaterializer(established) });
            const host = createStablePluginConnectedAccountsHost(bindings);
            hosts.push(host);
            const channelAction = CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionCreate;
            const caller = { kind: 'plugin' as const, pluginId: CONVERSATION_CORE_PLUGIN_ID_V1,
                contribution: { id: channelAction, qualifiedId: `${CONVERSATION_CORE_PLUGIN_ID_V1}/actions/${channelAction}` },
                occurrenceId: 'fixture-channels', sourceCustody: lease.sourceCustody };
            const seed = { plugin: { id: service.pluginId, version: '1.0.0' }, contribution: { id, qualifiedId: `${service.pluginId}/actions/${id}` },
                occurrenceId: lease.occurrenceId, correlationId: 'fixture-channel', surface: 'plugin', caller,
                signal: AbortSignal.timeout(10_000), isOccurrenceCurrent: () => true,
                resolveCurrentPluginMaterializationRef: () => materialization } satisfies PluginInvocationServicesSeed;
            return { ...seed, invokedAtMs: Date.now(), services: {
                ...createUnavailablePluginServicesFactory()(seed, createPluginInvocationServiceBinding(seed.occurrenceId, id)), http, connectedAccounts: host.bind(seed, [{
                purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, serviceRefs: [service], operations: ['use'], materializationKinds: ['httpHeaders'],
            }]) } };
        };
        await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
        try {
            const address = home.address();
            if (!address || typeof address === 'string') throw new Error('Fixture Home needs a TCP address');
            await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, async () => {
                const setup = await setupGithubChannels({ repository: 'acme/widgets', credentialRef: account }, context(GITHUB_CHANNEL_ACTION_IDS.setup));
                expect(setup).toMatchObject({ integrationPrincipal: { id: '230', label: 'acme[bot]' },
                    providerConfig: { githubAppInstallationId: '12' } });
                const connection = { v: 1, connectionId: 'channel-fixture', providerConnectionKey: setup.providerConnectionKey,
                    providerConfigVersion: setup.providerConfigVersion, providerConfig: setup.providerConfig, credentialRef: account };
                await expect(deliverGithubChannelMessage({ ...connection, deliveryKey: 'fixture-delivery',
                    endpoint: { kind: 'githubIssue', audience: 'shared', id: 'github:repository:77:issue:5:number:1',
                        label: '#1 Issue', parentId: '77', parentLabel: 'acme/widgets' },
                    content: { text: 'Channel reply' }, linkPreviewPolicy: 'suppress',
                }, context(GITHUB_CHANNEL_ACTION_IDS.messageDeliver))).resolves.toEqual({ kind: 'delivered', providerMessageIds: ['1'] });
                const pollInput = { ...connection, limit: 10, waitMs: 0,
                    checkpoint: { v: 1, updatedAtIso: '2026-08-10T12:00:00Z', commentIdAtUpdatedAt: '0', etag: null } };
                await expect(pollGithubChannelObservations(pollInput, context(GITHUB_CHANNEL_ACTION_IDS.observationsPoll)))
                    .resolves.toMatchObject({ kind: 'batch', observations: [], checkpointAfterBatch: { commentIdAtUpdatedAt: '1' } });
                includeHuman = true;
                const polled = await pollGithubChannelObservations(pollInput, context(GITHUB_CHANNEL_ACTION_IDS.observationsPoll));
                expect(polled).toMatchObject({ kind: 'batch', observations: [{ observation: {
                    observation: { actor: { principalId: '231' } },
                } }] });
            });
            expect(postedComments).toEqual([{ body: 'Channel reply' }]);
            expect(homes).toEqual(Array.from({ length: 4 }, () => [GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1,
                'Bearer fixture-home-token', { materialization, selection }]));
            expect(requests).not.toContain('/user');
            expect(requests.filter(path => path.startsWith('/users/'))).toEqual(['/users/acme%5Bbot%5D']);
        } finally {
            storedIdentity.mockRestore();
            storedCredentials.mockRestore();
            hosts.forEach(host => host.retire());
            await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
        }
    });

    it('sends the signed admitted requester and opens only the selected daemon’s envelope', async () => {
        const owner = await machine();
        const kem = await loadXWingDraft11();
        const storedSeed = vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        onTestFinished(() => storedSeed.mockRestore());
        const other = await machine();
        const selection = { installationId: 'registered-installation', repositoryId: 77 };
        const materialization = {
            pluginId: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId, machineId: owner.installation.machineId,
            materializationId: 'effective-provider',
        };
        const requesterOperation = { requestId: 'delegated-request', authorizationToken: 'admitted-requester' };
        const credential = {
            token: 'ephemeral-fixture',
            expiresAtMs: Date.now() + 60_000,
            githubInstallationId: '12',
            botLogin: 'acme[bot]',
        };
        const bodies: unknown[] = [];
        const proofs: boolean[] = [];
        const routes: unknown[] = [];
        let recipientPublicKey = owner.recipientPublicKey;
        const server = createServer(async (request, response) => {
            routes.push([request.url, request.headers.authorization]);
            const parts: Buffer[] = [];
            for await (const part of request) parts.push(Buffer.from(part));
            const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
            bodies.push(body);
            const header = request.headers[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1];
            const { proof: { signatureBase64Url, ...proof } } = PluginInstallationManifestPublisherHeaderV1Schema.parse(
                JSON.parse(Buffer.from(String(header), 'base64url').toString('utf8')),
            );
            proofs.push(proof.bodySha256Base64Url === createHash('sha256')
                .update(stringifyPluginInstallationManifestCanonicalJsonV1(body)).digest('base64url')
                && verifyMachineInstallationStatement(createPluginInstallationManifestPublisherSigningInputV1({ proof }),
                    signatureBase64Url, owner.pair.publicKey));
            if (body.selection.repositoryId !== selection.repositoryId) {
                response.writeHead(403, { 'content-type': 'application/json' });
                response.end(JSON.stringify({ ok: false, code: 'team_seat_required' }));
                return;
            }
            const sealedCredential = sealXWingBoxV1({
                plaintext: new TextEncoder().encode(JSON.stringify(credential)),
                recipientPublicKey, kem, randomBytes,
                purpose: 'team-credential', context: new TextEncoder().encode(GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1),
            });
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ ok: true, sealedCredential: Buffer.from(sealedCredential).toString('base64') }));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        try {
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Fixture Home needs a TCP address');
            const inputs = {
                serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, custodyToken: 'fixture-custody',
                installation: owner.installation, selection, materialization, requesterOperation,
                signal: AbortSignal.timeout(5_000),
            };
            await expect(readGitHubChannelRepositoryCredential(inputs)).resolves.toEqual({ ok: true, credential });
            recipientPublicKey = other.recipientPublicKey;
            await expect(readGitHubChannelRepositoryCredential(inputs)).resolves.toEqual({ ok: false, code: 'publisher_unavailable' });
            await expect(readGitHubChannelRepositoryCredential({ ...inputs, selection: { ...selection, repositoryId: 78 } }))
                .resolves.toEqual({ ok: false, code: 'team_seat_required' });
            expect(bodies[0]).toEqual({ materialization, selection, requesterOperation });
            expect(proofs).toEqual([true, true, true]);
            expect(routes).toEqual(Array.from({ length: 3 }, () => [
                GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1, 'Bearer fixture-custody',
            ]));
        } finally {
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });
});

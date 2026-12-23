import fastify from 'fastify';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { accountSettingsParse } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { configuration } from '@/configuration';
import * as persistence from '@/persistence';
import type { StoredCredentials } from '@/persistence';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import {
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

import { executeContributedAction } from './executeContributedAction';

const pluginId = 'acme.requester-secret';
const secretId = 'account-token';
const serverId = 'secret-custody-home';
const serverIdentityId = 'srv_secret_custody_home';
const machineId = 'installed-machine';
const installationId = 'installed-slot';
const custodianAccountId = 'installed-account';
const requesterAccountId = 'other-person';
const installedSecretValue = 'installed-account-secret-value';

const credential = (accountId: string): StoredCredentials => ({
    token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    credentialProvenance: 'stored_session',
    encryption: null,
});

describe('executeContributedAction requester Secret custody', () => {
    afterEach(() => resetActiveAccountSettingsSnapshotForTests());

    it('refuses another person\'s Secret read without the installed Account, and runs their Secret-free Action', async () => {
        const installed = credential(custodianAccountId);
        const requester = credential(requesterAccountId);
        // The installed daemon's credential file is the persistence boundary.
        const storedCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(installed);
        onTestFinished(() => storedCredentials.mockRestore());
        setActiveAccountSettingsSnapshot({
            source: 'network', settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
            scopeKey: 'installed-account-scope',
            settings: accountSettingsParse({
                secrets: [{ id: 'installed-resource', name: 'Installed token', kind: 'other',
                    encryptedValue: { _isSecretValue: true, value: installedSecretValue }, createdAt: 1, updatedAt: 1 }],
                pluginSecretBindingsV1: {
                    [JSON.stringify([pluginId, 'account', secretId])]: {
                        pluginId, custody: 'account', localId: secretId,
                        savedSecretId: 'installed-resource', createdForBinding: true,
                    },
                },
            }),
        });

        // The requester's Home is the network boundary of their admitted custody.
        const accountByAuthorization = new Map([
            [`Bearer ${installed.token}`, custodianAccountId],
            [`Bearer ${requester.token}`, requesterAccountId],
        ]);
        const home = fastify();
        const channel = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => channel.close());
        home.addHook('onRequest', async (request, reply) => {
            if (!accountByAuthorization.has(request.headers.authorization ?? '')) {
                return reply.code(401).send({ error: 'invalid_token' });
            }
        });
        home.get('/v1/account/profile', async request => ({ id: accountByAuthorization.get(request.headers.authorization!) }));
        home.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', accountScopedWriteV2At: null,
            settingsVersion: 1, version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null }));
        home.get('/v2/account/settings', async () => ({ version: 1, content: { t: 'plain', v: {} } }));
        const serverHttpBaseUrl = await home.listen({ host: '127.0.0.1', port: 0 });
        onTestFinished(() => home.close());

        const sessionId = 'c-other-person-agent-session';
        const session = await prepareRequesterSessionBootstrap({ credentials: requester,
            machineAdmission: { actorAccountId: requesterAccountId, custodianAccountId, role: 'manage',
                machineId, installationId, encryptionMode: 'plain' },
            attribution: { serverId, accountId: requesterAccountId, machineId, installationId },
            boundary: { serverId, serverHttpBaseUrl, happyHomeDir: configuration.happyHomeDir,
                getObservedServerIdentityId: () => serverIdentityId },
            boundSessionId: sessionId, verifyMachineAdmissionCurrent: async () => true,
        });
        if (!session) throw new Error('Failed to admit the requester fixture Session');
        onTestFinished(() => session.cleanupOnFailure());

        const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
            manifest: createPluginManifestV2Fixture({ id: pluginId,
                secrets: [{ id: secretId, custody: 'account' }],
                contributes: { actions: [
                    { id: 'read', title: 'Read token', scopes: ['global'], surfaces: ['cli'],
                        dangerLevel: 'safe', execution: { target: 'daemon' } },
                    { id: 'ping', title: 'Ping', scopes: ['global'], surfaces: ['cli'],
                        dangerLevel: 'safe', execution: { target: 'daemon' } },
                ] },
            }),
            files: { 'daemon.mjs': `export function activate(api) {
                api.actions.register('read', async (_input, context) => {
                    // Host redaction masks the raw value, so report only which Account's Secret was read.
                    return { read: (await context.services.secrets.get('${secretId}')) === '${installedSecretValue}' ? 'installed' : 'other' };
                });
                api.actions.register('ping', async () => ({ pong: true }));
            }` },
        }], async resolveContributes(happyHomeDir) {
            return createMergedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
            }), {});
        } });
        onTestFinished(() => runtime.dispose());

        const invoke = (callerInputAuthorization?: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>,
            localId = 'read') =>
            executeContributedAction({ runtimeRegistry: runtime.registry, actionId: `${pluginId}/${localId}`, input: {},
                context: { surface: 'cli', signal: new AbortController().signal,
                    // Only the admitted root crosses this ingress seam; no other RPC facts apply here.
                    ...(callerInputAuthorization ? { operationRpcContext: { callerInputAuthorization } as NonNullable<
                        Parameters<typeof executeContributedAction>[0]['context']['operationRpcContext']> } : {}) } });
        const signedRoot = (agentSession: boolean) => ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'fixture-home-admission',
            binding: { accountId: requesterAccountId, custodianAccountId, serverIdentityId, installationId, machineId,
                authentication: { kind: 'account', tokenEpoch: 0 }, actionId: 'action.invoke',
                requestId: agentSession ? 'agent-request' : 'person-request', requestEnvelopeDigest: 'a'.repeat(43),
                target: { kind: 'machine', machineId },
                ...(agentSession ? {
                    sessionActionOrigin: { v: 1, requestId: 'agent-request', sourceTurnId: 'source-turn',
                        callerPermissionMode: 'default',
                        caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
                    sessionActionSource: { machineId, installationId },
                } : {}) },
        });

        // The custodian's own installed invocation still reads its own binding.
        await expect(invoke()).resolves.toMatchObject({ matched: true,
            result: { ok: true, result: { read: 'installed' } } });
        for (const agentSession of [false, true]) {
            // The issuing Session's real projection carries transport custody only.
            const carrier = await session.admitted.projectExternalActionAuthorization(
                signedRoot(agentSession), serverIdentityId);
            if (!carrier) throw new Error('The requester projection refused the signed root');
            const result = await invoke(carrier);
            expect(result, JSON.stringify(result)).toMatchObject({ matched: true,
                result: { ok: false, errorCode: 'client_required' } });
            // An Action that reads no Saved Secret needs no Secret custody.
            const ping = await invoke(carrier, 'ping');
            expect(ping, JSON.stringify(ping)).toMatchObject({ matched: true, result: { ok: true, result: { pong: true } } });
        }
    });
});

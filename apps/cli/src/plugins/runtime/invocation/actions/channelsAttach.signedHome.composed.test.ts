import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientAnswerFixture, machineRowKeysFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import fastify from 'fastify';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, FeaturesResponseSchema } from '@happier-dev/protocol';
import { getActionSpec, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { CONVERSATION_MANAGEMENT_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import {
    ConversationBindingCreateInputV1Schema, ConversationBindingUpdateInputV1Schema,
} from '@happier-dev/channels-protocol/v1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionInputV1Schema,
    PluginAvailabilityIntentReadActionOutputV1Schema,
} from '@happier-dev/protocol/plugins/availability/actions';
import { ExternalActionActionIdV1Schema, ExternalActionRequestEnvelopeV1Schema, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HTTP_PATH_TEMPLATE_V1,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import type { ExternalActionRequestEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ExternalActionHomeBinding } from '@/api/externalActionExecutionAuthorization';
import { handleActionsCommand } from '@/cli/commands/actions';
import { reloadConfiguration } from '@/configuration';
import { SignedRootActionExecuteRequestSchema, SIGNED_ROOT_ACTION_EXECUTE_PATH } from '@/daemon/externalActions/signedRootActionControl';
import { requesterActionContext, type RequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import * as sockets from '@/api/session/sockets';
import * as persistence from '@/persistence';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture, requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { createCommittedContributedActionDefinitionLister } from './createCommittedContributedActionDeps';
import { executeContributedAction } from './executeContributedAction';
import { projectContributedActionFailure } from './contributedActionFailure';
import { createHttpCollectionBoundary } from '../../context/accountPluginDataStorage.testkit';
import { CHANNELS_PLUGIN } from '../../../../../../../packages/plugins/channels/src/manifest';
import { GITHUB_PLUGIN } from '../../../../../../../packages/plugins/scm-github/src/manifest';
import { CHANNEL_STATE_COLLECTION } from '../../../../../../../packages/plugins/channels/src/collections';
import { enableExternalActionHttpBody } from '../../../../../../server/sources/app/api/utils/externalActionHttpBody';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const homeUrl = 'https://channels-signed-home.test';
const serverIdentityId = 'srv_channels_signed_home';
const machineId = 'channels-owner-machine';
const installationId = 'channels-owner-installation';
const accountId = 'channels-owner';
const sessionId = 'c123456789012345678901234';
const localId = 'session-pull-request-binding-v1';
const qualifiedActionId = formatQualifiedPluginActionId({ pluginId: CHANNELS_PLUGIN.manifest.id, localId });
const actionId = 'action.invoke';
const keys = installationKeyPairFixture(new Uint8Array(32).fill(21));
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId,
    tokenEpoch: 1,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
})).toString('base64url')}.signature`;
const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
// The GitHub plugin's own background observer starts with the runtime and reads its Account's
// policy and identity whenever it gets there. Those reads belong to no invocation.
const observerAccountPaths = ['/v2/account/settings', '/v1/account/profile', '/v1/account/profile?projection=self'];
const readInvocationPaths = (paths: readonly string[]) => paths.filter(path => !observerAccountPaths.includes(path));

afterEach(() => {
    vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests();
    process.exitCode = undefined;
});

async function fixture(options: Readonly<{ signingBinding?: boolean }> = {}) {
    const home = fastify();
    enableExternalActionHttpBody(home.withTypeProvider());
    const paths: string[] = [];
    const signedPaths: string[] = [];
    const bearerPaths: string[] = [];
    const signedRequests: { path: string; effectActionId: string }[] = [];
    let daemonOrigin: string | undefined;
    let authorization: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
    let denySession = false;
    const collection = createHttpCollectionBoundary(CHANNEL_STATE_COLLECTION.indexes, 'plain');
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
    // Persistent credential acquisition is a system boundary. Account policy,
    // storage admission and declaration/Collection projection remain real.
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}),
        settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
        scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    home.addHook('preHandler', async (request, reply) => {
        paths.push(request.url);
        if (!authorization || request.headers.authorization !== undefined) {
            if (!['/v1/account/encryption/currentness', '/v1/account/encryption', '/v1/account/profile', '/v2/account/settings',
                PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'],
                '/v1/machines/managed/actions/list', `/v1/machines/${machineId}`,
            ].includes(request.url) && !request.url.startsWith('/v1/actions/')) {
                throw new Error('Only original CLI Account preparation may precede admission');
            }
            expect(request.headers.authorization).toBe(`Bearer ${token}`);
            expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBeUndefined();
            expect(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toBeUndefined();
            expect(request.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBeUndefined();
            bearerPaths.push(request.url);
            return;
        }
        const signature = request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
        expect(request.headers.authorization).toBeUndefined();
        expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
        expect(typeof signature).toBe('string');
        if (typeof signature !== 'string') throw new Error('Missing Machine signature');
        const effectActionId = request.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER];
        if (effectActionId !== authorization.binding.actionId) throw new Error('Signed HTTP must retain the admitted root Action');
        expect(verifyExternalActionMachineRequestV1({
            authorizationToken: authorization.token, effectActionId,
            target: authorization.binding.target, installationId, requestId: authorization.binding.requestId,
            method: request.method, path: request.url, signature, publicKey: keys.publicKey,
            ...(request.body === undefined ? {} : { body: request.body }),
        })).toBe(true);
        signedPaths.push(request.url);
        signedRequests.push({ path: request.url, effectActionId });
        // This fixture owns only the cryptographic HTTP boundary, not Home's
        // domain-purpose authorization; that server gate needs its own test.
        if (authorization.binding.accountId !== accountId) {
            return reply.code(403).send({ error: 'permission_denied' });
        }
    });
    home.get('/v1/account/encryption/currentness', async () => currentness);
    home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    home.get('/v1/account/profile', async () => ({ id: accountId }));
    home.get(`/v1/machines/${machineId}`, async () => ({ machine: {
        id: machineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
        installationId, ...machineRowKeysFixture(keys, installationId),
        access: { custodian: { accountId, displayName: 'Channels owner' }, role: 'manage',
            resourceMode: 'plain', accessState: 'ready' },
    } }));
    home.post<{ Params: { actionId: string } }>(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HTTP_PATH_TEMPLATE_V1, async request => {
        const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
        if (body.envelope.v !== 1) throw new Error('The plain requester must retain its plain Action envelope');
        return { ...issueAuthorization(body.envelope, ExternalActionActionIdV1Schema.parse(request.params.actionId)),
            installationRecipient: installationRecipientAnswerFixture(keys, installationId) };
    });
    home.post<{ Params: { actionId: string } }>('/v1/actions/:actionId', async request => {
        const admitted = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(request.body);
        const envelope = admitted.success ? admitted.data.envelope : ExternalActionRequestEnvelopeV1Schema.parse(request.body);
        if (!daemonOrigin || envelope.v !== 1) throw new Error('Expected the current plain daemon delivery');
        if (admitted.success) expect(admitted.data.executionAuthorization?.binding).toEqual(authorization?.binding);
        const response = await nativeFetch(`${daemonOrigin}${SIGNED_ROOT_ACTION_EXECUTE_PATH}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'x-happier-daemon-token': 'channels-daemon-control' },
            body: JSON.stringify({ actionId: request.params.actionId, input: envelope.input,
                actionRequestId: envelope.requestId, target: envelope.target, surface: 'cli' }),
        });
        return { v: 1, actionId: request.params.actionId, requestId: envelope.requestId, execution: await response.json() };
    });
    home.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    // This ordinary Machine has no managed power resource.
    home.post('/v1/machines/managed/actions/list', async () => ({ machines: [] }));
    home.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], async request => {
        expect(PluginAvailabilityIntentReadActionInputV1Schema.parse(request.body).pluginId).toBe(CHANNELS_PLUGIN.manifest.id);
        return PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 1,
            hostingCapability: { enabled: false }, intent: null, release: null, uiArtifacts: [], packageAssets: [],
        });
    });
    home.get(`/v2/sessions/${sessionId}`, async (request, reply) => {
        if (denySession) return reply.code(404).send({ error: 'Session not found' });
        return { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
            metadata: JSON.stringify({ machineId, path: '/home/happier' }),
        }) };
    });
    home.get(`/v1/sessions/${sessionId}/messages`, async () => ({
        messages: [], hasMore: false, externalShareableSnapshot: { turns: [] },
    }));
    home.post('/v2/sessions/lookup-by-tags', async () => ({ sessions: [] }));
    home.get('/v2/sessions', async () => ({ sessions: [], nextCursor: null, hasNext: false }));
    home.get('/v2/sessions/archived', async () => ({ sessions: [], nextCursor: null, hasNext: false }));
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: homeUrl });
    // Home HTTP and persistent Collection storage are the only substituted
    // systems. The real admitted Channels module, registry and nested reader run.
    const nativeFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
        const parsedUrl = new URL(String(url));
        if (parsedUrl.origin === daemonOrigin) return nativeFetch(url, options);
        if (parsedUrl.origin !== homeUrl) throw new Error('Unexpected external origin');
        const path = parsedUrl.pathname;
        if (!['/v1/features', '/v1/features/authenticated'].includes(path)) {
            throw new Error(`Unexpected external request ${path}`);
        }
        return Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { serverIdentity: { serverIdentityId } },
        }));
    }));
    const externalActionHomeBinding = { serverId: serverIdentityId, serverIdentityId,
        externalActionMachineInstallationId: installationId,
        externalActionMachineRequestPrivateKey: keys.secretKey,
    } satisfies ExternalActionHomeBinding;
    const runtimeOptions = {
        ...(options.signingBinding === false ? {} : { externalActionHomeBinding }),
        accountStorageDependencies: { http: collection.http,
            resolveBaseUrl: () => homeUrl,
            resolveAccountEncryptionCurrentness: async () => currentness,
        },
        resolveCurrentMachineId: () => machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId, machineId }),
    };
    const plugins = await Promise.all([
        { plugin: CHANNELS_PLUGIN, directory: 'channels' },
        { plugin: GITHUB_PLUGIN, directory: 'scm-github' },
    ].map(async ({ plugin, directory }) => {
        const packageRoot = resolve(import.meta.dirname, '../../../../../../../packages/plugins', directory);
        const resources = normalizePluginManifestV2(plugin.manifest).contributes.resources;
        const files: Record<string, string | Uint8Array> = {
            [requireDaemonEntrypoint(plugin.manifest)]: 'export function activate() {}',
        };
        await Promise.all(resources.map(async resource => {
            if ('path' in resource && typeof resource.path === 'string') {
                files[resource.path] = await readFile(resolve(packageRoot, resource.path));
            }
        }));
        return { manifest: plugin.manifest, files, instantiateCommittedModule: () => ({ activate: plugin.activate }) };
    }));
    const runtime = await runWithServerHttpBaseUrl(homeUrl, () => createAuthoredAdmittedPluginRuntimeFixture({
        plugins,
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'first_party',
            }));
        },
        runtimeOptions,
    }));
    await runtime.registry.activateContributionsOnDemand([{ pluginId: CHANNELS_PLUGIN.manifest.id,
        family: 'actions', localId,
    }]);
    function issueAuthorization(envelope: ExternalActionRequestEnvelopeV1, admittedActionId = actionId, requesterAccountId = accountId) {
        authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1,
            token: 'synthetic-home-admission-proof', binding: {
                accountId: requesterAccountId, custodianAccountId: accountId,
                authentication: { kind: 'terminal', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
                serverIdentityId, machineId, installationId, actionId: admittedActionId,
                requestId: envelope.requestId, target: envelope.target,
                ...(admittedActionId === actionId ? { contributedActionId: qualifiedActionId } : {}),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            },
        });
        return authorization;
    }
    function admit(input: ExternalActionRequestEnvelopeV1['input'], requesterAccountId: string, requestId: string) {
        const target = { kind: 'machine' as const, machineId };
        const admittedAuthorization = issueAuthorization({ v: 1, requestId, target, input: { action: { pluginId: CHANNELS_PLUGIN.manifest.id, localId }, input } },
            actionId, requesterAccountId);
        // The daemon hands an Account's own request that Account's stored sign-in; another person's gets none.
        if (requesterAccountId === accountId) {
            const isCurrent = async () => true;
            Object.defineProperty(admittedAuthorization, 'requesterAccountProjection', { enumerable: false, value: {
                accountId, serverId: serverIdentityId, accountEncryptionMode: 'plain', isCurrent,
                [requesterActionContext]: { authorization: admittedAuthorization, credentials, serverHttpBaseUrl: homeUrl,
                    isCurrent, resolveEncryption: async () => null } satisfies RequesterAccountActionTransportContext,
            } });
        }
        return { authority: 'account_automation' as const, serverId: serverIdentityId,
            serverIdentityId, actionRequestId: requestId, externalActionExecutionAuthorization: admittedAuthorization,
            externalActionTarget: target };
    }
    return {
        paths, signedPaths, bearerPaths, signedRequests, collection,
        denySession() { denySession = true; },
        allowDaemonOrigin(origin: string) { daemonOrigin = origin; },
        listContributedActionDefinitions: createCommittedContributedActionDefinitionLister({
            tryAcquireRuntimeRegistryLease: runtime.controller.tryAcquireRuntimeRegistry,
        }),
        async invoke(input: ExternalActionRequestEnvelopeV1['input'], requesterAccountId = accountId) {
            const externalActionContext = admit(input, requesterAccountId, randomUUID());
            return runWithServerHttpBaseUrl(homeUrl, () => runtime.registry.targetActionInvocations!.invoke({
                pluginId: CHANNELS_PLUGIN.manifest.id, localId, input, surface: 'cli',
                invocationAuthority: 'account_automation',
                externalActionContext,
            }));
        },
        async invokeAdmittedAction(input: ExternalActionRequestEnvelopeV1['input'], requestId: string) {
            const externalActionContext = admit(input, accountId, requestId);
            return runWithServerHttpBaseUrl(homeUrl, () => executeContributedAction({
                runtimeRegistry: runtime.registry,
                actionId: buildQualifiedPluginContributionKey({ pluginId: CHANNELS_PLUGIN.manifest.id, localId }), input,
                context: { surface: 'cli', invocationSurface: 'cli', externalActionContext },
            }));
        },
        async invokeSessionBinding(localId: string, input: unknown, approvalContext: ActionExecutorContext) {
            const pluginId = CHANNELS_PLUGIN.manifest.id;
            await runtime.registry.activateContributionsOnDemand([{ pluginId, family: 'actions', localId }]);
            return runWithServerHttpBaseUrl(homeUrl, () => executeContributedAction({
                runtimeRegistry: runtime.registry,
                actionId: buildQualifiedPluginContributionKey({ pluginId, localId }),
                input,
                context: { surface: 'agent', invocationSurface: 'agent' },
                approvalContext,
            }));
        },
        async dispose() { try { await runtime.dispose(); } finally { restoreHttp(); await home.close(); } },
    };
}

describe('signed Home Session PR attachment through the admitted CLI Channels runtime', () => {
    it('carries the real CLI action.invoke machine route into the signed contributed reader', async () => {
        const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN']);
        try {
            await withTempDir('happier-channels-signed-cli-', async homeDir => {
                env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: homeUrl,
                    HAPPIER_WEBAPP_URL: homeUrl, HAPPIER_TOKEN: undefined });
                reloadConfiguration();
                const subject = await fixture();
                const daemon = fastify();
                const received: unknown[] = [];
                const daemonErrors: string[] = [];
                daemon.addHook('onError', async (_request, _reply, error) => { daemonErrors.push(error.message); });
                // The daemon/Home admission boundary supplies the signed context.
                // The CLI sender, discovery, dispatcher and Channels reader are real.
                daemon.post(SIGNED_ROOT_ACTION_EXECUTE_PATH, async request => {
                    expect(request.headers['x-happier-daemon-token']).toBe('channels-daemon-control');
                    const root = SignedRootActionExecuteRequestSchema.parse(request.body);
                    received.push(root);
                    expect(root.target).toEqual({ kind: 'machine', machineId });
                    if (root.actionId === 'action.spec.get') {
                        // Original CLI placement discovery reaches the same real
                        // committed catalog through the daemon transport boundary.
                        return createCliActionExecutorFromCredentials({ credentials,
                            serverId: serverIdentityId, serverIdentityId, serverApiUrl: homeUrl,
                            pluginActionExecutionOwner: 'current_process',
                            listContributedActionDefinitions: subject.listContributedActionDefinitions,
                        }).execute('action.spec.get', root.input, { surface: 'cli' });
                    }
                    expect(root.actionId).toBe('action.invoke');
                    const input = getActionSpec('action.invoke').inputSchema.parse(root.input);
                    expect(input.action).toEqual({ pluginId: CHANNELS_PLUGIN.manifest.id, localId });
                    const attempt = await subject.invokeAdmittedAction(input.input, root.actionRequestId ?? randomUUID());
                    if (!attempt.matched) throw new Error('CLI Action did not match the committed Channels contribution');
                    // The daemon projects private plugin failures into the public Action envelope.
                    return attempt.result.ok ? attempt.result : projectContributedActionFailure(attempt.result);
                });
                try {
                const origin = await daemon.listen({ port: 0, host: '127.0.0.1' });
                subject.allowDaemonOrigin(origin);
                const port = Number(new URL(origin).port);
                const profile = await seedTestServerProfile({ id: serverIdentityId, homeId: serverIdentityId, serverUrl: homeUrl });
                await mkdir(join(homeDir, 'servers', profile.id), { recursive: true });
                await writeFile(join(homeDir, 'servers', profile.id, 'daemon.state.json'), JSON.stringify({
                    pid: process.pid, httpPort: port, startedAt: Date.now(), startedWithCliVersion: 'test',
                    machineId, accountId, controlToken: 'channels-daemon-control',
                }));
                const output = captureStdoutJsonOutput<unknown>();
                try {
                    await handleActionsCommand(['invoke', qualifiedActionId, '--input-json', JSON.stringify({
                        kind: 'attach', sessionId, pullRequestUrl: 'https://github.com/acme/widgets/pull/12',
                    }), '--server-id', profile.id, '--machine-id', machineId, '--request-id', 'channels-cli-attach', '--json'], {
                        readCredentialsFn: async () => credentials,
                        readCredentialsForServerIdFn: async () => credentials,
                        getServerProfileFn: async () => profile,
                        createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
                            listContributedActionDefinitions: subject.listContributedActionDefinitions,
                        }),
                    });
                    expect(output.json(), JSON.stringify({ output: output.json(), paths: subject.paths, received, daemonErrors })).toMatchObject({ ok: false,
                        error: { code: 'channels_pr_link_checkout_not_verified' } });
                    // This inline schema reuses initial discovery before the actual invocation.
                    expect(received).toEqual([
                        expect.objectContaining({ actionId: 'action.spec.get',
                            input: { id: qualifiedActionId, includeOutputSchema: false } }),
                        expect.objectContaining({ actionId: 'action.invoke',
                            actionRequestId: 'channels-cli-attach', target: { kind: 'machine', machineId } }),
                    ]);
                    expect(subject.signedPaths.some(path => path.startsWith(`/v1/sessions/${sessionId}/messages?`))).toBe(true);
                    expect(subject.collection.capturedMutationRequests).toEqual([]);
                    expect(output.chunks.join('')).not.toContain(token);
                    expect(output.chunks.join('')).not.toContain('synthetic-home-admission-proof');
                } finally { output.restore(); }
                } finally { await daemon.close(); await subject.dispose(); }
            });
        } finally {
            env.restore();
            reloadConfiguration();
        }
    });

    it('reaches the checkout refusal for an own-Account signed terminal request', async () => {
        const subject = await fixture();
        try {
            const result = await subject.invoke({ kind: 'attach', sessionId,
                pullRequestUrl: 'https://github.com/acme/widgets/pull/12' });
            expect(result, JSON.stringify({ result, paths: subject.paths })).toMatchObject({ status: 'failed', code: 'channels_pr_link_checkout_not_verified' });
            expect(subject.paths.some(path => path.startsWith(`/v1/sessions/${sessionId}/messages?`))).toBe(true);
            // Every read of the contributed invocation is signed.
            expect(readInvocationPaths(subject.bearerPaths)).toEqual([]);
            expect(subject.signedPaths).toEqual(readInvocationPaths(subject.paths));
            expect(subject.collection.capturedMutationRequests).toEqual([]);
            expect(JSON.stringify(result)).not.toContain(token);
            expect(JSON.stringify(result)).not.toContain('synthetic-home-admission-proof');
        } finally { await subject.dispose(); }
    });

    it('lets the own-Account signed reader list links while preserving Session reader denial', async () => {
        // This Home answers HTTP only; without a live channel the Account state is read there.
        vi.spyOn(sockets, 'createUserScopedSocketConnection').mockImplementation(() => { throw new Error('This Home has no live channel'); });
        const subject = await fixture();
        try {
            expect(await subject.invoke({ kind: 'list', sessionId })).toMatchObject({ status: 'executed',
                value: { kind: 'links', sessionId, pullRequestLinks: [] } });
            subject.denySession();
            const result = await subject.invoke({ kind: 'list', sessionId });
            expect(result, JSON.stringify({ result, paths: subject.paths })).toMatchObject({ status: 'failed', code: 'session_not_found' });
            expect(subject.collection.capturedMutationRequests).toEqual([]);
            expect(JSON.stringify(result)).not.toContain(token);
        } finally { await subject.dispose(); }
    });

    it('refuses guest Session writes to the Channels owner Account before collection access', async () => {
        const subject = await fixture();
        try {
            const actionRequestAttributionV1 = deriveSessionInputActionRequestAttributionV1({
                requestRef: 'guest-turn', persona: { serverId: serverIdentityId, sessionId },
                messageRole: 'user', origin: null,
                inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'other-person',
                    sessionRelationship: 'sharedEditor' },
            });
            expect(actionRequestAttributionV1?.requester?.accountId).toBe('other-person');
            const approvalContext: ActionExecutorContext = {
                authority: 'account_automation', surface: 'agent',
                runtimeAccountId: accountId, serverId: serverIdentityId, serverIdentityId,
                defaultSessionId: sessionId,
                actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                actionRequestAttributionV1,
            };
            const { bindingCreate, bindingUpdate } = CONVERSATION_MANAGEMENT_ACTION_IDS_V1;
            const create = ConversationBindingCreateInputV1Schema.parse({
                connectionId: 'connection-1', expectedConnectionRevision: 1, enabled: true,
                endpointSelection: { query: 'Alice', selected: { kind: 'direct', audience: 'direct', id: 'chat-1' } },
                principalSelection: { query: 'Alice', selected: [{ id: 'person-1', kind: 'human' }] },
                target: { kind: 'session', sessionId, policy: { deliveryMode: 'repliesOnly', permissionCeiling: 'read-only',
                    approvals: { kind: 'off' }, newSession: { kind: 'off' } } },
            });
            const update = ConversationBindingUpdateInputV1Schema.parse({
                bindingId: 'binding-1', expectedRevision: 1, enabled: true,
            });
            const readsBefore = [...subject.collection.capturedReadPaths];
            for (const [action, input] of [[bindingCreate, create], [bindingUpdate, update]] as const) {
                expect(await subject.invokeSessionBinding(action, input, approvalContext), action).toMatchObject({
                    matched: true, result: { ok: false, errorCode: 'permission_denied', actionHandlerInvocation: 'notStarted' },
                });
            }
            expect(subject.collection.capturedReadPaths).toEqual(readsBefore);
            expect(subject.collection.capturedMutationRequests).toEqual([]);
        } finally { await subject.dispose(); }
    });

    it('does not borrow the custodian token for a different Account', async () => {
        const subject = await fixture();
        try {
            const readsBefore = [...subject.collection.capturedReadPaths];
            expect(await subject.invoke({ kind: 'list', sessionId }, 'other-person')).toMatchObject({ status: 'failed' });
            expect(subject.collection.capturedReadPaths).toEqual(readsBefore);
            expect(subject.collection.capturedMutationRequests).toEqual([]);
        } finally { await subject.dispose(); }
    });

    it('fails closed without the host signing binding before any Session or Collection read', async () => {
        const subject = await fixture({ signingBinding: false });
        try {
            const readsBefore = [...subject.collection.capturedReadPaths];
            const result = await subject.invoke({ kind: 'list', sessionId });
            expect(result, JSON.stringify({ result, paths: subject.paths })).toMatchObject({ status: 'failed', code: 'action_failed',
                data: { details: { authorizationRefusalReason: 'signing_key_missing' },
                    failureCause: { phase: 'execution_authorization' } },
            });
            expect(readInvocationPaths(subject.paths)).toEqual([]);
            expect(subject.signedPaths).toEqual([]);
            expect(subject.collection.capturedReadPaths).toEqual(readsBefore);
            expect(subject.collection.capturedMutationRequests).toEqual([]);
            expect(JSON.stringify(result)).not.toContain(token);
        } finally { await subject.dispose(); }
    });
});

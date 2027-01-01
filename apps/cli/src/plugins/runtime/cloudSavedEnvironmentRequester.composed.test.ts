import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import * as undici from 'undici';
import { beforeEach, expect, it, vi } from 'vitest';

import {
    QualifiedConnectedAccountCredentialSnapshotV4Schema,
    QualifiedConnectedAccountProfileV4Schema,
    sealQualifiedConnectedAccountContentEnvelope,
} from '@happier-dev/protocol';
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { CODEX_CLOUD_ENVIRONMENT_ACTION, OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-codex/connected-account-service';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { createAccountSettingsConnectedAccountSecrets, createQualifiedConnectedAccountDaemonPersistence } from '@/daemon/connectedServices/qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { encodeRequesterCredentials } from '@/persistence';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { logger } from '@/ui/logger';

import {
    createCommittedContributedActionDefinitionLister,
    createCommittedInputTypeDeps,
} from './invocation/actions/createCommittedContributedActionDeps';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

vi.mock('undici', async importOriginal => ({
    ...await importOriginal<typeof import('undici')>(), fetch: vi.fn(),
}));

it('lists a guest’s Cloud environments through their admitted credential and refuses the Machine owner’s profile', async () => {
    const app = fastify();
    const origin = 'http://cloud-options-home.test';
    const home = 'cloud-options-home';
    const machineId = 'cloud-controller';
    const installationId = 'cloud-installation';
    const accountId = 'cloud-guest';
    const custodianAccountId = 'cloud-custodian';
    const service = OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE;
    const selected = { service, accountId: 'guest-chatgpt' };
    const foreign = { service, accountId: 'custodian-chatgpt' };
    const credentialsFor = (id: string) => ({
        token: `e30.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`,
        encryption: null,
    });
    const credentials = credentialsFor(accountId);
    const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const providerToken = 'fixture-selected-chatgpt-material';
    const materialReads: string[] = [];
    const sends: Array<{ scope: string | null; authorization: string | null; chatgptAccount: string | null }> = [];
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({
        ref: selected, status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
        credentialRevision: revision, configurationReady: true, configurationRevision: null,
        kind: 'oauth', expiresAt: null, displayName: 'Guest ChatGPT', scopes: [],
    });
    const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: selected, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
        credentialRevision: revision, configurationRevision: null,
        content: sealQualifiedConnectedAccountContentEnvelope({
            kind: 'credential', accountMode: 'plain', randomBytes: length => new Uint8Array(length),
            payload: { v: 1, values: { accessToken: providerToken, providerAccountId: 'guest-provider-account' } },
        }),
        metadata: { scopes: [] },
    });
    registerAccountHomeHttp(app, { accountId, serverId: home });
    app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1), async () => ({ ok: true }));
    app.get('/v2/changes', async () => ({ changes: [], nextCursor: 0 }));
    const features = { features: { connectedServices: { enabled: true } }, capabilities: {
        serverIdentity: { serverIdentityId: home }, connectedServices: { qualifiedAccounts: { protocolVersion: 4 } },
    } };
    app.get('/v1/features', async () => features);
    app.get('/v1/features/authenticated', async () => features);
    app.get('/v4/connect/qualified/accounts', async request => {
        expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
        return { service, accounts: [profile] };
    });
    app.get('/v4/connect/qualified/credential', async (request, reply) => {
        expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
        const ref = JSON.parse(new URL(request.url, origin).searchParams.get('ref') ?? 'null');
        materialReads.push(ref?.accountId);
        return ref?.accountId === selected.accountId
            ? credential
            : reply.code(404).send({ error: 'connect_credential_not_found' });
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    const phases = vi.spyOn(logger, 'warnLocalFile');
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        expect(url.origin).toBe(origin);
        expect(request.method).toBe('GET');
        const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}`,
            headers: Object.fromEntries(request.headers) });
        return Response.json(response.json(), { status: response.statusCode });
    });
    vi.mocked(undici.fetch).mockImplementation(async (url, init) => {
        const target = new URL(String(url));
        expect(target.origin + target.pathname).toBe('https://codex-cloud-backend.chatgpt.com/v2/environment-configs');
        const scope = target.searchParams.get('scope');
        const headers = new Headers(init?.headers);
        sends.push({ scope, authorization: headers.get('authorization'), chatgptAccount: headers.get('chatgpt-account-id') });
        return undici.Response.json({ data: scope === 'user' ? [
            { id: 'guest-environment', name: 'Guest environment', status: 'ready', latestReadyVersionId: 'version', versionRevision: 2 },
        ] : [] });
    });
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-cloud-env-requester-'));
    const controller = createPluginReloadController({ happyHomeDir });
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    let currentnessChannel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>> | undefined;
    try {
        currentnessChannel = await createRequesterCurrentnessSocketHarness();
        await createPluginRegistryStateStore({ happyHomeDir }).initialize();
        await runWithServerHttpBaseUrl(origin, async () => {
            const isCurrent = async () => true;
            const installedCredentials = credentialsFor(custodianAccountId);
            const getAccountEncryptionMode = async () => 'plain' as const;
            const installedPersistence = createQualifiedConnectedAccountDaemonPersistence({
                credentials: installedCredentials, getAccountEncryptionMode,
                secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: resolveAccountSettingsScopeKey(installedCredentials) }),
            });
            const installedPurposes = createDaemonConnectedAccountPurposeBindingRuntime({
                credentialOwnerAccountId: custodianAccountId, workerMachineId: machineId, reloadController: controller,
                resolveQualifiedConnectedAccountV4Support: () => 'advertised',
                establishedRuntimeOwner: createQualifiedConnectedAccountEstablishedRuntimeOwner({
                    reloadController: controller, credentials: installedCredentials, getAccountEncryptionMode,
                    configuration: installedPersistence.configuration,
                }),
            });
            runtime = await createAdmittedPluginRuntimeFixture({ happyHomeDir, controller, runtimeOptions: {
                pluginIds: [service.pluginId],
                connectedAccounts: installedPurposes.owner,
                actionFormConnectedAccounts: installedPurposes,
                deploymentAccountExecution: { credentials: installedCredentials,
                    serverUrl: origin, serverId: home, serverIdentityId: home, machineId, isCurrent },
                resolveCurrentMachineId: () => machineId,
                externalActionHomeBinding: { serverId: home, serverIdentityId: home },
            } });
            const executor = createActionExecutor({
                ...createUnavailableActionTransportDeps(),
                listContributedActionDefinitions: createCommittedContributedActionDefinitionLister({
                    tryAcquireRuntimeRegistryLease: () => controller.tryAcquireRuntimeRegistry(),
                }),
                ...createCommittedInputTypeDeps({ acquireRuntimeRegistryLease: () => controller.acquireRuntimeRegistry() }),
            });
            const { pluginId, localId, fieldPath } = CODEX_CLOUD_ENVIRONMENT_ACTION;
            const installationKeys = installationKeyPairFixture();
            const resolve = async (credentialRef: typeof selected) => {
                const input = {
                    actionId: formatQualifiedPluginActionId({ pluginId, localId }),
                    fieldPath, draftInput: { credentialRef },
                };
                const requestId = `guest-cloud-options-${credentialRef.accountId}`;
                const target = { kind: 'machine', machineId } as const;
                const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `admitted-${requestId}`, binding: {
                    serverIdentityId: home, accountId, custodianAccountId, machineId, installationId,
                    authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
                    admittedMachineRole: 'use', actionId: ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, input, requestId, target }),
                    target,
                } });
                const purpose = { kind: 'external_action' } as const;
                const sealed = sealExternalActionRequesterAccountContextV1({
                    authorization: root, purpose, credentials: await encodeRequesterCredentials(credentials),
                    ...installationRecipientFixture(installationKeys), randomBytes: nacl.randomBytes,
                });
                const admitted = await prepareRequesterAccountActionContext({
                    authorization: sealed, purpose, machineId, installationId,
                    installationPrivateKey: installationKeys.secretKey, serverId: home, serverIdentityId: home,
                    serverHttpBaseUrl: origin, isCurrent, isRetainedCustodyCurrent: isCurrent,
                    createExecutor: () => executor,
                }).catch((error: unknown) => {
                    const refusals = phases.mock.calls.filter(([name]) => name === '[external-action-phase]')
                        .map(([, value]) => value as { phase?: string; errorCode?: string });
                    throw new Error(`Guest admission refused at ${refusals.map(value => value.phase).join(', ')}`, { cause: error });
                });
                if (!admitted) throw new Error('Expected the guest’s admitted Account custody');
                try {
                    return await admitted.executor.execute(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, input, {
                        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                        serverId: home, serverIdentityId: home, runtimeAccountId: accountId,
                        actionRequestId: requestId, externalActionTarget: target,
                        externalActionExecutionAuthorization: admitted.authorization,
                    });
                } finally { await admitted.dispose(); }
            };
            const result = await resolve(selected);
            expect(result, result.ok ? undefined : result.errorCode).toMatchObject({
                ok: true, result: { options: [{ value: { id: 'guest-environment', name: 'Guest environment' } }] },
            });
            expect(materialReads.length).toBeGreaterThan(0);
            expect(new Set(materialReads)).toEqual(new Set([selected.accountId]));
            expect(sends).toEqual(['user', 'workspace'].map(scope => ({
                scope, authorization: `Bearer ${providerToken}`, chatgptAccount: 'guest-provider-account',
            })));
            expect(await resolve(foreign)).toMatchObject({ ok: false });
            expect(new Set(materialReads)).toEqual(new Set([selected.accountId]));
            expect(sends).toHaveLength(2);
        });
    } finally {
        try { await runtime?.dispose(); } finally {
            await controller.shutdown();
            restore();
            phases.mockRestore();
            fetch.mockRestore();
            vi.mocked(undici.fetch).mockReset();
            await currentnessChannel?.close();
            await app.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }
});

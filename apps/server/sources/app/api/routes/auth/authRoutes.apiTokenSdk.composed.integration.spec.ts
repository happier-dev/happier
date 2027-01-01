import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import Fastify, { type FastifyInstance } from 'fastify';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { Server as SocketServer } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type ZodTypeProvider } from 'fastify-type-provider-zod';
import {
    normalizeActionsSettingsV1,
    formatAccountApiTokenCredentialV1,
    parseAccountApiTokenCredentialV1,
    type ExternalActionExecutionAuthorizationV1,
    type ExternalActionTargetV1,
} from '@happier-dev/protocol';

import { auth } from '@/app/auth/auth';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { getOrCreateServerIdentityId, initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { inTx } from '@/storage/inTx';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { prepareCurrentE2eeAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerAccountProfileRoute } from '../account/registerAccountProfileRoute';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { registerPrivateLabelRecipientCensusRoute } from '../account/registerPrivateLabelRecipientCensusRoute';
import { featuresRoutes } from '../features/featuresRoutes';
import { registerAccountApiTokenManagementRoutes } from './registerAccountApiTokenManagementRoutes';
import { registerApiTokenIntrospectionRoute } from './registerApiTokenIntrospectionRoute';
import { registerExternalActionRoutes } from '../actions/registerExternalActionRoutes';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { testAccountActionCustody } from '../../../../../../cli/src/rpc/handlers/externalAction.testkit';

type TestRpcHandler = (
    input: unknown,
    context?: Readonly<{ signal: AbortSignal; authorization?: unknown }>,
) => unknown | Promise<unknown>;

type TestExecutionAuthorization = Readonly<{
    authorization: ExternalActionExecutionAuthorizationV1;
    effectActionId: string;
    target: ExternalActionTargetV1;
    signal?: AbortSignal;
}>;

type TestSdkClient = Readonly<{
    actions: Readonly<{
        execute: (actionId: string, input: unknown, options?: unknown) => Promise<unknown>;
    }>;
    close: () => Promise<void>;
}>;

async function importTestModule<T>(specifier: string): Promise<T> {
    // This composed integration deliberately crosses workspace source roots at
    // runtime. Keep the server typecheck rooted locally while the real imported
    // implementations remain exercised by Vitest.
    return import(specifier) as Promise<T>;
}

describe('protected SDK invocation over HTTP', () => {
    let harness: LightSqliteHarness;
    const openedServers: FastifyInstance[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-api-token-sdk-',
            initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0' },
        });
    }, 120_000);

    afterAll(async () => {
        await Promise.all(openedServers.map((server) => server.close()));
        process.exitCode = 0;
        await harness.close();
    });

    it('opens a typed daemon result, and denies a revoked credential at both bootstrap origins', async () => {
        const account = await createEnrolledE2eeFixtureAccount();
        const { content } = account;
        // The computer's own CLI sign-in.
        const interactive = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
        const serverIdentityId = await getOrCreateServerIdentityId();
        await initializeServerIdentityCache();
        const home = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        openedServers.push(home);
        enableSchemaValidation(home);
        const app = home as unknown as AppFastify;
        enableAuthentication(app);
        registerAccountProfileRoute(app);
        registerAccountEncryptionRoutes(app);
        registerPrivateLabelRecipientCensusRoute(app);
        registerAccountApiTokenManagementRoutes(app);
        registerApiTokenIntrospectionRoute(app);
        registerExternalActionRoutes(app);
        featuresRoutes(app);
        const serverUrl = await home.listen({ host: '127.0.0.1', port: 0 });
        harness.resetEnv({
            HAPPIER_HOME_DIR: join(harness.baseDir, 'cli'), HAPPIER_SERVER_URL: serverUrl,
            HAPPIER_PUBLIC_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: serverUrl,
            HAPPIER_TOKEN: undefined, HAPPIER_ACCOUNT_SETTINGS_MODE: 'never',
        });

        // CLI configuration must initialize after the isolated Home has its actual TCP origin.
        const installationStore = await importTestModule<typeof import('../../../../../../cli/src/daemon/identity/store')>('../../../../../../cli/src/daemon/identity/store');
        const { readMachineSecretGrantTestSeedForIdentity } = await importTestModule<typeof import('../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit')>('../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit');
        vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        const { createCliActionExecutorHarness } = await importTestModule<{
            createCliActionExecutorHarness: (options: unknown) => Readonly<{ executor: unknown }>;
        }>('../../../../../../cli/src/session/actions/createCliActionExecutorHarness');
        const { registerDaemonExternalActionRoute } = await importTestModule<{
            registerDaemonExternalActionRoute: (app: FastifyInstance, options: unknown) => void;
        }>('../../../../../../cli/src/daemon/externalActions/registerDaemonExternalActionRoute');
        const { registerExternalActionRpcHandler } = await importTestModule<{
            registerExternalActionRpcHandler: (registrar: unknown, options: unknown) => void;
        }>('../../../../../../cli/src/rpc/handlers/externalAction');
        const { createDaemonPatVerifier } = await importTestModule<{
            createDaemonPatVerifier: (options: unknown) => unknown;
        }>('../../../../../../cli/src/daemon/auth/daemonPatVerifier');
        const { createAccountServerPatIntrospector } = await importTestModule<{
            createAccountServerPatIntrospector: (options: unknown) => unknown;
        }>('../../../../../../cli/src/daemon/auth/accountServerPatIntrospector');
        const { createAccountServerPatEncryptionAccessReader, createAccountServerPatCurrentnessReader } = await importTestModule<{
            createAccountServerPatEncryptionAccessReader: (options: unknown) => unknown;
            createAccountServerPatCurrentnessReader: (options: unknown) => unknown;
        }>('../../../../../../cli/src/daemon/auth/accountServerPatEncryptionAccess');
        const { projectInstalledAccountEncryption } = await importTestModule<{
            projectInstalledAccountEncryption: (credentials: unknown) => Readonly<Record<string, unknown>> | null;
        }>('../../../../../../cli/src/daemon/externalActions/installedAccountEncryption');
        const { verifyExternalActionExecutionAuthorizationCurrent } = await importTestModule<{
            verifyExternalActionExecutionAuthorizationCurrent: (input: TestExecutionAuthorization & Readonly<{
                privateKey: Uint8Array; installationId: string; serverHttpBaseUrl: string;
            }>) => Promise<boolean>;
        }>('../../../../../../cli/src/api/externalActionExecutionAuthorization');
        const { connect } = await importTestModule<{
            connect: (options: Readonly<{ endpoint: string; token: string }>) => TestSdkClient;
        }>('../../../../../../../packages/sdk/src/connect');
        const { configuration } = await importTestModule<{ configuration: Readonly<{ apiServerUrl: string; happyHomeDir: string }> }>(
            '../../../../../../cli/src/configuration.ts');
        expect(configuration.apiServerUrl).toBe(serverUrl);
        expect(configuration.happyHomeDir).toBe(join(harness.baseDir, 'cli'));
        // The person's App or CLI wraps the Account keys for the new token; the App approves a CLI request first (48f56efdae5).
        const tokenId = crypto.randomUUID();
        const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [account.id]))).get(account.id)?.recipient;
        if (!recipient) throw new Error('Expected the enrolled Account recipient');
        const wrappingSecret = tweetnacl.randomBytes(32);
        const accountXWingPublicKey = encodeBase64(recipient.publicKey, 'base64url');
        const contentPublicKey = encodeBase64(content.publicKey);
        const created = await auth.createApiToken({ accountId: account.id, tokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, tokenId, 'Protected SDK'),
            encryption: { access: await wrapApiTokenEncryptionAccessV2({
                context: { serverIdentityId, accountId: account.id, tokenId, contentPublicKey, accountXWingPublicKey },
                wrappingSecret, contentPrivateKey: content.secretKey, contentRoot: account.cliEncryption.contentRoot, randomBytes: tweetnacl.randomBytes,
            }) } });
        const encodedCredential = formatAccountApiTokenCredentialV1({ bearer: created.token, wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
            serverIdentityId, accountId: account.id, contentPublicKey, accountXWingPublicKey });
        const credential = parseAccountApiTokenCredentialV1(encodedCredential);
        expect(credential !== null).toBe(true);
        if (!credential) throw new Error('Expected an encryption-capable credential');
        expect(credential.accountId).toBe(account.id);
        expect(credential.serverIdentityId).toBe(serverIdentityId);
        const row = await db.accountApiToken.findFirstOrThrow({ where: { accountId: account.id } });
        expect(JSON.stringify(row).includes(credential.wrappingSecret)).toBe(false);
        expect(JSON.stringify(row).includes(encodedCredential)).toBe(false);

        const daemon = Fastify({ logger: false });
        openedServers.push(daemon);
        const requests: string[] = [];
        const responses: string[] = [];
        daemon.addHook('preHandler', async (request) => {
            const body = JSON.stringify(request.body);
            if (typeof body === 'string') requests.push(body);
        });
        daemon.addHook('onSend', async (_request, _reply, payload) => {
            if (typeof payload === 'string') responses.push(payload);
            return payload;
        });
        const target = { kind: 'machine' as const, machineId: 'sdk-machine' };
        const installationIdentity = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        let monotonicNow = 0;
        const ingress = {
            receivingCustody: testAccountActionCustody,
            currentServerId: serverIdentityId,
            currentServerHttpBaseUrl: serverUrl,
            resolveTarget: async () => target,
            // The computer opens an own token's request only with the Account keys it signed in with (0187b2221c8).
            resolveEncryption: async () => ({ serverIdentityId,
                ...projectInstalledAccountEncryption({ token: interactive, encryption: account.cliEncryption, credentialProvenance: 'stored_session' }) }),
            executor: createCliActionExecutorHarness({ token: interactive, sessionId: '', mode: 'plain', ctx: null,
                actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }) },
            }).executor,
        };
        registerDaemonExternalActionRoute(daemon, {
            receivingCustody: testAccountActionCustody,
            ...ingress, currentMachineId: target.machineId,
            verifyPat: createDaemonPatVerifier({ accountId: account.id, monotonicNow: () => monotonicNow,
                introspect: createAccountServerPatIntrospector({ daemonConnectionToken: interactive, serverBaseUrl: serverUrl }),
            }),
            readEncryptionAccess: createAccountServerPatEncryptionAccessReader({ accountId: account.id, serverBaseUrl: serverUrl }),
            readAccountCurrentness: createAccountServerPatCurrentnessReader({ serverBaseUrl: serverUrl }),
        });
        const daemonUrl = await daemon.listen({ host: '127.0.0.1', port: 0 });
        const handlers = new Map<string, TestRpcHandler>();
        registerExternalActionRpcHandler({
            registerHandler: (method: string, handler: TestRpcHandler) => { handlers.set(method, handler); },
        }, {
            receivingCustody: testAccountActionCustody,
            ...ingress,
            machineId: target.machineId,
            resolveAccountId: async () => account.id,
            resolveInstallationId: () => installationId,
            verifyExecutionAuthorization: (input: TestExecutionAuthorization) => verifyExternalActionExecutionAuthorizationCurrent({
                ...input, privateKey: installationIdentity.secretKey, installationId, serverHttpBaseUrl: serverUrl,
            }),
            externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
        });
        await db.machine.create({ data: {
            id: target.machineId,
            accountId: account.id,
            metadata: 'encrypted-test-metadata',
            installationId,
            installationMlDsa65PublicKey: new Uint8Array(installationIdentity.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(installationIdentity.publicKey),
            operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] },
            },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const relay = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        openedServers.push(relay);
        enableSchemaValidation(relay);
        enableAuthentication(relay);
        registerAccountApiTokenManagementRoutes(relay);
        registerAccountEncryptionRoutes(relay);
        const socketServer = new SocketServer();
        const relayBytes: string[] = [];
        registerExternalActionRoutes(relay, { dispatch: createExternalActionDaemonDispatcher({
            io: socketServer,
            // Socket delivery is the system boundary. Authentication, database placement,
            // dispatch framing, daemon admission, execution and result projection stay real.
            forwardRpc: async ({ method, callParams, authorization }) => {
                const handler = handlers.get(method.slice(target.machineId.length + 1));
                if (!handler) throw new Error('Missing daemon RPC handler');
                relayBytes.push(JSON.stringify(callParams));
                const result = await handler(callParams, { signal: new AbortController().signal, authorization });
                relayBytes.push(JSON.stringify(result));
                return { ok: true, result };
            },
        }) });
        const relayUrl = await relay.listen({ host: '127.0.0.1', port: 0 });
        const relayClient = connect({ endpoint: relayUrl, token: encodedCredential });
        const client = connect({ endpoint: daemonUrl, token: encodedCredential });
        try {
            const result = await client.actions.execute('action.spec.get', { id: 'session.message.send' }, { target });
            expect(result).toMatchObject({ actionSpec: { id: 'session.message.send' } });
            expect(await relayClient.actions.execute('action.spec.get', { id: 'session.message.send' }, { target }))
                .toMatchObject({ actionSpec: { id: 'session.message.send' } });
            expect(relayBytes.length).toBe(2);
            expect(relayBytes.some((body) => body.includes('session.message.send') || body.includes(encodedCredential)
                || body.includes(credential.wrappingSecret))).toBe(false);
            expect(requests.some((body) => body.includes('session.message.send'))).toBe(false);
            expect(responses.some((body) => body.includes('session.message.send'))).toBe(false);
            expect(requests.some((body) => body.includes(encodedCredential) || body.includes(credential.wrappingSecret))).toBe(false);
            await auth.revokeApiToken({ accountId: account.id, tokenId: row.id });
            for (const endpoint of [serverUrl, daemonUrl, relayUrl]) {
                const fresh = connect({ endpoint, token: encodedCredential });
                try {
                    await expect(fresh.actions.execute('action.spec.get', { id: 'session.message.send' }, { target }))
                        .rejects.toMatchObject({ status: 401 });
                } finally { await fresh.close(); }
            }
            // An already-open SDK key is not an authorization cache. The daemon's existing
            // monotonic PAT bound, rather than key disposal, decides its next admission.
            monotonicNow = 60_001;
            await expect(client.actions.execute('action.spec.get', { id: 'session.message.send' }, { target }))
                .rejects.toMatchObject({ status: 401 });
            await expect(relayClient.actions.execute('action.spec.get', { id: 'session.message.send' }, { target }))
                .rejects.toMatchObject({ status: 401 });
        } finally {
            await client.close();
            await relayClient.close();
            await relay.close();
            await daemon.close();
            await home.close();
            process.exitCode = 0;
        }
    }, 120_000);
});

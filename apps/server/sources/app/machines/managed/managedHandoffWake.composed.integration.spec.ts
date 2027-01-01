import { randomUUID } from 'node:crypto';
import fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import tweetnacl from 'tweetnacl';
import { decodeBase64 } from 'privacy-kit';
import {
    API_TOKEN_FULL_GRANT_V1,
    type ApiTokenGrantV1,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    sealEncryptedDataKeyEnvelopeV1,
    MachineOperationProtocolCapabilitiesV1Schema,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import {
    ExternalActionDaemonDispatchRequestSchema,
    createExternalActionDaemonDispatchResponseV1,
    prepareExternalActionResponseEnvelopeV1,
    ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema,
    bindExternalActionExecutionAuthorizationHttpPathV1,
    type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
    ManagedMachineActionOutputSchemasV1,
    managedMachineActionEndpointPathV1,
    unwrapManagedMachineReadV1,
} from '@happier-dev/protocol/machines/managed/actionsV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { createDefaultWorkspaceContentPolicyV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { prepareManagedMachineWakeChildren } from '@happier-dev/cli-common/machines/managed';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerProjectAccountRowRoutes } from '@/app/api/routes/projects/registerProjectAccountRowRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { isExternalActionAuthorizationBoundToEnvelope } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { snapshotEnv, restoreEnv } from '@/testkit/env';
import { prepareCurrentE2eeAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';

describe('session.handoff managed-wake authorization (composed)', () => {
    const homeId = 'srv_handoff_wake_test';
    const initialEnv = snapshotEnv();
    const homeUrl = 'https://home.happier.example';
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-handoff-wake-',
            initAuth: true,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: homeId,
                HAPPIER_PUBLIC_SERVER_URL: homeUrl,
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
            },
        });
    }, 120_000);

    afterAll(async () => {
        try {
            if (harness) await harness.close();
        } finally {
            restoreEnv(initialEnv);
        }
    });

    const createMachine = async (accountId: string, host: string, extraMetadata: Record<string, unknown> = {}) => {
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keys = installationKeyPairFixture();
        await db.machine.create({
            data: {
                id: machineId,
                accountId,
                metadata: encodePlainMachineStoredContent({
                    host,
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: `/home/${host}`,
                    happyHomeDir: `/home/${host}/.happier`,
                    ...extraMetadata,
                }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                installationId,
                installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                active: true,
                pluginMaterializationRevision: 1n,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                    externalActionExecutionAuthorization: { protocolVersions: [1] },
                    requesterExecutionIsolation: { protocolVersions: [1] },
                }),
            },
        });
        return { machineId, installationId, keys };
    };

    const signHttpRequest = async (params: Readonly<{
        authorization: ExternalActionExecutionAuthorizationV1;
        effectActionId: string;
        method: 'GET' | 'POST';
        path: string;
        body?: unknown;
        daemonToken: string;
        installationId: string;
        privateKey: Uint8Array;
    }>): Promise<Record<string, string>> => {
        const { resolveExternalActionServerRequestHeaders } = await vi.importActual<{
            resolveExternalActionServerRequestHeaders(input: unknown): { ok: true; headers: Record<string, string> } | { ok: false };
        }>('../../../../../cli/src/api/externalActionExecutionAuthorization');
        const signed = resolveExternalActionServerRequestHeaders({
            context: {
                surface: 'cli',
                externalActionExecutionAuthorization: params.authorization,
                externalActionTarget: params.authorization.binding.target,
            },
            effectActionId: params.effectActionId,
            method: params.method,
            path: params.path,
            ...(params.body !== undefined ? { body: params.body } : {}),
            daemonToken: params.daemonToken,
            serverIdentityId: homeId,
            installationId: params.installationId,
            privateKey: params.privateKey,
        });
        if (!signed.ok) throw new Error('Failed to sign external action request');
        return signed.headers;
    };

    it('admits the source Session and only destination host facts for encrypted PAT and connected MCP handoffs', async () => {
        const actionId = 'session.handoff';
        const { accountId, retiredContent } = await createRotatedE2eeAccount({});
        const source = await createMachine(accountId, 'encrypted-source');
        const destination = await createMachine(accountId, 'encrypted-destination');
        const unrelated = await createMachine(accountId, 'encrypted-unrelated');
        for (const machine of [source, destination, unrelated]) {
            await db.machine.update({ where: { id: machine.machineId }, data: {
                metadata: 'encrypted',
                dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
                    dataKey: tweetnacl.randomBytes(32), recipientPublicKey: retiredContent.publicKey, randomBytes: tweetnacl.randomBytes })),
                installationXWingPublicKey: installationXWingPublicKeyFixture(machine.keys.publicKey),
            } });
        }
        const session = await db.session.create({ data: { accountId, tag: randomUUID(),
            encryptionMode: 'e2ee', metadata: 'encrypted', active: true } });
        await db.accessKey.create({ data: { accountId, machineId: source.machineId,
            sessionId: session.id, data: 'opaque-requester-custody' } });
        const unrelatedSession = await db.session.create({ data: { accountId, tag: randomUUID(),
            encryptionMode: 'e2ee', metadata: 'encrypted', active: true } });

        const tokenId = randomUUID();
        const pat = await auth.createApiToken({ accountId, tokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'encrypted handoff'),
            grant: API_TOKEN_FULL_GRANT_V1 });
        const daemonToken = await auth.createToken(accountId, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const target = { kind: 'machine' as const, machineId: source.machineId };
        const handoffAdmission = { sessionId: session.id, sourceMachineId: source.machineId, targetMachineId: destination.machineId };
        const input = { sessionId: session.id, targetMachineId: destination.machineId, targetPath: '/encrypted-target',
            accountServerId: homeId, workspaceAction: { kind: 'copy_once', contentPolicy: createDefaultWorkspaceContentPolicyV1() } };
        const seal = (id: 'session.handoff' | 'machines.list', input: unknown, credentialId = pat.tokenId) => sealExternalActionRequestV2({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            binding: { serverIdentityId: homeId, accountId, credentialId,
                actionId: id, requestId: randomUUID(), target },
            input,
            material: { type: 'dataKey', machineKey: tweetnacl.randomBytes(32) },
            randomBytes: tweetnacl.randomBytes,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        });

        const sourceOnly = { machines: [source.machineId], sessions: [] };
        const bothComputers = { machines: [source.machineId, destination.machineId], sessions: [] };
        const oneSession = { machines: [], sessions: [session.id] };
        const createScopedToken = async (targets: ApiTokenGrantV1['targets'], connected: boolean) => {
            const tokenId = randomUUID();
            return auth.createApiToken({ accountId, tokenId,
                label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'scoped handoff'),
                grant: { ...API_TOKEN_FULL_GRANT_V1, targets,
                    ...(connected ? { oauth: { resource: `${homeUrl}/mcp`, scope: 'mcp:tools' } } : {}) } });
        };
        const oauth = await createScopedToken(bothComputers, true);
        let relayed: ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse> | undefined;
        const publisher = { connected: true, data: {} };
        const presence = createSessionPublisherPresence();
        expect((await presence.registerPublisher({ socket: publisher,
            binding: { accountId, sessionId: session.id, machineId: source.machineId },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } })).status).toBe('registered');
        const dispatch = createExternalActionDaemonDispatcher({
            io: createSocketRoomDiscoveryHarness(async () => [publisher]),
            sessionPublisherPresence: presence,
            forwardRpc: async ({ callParams }) => {
                relayed = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
                return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId: relayed.actionId, requestId: relayed.envelope.requestId,
                    execution: { ok: true, result: { admittedTargetConfirmed: true } },
                })) };
            },
        });
        const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('machineDaemonPresence', createSocketRoomDiscoveryHarness(async () =>
            [source.machineId, destination.machineId, unrelated.machineId]));
        app.decorate('resolveCurrentSessionMachine', async (request: Readonly<{ accountId: string; sessionId: string }>) =>
            request.accountId === accountId && request.sessionId === session.id ? source.machineId : null);
        enableAuthentication(app);
        enableErrorHandlers(app);
        machinesRoutes(app);
        registerSessionListingRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerProjectAccountRowRoutes(app);
        registerRemoteMcpRoutes(app, { dispatch });
        registerExternalActionRoutes(app);
        await app.ready();

        try {
            const mint = async (id: 'session.handoff' | 'machines.list', envelope: unknown) => {
                const minted = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(id),
                    headers: { authorization: `Bearer ${pat.token}`, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { v: 1, machineId: source.machineId, envelope } });
                expect(minted.statusCode, minted.body).toBe(200);
                return ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            };
            const read = async (authorization: ExternalActionExecutionAuthorizationV1, path: string, accept?: string) =>
                app.inject({ method: 'GET', url: path, headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    ...await signHttpRequest({ authorization, effectActionId: authorization.binding.actionId,
                        method: 'GET', path, daemonToken, installationId: source.installationId, privateKey: source.keys.secretKey }),
                    ...(accept ? { accept } : {}),
                } });
            const readPeer = (authorization: ExternalActionExecutionAuthorizationV1, machineId: string, accept?: string) =>
                read(authorization, `/v1/machines/${encodeURIComponent(machineId)}`, accept);
            const expectSourceReads = async (authorization: ExternalActionExecutionAuthorizationV1) => {
                const detail = await read(authorization, `/v2/sessions/${session.id}?accessProjectionVersion=1`);
                expect(detail.statusCode, detail.body).toBe(200);
                expect(detail.json().session).toMatchObject({ id: session.id });
                const currentness = await read(authorization, '/v1/account/encryption/currentness');
                expect(currentness.statusCode, currentness.body).toBe(200);
                for (const path of [`/v2/sessions/${unrelatedSession.id}`, `/v2/sessions/${session.id}?projection=status`,
                    `/v1/sessions/${session.id}/messages`]) {
                    expect((await read(authorization, path)).statusCode, path).not.toBe(200);
                }
            };
            const root = await mint(actionId, { ...seal(actionId, input), handoffAdmission });
            expect(root.binding).toMatchObject({ credentialId: pat.tokenId, handoffAdmission });
            await expectSourceReads(root);

            const linkedRoot = await mint(actionId, {
                ...seal(actionId, { ...input, workspaceAction: { kind: 'linked_workspace' } }),
                handoffAdmission,
            });
            const topologyPath = '/v1/account/project-rows/list';
            const topologyKinds = ['workspace-ref', 'relationship-graph'];
            const readTopology = async (authorization: ExternalActionExecutionAuthorizationV1, body: unknown) =>
                app.inject({ method: 'POST', url: topologyPath, payload: JSON.stringify(body), headers: {
                    'content-type': 'application/json',
                    ...currentAccountStoredContentCompatibilityHeaders,
                    ...await signHttpRequest({ authorization, effectActionId: authorization.binding.actionId,
                        method: 'POST', path: topologyPath, body, daemonToken,
                        installationId: source.installationId, privateKey: source.keys.secretKey }),
                } });
            for (const body of [
                { kinds: topologyKinds },
                { kinds: topologyKinds, serverId: 'other-home' },
                { kinds: [...topologyKinds, 'project-session-defaults'], serverId: homeId },
                { kinds: topologyKinds, serverId: homeId, includeAuthoringSession: true },
            ]) {
                const refused = await readTopology(linkedRoot, body);
                expect(refused.statusCode, refused.body).toBe(401);
                expect(refused.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
            }
            const topology = await readTopology(linkedRoot, { kinds: topologyKinds, serverId: homeId });
            expect(topology.statusCode, topology.body).toBe(200);
            expect(topology.json()).toMatchObject({ status: 'listed', rows: [], coverage: 'complete' });

            const sibling = await readPeer(root, unrelated.machineId);
            expect(sibling.statusCode, sibling.body).toBe(401);
            expect(sibling.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });

            const listRoot = await mint('machines.list', seal('machines.list', {}));
            const differentAction = await readPeer(listRoot, destination.machineId);
            expect(differentAction.statusCode, differentAction.body).toBe(401);
            expect(differentAction.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });

            // Accept is unsigned and must never select a projection with stored content.
            const peer = await readPeer(root, destination.machineId, MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1);
            expect(peer.statusCode, peer.body).toBe(200);
            const machine = peer.json().machine;
            expect(machine).toMatchObject({ id: destination.machineId, active: true });
            expect(machine).not.toHaveProperty('metadata');
            expect(machine).not.toHaveProperty('dataEncryptionKey');
            expect(machine).not.toHaveProperty('installationMlDsa65PublicKey');

            const invoke = async (token: string, actionInput: typeof input, machineId?: string) => {
                relayed = undefined;
                const invoked = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
                    headers: { authorization: `Bearer ${token}` }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call',
                        params: { name: 'action_execute', arguments: { actionId, input: actionInput, ...(machineId ? { machineId } : {}) } } } }));
                expect(invoked.statusCode).toBe(200);
                return invoked.json().result;
            };

            for (const machineId of [source.machineId, undefined]) {
                const invoked = await invoke(oauth.token, input, machineId);
                expect(invoked.isError, JSON.stringify(invoked)).toBeUndefined();
                const delivered = relayed as ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse> | undefined;
                const oauthRoot = delivered?.executionAuthorization;
                if (!delivered || !oauthRoot) throw new Error('The connected assistant request did not reach the daemon');
                const signedBinding = await auth.verifyExternalActionExecutionAuthorization(oauthRoot.token);
                const oauthPeer = await readPeer(oauthRoot, destination.machineId, MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1);
                expect(oauthPeer.statusCode, oauthPeer.body).toBe(200);
                expect(oauthPeer.json().machine).toMatchObject({ id: destination.machineId, active: true });
                expect(oauthPeer.json().machine).not.toHaveProperty('dataEncryptionKey');
                expect((await readPeer(oauthRoot, unrelated.machineId)).statusCode).toBe(401);
                await expectSourceReads(oauthRoot);
                expect(signedBinding).toMatchObject({ actionId, credentialId: oauth.tokenId, homeMcp: true, handoffAdmission,
                    target: machineId ? target : { kind: 'session', sessionId: session.id } });
                expect(signedBinding && isExternalActionAuthorizationBoundToEnvelope(signedBinding, {
                    actionId, machineId: source.machineId, envelope: delivered.envelope,
                })).toBe(true);
            }

            for (const { targets, machineId, label } of [
                { targets: sourceOnly, machineId: source.machineId, label: 'source Computer only' },
                { targets: oneSession, machineId: undefined, label: 'one Session only' },
            ]) {
                const scoped = await createScopedToken(targets, true);
                const result = await invoke(scoped.token, input, machineId);
                expect.soft(result.isError, label).toBe(true);
                expect.soft(JSON.parse(result.content[0].text), label).toMatchObject({
                    errorCode: 'credential_scope_denied',
                    credentialScopeDiagnostic: { admissionStage: 'execution_authorization', grantReason: 'target_not_granted' },
                });
                expect.soft(relayed === undefined, label).toBe(true);
            }

            const scopedPat = await createScopedToken(sourceOnly, false);
            const mintScopedPat = (requestInput: typeof input) => app.inject({ method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${scopedPat.token}`, ...currentAccountStoredContentCompatibilityHeaders },
                payload: { v: 1, machineId: source.machineId, envelope: {
                    ...seal(actionId, requestInput, scopedPat.tokenId),
                    handoffAdmission: { ...handoffAdmission, targetMachineId: requestInput.targetMachineId },
                } } });
            const deniedPat = await mintScopedPat(input);
            expect.soft(deniedPat.statusCode, 'source Computer only via HTTP').toBe(403);
            if (deniedPat.statusCode === 403) expect(deniedPat.json()).toMatchObject({
                error: 'credential_scope_denied', details: { reason: 'target_not_granted' },
            });

            const sameComputerInput = { ...input, targetMachineId: source.machineId, targetPath: '/same-computer-new-folder' };
            const sameComputerPat = await mintScopedPat(sameComputerInput);
            expect(sameComputerPat.statusCode).toBe(200);
            expect(ExternalActionExecutionAuthorizationV1Schema.parse(sameComputerPat.json()).binding).toMatchObject({
                handoffAdmission: { sourceMachineId: source.machineId, targetMachineId: source.machineId },
            });
        } finally {
            await app.close();
        }
    });

    it('admits managed-wake read for admitted session.handoff root and refuses cross-person and non-wake roots', async () => {
        const owner = await db.account.create({ data: { publicKey: `owner-${randomUUID()}`, encryptionMode: 'plain' } });
        const broker = await db.account.create({ data: { publicKey: `broker-${randomUUID()}`, encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { publicKey: `stranger-${randomUUID()}`, encryptionMode: 'plain' } });

        const controller = await createMachine(owner.id, 'controller');
        const guest = await createMachine(owner.id, 'lima-guest');
        const brokerSource = await createMachine(broker.id, 'broker-source');
        const strangerSource = await createMachine(stranger.id, 'stranger-source');
        const strangerTarget = await createMachine(stranger.id, 'stranger-target');

        const managed = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: owner.id,
                enrolledMachineId: guest.machineId,
                allocation: 'bound',
                creationState: 'active',
                desired: 'start',
                desiredWhen: 'now',
                intentRevision: 2,
                controllerMachineId: controller.machineId,
                controllerInstallationId: controller.installationId,
                admittedActionRequestId: randomUUID(),
                admittedInput: {},
                launch: {
                    provider: { pluginId: 'custom.compute', localId: 'vm' },
                    schemaVersion: 1,
                    name: 'Lima Guest',
                    choices: {},
                },
                resource: {
                    contributionRef: { pluginId: 'custom.compute', localId: 'vm' },
                    schemaVersion: 1,
                    value: {},
                },
                retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false,
                observation: {
                    availability: 'present',
                    power: 'running',
                    storage: 'retained',
                    observedAt: Date.now(),
                },
            },
        });

        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: owner.id,
            machineId: guest.machineId,
            principal: { kind: 'account', accountId: broker.id },
            level: 'view',
        }))).toMatchObject({ kind: 'saved' });

        const createSession = async (accountId: string, machineId: string) => {
            const session = await db.session.create({
                data: {
                    tag: `tag-${randomUUID()}`,
                    accountId,
                    encryptionMode: 'plain',
                    active: true,
                    metadata: JSON.stringify({
                        machineId,
                        path: '/work/project',
                        flavor: 'claude',
                    }),
                    agentState: null,
                },
            });
            await db.accessKey.create({
                data: {
                    accountId,
                    machineId,
                    sessionId: session.id,
                    data: 'source-key',
                },
            });
            return session;
        };

        const brokerSession = await createSession(broker.id, brokerSource.machineId);
        const strangerSession = await createSession(stranger.id, strangerSource.machineId);

        const brokerToken = await auth.createToken(broker.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const strangerToken = await auth.createToken(stranger.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });

        const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('machineDaemonPresence', createSocketRoomDiscoveryHarness(async () => [
            guest.machineId,
            brokerSource.machineId,
            strangerSource.machineId,
            strangerTarget.machineId,
        ]));
        app.decorate('resolveCurrentSessionMachine', async (input: Readonly<{ accountId: string; sessionId: string }>) => {
            if (input.sessionId === brokerSession.id && input.accountId === broker.id) return brokerSource.machineId;
            if (input.sessionId === strangerSession.id && input.accountId === stranger.id) return strangerSource.machineId;
            return null;
        });
        enableAuthentication(app);
        enableErrorHandlers(app);
        machinesRoutes(app);
        registerSessionListingRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerExternalActionRoutes(app);
        await app.ready();

        try {
            const handoffEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({
                v: 1,
                requestId: randomUUID(),
                target: { kind: 'machine', machineId: brokerSource.machineId },
                handoffAdmission: {
                    sessionId: brokerSession.id,
                    sourceMachineId: brokerSource.machineId,
                    targetMachineId: guest.machineId,
                },
                input: {
                    sessionId: brokerSession.id,
                    targetMachineId: guest.machineId,
                    targetPath: '/srv/happier/members/broker/target',
                    accountServerId: homeId,
                    workspaceAction: {
                        kind: 'copy_once',
                        contentPolicy: createDefaultWorkspaceContentPolicyV1(),
                    },
                },
            });
            const minted = await app.inject({
                method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1('session.handoff'),
                headers: { authorization: `Bearer ${brokerToken}` },
                payload: { v: 1, machineId: brokerSource.machineId, envelope: handoffEnvelope },
            });
            expect(minted.statusCode, minted.body).toBe(200);
            const brokerHandoffRoot = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());

            const getPath = managedMachineActionEndpointPathV1('machines.managed.get');

            // 1. Real CLI wake preparation path calling real server endpoints (no mocked wake adapter).
            const plan = await prepareManagedMachineWakeChildren({
                actionId: 'session.handoff',
                input: handoffEnvelope.input,
                context: { surface: 'cli', externalActionExecutionAuthorization: brokerHandoffRoot },
                machineRuntimeDemand: { target: { kind: 'machine', machineId: guest.machineId } },
            }, {
                readSessionMachineId: async () => { throw new Error('Expected authored targetMachineId'); },
                readMachineTarget: async (machineId) => {
                    const res = await app.inject({
                        method: 'GET',
                        url: `/v1/machines/${encodeURIComponent(machineId)}`,
                        headers: {
                            authorization: `Bearer ${brokerToken}`,
                            ...currentAccountStoredContentCompatibilityHeaders,
                        },
                    });
                    expect(res.statusCode, res.body).toBe(200);
                    const payload = res.json() as { machine: { active: boolean; managedMachineRef: { homeId: string; managedId: string } | null } };
                    return { reachable: payload.machine.active, managedMachineRef: payload.machine.managedMachineRef };
                },
                readManagedMachine: async (ref) => {
                    const res = await app.inject({
                        method: 'POST',
                        url: getPath,
                        headers: await signHttpRequest({
                            authorization: brokerHandoffRoot,
                            effectActionId: 'session.handoff',
                            method: 'POST',
                            path: getPath,
                            body: ref,
                            daemonToken: brokerToken,
                            installationId: brokerSource.installationId,
                            privateKey: brokerSource.keys.secretKey,
                        }),
                        payload: ref,
                    });
                    if (res.statusCode !== 200) {
                        return {
                            ok: false,
                            errorCode: 'action_forbidden',
                            error: `http_${res.statusCode}:${res.body}`,
                        };
                    }
                    return unwrapManagedMachineReadV1(ManagedMachineActionOutputSchemasV1['machines.managed.get'].parse(res.json()));
                },
            });
            expect(plan).toMatchObject({ children: [] });

            // 2. Cross-person refusal: stranger's own session.handoff root targeting strangerTarget
            // cannot read owner's managed Machine.
            const strangerEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({
                v: 1,
                requestId: randomUUID(),
                target: { kind: 'machine', machineId: strangerSource.machineId },
                handoffAdmission: {
                    sessionId: strangerSession.id,
                    sourceMachineId: strangerSource.machineId,
                    targetMachineId: strangerTarget.machineId,
                },
                input: {
                    sessionId: strangerSession.id,
                    targetMachineId: strangerTarget.machineId,
                    targetPath: '/tmp/stranger-target',
                    accountServerId: homeId,
                    workspaceAction: {
                        kind: 'copy_once',
                        contentPolicy: createDefaultWorkspaceContentPolicyV1(),
                    },
                },
            });
            const strangerMinted = await app.inject({
                method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1('session.handoff'),
                headers: { authorization: `Bearer ${strangerToken}` },
                payload: { v: 1, machineId: strangerSource.machineId, envelope: strangerEnvelope },
            });
            expect(strangerMinted.statusCode, strangerMinted.body).toBe(200);
            const strangerHandoffRoot = ExternalActionExecutionAuthorizationV1Schema.parse(strangerMinted.json());

            const unrelated = await createMachine(stranger.id, 'stranger-unrelated');
            const plainPat = await auth.createApiToken({ accountId: stranger.id, tokenId: randomUUID(),
                label: { content: { t: 'plain' as const, v: 'Plain handoff' }, recipients: [] }, grant: API_TOKEN_FULL_GRANT_V1 });
            const patMinted = await app.inject({ method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1('session.handoff'),
                headers: { authorization: `Bearer ${plainPat.token}` },
                payload: { v: 1, machineId: strangerSource.machineId, envelope: { ...strangerEnvelope, requestId: randomUUID() } } });
            expect(patMinted.statusCode, patMinted.body).toBe(200);
            const patHandoffRoot = ExternalActionExecutionAuthorizationV1Schema.parse(patMinted.json());
            const readAsHandoff = async (path: string, authorization = strangerHandoffRoot) => {
                return app.inject({
                    method: 'GET',
                    url: path,
                    headers: {
                        ...currentAccountStoredContentCompatibilityHeaders,
                        ...await signHttpRequest({
                            authorization,
                            effectActionId: 'session.handoff',
                            method: 'GET',
                            path,
                            daemonToken: strangerToken,
                            installationId: strangerSource.installationId,
                            privateKey: strangerSource.keys.secretKey,
                        }),
                    },
                });
            };
            const readHandoffMachine = (machineId: string) => readAsHandoff(`/v1/machines/${encodeURIComponent(machineId)}`);
            for (const authorization of [strangerHandoffRoot, patHandoffRoot]) {
                for (const path of [`/v2/sessions/${strangerSession.id}`, '/v1/account/encryption/currentness']) {
                    const sourceRead = await readAsHandoff(path, authorization);
                    expect(sourceRead.statusCode, `${path} ${sourceRead.body}`).toBe(200);
                }
            }
            const unrelatedRead = await readHandoffMachine(unrelated.machineId);
            expect(unrelatedRead.statusCode, unrelatedRead.body).toBe(401);
            expect(unrelatedRead.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });

            // Even without a presentation header, the signed purpose returns only host facts.
            const destination = await readHandoffMachine(strangerTarget.machineId);
            expect(destination.statusCode, destination.body).toBe(200);
            const machine = destination.json().machine;
            expect(machine).toMatchObject({ id: strangerTarget.machineId, active: true });
            expect(machine).not.toHaveProperty('metadata');
            expect(machine).not.toHaveProperty('dataEncryptionKey');
            expect(machine).not.toHaveProperty('installationMlDsa65PublicKey');

            const crossPersonRead = await app.inject({
                method: 'POST',
                url: getPath,
                headers: await signHttpRequest({
                    authorization: strangerHandoffRoot,
                    effectActionId: 'session.handoff',
                    method: 'POST',
                    path: getPath,
                    body: { homeId, managedId: managed.id },
                    daemonToken: strangerToken,
                    installationId: strangerSource.installationId,
                    privateKey: strangerSource.keys.secretKey,
                }),
                payload: { homeId, managedId: managed.id },
            });
            expect(crossPersonRead.statusCode, crossPersonRead.body).toBe(404);

            // 3. Mismatched homeId is refused at authorization purpose boundary.
            const wrongHomeRead = await app.inject({
                method: 'POST',
                url: getPath,
                headers: await signHttpRequest({
                    authorization: brokerHandoffRoot,
                    effectActionId: 'session.handoff',
                    method: 'POST',
                    path: getPath,
                    body: { homeId: 'srv_other_home', managedId: managed.id },
                    daemonToken: brokerToken,
                    installationId: brokerSource.installationId,
                    privateKey: brokerSource.keys.secretKey,
                }),
                payload: { homeId: 'srv_other_home', managedId: managed.id },
            });
            expect(wrongHomeRead.statusCode, wrongHomeRead.body).toBe(401);
            expect(wrongHomeRead.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });

            // 4. Non-wake root action (machines.list) cannot use POST /v1/machines/managed/actions/get.
            const listEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({
                v: 1,
                requestId: randomUUID(),
                target: { kind: 'machine', machineId: brokerSource.machineId },
                input: {},
            });
            const listMinted = await app.inject({
                method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1('machines.list'),
                headers: { authorization: `Bearer ${brokerToken}` },
                payload: { v: 1, machineId: brokerSource.machineId, envelope: listEnvelope },
            });
            expect(listMinted.statusCode, listMinted.body).toBe(200);
            const listRoot = ExternalActionExecutionAuthorizationV1Schema.parse(listMinted.json());

            const nonWakeRead = await app.inject({
                method: 'POST',
                url: getPath,
                headers: await signHttpRequest({
                    authorization: listRoot,
                    effectActionId: 'machines.list',
                    method: 'POST',
                    path: getPath,
                    body: { homeId, managedId: managed.id },
                    daemonToken: brokerToken,
                    installationId: brokerSource.installationId,
                    privateKey: brokerSource.keys.secretKey,
                }),
                payload: { homeId, managedId: managed.id },
            });
            expect(nonWakeRead.statusCode, nonWakeRead.body).toBe(401);
            expect(nonWakeRead.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });

            // 5. Real handoff admission producer -> forwardRpcCall -> strict daemon machineAdmission parse (AF F2).
            const [{ readAdmittedExternalActionHandoffMachineInTx }, { forwardRpcCall }, { SocketRpcMachineAdmissionContextV1Schema }, { RPC_METHODS }] = await Promise.all([
                import('@/app/auth/externalActionHandoffAdmission'),
                import('@/app/api/socket/rpc/forwardRpcCall'),
                import('@happier-dev/protocol/machines/machineAccessV1'),
                import('@happier-dev/protocol/rpc/methods'),
            ]);
            const admittedTarget = await readAdmittedExternalActionHandoffMachineInTx(
                db,
                brokerHandoffRoot.binding,
                guest.machineId,
            );
            expect(admittedTarget).not.toBeNull();
            expect(admittedTarget).toHaveProperty('accessClass');
            const { kind: _kind, ...rawContext } = admittedTarget!;
            const emitWithAck = vi.fn().mockResolvedValue({ ok: true });
            const fakeTarget = { id: 'lima-guest-socket', timeout: vi.fn(() => ({ emitWithAck })) };
            const fetchSockets = vi.fn().mockResolvedValue([fakeTarget]);
            const fakeIo = {
                sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
                in: vi.fn(() => ({ timeout: vi.fn(() => ({ fetchSockets })), fetchSockets })),
            } as unknown as import('socket.io').Server;
            await expect(forwardRpcCall({
                scope: 'machine',
                io: fakeIo,
                targetUserId: owner.id,
                method: `${guest.machineId}:${RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET}`,
                callParams: { request: 'opaque' },
                machineAdmission: rawContext,
            })).resolves.toEqual({ ok: true, result: { ok: true } });
            const emitted = emitWithAck.mock.calls[0]?.[1] as Record<string, unknown>;
            const strictParse = SocketRpcMachineAdmissionContextV1Schema.safeParse(emitted.machineAdmission);
            expect(strictParse.success, strictParse.success ? undefined : JSON.stringify(strictParse.error.issues)).toBe(true);
            expect(strictParse.success && strictParse.data.role).toBe('use');
            expect(emitted.machineAdmission).not.toHaveProperty('accessClass');

            // 6. Cross-person handoff refusal (AG G2 + AH H2): reuse the exact admitted broker envelope with ONLY the bearer swapped.
            const crossPersonHandoff = await app.inject({
                method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1('session.handoff'),
                headers: { authorization: `Bearer ${strangerToken}` },
                payload: {
                    v: 1,
                    machineId: brokerSource.machineId,
                    envelope: handoffEnvelope,
                },
            });
            expect(crossPersonHandoff.statusCode, crossPersonHandoff.body).toBe(403);
            expect(crossPersonHandoff.json()).toMatchObject({ error: 'credential_scope_denied' });
            expect(crossPersonHandoff.json()).not.toHaveProperty('token');
            expect(crossPersonHandoff.json()).not.toHaveProperty('binding');

            // 7. Cross-person Session ownership refusal (AH H2): stranger uses their own admitted Machines
            // with the broker's sessionId, exercising the Session ownership check specifically.
            const strangerOwnMachinesBrokerSessionEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({
                v: 1,
                requestId: randomUUID(),
                target: { kind: 'machine', machineId: strangerSource.machineId },
                handoffAdmission: {
                    sessionId: handoffEnvelope.handoffAdmission!.sessionId,
                    sourceMachineId: strangerSource.machineId,
                    targetMachineId: strangerTarget.machineId,
                },
                input: {
                    sessionId: handoffEnvelope.handoffAdmission!.sessionId,
                    targetMachineId: strangerTarget.machineId,
                    targetPath: '/tmp/stranger-target',
                    accountServerId: homeId,
                    workspaceAction: {
                        kind: 'copy_once',
                        contentPolicy: createDefaultWorkspaceContentPolicyV1(),
                    },
                },
            });
            const crossPersonSessionHandoff = await app.inject({
                method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1('session.handoff'),
                headers: { authorization: `Bearer ${strangerToken}` },
                payload: {
                    v: 1,
                    machineId: strangerSource.machineId,
                    envelope: strangerOwnMachinesBrokerSessionEnvelope,
                },
            });
            expect(crossPersonSessionHandoff.statusCode, crossPersonSessionHandoff.body).toBe(403);
            expect(crossPersonSessionHandoff.json()).toMatchObject({ error: 'credential_scope_denied' });
            expect(crossPersonSessionHandoff.json()).not.toHaveProperty('token');
            expect(crossPersonSessionHandoff.json()).not.toHaveProperty('binding');
        } finally {
            await app.close();
        }
    });
});

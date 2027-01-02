import { installationKeyFingerprintsFixture, installationKeyPairFixture, installationXWingPublicKeyFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { Server } from 'socket.io';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { createExternalActionDaemonDispatchResponseV1, prepareExternalActionResponseEnvelopeV1, bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema, ExternalActionHttpErrorSchema, ExternalActionResponseEnvelopeV1Schema, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, type ExternalActionDaemonDispatchRequest } from '@happier-dev/protocol/actions';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { DaemonPluginStructuredMessageActionExecuteRequestSchema } from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import { callSocketRpc } from '@happier-dev/sync-client';
import { withUserScopedRpcSocket } from '../../../../../../cli/src/session/transport/rpc/withUserScopedRpcSocket';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { buildRpcMethodRoom } from '@/app/api/socket/rpc/rpcMethodRoom';
import { createMachinePresenceDeadlineOwner, stopLocalMachinePresenceTimeout } from '@/app/presence/timeout';
import { startTeamCredentialActionSocketPresence } from '@/testkit/teamCredentialActionSocketPresence.testkit';
import type { Fastify as AppFastify } from '@/app/api/types';
import { auth } from '@/app/auth/auth';
import { removeMachineAccessGrantInTx, setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '../account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '../account/registerAccountSettingsRoutes';
import { authRoutes } from '../auth/authRoutes';
import { featuresRoutes } from '../features/featuresRoutes';
import { machinesRoutes } from '../machines/machinesRoutes';
import { registerProjectAccountRowRoutes } from '../projects/registerProjectAccountRowRoutes';
import { TokenStorage } from '../../../../../../ui/sources/auth/storage/tokenStorage';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '../../../../../../ui/sources/sync/domains/server/serverProfiles';
import { machinePluginStructuredMessageActionExecute } from '../../../../../../ui/sources/sync/ops/machineContributionRegistryProjection';
import { resetRuntimeFetch, setRuntimeFetch } from '../../../../../../ui/sources/utils/system/runtimeFetch';

vi.mock('react-native', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('../../../../../../ui/sources/modal', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/modal')).createModalModuleMock().module);

let harness: LightSqliteHarness;
const homeId = 'srv_machineUnavailableHome';
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'machine-unavailable-', initAuth: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true', HAPPIER_RPC_METHOD_AVAILABILITY_GRACE_MS: '2000' } });
}, 120_000);
afterAll(async () => { if (harness) await harness.close(); });

async function withActionRelayFixture(
    options: Parameters<typeof createActionRelayFixture>[0],
    run: (fixture: Awaited<ReturnType<typeof createActionRelayFixture>>) => Promise<void>,
) {
    const fixture = await createActionRelayFixture(options);
    try { await run(fixture); }
    finally { await fixture.close(); }
}

async function createActionRelayFixture(options: Readonly<{
    withRequesterDelivery?: boolean;
    active?: boolean; withoutInstallation?: boolean; withoutCapabilityPublication?: boolean; power?: 'stopped' | 'suspended';
}>) {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const installationId = crypto.randomUUID();
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
        metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier',
            ...(options.withRequesterDelivery ? installationKeyFingerprintsFixture(keys.publicKey) : {}) }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        installationId: options.withoutInstallation ? null : installationId, installationMlDsa65PublicKey: keys.publicKey,
        ...(options.withRequesterDelivery ? { installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey) } : {}),
        active: options.active ?? false,
        ...(options.withoutCapabilityPublication ? {} : {
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        }) } });
    if (options.power) await db.managedMachine.create({ data: {
        homeId, custodianAccountId: account.id, enrolledMachineId: machine.id,
        admittedActionRequestId: crypto.randomUUID(), admittedInput: {}, launch: {}, retention: { kind: 'until-delete' },
        observation: { observedAt: 1, availability: 'present', power: options.power }, wakeOnAcceptedMessage: false,
    } });
    const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
    const app: AppFastify = createAuthenticatedTestApp({ authentication: 'real' });
    const sockets = startTeamCredentialActionSocketPresence(app);
    registerExternalActionRoutes(app);
    if (options.withRequesterDelivery) {
        authRoutes(app);
        featuresRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerAccountProfileRoute(app);
        registerAccountSettingsRoutes(app);
        registerProjectAccountRowRoutes(app);
        machinesRoutes(app);
    }
    const io = app.machineDaemonPresence;
    if (!(io instanceof Server)) throw new Error('Expected Home socket discovery');
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const method = `${machine.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
    const methodRoom = buildRpcMethodRoom({ userId: account.id, method });
    const delivered: string[] = [];
    const connectMachineSocket = () => sockets.connect({ baseUrl, accountId: account.id,
        machineId: machine.id, installationId, keys });
    return {
        account, machine, app, token, io, baseUrl, methodRoom, delivered, connectMachineSocket,
        async connectDaemon() {
            const daemon = await connectMachineSocket();
            daemon.on(SOCKET_RPC_EVENTS.REQUEST, ({ params }: { params: ExternalActionDaemonDispatchRequest },
                ack: (response: unknown) => void) => {
                const { envelope, actionId } = params;
                delivered.push(envelope.requestId!);
                ack(createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result: { accepted: true } },
                })));
            });
            daemon.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
            await vi.waitFor(() => expect(io.sockets.adapter.rooms.get(methodRoom)?.has(daemon.id!)).toBe(true));
            return daemon;
        },
        readActive: async () => (await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).active,
        async close() {
            await sockets.close();
            await stopLocalMachinePresenceTimeout();
            await app.close();
        },
    };
}

const offline = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' };
const missingInstallation = { reason: 'machine_installation_missing', requiredFact: 'machine_installation', remedy: 'register_machine' };

it('explains why the first terminal cannot open before the daemon publishes readiness', async () => {
    await withActionRelayFixture({ withoutCapabilityPublication: true }, async ({ app, token, machine, connectDaemon, readActive, delivered }) => {
        const actionId = 'machines.terminal.open';
        const open = async (requestId: string) => {
            const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, requestId, target: { kind: 'machine', machineId: machine.id },
                    input: { serverId: homeId, machineId: machine.id, terminalKey: 'first-terminal',
                        cols: 91, rows: 33, launch: { kind: 'shell_command', command: 'echo ready' } } } });
            expect(response.statusCode, response.body).toBe(200);
            return ExternalActionResponseEnvelopeV1Schema.parse(response.json()).execution;
        };

        const enrolled = await open(crypto.randomUUID());
        const daemon = await connectDaemon();
        await vi.waitFor(async () => expect(await readActive()).toBe(true));
        const connected = await open(crypto.randomUUID());
        expect(delivered).toEqual([]);

        const publication = await daemon.emitWithAck(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, {
            capabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        });
        expect(publication).toMatchObject({ v: 1, result: 'success' });

        const retryId = crypto.randomUUID();
        expect(await open(retryId)).toMatchObject({ ok: true, result: { accepted: true } });
        expect(delivered).toEqual([retryId]);
        for (const refusal of [connected, enrolled]) {
            expect(refusal).toMatchObject({ ok: false, errorCode: 'target_unavailable',
                details: { reason: 'machine_operation_capability_unconfirmed',
                    requiredFact: 'machine_operation_capability', remedy: 'reconnect_machine' } });
        }
    });
});

it('hands a granted requester\'s model refresh to the shared Machine under their own Account', async () => {
    await withActionRelayFixture({ active: true }, async ({ account, app, token, machine, connectDaemon, delivered }) => {
        const actionId = 'providers.models.refresh';
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(account.id, requester.id);
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: account.id, machineId: machine.id, principal: { kind: 'account', accountId: requester.id }, level: 'view',
        }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
        const requesterToken = await auth.createToken(requester.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        await connectDaemon();
        const envelope = (requestId: string) => ({ v: 1, requestId, target: { kind: 'machine', machineId: machine.id },
            input: { machineId: machine.id, connectionId: 'saved-provider', forceRefresh: true } });
        const mint = (accountToken: string, requestId: string) => app.inject({ method: 'POST',
            url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId), headers: { authorization: `Bearer ${accountToken}` },
            payload: { v: 1, machineId: machine.id, envelope: envelope(requestId) } });
        const relay = (accountToken: string, requestId: string) => app.inject({ method: 'POST',
            url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${accountToken}` }, payload: envelope(requestId) });

        const ownerRequestId = crypto.randomUUID();
        const ownerAdmission = await mint(token, ownerRequestId);
        expect(ownerAdmission.statusCode, ownerAdmission.body).toBe(200);
        expect(ExternalActionExecutionAuthorizationV1Schema.parse(ownerAdmission.json()).binding)
            .toMatchObject({ actionId, accountId: account.id, custodianAccountId: account.id });
        const ownerRelay = await relay(token, ownerRequestId);
        expect(ownerRelay.statusCode, ownerRelay.body).toBe(200);
        expect(ExternalActionResponseEnvelopeV1Schema.parse(ownerRelay.json()).execution).toMatchObject({ ok: true });

        const requesterRequestId = crypto.randomUUID();
        const requesterAdmission = await mint(requesterToken, requesterRequestId);
        expect(requesterAdmission.statusCode, requesterAdmission.body).toBe(200);
        // The refresh reads the requester's own connection, so it runs as they and never as the Machine's owner.
        expect(ExternalActionExecutionAuthorizationV1Schema.parse(requesterAdmission.json()).binding)
            .toMatchObject({ actionId, accountId: requester.id, custodianAccountId: account.id });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsiderToken = await auth.createToken(outsider.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        expect((await mint(outsiderToken, crypto.randomUUID())).statusCode).not.toBe(200);
        expect(delivered).toEqual([ownerRequestId]);
        expect(await db.artifact.count({ where: { accountId: requester.id, approvalState: { not: null } } })).toBe(0);
    });
});

it('refuses a new contributed Action after withdrawal while the Machine is still listening', async () => {
    await withActionRelayFixture({ active: true }, async ({ account, app, machine, connectDaemon, delivered }) => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const grant = { actorAccountId: account.id, machineId: machine.id,
            principal: { kind: 'account' as const, accountId: requester.id } };
        await makeShareEligibleForTest(account.id, requester.id);
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { ...grant, level: 'admin' }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
        const token = await auth.createToken(requester.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const daemon = await connectDaemon();
        const actionId = ACTION_INVOKE_ACTION_ID_V1;
        const envelope = () => ({ v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id },
            input: { action: { pluginId: 'happier.design', localId: 'screenshot' },
                input: { ref: { kind: 'repo', workspaceId: 'checkout', machineId: machine.id, path: '.happier/designs/checkout/work.json' },
                    repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} }, frameId: 'checkout', frameRevision: 7,
                    viewportId: 'narrow', modeId: 'light' } } });
        const press = async () => {
            const request = envelope();
            const headers = { authorization: `Bearer ${token}` };
            const payload = { v: 1, machineId: machine.id, envelope: request };
            const minted = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers, payload });
            return { request, headers, payload, minted };
        };

        const control = await press();
        expect(control.minted.statusCode, control.minted.body).toBe(200);
        const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse(control.minted.json());
        const relayed = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers: control.headers,
            payload: { ...control.payload, executionAuthorization } });
        expect(relayed.statusCode, relayed.body).toBe(200);
        expect(ExternalActionResponseEnvelopeV1Schema.parse(relayed.json()).execution).toMatchObject({ ok: true });
        expect(delivered).toEqual([control.request.requestId]);

        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: 'removed' });
        const refused = await press();
        expect(refused.minted.statusCode, refused.minted.body).toBe(409);
        expect(ExternalActionHttpErrorSchema.parse(refused.minted.json())).toMatchObject({ code: 'target_unavailable' });
        expect(daemon.connected).toBe(true);
        expect(delivered).toEqual([control.request.requestId]);
    });
});

it('lets the App draw a repository Design again when the same Full Use share is restored', async () => {
    await withActionRelayFixture({ active: true, withRequesterDelivery: true }, async ({ account, app, machine, connectDaemon, delivered }) => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(account.id, requester.id);
        const ownerToken = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const guestToken = await auth.createToken(requester.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const serverUrl = 'https://guest-design-reshare.example.test';
        const { id: serverId } = await upsertServerProfile({ serverUrl, name: 'Design Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token: guestToken })).toBe(true);
        const daemon = await connectDaemon();
        const principal = { kind: 'account', accountId: requester.id };
        const mutateShare = async (method: 'PUT' | 'DELETE', accessClass: 'full' | 'restricted' = 'full') => {
            const response = await app.inject({ method, url: `/v1/machines/${machine.id}/access`,
                headers: { authorization: `Bearer ${ownerToken}` },
                payload: method === 'PUT' ? { principal, level: 'view', accessClass } : { principal } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ kind: method === 'PUT' ? 'saved' : 'removed' });
        };
        const mints: { status: number; code?: string }[] = [];
        setRuntimeFetch(async (url, init) => {
            const request = new Request(url, init);
            const address = new URL(request.url);
            expect(address.origin).toBe(serverUrl);
            const reply = await app.inject({ method: request.method === 'POST' ? 'POST' : 'GET',
                url: address.pathname + address.search, headers: Object.fromEntries(request.headers),
                ...(request.body ? { payload: await request.text() } : {}) });
            if (address.pathname === bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1)) {
                if (reply.statusCode === 200) {
                    expect(ExternalActionExecutionAuthorizationV1Schema.parse(reply.json()).binding)
                        .toMatchObject({ accountId: requester.id, custodianAccountId: account.id });
                    mints.push({ status: reply.statusCode });
                } else {
                    const error = ExternalActionHttpErrorSchema.parse(reply.json());
                    mints.push({ status: reply.statusCode, code: 'code' in error ? error.code : error.error });
                }
            }
            const headers = Object.fromEntries(Object.entries(reply.headers)
                .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
            return new Response(reply.body || null, { status: reply.statusCode, headers });
        });
        try {
            const press = (requestId: string, localId = 'screenshot') => machinePluginStructuredMessageActionExecute(machine.id, {
                serverId, requestId, executionSurface: 'ui', expectedContributorOccurrenceId: 'repository-design',
                qualifiedActionId: buildQualifiedPluginContributionKey({ pluginId: 'happier.design', localId }),
                input: { ref: { kind: 'repo', workspaceId: 'checkout', machineId: machine.id, path: '.happier/designs/checkout/work.json' },
                    repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} }, frameId: 'checkout', frameRevision: 7,
                    viewportId: 'narrow', modeId: 'light' },
            });
            const first = crypto.randomUUID();
            const restored = crypto.randomUUID();
            await mutateShare('PUT');
            const initial = await press(first);
            await mutateShare('DELETE');
            const withdrawn = await press(crypto.randomUUID());
            await mutateShare('PUT');
            const reshared = await press(restored);
            const unclassified = await press(crypto.randomUUID(), 'undeclared-checkout-action');
            await mutateShare('PUT', 'restricted');
            const restricted = await press(crypto.randomUUID());
            expect(daemon.connected).toBe(true);
            expect(mints).toEqual([{ status: 200 }, { status: 200 },
                { status: 403, code: 'credential_scope_denied' }, { status: 403, code: 'credential_scope_denied' }]);
            expect(initial).toMatchObject({ supported: true, result: { ok: true } });
            expect(withdrawn).toMatchObject({ supported: true, result: { ok: false, code: 'access_denied' } });
            expect(reshared).toMatchObject({ supported: true, result: { ok: true } });
            expect(unclassified).toMatchObject({ supported: true, result: { ok: false, code: 'credential_scope_denied' } });
            expect(restricted).toMatchObject({ supported: true, result: { ok: false, code: 'credential_scope_denied' } });
            expect(delivered).toEqual([first, restored]);
        } finally {
            resetRuntimeFetch();
        }
    });
});

it.each([
    { localId: 'repo/read', actionInput: {} },
    { localId: 'styles/read', actionInput: {
        repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} }, frameId: 'frame', frameRevision: 1,
        viewportId: 'desktop', modeId: 'default', nodeIds: ['headline'], properties: ['color'],
    } },
    { localId: 'fonts/add', actionInput: {
        repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} }, family: 'Playfair Display',
    } },
    { localId: 'repo/save', actionInput: {
        repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} }, pages: { roots: [], nodes: {} },
    } },
])('admits Design $localId for Full Use and refuses Restricted Use at Home', async ({ localId, actionInput }) => {
    await withActionRelayFixture({ active: true }, async ({ account, app, machine, connectDaemon }) => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(account.id, requester.id);
        const grant = { actorAccountId: account.id, machineId: machine.id,
            principal: { kind: 'account' as const, accountId: requester.id }, level: 'view' as const };
        const token = await auth.createToken(requester.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        await connectDaemon();

        const mint = async (accessClass: 'full' | 'restricted') => {
            expect(await inTx(tx => setMachineAccessGrantInTx(tx, { ...grant, accessClass })))
                .toMatchObject({ kind: 'saved' });
            return app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1),
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, machineId: machine.id, envelope: {
                    v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id },
                    input: { action: { pluginId: 'happier.design', localId }, input: {
                        ref: { kind: 'repo', workspaceId: 'checkout', machineId: machine.id, path: '.happier/designs/checkout/work.json' },
                        ...actionInput,
                    } },
                } } });
        };

        const restricted = await mint('restricted');
        expect(restricted.statusCode, restricted.body).toBe(403);
        expect(ExternalActionHttpErrorSchema.parse(restricted.json())).toMatchObject({ error: 'credential_scope_denied' });

        const full = await mint('full');
        expect(full.statusCode, full.body).toBe(200);
        expect(ExternalActionExecutionAuthorizationV1Schema.parse(full.json()).binding)
            .toMatchObject({ accountId: requester.id, custodianAccountId: account.id });
    });
});

it.each<{
    entry: string;
    diagnostic: typeof offline;
    active?: boolean;
    withoutInstallation?: boolean;
    mint?: boolean;
    power?: 'stopped' | 'suspended';
    inventoryActionId?: 'agents.models.list' | 'agents.config_options.list';
}>([
    { entry: 'retained offline', diagnostic: offline },
    ...(['stopped', 'suspended'] as const).map(power => ({
        entry: `managed observation ${power}`, power, diagnostic: { ...offline, reason: `machine_${power}` },
    })),
    { entry: 'stale online without a route', active: true, diagnostic: offline },
    { entry: 'retained without installation', withoutInstallation: true, diagnostic: missingInstallation },
    { entry: 'authorization mint without installation', mint: true, withoutInstallation: true, diagnostic: missingInstallation },
    ...(['agents.models.list', 'agents.config_options.list'] as const).map(inventoryActionId => ({
        entry: `authorization mint for offline ${inventoryActionId}`, inventoryActionId, diagnostic: offline, mint: true,
    })),
])('returns a typed refusal for an unavailable Machine ($entry)', async test => {
    await withActionRelayFixture(test, async ({ app, token, machine, delivered }) => {
        const { inventoryActionId } = test;
        const actionId = inventoryActionId ?? 'machines.services.list';
        const envelope = { v: 1, target: { kind: 'machine', machineId: machine.id },
            input: { machineId: machine.id, ...(inventoryActionId ? { agentId: 'muse' } : { serverId: homeId }) } };
        const response = await app.inject({ method: 'POST',
            url: test.mint ? bindExternalActionExecutionAuthorizationHttpPathV1(actionId) : `/v1/actions/${actionId}`,
            headers: { authorization: `Bearer ${token}` },
            payload: test.mint ? { v: 1, machineId: machine.id, envelope } : envelope });
        expect(response.statusCode, response.body).toBe(test.mint ? 409 : 200);
        if (test.mint) {
            expect(ExternalActionHttpErrorSchema.parse(response.json()))
                .toMatchObject({ code: 'target_unavailable', diagnostic: test.diagnostic });
        } else {
            expect(ExternalActionResponseEnvelopeV1Schema.parse(response.json()).execution)
                .toMatchObject({ ok: false, errorCode: 'target_unavailable', details: test.diagnostic });
        }
        expect(delivered).toEqual([]);
    });
});

it.each((['action.operations.list', 'action.operations.get', 'action.operations.cancel'] as const)
    .flatMap(actionId => [true, false].map(active => ({ actionId, active }))))(
    'delivers retained $actionId through the exact connected installation with persisted active=$active', async ({ actionId, active }) => {
        await withActionRelayFixture({}, async ({ app, token, machine, connectDaemon, delivered, readActive }) => {
            await connectDaemon();
            if (!active) await db.machine.update({ where: { id: machine.id }, data: { active } });
            expect(await readActive()).toBe(active);
            const requestId = crypto.randomUUID();
            const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, requestId, target: { kind: 'machine', machineId: machine.id },
                    input: { serverId: homeId, machineId: machine.id,
                        ...(actionId === 'action.operations.list' ? {} : { operationId: crypto.randomUUID() }) } } });
            expect(response.statusCode, response.body).toBe(200);
            expect(ExternalActionResponseEnvelopeV1Schema.parse(response.json()).execution, response.body)
                .toMatchObject({ ok: true, result: { accepted: true } });
            expect(delivered).toEqual([requestId]);
        });
    },
);

it('admits a fresh exact detail retry through Machine RPC after a ping timeout', async () => {
    await withActionRelayFixture({}, async ({ account, machine, token, io, baseUrl, readActive, connectMachineSocket }) => {
        // Bound the real Engine.IO heartbeat for this fixture's connections.
        io.engine.opts.pingInterval = 1_000;
        io.engine.opts.pingTimeout = 1_000;
        const rpcMethod = RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE;
        const method = `${machine.id}:${rpcMethod}`;
        const room = buildRpcMethodRoom({ userId: account.id, method });
        const action = buildQualifiedPluginContributionKey({ pluginId: 'happier.scm.forge.github', localId: 'triage/get-github-entry-native' });
        const detail = { number: 140, title: 'Fixture pull request' };
        const handled: string[] = [];
        const connect = async () => {
            const daemon = await connectMachineSocket();
            daemon.on(SOCKET_RPC_EVENTS.REQUEST, ({ params }: { params: unknown }, ack: (result: unknown) => void) => {
                const input = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(params);
                handled.push(input.requestId!);
                ack({ ok: true, result: detail });
            });
            daemon.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
            await vi.waitFor(() => expect(io.sockets.adapter.rooms.get(room)?.has(daemon.id!)).toBe(true));
            return daemon;
        };
        const read = (requestId: string) => withUserScopedRpcSocket({ token, serverUrl: baseUrl, connectTimeoutMs: 5_000 },
            async (socket, ready) => {
                await ready();
                return callSocketRpc({ socket, target: { kind: 'machine', id: machine.id }, method: rpcMethod,
                    requestId, content: { mode: 'plain' },
                    params: DaemonPluginStructuredMessageActionExecuteRequestSchema.parse({
                        machineId: machine.id, requestId, qualifiedActionId: action, executionSurface: 'ui',
                        expectedContributorOccurrenceId: 'github-occurrence',
                        invocation: { kind: 'clientPluginAction', clientActionBinding: {
                            pluginId: 'happier.scm.forge.github', contributionLocalId: 'triage/get-github-entry',
                            occurrenceId: 'github-occurrence',
                        } },
                        input: { localRef: { kindId: 'pull-request', entryId: '140' } },
                    }) });
            });
        const first = await connect();
        const controlId = crypto.randomUUID();
        expect(await read(controlId)).toEqual({ ok: true, result: detail });
        let disconnectReason: string | undefined;
        io.sockets.sockets.get(first.id!)!.once('disconnect', reason => { disconnectReason = reason; });
        // Stop answering pings at the transport boundary and let Home expire the socket.
        const transport = first.io.engine.transport;
        const send = transport.send.bind(transport);
        vi.spyOn(transport, 'send').mockImplementation(packets => send(packets.filter(packet => packet.type !== 'pong')));
        await vi.waitFor(() => expect(disconnectReason).toBe('ping timeout'), { timeout: 5_000 });
        await vi.waitFor(async () => expect(await readActive()).toBe(false));
        expect(io.sockets.adapter.rooms.has(room)).toBe(false);

        const unavailableId = crypto.randomUUID();
        await expect(read(unavailableId)).rejects.toMatchObject({ rpcErrorCode: 'target_unavailable' });
        expect(handled).toEqual([controlId]);

        await connect();
        // The replacement can serve requests even if its stored heartbeat observation has expired.
        const lastActiveAt = new Date(0);
        await db.machine.update({ where: { id: machine.id }, data: { lastActiveAt } });
        const deadlines = createMachinePresenceDeadlineOwner();
        try {
            deadlines.schedule({ machineId: machine.id, accountId: account.id, lastActiveAt });
            await vi.waitFor(async () => expect(await readActive()).toBe(false));
            const retryId = crypto.randomUUID();
            expect(await read(retryId)).toEqual({ ok: true, result: detail });
            expect(handled).toEqual([controlId, retryId]);
        } finally { await deadlines.stop(); }
    });
});

it('returns the exact computer in the Session start refusal when the reconnect wait expires', async () => {
    await withActionRelayFixture({}, async ({ app, token, machine, connectDaemon, readActive, delivered }) => {
        const invoke = (requestId: string) => app.inject({ method: 'POST', url: '/v1/actions/session.spawn_new',
            headers: { authorization: `Bearer ${token}` },
            payload: { v: 1, requestId, target: { kind: 'machine', machineId: machine.id },
                input: { executionTarget: { serverId: homeId, machineId: machine.id },
                    directory: { kind: 'path', path: '/repo' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } });
        const daemon = await connectDaemon();
        const controlId = crypto.randomUUID();
        const control = await invoke(controlId);
        expect(control.statusCode, control.body).toBe(200);
        expect(ExternalActionResponseEnvelopeV1Schema.parse(control.json()).execution, control.body)
            .toMatchObject({ ok: true, result: { accepted: true } });

        daemon.disconnect();
        await vi.waitFor(async () => expect(await readActive()).toBe(false));
        const response = await invoke(crypto.randomUUID());
        expect(response.statusCode, response.body).toBe(200);
        expect(ExternalActionResponseEnvelopeV1Schema.parse(response.json()).execution, response.body)
            .toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { ...offline, machineId: machine.id } });
        expect(delivered).toEqual([controlId]);
    });
});

it.each(['connected after persisted presence expired', 'reconnecting after disconnect'] as const)(
    'delivers a new Action once to a Machine %s', async (scenario) => {
        await withActionRelayFixture({}, async ({ app, token, account, machine, io, methodRoom, connectDaemon, readActive, delivered }) => {
            const invoke = (requestId: string) => app.inject({ method: 'POST', url: '/v1/actions/machines.services.list',
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, requestId, target: { kind: 'machine', machineId: machine.id },
                    input: { machineId: machine.id, serverId: homeId } } });
            const expectDelivered = (response: Awaited<ReturnType<typeof invoke>>) => {
                expect(response.statusCode, response.body).toBe(200);
                expect(ExternalActionResponseEnvelopeV1Schema.parse(response.json()).execution, response.body)
                    .toMatchObject({ ok: true, result: { accepted: true } });
            };
            const first = await connectDaemon();
            const controlId = crypto.randomUUID();
            expect(await readActive()).toBe(true);
            expectDelivered(await invoke(controlId));
            expect(delivered).toEqual([controlId]);

            const requestId = crypto.randomUUID();
            if (scenario === 'connected after persisted presence expired') {
                // Move the stored observation past its deadline while the real registration stays live.
                const lastActiveAt = new Date(0);
                await db.machine.update({ where: { id: machine.id }, data: { lastActiveAt } });
                const deadlines = createMachinePresenceDeadlineOwner();
                try {
                    deadlines.schedule({ machineId: machine.id, accountId: account.id, lastActiveAt });
                    await vi.waitFor(async () => expect(await readActive()).toBe(false));
                    expect(first.connected).toBe(true);
                    expectDelivered(await invoke(requestId));
                } finally { await deadlines.stop(); }
            } else {
                first.disconnect();
                await vi.waitFor(async () => expect(await readActive()).toBe(false));
                expect(io.sockets.adapter.rooms.has(methodRoom)).toBe(false);
                const fetchSockets = io.sockets.adapter.fetchSockets.bind(io.sockets.adapter);
                let discoveryStarted!: () => void;
                const discovery = new Promise<void>(resolve => { discoveryStarted = resolve; });
                const witness = vi.spyOn(io.sockets.adapter, 'fetchSockets').mockImplementation(options => {
                    const result = fetchSockets(options);
                    if (options.rooms.has(methodRoom)) discoveryStarted();
                    return result;
                });
                try {
                    const pending = invoke(requestId);
                    // Reattach after the empty-room census. Early refusal settles before discovery.
                    await Promise.race([discovery, pending]);
                    await connectDaemon();
                    expectDelivered(await pending);
                } finally { witness.mockRestore(); }
            }
            expect(delivered).toEqual([controlId, requestId]);
        });
    },
);

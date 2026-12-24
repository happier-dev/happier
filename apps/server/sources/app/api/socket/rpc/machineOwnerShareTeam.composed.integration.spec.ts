import { afterAll, beforeAll, expect, it } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { io as connect } from 'socket.io-client';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import tweetnacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { sealEncryptedDataKeyEnvelopeV1, openEncryptedDataKeyEnvelopeV1,
    resolvePublishedMachineDataEncryptionKeyV1 } from '@happier-dev/protocol';
import { callSocketRpc, type SocketRpcContent } from '@happier-dev/sync-client';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { encodeBase64 as encodeCanonicalBase64 } from '@happier-dev/protocol/crypto/base64';
import { openMachineOwnerShareStatementV1, updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { registerMachineAdmissionRoutes } from '@/app/api/routes/machines/registerMachineAdmissionRoutes';
import { currentAccountStoredContentCompatibilitySocketAuth } from '@/app/api/testkit/accountStoredContentCompatibility';
import * as machineAccess from '@/app/machines/machineAccess';
import { serializeAccessibleMachineRow } from '@/app/machines/machineSerialization';
import { startSocket } from '../../socket';
import type { Fastify as AppFastify } from '../../types';
import { RpcHandlerManager } from '../../../../../../cli/src/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } from '../../../../../../cli/src/api/machine/machineRpcAuthorization';
import { encrypt, decrypt } from '../../../../../../cli/src/api/encryption';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { createActionOperationStore } from '../../../../../../cli/src/daemon/actionOperations/actionOperationStore';
import { createActionOperationRunner } from '../../../../../../cli/src/daemon/actionOperations/actionOperationRunner';
import { createActionOperationRpcHandlers, registerActionOperationRpcHandlers } from '../../../../../../cli/src/daemon/actionOperations/actionOperationRpcHandlers';

let harness: LightSqliteHarness;
const LIST_OPERATIONS = ACTION_OPERATION_RPC_METHODS_V2.list;
const OWNER_SHARE_CHANGE = 'machines.ownerShare.change';
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-machine-team-share-', initAuth: true, initEncrypt: true }); }, 180_000);
afterAll(async () => { if (harness) await harness.close(); });

it('admits a Team member from the real Home stamp as soon as the owner record reaches the daemon', async () => {
    const ownerKeys = tweetnacl.box.keyPair();
    const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(ownerKeys.publicKey) } });
    const requesterMaterial = await createRotatedE2eeAccount();
    const requester = { id: requesterMaterial.accountId };
    const third = { id: (await createRotatedE2eeAccount()).accountId };
    const daemonToken = await auth.createToken(owner.id, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
    const signInId = (await auth.verifyToken(daemonToken))?.signIn?.id;
    if (!signInId) throw new Error('Expected the installed daemon sign-in');
    const installation = tweetnacl.sign.keyPair(), dataKey = tweetnacl.randomBytes(32);
    const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, signInId, metadata: 'opaque',
        dataEncryptionKey: ownerEnvelope, installationId: crypto.randomUUID(), installationPublicKey: new Uint8Array(installation.publicKey),
        active: true, lastActiveAt: new Date(), operationProtocolCapabilities: { ownerShareAdmission: { protocolVersions: [1] } },
        operationProtocolCapabilitiesRevision: 1 } });
    await makeShareEligibleForTest(owner.id, requester.id);
    const team = await db.team.create({ data: { name: 'Machine preparation members' } });
    for (const accountId of [owner.id, requester.id]) {
        await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'member', status: 'active' } });
    }
    const principal = { kind: 'team', teamId: team.id } as const;
    expect(await inTx(tx => machineAccess.setMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
        principal, level: 'view' }))).toMatchObject({ kind: 'saved' });
    const ownerIdentity = { homeId: await getOrCreateServerIdentityId(), machineId: machine.id, accountId: owner.id, installationId: machine.installationId! };
    const contentRoot = tweetnacl.randomBytes(32);
    let daemonMetadata: Record<string, unknown> = {};
    let daemonMetadataVersion = machine.metadataVersion;
    const metadataPort: MachineMetadataFieldPortV1 = {
        read: async () => ({ status: 'ready', metadata: daemonMetadata, metadataVersion: daemonMetadataVersion }),
        compareAndSwap: async ({ metadata }) => {
            daemonMetadata = metadata;
            return { status: 'applied', metadata, metadataVersion: ++daemonMetadataVersion };
        },
    };
    const deliverKey = async (accountId: string) => {
        const census = await inTx(tx => machineAccess.readMachineRecipientCensusInTx(tx, { actorAccountId: owner.id, machineId: machine.id }));
        if ('kind' in census) throw new Error(census.code);
        const offered = census.recipients.find(recipient => recipient.recipientAccountId === accountId);
        const recipient = offered && await resolveVerifiedResourceRecipientV1({ ...offered, homeId: ownerIdentity.homeId, accountId });
        if (!recipient) throw new Error('Expected the signed current guest recipient');
        const recipientEnvelope = await sealAccountRecipientDataKey({ purpose: 'machine', dataKey,
            recipient: { kind: 'other', recipient }, randomBytes: tweetnacl.randomBytes });
        expect(await inTx(tx => machineAccess.commitMachineRecipientKeyEnvelopesInTx(tx, {
            actorAccountId: owner.id, machineId: machine.id,
            expectedMachineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!,
            expectedCallerDataEncryptionKey: census.callerDataEncryptionKey!,
            expectedMetadataVersion: census.content.metadataVersion, expectedDaemonStateVersion: census.content.daemonStateVersion,
            recipientKeyEnvelopes: [recipientEnvelope],
        }))).toMatchObject({ appliedRecipientAccountIds: [accountId] });
    };
    await deliverKey(requester.id);
    const actor = { actorAccountId: requester.id, machineId: machine.id };
    const projection = await inTx(async tx => {
        const access = await machineAccess.readAccessibleMachineAccessInTx(tx, actor);
        if (!access) throw new Error('Current requester access is required');
        const published = await tx.machine.findUniqueOrThrow({ where: { id: machine.id },
            include: { managedResource: { select: { id: true, homeId: true } } } });
        return serializeAccessibleMachineRow(published, { access, owned: false,
            callerDataEncryptionKey: await machineAccess.readMachineDataKeyForCallerInTx(tx, actor) });
    });
    expect(projection.dataEncryptionKey).not.toBe(projection.keyBasis.dataEncryptionKey);
    if (!projection.dataEncryptionKey) throw new Error('Requester envelope unavailable');
    const requesterMachineKey = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(projection.dataEncryptionKey), recipient: requesterMaterial.currentRecipient, purpose: 'machine', kem: await loadXWingDraft11() });
    expect(requesterMachineKey).toEqual(dataKey);
    if (!requesterMachineKey) throw new Error('Requester Machine key unavailable');
    // Consume the actual Home row projection through the same key decision used
    // by the UI's scoped Machine transport; owner write identity is not its opening key.
    expect(resolvePublishedMachineDataEncryptionKeyV1({ machine: projection, viewerAccountId: requester.id,
        openedDataEncryptionKey: requesterMachineKey })).toEqual({ status: 'e2ee', dataKey });
    const requesterToken = await auth.createToken(requester.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
    const app = Fastify().withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerMachineAdmissionRoutes(app);
    startSocket(app as unknown as AppFastify);
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    const rpcManager = new RpcHandlerManager({ scopePrefix: machine.id, localMachineId: machine.id,
        encryptionMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey', logger() {},
        authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
            machineId: machine.id, resolveInstallationId: () => machine.installationId,
            resolveCustodianAccountId: async () => owner.id,
            resolveHomeServerIdentityId: async () => ownerIdentity.homeId,
            readOwnerShareCustody: () => ({ installed: { token: daemonToken }, read: async () => ({
                accountId: owner.id, contentRoot, statement: daemonMetadata.ownerShareStatement, metadataVersion: daemonMetadataVersion,
            }) }),
            verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input, privateKey: installation.secretKey,
                daemonToken, serverHttpBaseUrl: origin }),
        }, source === 'authenticated_home_socket' ? source : undefined),
    });
    const store = createActionOperationStore();
    for (const accountId of [owner.id, requester.id]) {
        store.create({ operationId: `op-${accountId}`, actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1,
            title: 'Run', scope: { accountId, machineId: machine.id }, cancellation: 'unsupported', inputIdentity: '{}' });
    }
    const runner = createActionOperationRunner({ store, resolveAction: () => null });
    registerActionOperationRpcHandlers(rpcManager, createActionOperationRpcHandlers({
        store, runner, machineId: machine.id, resolveAccountId: async () => owner.id,
    }));
    let lastAdmission: SocketRpcRequestPayload['machineAdmission'];
    const options = { path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false };
    const daemon = connect(origin, { ...options, auth: { token: daemonToken, clientType: 'machine-scoped',
        machineId: machine.id, runtimeId: 'shared-machine-test', startupSource: 'manual', serviceManaged: false,
        installationId: machine.installationId, installationPublicKey: encodeCanonicalBase64(installation.publicKey, 'base64url'),
        installationProof: signMachineInstallationProof({ payload: { version: 1, machineId: machine.id,
            installationId: machine.installationId!, accountId: owner.id }, privateKey: installation.secretKey }),
        ...currentAccountStoredContentCompatibilitySocketAuth } });
    const socket = connect(origin, { ...options, auth: { token: requesterToken,
        ...currentAccountStoredContentCompatibilitySocketAuth } });
    const thirdToken = await auth.createToken(third.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
    const thirdSocket = connect(origin, { ...options, auth: { token: thirdToken,
        ...currentAccountStoredContentCompatibilitySocketAuth } });
    const connected = (client: ReturnType<typeof connect>) => new Promise<void>((resolve, reject) => {
        client.once('connect', resolve); client.once('connect_error', reject); client.connect();
    });
    daemon.on(SOCKET_RPC_EVENTS.REQUEST, async (request: SocketRpcRequestPayload, acknowledge: (result: unknown) => void) => {
        lastAdmission = request.machineAdmission;
        acknowledge(await rpcManager.handleRequest(request, undefined, 'authenticated_home_socket'));
    });
    const content = (key: Uint8Array): SocketRpcContent => ({ mode: 'e2ee', cipher: {
        encryptRaw: async value => encodeBase64(encrypt(key, 'dataKey', value)),
        decryptRaw: async value => decrypt(key, 'dataKey', new Uint8Array(Buffer.from(value, 'base64'))),
    } });
    const listOperations = (caller = socket) => callSocketRpc({ socket: caller,
        target: { kind: 'machine', id: machine.id }, method: LIST_OPERATIONS,
        params: {}, content: content(requesterMachineKey), timeoutMs: 10_000 });
    const register = async (method: string) => {
        const qualified = `${machine.id}:${method}`;
        const registered = new Promise<void>((resolve, reject) => {
            const receive = (value: { method: string }) => {
                if (value.method === qualified) { daemon.off(SOCKET_RPC_EVENTS.REGISTERED, receive); resolve(); }
            };
            daemon.on(SOCKET_RPC_EVENTS.REGISTERED, receive);
            daemon.once(SOCKET_RPC_EVENTS.ERROR, reject);
        });
        daemon.emit(SOCKET_RPC_EVENTS.REGISTER, { method: qualified });
        await registered;
    };
    try {
        await connected(daemon);
        await register(LIST_OPERATIONS);
        await connected(socket);
        await expect(listOperations()).resolves.toMatchObject({ errorCode: 'machine_owner_share_required', effectAttempted: false,
            failureCause: { errorCode: 'machine_owner_share_required' } });
        expect(await updateMachineOwnerShareStatementV1({ port: metadataPort, identity: ownerIdentity, contentRoot,
            change: { principal, role: 'use' }, randomBytes: tweetnacl.randomBytes,
        })).toBe('applied');
        await expect(listOperations()).resolves.toMatchObject({ items: [
            { operationId: `op-${requester.id}`, scope: { accountId: requester.id } },
        ] });
        expect(lastAdmission).toMatchObject({ actorAccountId: requester.id, role: 'use', admittedTeamIds: [team.id] });
        // The Team can use the computer. One member can also manage it, and shares it with somebody outside the Team.
        const manager = { kind: 'account', accountId: requester.id } as const;
        expect(await inTx(tx => machineAccess.setMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
            principal: manager, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        expect(await updateMachineOwnerShareStatementV1({ port: metadataPort, identity: ownerIdentity, contentRoot,
            change: { principal: manager, role: 'manage' }, randomBytes: tweetnacl.randomBytes })).toBe('applied');
        await makeShareEligibleForTest(owner.id, third.id);
        await makeShareEligibleForTest(requester.id, third.id);
        const guest = { kind: 'account', accountId: third.id } as const;
        expect(await inTx(tx => machineAccess.setMachineAccessGrantInTx(tx, { actorAccountId: requester.id, machineId: machine.id,
            principal: guest, level: 'view' }))).toMatchObject({ kind: 'saved', readiness: 'key_pending' });
        const { registerDaemonMachineOwnerShareRpcHandlers } = await import('../../../../../../cli/src/rpc/handlers/daemonMachineOwnerShare');
        registerDaemonMachineOwnerShareRpcHandlers(rpcManager, { machineId: machine.id, randomBytes: tweetnacl.randomBytes,
            readOwner: async () => ({ identity: ownerIdentity, contentRoot }), captureMetadataPort: () => metadataPort,
            readGrants: () => inTx(tx => machineAccess.listMachineAccessGrantsInTx(tx, { actorAccountId: owner.id, machineId: machine.id })),
            deliverKeys: () => deliverKey(third.id) });
        await register(OWNER_SHARE_CHANGE);
        const change = (caller: ReturnType<typeof connect>, params: object) => callSocketRpc({ socket: caller,
            target: { kind: 'machine', id: machine.id }, method: OWNER_SHARE_CHANGE,
            params: { machineId: machine.id, ...params }, content: content(requesterMachineKey), timeoutMs: 10_000 });
        expect(await change(socket, { principal: guest, role: 'use' })).toEqual({ status: 'applied' });
        await connected(thirdSocket);
        await expect(listOperations(thirdSocket)).resolves.toMatchObject({ items: [] });
        await expect(change(thirdSocket, { principal: manager })).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
        await inTx(tx => machineAccess.removeMachineAccessGrantInTx(tx, { actorAccountId: requester.id, machineId: machine.id, principal: guest }));
        expect(await change(socket, { principal: guest })).toEqual({ status: 'applied' });
        expect((await openMachineOwnerShareStatementV1(daemonMetadata.ownerShareStatement, ownerIdentity, contentRoot))?.use?.accountIds ?? []).not.toContain(third.id);
        await inTx(tx => machineAccess.removeMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id, principal: manager }));
        await inTx(tx => machineAccess.removeMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id, principal }));
        await expect(listOperations()).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
    } finally { thirdSocket.close(); socket.close(); daemon.close(); await app.close(); }
}, 60_000);

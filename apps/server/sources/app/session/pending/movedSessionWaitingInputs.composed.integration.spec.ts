import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { buildTrustedHostSessionInputAdmissionV1, withSessionInputRequestV1, SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { sessionUpdateHandler } from '@/app/api/socket/sessionUpdateHandler';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { enqueuePendingMessage, resolveAcceptedPendingDelivery, sendPendingDeliveryAsNew } from './pendingMessageService';
import { materializeNextPendingMessage } from './materializeNextPendingMessage';
import { ApiSessionClient } from '../../../../../cli/src/api/session/sessionClient';
import { createPlainSessionFixture } from '../../../../../cli/src/testkit/backends/sessionFixtures';
import { encodeBase64, encrypt } from '../../../../../cli/src/api/encryption';
import { createTestMetadata } from '../../../../../cli/src/testkit/backends/sessionMetadata';
import { createApiSessionSocketStub } from '../../../../../cli/src/testkit/backends/apiSessionSocketHarness';
import { MessageQueue2 } from '../../../../../cli/src/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '../../../../../cli/src/agent/runtime/permissions/queuedPrompt';
import { registerPermissionModeMessageQueueBinding } from '../../../../../cli/src/agent/runtime/permissions/bindModeQueue';
import { createSessionProviderInputConsumer } from '../../../../../cli/src/agent/runtime/session/input/sessionProviderInputConsumer';
import { createSessionProviderInputConsumerSessionAdapter } from '../../../../../cli/src/agent/runtime/waitForNextPermissionModeMessage';

const homeId = 'srv_01234567890123456789012345678901';
let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-moved-session-input-', initAuth: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: homeId } });
}, 120_000);
afterAll(async () => { await harness?.close(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([
    { to: 'their own second computer', encryptionMode: 'plain', withdrawal: 'none' },
    { to: 'their own second computer', encryptionMode: 'e2ee', withdrawal: 'none' },
    { to: 'a computer shared with them', encryptionMode: 'plain', withdrawal: 'none' },
    { to: 'a computer shared with them', encryptionMode: 'e2ee', withdrawal: 'none' },
    { to: 'their own second computer', encryptionMode: 'e2ee', withdrawal: 'move' },
    { to: 'the first computer after access returns', encryptionMode: 'e2ee', withdrawal: 'regrant' },
] as const)('hands the waiting messages of the owner and a guest to the Agent on $to ($encryptionMode, $withdrawal)', async ({ to, encryptionMode, withdrawal }) => {
    const account = (mode: 'plain' | 'e2ee') => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: mode } });
    const owner = await account(encryptionMode);
    const guest = await account(encryptionMode);
    const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode, active: false } });
    await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id, accountId: guest.id, accessLevel: 'edit' } });
    const computer = async (custodianId: string) => {
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodianId, installationId: randomUUID(),
            ...(custodianId === owner.id && encryptionMode === 'e2ee' ? { metadata: 'encrypted' } : {
                metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) }),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
        if (custodianId !== owner.id) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodianId, machineId: machine.id,
            principal: { kind: 'account', accountId: owner.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        return machine;
    };
    const mayRun = (machineId: string) => db.accessKey.create({ data: { accountId: owner.id, sessionId: session.id, machineId, data: 'opaque' } });
    const first = await computer(withdrawal === 'none' ? owner.id : (await account('plain')).id);
    const second = withdrawal === 'regrant' ? first
        : await computer(to === 'their own second computer' ? owner.id : (await account('plain')).id);
    const presence = createSessionPublisherPresence();
    const run = async (machineId: string) => {
        const socket = createAuthenticatedFakeSocket({ id: randomUUID(), nsp: { server: createSocketRoomDiscoveryHarness(async () => []) } });
        const binding = { accountId: owner.id, machineId, sessionId: session.id };
        const publisher = await presence.registerPublisher({ socket, binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        return { socket, binding, publisher };
    };
    await mayRun(first.id);
    const original = await run(first.id);
    if (original.publisher.status !== 'registered') throw new Error('Expected the first computer to take the Session');

    const encryptionKey = new Uint8Array(32).fill(3);
    const host = buildTrustedHostSessionInputAdmissionV1('ui');
    const send = async (actorUserId: string, text: string) => {
        const localId = randomUUID();
        const payload = { role: 'user', content: { type: 'text', text },
            meta: withSessionInputRequestV1({ [SESSION_MESSAGE_PROVENANCE_META_KEY]: host.provenance }, host.request) };
        expect(await enqueuePendingMessage({ actorUserId, authentication: createPresentUserSessionAccessAuthentication(), sessionId: session.id,
            localId, targetMachineId: first.id, requestedAction: { v: 1, kind: 'enqueue' },
            content: encryptionMode === 'plain' ? { t: 'plain', v: payload } : { t: 'encrypted', c: encodeBase64(encrypt(encryptionKey, 'legacy', payload)) },
        })).toMatchObject({ ok: true });
        return localId;
    };
    const row = (localId: string) => db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } });
    const taken = withdrawal === 'none' ? await send(owner.id, 'Taken on the first computer') : null;
    const fromGuest = await send(guest.id, 'From the guest');
    if (withdrawal !== 'none') {
        const grant = { actorAccountId: first.accountId, machineId: first.id,
            principal: { kind: 'account' as const, accountId: owner.id } };
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: 'removed' });
        expect(await materializeNextPendingMessage({ actorUserId: owner.id, sessionId: session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
            publisherAuthority: { ...original.binding, committedFence: original.publisher.committedFence } }))
            .toMatchObject({ ok: true, didMaterialize: false, pendingCount: 1, pendingBlockedCount: 1 });
        expect(await row(fromGuest)).toMatchObject({ deliveryState: 'blocked', deliveryBlockedReason: 'host_retired_before_dispatch',
            providerAction: null, inputAdmissionReceipt: { admittedTarget: { machineId: first.id } } });
        expect((await run(first.id)).publisher).toMatchObject({ status: 'rejected', reason: 'unauthorized' });
        if (withdrawal === 'regrant') {
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, level: 'view' }))).toMatchObject({ kind: 'saved' });
        }
    }
    const fromOwner = withdrawal === 'move' ? null : await send(owner.id, 'From the owner');
    await db.session.update({ where: { id: session.id }, data: { active: false } });
    // The first computer took this one and stopped before it could say what became of it.
    if (taken) await db.sessionPendingMessage.update({ where: { sessionId_localId: { sessionId: session.id, localId: taken } }, data: { deliveryState: 'delivering' } });

    // A computer the owner never moved the Session to gets neither the Session nor its messages.
    if (withdrawal !== 'regrant') {
        expect((await run(second.id)).publisher).toMatchObject({ status: 'rejected', reason: 'unauthorized' });
        await mayRun(second.id);
    }
    expect((await row(fromGuest)).inputAdmissionReceipt).toMatchObject({ admittedTarget: { machineId: first.id } });
    const moved = await run(second.id);
    if (moved.publisher.status !== 'registered') throw new Error('Expected the second computer to take the Session');
    const target = { homeId, accountId: owner.id, sessionId: session.id, machineId: second.id, installationId: second.installationId };
    expect(await row(fromGuest)).toMatchObject({ deliveryState: null, deliveryBlockedReason: null,
        inputAdmissionReceipt: { actorAccountId: guest.id, sessionRelationship: 'sharedEditor', admittedTarget: target } });
    expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).pendingBlockedCount).toBe(taken ? 1 : 0);
    const expected: { localId: string; text: string; author: string }[] = [{ localId: fromGuest, text: 'From the guest', author: guest.id }];
    if (taken) {
        expect(await row(taken)).toMatchObject({ deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain',
            inputAdmissionReceipt: { admittedTarget: { machineId: first.id } } });
        const again = await sendPendingDeliveryAsNew({ actorUserId: owner.id, sessionId: session.id, localId: taken,
            authentication: createPresentUserSessionAccessAuthentication() });
        if (!again.ok) throw new Error('Expected the person to send it as new');
        expected.unshift({ localId: again.newLocalId, text: 'Taken on the first computer', author: owner.id });
    }
    if (withdrawal === 'regrant' && fromOwner) expected.push({ localId: fromOwner, text: 'From the owner', author: owner.id });

    sessionUpdateHandler(owner.id, moved.socket as unknown as Parameters<typeof sessionUpdateHandler>[1], {
        connectionType: 'session-scoped', socket: moved.socket, userId: owner.id, sessionId: session.id,
    } as unknown as Parameters<typeof sessionUpdateHandler>[2], { presence, binding: moved.binding });
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, input) => {
        let response: unknown;
        await getSocketHandler(moved.socket, event)(input, (value: unknown) => { response = value; });
        return response;
    } });
    vi.stubGlobal('fetch', async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {
        encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' },
        session: { pendingInput: { protocolVersion: 5 }, runtimeActivity: { protocolVersion: 2 }, publisherAuthority: { protocolVersion: 1 } },
    } })));
    const token = `header.${Buffer.from(JSON.stringify({ sub: owner.id })).toString('base64url')}.signature`;
    const fixture = createPlainSessionFixture({ id: session.id, pendingCount: expected.length + (taken ? 1 : 0),
        pendingVersion: 1, metadata: createTestMetadata({ machineId: second.id }) });
    const client = new ApiSessionClient(token, encryptionMode === 'plain' ? fixture : {
        ...fixture, encryptionMode: 'e2ee', encryptionKey, encryptionVariant: 'legacy',
    }, {
        localMachineId: second.id, durableMutationDeliveryInitiallyActive: false,
        metadataAuthority: { kind: 'owner', credentials: { token, encryption: null } },
        transport: { serverId: 'moved-home', serverUrl: 'https://moved-home.example.test',
            createAccountUpdatesSocket: () => createApiSessionSocketStub({ connected: true }),
            createSessionSocketTransport: () => ({ socket, transport: createSocketTransportAdapter(socket) }) },
    });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
        mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    registerPermissionModeMessageQueueBinding({ session: client, queue, getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => {} });
    const consumer = createSessionProviderInputConsumer({ messageQueue: queue,
        session: createSessionProviderInputConsumerSessionAdapter(client), reconcileWhenEmpty: 'skip', refreshBeforeQueuedBatch: false });
    const controller = new AbortController();
    try {
        await new Promise<void>(resolve => client.once('session-sync-server-contract', resolve));
        for (const { localId, text, author } of expected) {
            expect(await client.materializeNextPendingMessageSafely()).toMatchObject({ type: 'materialized', localId });
            expect((await consumer.waitForNextInput({ abortSignal: controller.signal }))?.message.text).toBe(text);
            expect(await resolveAcceptedPendingDelivery({ actorUserId: owner.id, sessionId: session.id, localId,
                publisherAuthority: { ...moved.binding, committedFence: moved.publisher.committedFence } })).toMatchObject({ ok: true, didResolve: true });
            expect(await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } }))
                .toMatchObject({ inputAdmissionReceipt: { actorAccountId: author, admittedTarget: target } });
        }
        if (taken && fromOwner) expect((await row(fromOwner)).inputAdmissionReceipt).toMatchObject({ actorAccountId: owner.id, admittedTarget: target });
        else expect(await client.materializeNextPendingMessageSafely()).toMatchObject({ type: 'no_pending' });
    } finally {
        controller.abort(); await client.close();
    }
});

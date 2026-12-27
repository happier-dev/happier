import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, it } from 'vitest';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';

import { getAccountChangeRowsSocketRoom, getSocketRooms } from '@/app/api/socketRooms';
import { evaluateAccountStoredContentSocketCompatibility, writeAccountStoredContentCompatibilityForSocket } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { eventRouter } from './eventRouter';
import { buildAccountChangeWakeUpdate, buildMachineActivityEphemeral } from './eventPayloadBuilders';
import { ACCOUNT_CHANGE_ROWS_DELIVERY_EVENT, type LocalSocketRoomEmitter } from './socketRoomEmitter';

it('keeps Machine and other Session wakes when current-view sockets are already covered', async () => {
    const http = createServer();
    const io = new Server(http, { transports: ['websocket'] });
    const subjects = [
        { clientType: 'user-scoped' },
        { clientType: 'session-scoped', sessionId: 'covered' },
        { clientType: 'session-scoped', sessionId: 'other' },
        { clientType: 'machine-scoped', machineId: 'machine' },
    ] satisfies Array<Omit<Parameters<typeof getSocketRooms>[0], 'userId'>>;
    io.on('connection', socket => {
        void socket.join(getSocketRooms({ userId: 'owner', includeAccountStoredContentV3Room: true,
            ...subjects[Number(socket.handshake.auth.subject)]! }));
        socket.on('barrier', acknowledge => acknowledge());
    });
    const clients: Socket[] = [];
    try {
        await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
        const address = http.address();
        if (!address || typeof address === 'string') throw new Error('Missing test listener');
        const frames: unknown[][] = subjects.map(() => []);
        for (const index of subjects.keys()) {
            const client = connect(`http://127.0.0.1:${address.port}`, {
                transports: ['websocket'], forceNew: true, auth: { subject: index }, autoConnect: false,
            });
            clients.push(client);
            client.on('update', payload => frames[index]!.push(payload));
            await new Promise<void>((resolve, reject) => {
                client.once('connect', resolve); client.once('connect_error', reject); client.connect();
            });
        }
        eventRouter.setIo(io);
        const wake = buildAccountChangeWakeUpdate(9, 'wake', { changeKinds: ['session'], entityIds: ['covered'], sessionSystemRecords: [] });
        eventRouter.emitUpdate({ userId: 'owner', payload: wake,
            recipientFilter: { type: 'account-stored-content-v3', exceptSessionCurrentView: 'covered' } });
        await Promise.all(clients.map(client => client.emitWithAck('barrier')));
        expect(frames).toEqual([[], [], [wake], [wake]]);
        // Projection failure and writers without a current view retain ordinary recovery.
        eventRouter.emitUpdate({ userId: 'owner', payload: wake,
            recipientFilter: { type: 'account-stored-content-v3' } });
        await Promise.all(clients.map(client => client.emitWithAck('barrier')));
        expect(frames).toEqual([[wake], [wake], [wake, wake], [wake, wake]]);
    } finally {
        eventRouter.clearIo();
        for (const client of clients) client.disconnect();
        await new Promise<void>(resolve => io.close(() => resolve()));
    }
});

it('delivers one publication once per subscribed socket even when its rooms overlap', async () => {
    const http = createServer();
    const io = new Server(http, { transports: ['websocket'] });
    io.on('connection', socket => {
        void socket.join(getSocketRooms({ userId: 'fanout-owner', clientType: 'user-scoped' }));
        socket.on('barrier', acknowledge => acknowledge());
    });
    const clients: Socket[] = [];
    try {
        await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
        const address = http.address();
        if (!address || typeof address === 'string') throw new Error('Missing test listener');
        for (let index = 0; index < 2; index++) {
            const client = connect(`http://127.0.0.1:${address.port}`, { transports: ['websocket'], forceNew: true });
            clients.push(client);
            await new Promise<void>((resolve, reject) => { client.once('connect', resolve); client.once('connect_error', reject); });
        }
        eventRouter.setIo(io);
        const updates: unknown[][] = clients.map(() => []);
        const activities: unknown[][] = clients.map(() => []);
        clients.forEach((client, index) => {
            client.on('update', payload => updates[index]!.push(payload));
            client.on('ephemeral', payload => activities[index]!.push(payload));
        });
        const update = buildAccountChangeWakeUpdate(1, 'change-1', { changeKinds: ['session'], entityIds: ['session-1'] });
        eventRouter.emitUpdate({ userId: 'fanout-owner', payload: update });
        const activity = buildMachineActivityEphemeral('machine-1', true, 1);
        eventRouter.emitEphemeral({ userId: 'fanout-owner', payload: activity,
            recipientFilter: { type: 'machine-scoped-only', machineId: 'machine-1' } });
        await Promise.all(clients.map(client => client.emitWithAck('barrier')));
        expect(updates).toEqual([[update], [update]]);
        expect(activities).toEqual([[activity], [activity]]);
        // The user room and user-scoped room overlap for both clients. Socket.IO's
        // union broadcast must still deliver only once to each subscription.
        io.to(['user:fanout-owner', 'user-scoped:fanout-owner']).emit('update', update);
        await Promise.all(clients.map(client => client.emitWithAck('barrier')));
        expect(updates.map(deliveries => deliveries.length)).toEqual([2, 2]);
    } finally {
        eventRouter.clearIo();
        for (const client of clients) client.disconnect();
        await new Promise<void>(resolve => io.close(() => resolve()));
    }
});

it('delivers each routing hint once to row-demand sockets on both Homes', async () => {
    const accountId = 'routing-owner';
    const nodes = [1, 2].map(() => {
        const http = createServer();
        const io = new Server(http, { transports: ['websocket'] });
        io.on('connection', socket => {
            Object.assign(socket.data, { userId: accountId, clientType: 'user-scoped', clientPurpose: 'sync',
                accountChangeRows: { kinds: ['account'] } });
            writeAccountStoredContentCompatibilityForSocket(socket, evaluateAccountStoredContentSocketCompatibility({
                accountStoredContentCompatibility: { v: 1, protocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION_PROTOCOL_VERSION },
            }));
            void socket.join([...getSocketRooms({ userId: accountId, clientType: 'user-scoped',
                includeAccountStoredContentV3Room: true }), getAccountChangeRowsSocketRoom(accountId)]);
            socket.on('barrier', acknowledge => acknowledge());
        });
        return { http, io };
    });
    const [publisher, relay] = nodes;
    const clients: Socket[] = [];
    const deliveries: unknown[][] = nodes.map(() => []);
    try {
        for (const [index, { http }] of nodes.entries()) {
            await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
            const address = http.address();
            if (!address || typeof address === 'string') throw new Error('Missing test listener');
            const client = connect(`http://127.0.0.1:${address.port}`, {
                transports: ['websocket'], forceNew: true, autoConnect: false,
            });
            clients.push(client);
            client.on('update', payload => deliveries[index]!.push(payload));
            await new Promise<void>((resolve, reject) => {
                client.once('connect', resolve); client.once('connect_error', reject); client.connect();
            });
        }
        let relayed: Promise<void> | undefined;
        eventRouter.setIo(publisher!.io, {
            // The inter-node transport is the boundary. The receiver and both room emitters are real.
            broadcastServerSideEvent: (event, payload) => {
                if (event === ACCOUNT_CHANGE_ROWS_DELIVERY_EVENT) {
                    relayed = eventRouter.receiveAccountChangeRowsDelivery(relay!.io.local, JSON.parse(JSON.stringify(payload)));
                }
            },
        });
        const hints = [
            { discussionSettingsChangedIds: ['discussion-settings'] },
            { discussionAppend: { discussionId: 'discussion-append', seq: 4 } },
            { teamIds: ['team'] },
            { deploymentSavedCheckEnvironmentIds: ['environment'] },
            { managedMachineChanges: ['machine'] },
        ];
        const wakes = [];
        for (const [index, hint] of hints.entries()) {
            const seq = index + 1;
            const wake = buildAccountChangeWakeUpdate(seq, `wake-${seq}`, {
                changeKinds: ['account'], entityIds: [`account-${seq}`], ...hint,
            });
            wakes.push(wake);
            eventRouter.emitUpdate({ userId: accountId, accountChangeFromCursor: seq,
                recipientFilter: { type: 'account-stored-content-v3' },
                payload: { ...wake, body: { ...wake.body, rows: { page: 'foreign projection' } } } });
            expect(relayed).toBeDefined();
            await relayed;
        }
        await Promise.all(clients.map(client => client.emitWithAck('barrier')));
        expect(deliveries).toEqual([wakes, wakes]);
    } finally {
        eventRouter.clearIo();
        clients.forEach(client => client.disconnect());
        await Promise.all(nodes.map(({ io }) => io.close()));
    }
});

it('keeps App Artifact wakes outside inline row demand and preserves the filtered daemon feed', async () => {
    const accountId = 'notice-owner';
    const sockets = [
        { id: 'foreground-app', clientType: 'user-scoped', clientPurpose: 'sync' },
        { id: 'secondary-app', clientType: 'user-scoped', clientPurpose: 'concurrent-server-cache' },
        { id: 'filtered-daemon', clientType: 'machine-scoped', clientPurpose: 'daemon' },
    ].map(({ id, ...role }) => {
        const socket = { id, data: { ...role, userId: accountId, accountChangeRows: { kinds: ['account'] } } };
        writeAccountStoredContentCompatibilityForSocket(socket, evaluateAccountStoredContentSocketCompatibility({
            accountStoredContentCompatibility: { v: 1, protocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION_PROTOCOL_VERSION },
        }));
        return socket;
    });
    const frames: unknown[] = [];
    // The local Socket.IO transport is the boundary. The receiver and feed projection stay real.
    const localIo: LocalSocketRoomEmitter = {
        in: () => ({ fetchSockets: async () => sockets }),
        to: targets => ({
            emit: (_event, payload) => { frames.push({ targets, payload }); },
            disconnectSockets: () => {},
        }),
    };
    const artifactWake = buildAccountChangeWakeUpdate(1, 'notice-wake', { changeKinds: ['artifact'], entityIds: ['sign-in-notice'] });
    const accountWake = buildAccountChangeWakeUpdate(2, 'account-wake', { changeKinds: ['account'], entityIds: ['account-change'] });
    for (const { wake, kind, entityId } of [
        { wake: artifactWake, kind: 'artifact', entityId: 'sign-in-notice' },
        { wake: accountWake, kind: 'account', entityId: 'account-change' },
    ]) {
        await eventRouter.receiveAccountChangeRowsDelivery(localIo, {
            v: 1, accountId, fromCursor: wake.seq, toCursor: wake.seq,
            rows: [{ cursor: wake.seq, kind, entityId, changedAt: wake.createdAt, hint: null }],
            payload: wake, recipientFilter: { type: 'account-stored-content-v3' },
        });
    }
    expect(frames).toEqual([
        { targets: ['foreground-app', 'secondary-app'], payload: artifactWake },
        { targets: ['foreground-app', 'secondary-app', 'filtered-daemon'], payload: {
            ...accountWake, body: { ...accountWake.body, rows: expect.objectContaining({
                page: expect.objectContaining({ changes: [expect.objectContaining({ entityId: 'account-change' })] }),
            }) },
        } },
    ]);
});

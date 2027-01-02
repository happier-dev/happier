import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { io as connectSocket } from 'socket.io-client';
import { expect, it } from 'vitest';

import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import {
    MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1,
    MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1,
    MachineSessionTerminalCaptureResponseV1Schema,
} from '@happier-dev/protocol/sessions/control/machineSessionTerminalV1';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { decodeBase64 } from 'privacy-kit';

import { readCurrentSessionInputMachineTargetInTx, writeSessionRuntimeMachineTargetInTx } from '@/app/session/messages/sessionInputAdmission';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { startSocket } from './socket';
import type { Fastify as AppFastify } from './types';
import { currentAccountStoredContentCompatibilitySocketAuth } from './testkit/accountStoredContentCompatibility';
import { enrollMachineForSocket } from './testkit/machineSocketCredential.testkit';

it.each([
    { when: 'after the recipient registers', moveBeforeRegistration: false },
    { when: 'after placement moves but before the recipient registers', moveBeforeRegistration: true },
])('keeps the recipient placement live when the source reports its final exit $when', async ({ moveBeforeRegistration }) => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-publisher-handoff-', initAuth: true,
        env: { HANDY_MASTER_SECRET: 'publisher-handoff-test', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only' },
    });
    const app = Fastify({ logger: false }) as unknown as AppFastify;
    const sockets: ReturnType<typeof connectSocket>[] = [];
    try {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', active: false } });
        const request = { v: 1, sessionId: session.id };
        const makeMachine = async (label: string) => {
            const machine = await db.machine.create({ data: {
                id: randomUUID(), accountId: account.id, metadata: encodePlainMachineStoredContent({
                    host: label, platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier',
                }), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            } });
            await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'plain' } });
            return { id: machine.id, auth: await enrollMachineForSocket(machine.id) };
        };
        const source = await makeMachine('source');
        const recipient = await makeMachine('recipient');
        startSocket(app);
        const origin = await app.listen({ port: 0, host: '127.0.0.1' });
        const connect = async (auth: Record<string, unknown>) => {
            const socket = connectSocket(origin, {
                path: '/v1/updates', transports: ['websocket'], reconnection: false, autoConnect: false,
                auth: { ...currentAccountStoredContentCompatibilitySocketAuth, ...auth },
            });
            sockets.push(socket);
            await new Promise<void>((resolve, reject) => {
                socket.once('connect', resolve);
                socket.once('connect_error', reject);
                socket.connect();
            });
            return socket;
        };
        const connectPublisher = (machine: typeof source) => connect({
            ...machine.auth, clientType: 'session-scoped', machineId: machine.id, sessionId: session.id,
        });
        const publish = (socket: ReturnType<typeof connectSocket>) => socket.timeout(5_000).emitWithAck(
            SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, { sessionId: session.id, mutationId: randomUUID(), snapshot: { state: 'idle', activeCount: 0 } },
        );
        const capture = async (socket: ReturnType<typeof connectSocket>) => MachineSessionTerminalCaptureResponseV1Schema.parse(
            await socket.timeout(5_000).emitWithAck(MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, request),
        );
        const finalize = (socket: ReturnType<typeof connectSocket>, captured: Extract<Awaited<ReturnType<typeof capture>>, { status: 'captured' }>) =>
            socket.timeout(5_000).emitWithAck(MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1, { ...request, authority: captured.authority });
        const read = () => db.session.findUniqueOrThrow({ where: { id: session.id }, select: {
            active: true, runtimeMachineTarget: true, publisherGeneration: true, publisherGenerationLastActiveAt: true,
        } });

        const sourceDaemon = await connect(source.auth);
        const sourcePublisher = await connectPublisher(source);
        expect(await publish(sourcePublisher)).toMatchObject({ status: 'applied' });
        const publishedBySource = await read();
        expect(publishedBySource).toMatchObject({ active: true, runtimeMachineTarget: { machineId: source.id } });
        const capturedBeforeMove = await capture(sourceDaemon);
        if (capturedBeforeMove.status !== 'captured') throw new Error(`expected source capture, got ${capturedBeforeMove.status}`);
        sourcePublisher.disconnect();

        if (moveBeforeRegistration) {
            // Restricted placement publication can commit this move before the runner registers a new generation.
            const placed = await inTx(async tx => {
                const target = await readCurrentSessionInputMachineTargetInTx(tx, {
                    accountId: account.id, sessionId: session.id, machineId: recipient.id,
                });
                if (!target) throw new Error('recipient placement unavailable');
                return writeSessionRuntimeMachineTargetInTx(tx, { id: session.id }, target);
            });
            expect(placed).toBe(true);
            const beforeRegistration = await read();
            expect(beforeRegistration).toMatchObject({
                active: true, publisherGeneration: publishedBySource.publisherGeneration,
                runtimeMachineTarget: { machineId: recipient.id },
            });
            expect.soft(await finalize(sourceDaemon, capturedBeforeMove)).toMatchObject({ status: 'superseded' });
            expect.soft(await read()).toEqual(beforeRegistration);
        }

        const recipientDaemon = await connect(recipient.auth);
        const recipientPublisher = await connectPublisher(recipient);
        expect(await publish(recipientPublisher)).toMatchObject({ status: 'applied' });
        const moved = await read();
        expect(moved).toMatchObject({ active: true, runtimeMachineTarget: { machineId: recipient.id }, publisherGenerationLastActiveAt: expect.any(Date) });
        expect(await finalize(sourceDaemon, capturedBeforeMove)).toMatchObject({ status: 'superseded' });

        const delayedSourceExit = await capture(sourceDaemon);
        // The daemon finalizes only if Home tells it there is still a publisher for its exited process.
        if (delayedSourceExit.status === 'captured') await finalize(sourceDaemon, delayedSourceExit);
        expect.soft(delayedSourceExit).toEqual({ ...request, status: 'already_inactive' });
        expect(await read()).toEqual(moved);

        const recipientExit = await capture(recipientDaemon);
        if (recipientExit.status !== 'captured') throw new Error(`expected recipient capture, got ${recipientExit.status}`);
        expect(await finalize(recipientDaemon, recipientExit)).toMatchObject({ status: 'closed' });
        expect(await read()).toMatchObject({ active: false, runtimeMachineTarget: { machineId: recipient.id }, publisherGenerationLastActiveAt: null });
    } finally {
        for (const socket of sockets) socket.disconnect();
        try { await app.close(); } finally { await harness.close(); }
    }
});

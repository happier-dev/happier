import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1, type ExternalSessionStatusDemandDaemonMessageV1 } from '@happier-dev/protocol/sessions/external/statusDemandV1';

import { startSocket } from '@/app/api/socket';
import { enrollMachineForSocket } from '@/app/api/testkit/machineSocketCredential.testkit';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

describe('External Session status demand on a Machine reconnect', () => {
    let sqlite: LightSqliteHarness;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'happier-external-session-demand-',
            initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SOCKET_ADAPTER: 'memory' },
        });
    }, 120_000);
    afterAll(async () => { await sqlite?.close(); });

    it('replays standing viewport demand only to the returning daemon', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machines = await Promise.all(['returning', 'steady'].map(async name => {
            const id = randomUUID();
            await db.machine.create({ data: { id, accountId: owner.id, metadata: '{}' } });
            return { id, name, auth: await enrollMachineForSocket(id) };
        }));
        const token = await auth.createToken(owner.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const closeSockets = startSocket(app);
        const clients: Socket[] = [];
        const flush = async (socket: Socket) => { await socket.timeout(7_500).emitWithAck('ping'); };
        const connect = async (socket: Socket) => {
            await new Promise<void>((resolve, reject) => {
                socket.once('connect', resolve);
                socket.once('connect_error', reject);
                socket.connect();
            });
            await flush(socket);
        };

        try {
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const client = (authInput: Record<string, unknown>) => {
                const socket = io(origin, { path: '/v1/updates', transports: ['websocket'],
                    forceNew: true, reconnection: false, autoConnect: false, auth: authInput });
                clients.push(socket);
                return socket;
            };
            const daemonConnections = machines.map(machine => {
                const socket = client(machine.auth);
                const demand: ExternalSessionStatusDemandDaemonMessageV1[] = [];
                socket.on(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1, message => demand.push(message));
                return { socket, demand };
            });
            const [returning, steady] = daemonConnections;
            const viewer = client({
                ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                token, clientType: 'user-scoped', clientPurpose: 'sync',
            });
            await Promise.all(clients.map(connect));
            const entries = machines.map(machine => ({
                machineId: machine.id, sessionId: 'session-' + machine.name,
                linkGeneration: 'generation-' + machine.name, demand: 'visible',
            }));
            const replace = async (revision: number) => {
                viewer.emit(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1, { v: 1, type: 'replace', revision, entries });
                await flush(viewer);
                await Promise.all(daemonConnections.map(daemon => flush(daemon.socket)));
            };
            await replace(1);
            expect(returning.demand).toHaveLength(1);
            expect(steady.demand).toHaveLength(1);
            returning.demand.length = 0;
            steady.demand.length = 0;

            returning.socket.disconnect();
            await connect(returning.socket);
            await replace(2);

            expect(returning.demand).toEqual([expect.objectContaining({ type: 'replace',
                clientConnectionId: viewer.id,
                entries: [{ sessionId: 'session-returning', linkGeneration: 'generation-returning', demand: 'visible' }],
            })]);
            expect(steady.demand).toEqual([]);
        } finally {
            for (const socket of clients) socket.disconnect();
            try { await closeSockets(); } finally { await app.close(); }
        }
    });
});

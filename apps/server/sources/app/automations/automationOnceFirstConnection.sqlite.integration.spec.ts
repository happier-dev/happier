import { machineRegistrationKeys } from "../../testkit/machineRegistrationKeys.testkit";
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import { expect, it, vi } from 'vitest';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { buildMachineScopedSocketAuth } from '@happier-dev/protocol/machines/ownership/daemonOwnership';
import { MACHINE_PRESENCE_EVENTS_PROJECTION_V1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { startSocket } from '@/app/api/socket';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { stopLocalMachinePresenceTimeout } from '@/app/presence/timeout';
import { db } from '@/storage/db';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';

it.each([
    { connection: 'after due', offset: 1_000, disconnect: false, state: 'missed', errorCode: 'machine_offline' },
    { connection: 'at due, with a later heartbeat', offset: 0, disconnect: false, state: 'queued', errorCode: null },
    { connection: 'after due, then disconnects', offset: 1_000, disconnect: true, state: 'missed', errorCode: 'machine_offline' },
])('records $state when the enrolled Machine first connects $connection', async ({ offset, disconnect, state, errorCode }) => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-once-first-connection-',
        initAuth: true,
        env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
        },
    });
    try {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineToken = await auth.createToken(accountId, undefined, { kind: 'terminal', signIn: 'new', authority: 'account_automation' });
        const ownerToken = await auth.createToken(accountId, undefined, { kind: 'account', signIn: 'new', authority: 'present_user' });
        const compatibility = CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION;
        const headers = buildAccountStoredContentCompatibilityHttpHeadersV1(compatibility);
        const ownerHeaders = { ...headers, authorization: `Bearer ${ownerToken}` };
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keys = installationKeyPairFixture();
        const installationProof = signMachineInstallationProof({
            payload: { version: 1, ...machineRegistrationKeys(keys), accountId, machineId, installationId },
            privateKey: keys.secretKey,
        });

        const app = createAuthenticatedTestApp({ authentication: 'real' });
        machinesRoutes(app);
        automationRoutes(app);
        const closeSockets = startSocket(app);
        try {
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const registered = await app.inject({
                method: 'POST', url: '/v1/machines',
                headers: { ...headers, authorization: `Bearer ${machineToken}` },
                payload: {
                    id: machineId, installationId, ...machineRegistrationKeys(keys), installationProof,
                    metadata: encodePlainMachineStoredContent({ host: 'first-connection', platform: 'linux',
                        happyCliVersion: '0.3.0', homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }),
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                },
            });
            expect(registered.statusCode, registered.body).toBe(200);
            const list = () => app.inject({ method: 'GET', url: '/v1/machines',
                headers: { ...ownerHeaders, accept: MACHINE_PRESENCE_EVENTS_PROJECTION_V1 } });
            const inventory = await list();
            expect(inventory.statusCode, inventory.body).toBe(200);
            expect(inventory.json()).toContainEqual(expect.objectContaining({ id: machineId, active: false, presenceTransitions: null }));

            const dueAt = new Date(Date.now() + 60_000);
            const automationId = randomUUID();
            const saved = await app.inject({
                method: 'POST', url: '/v3/automations', headers: ownerHeaders,
                payload: {
                    automationId, name: 'One-time start', enabled: true,
                    executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Run checks' }),
                    assignments: [{ machineId, enabled: true, priority: 1 }],
                    triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                        schedule: { kind: 'once', scheduledAt: dueAt.getTime() } } }],
                },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            const readRuns = () => db.automationRun.findMany({ where: { automationId },
                select: { state: true, errorCode: true, causeScheduledFor: true } });
            expect(await readRuns()).toEqual([]);

            const connectedAt = dueAt.getTime() + offset;
            const clock = vi.spyOn(Date, 'now').mockReturnValue(connectedAt);
            const socket = io(origin, {
                path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false,
                auth: {
                    ...buildMachineScopedSocketAuth({ token: machineToken, machineId, installationId,
                        installationProof: signMachineInstallationProof({ payload: { version: 1, accountId, machineId, installationId }, privateKey: keys.secretKey }) }),
                    ...buildAccountStoredContentCompatibilitySocketAuthV1(compatibility),
                },
            });
            try {
                await new Promise<void>((resolve, reject) => {
                    socket.once('connect', resolve);
                    socket.once('connect_error', reject);
                    socket.connect();
                });
                await vi.waitFor(async () => {
                    const response = await list();
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toContainEqual(expect.objectContaining({
                        id: machineId, active: true, activeAt: connectedAt, presenceTransitions: null,
                    }));
                });
                const presence = await app.inject({ method: 'GET', url: `/v1/machines/${machineId}/presence`, headers: ownerHeaders });
                expect(presence.statusCode, presence.body).toBe(200);
                expect(presence.json()).toMatchObject({ kind: 'present', transitions: null, occurrences: [] });

                const heartbeatAt = dueAt.getTime() + 2_000;
                clock.mockReturnValue(heartbeatAt);
                socket.emit('machine-alive', { machineId, time: heartbeatAt });
                await expect.poll(async () => (await list()).json()).toContainEqual(expect.objectContaining({
                    id: machineId, active: true, activeAt: heartbeatAt, presenceTransitions: null,
                }));

                if (disconnect) {
                    const disconnectedAt = dueAt.getTime() + 3_000;
                    clock.mockReturnValue(disconnectedAt);
                    socket.disconnect();
                    await expect.poll(async () => (await list()).json()).toContainEqual(expect.objectContaining({
                        id: machineId, active: false, presenceTransitions: {
                            v: 1, revision: 1, online: null, offline: { revision: 1, occurredAt: disconnectedAt },
                        },
                    }));
                }

                const now = new Date(dueAt.getTime() + 4_000);
                clock.mockReturnValue(now.getTime());
                await runAutomationScheduleWorkerPass({ now, io: app.machineDaemonPresence });
                expect(await readRuns()).toEqual([{ state, errorCode, causeScheduledFor: dueAt }]);
            } finally {
                socket.disconnect();
                clock.mockRestore();
            }
        } finally {
            await Promise.all([closeSockets(), app.close()]);
            await stopLocalMachinePresenceTimeout();
        }
    } finally {
        await harness.close();
    }
}, 120_000);

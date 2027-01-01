import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { expect, it, vi } from 'vitest';

import { enrollMachineForSocket } from '@/app/api/testkit/machineSocketCredential.testkit';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { createAutomation } from '@/app/automations/automationCrudService';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { classifyMachinePresenceAtInstant } from '@/app/presence/machinePresenceAtInstant';
import { SERVER_STARTUP_RECEIPT_NONCE_ENV, SERVER_STARTUP_RECEIPT_PATH_ENV } from '@/app/runtime/startupReceipt';
import { db } from '@/storage/db';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

const serverDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

it.skipIf(process.platform === 'win32')('preserves Machine presence across Home restarts and expires a Machine that stays silent', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-server-restart-presence-',
        initAuth: true,
        env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
        },
    });
    const children: Array<{ child: ReturnType<typeof spawn>; closed: Promise<unknown[]> }> = [];
    const clients: ReturnType<typeof io>[] = [];
    try {
        const dotenvPath = join(harness.baseDir, 'empty.env');
        await writeFile(dotenvPath, '');
        // Leave time for the second process to boot on a loaded worker.
        const machineTimeoutMs = 120_000;
        const startHome = async () => {
            const nonce = randomUUID();
            const receiptPath = join(harness.baseDir, nonce + '.json');
            const child = spawn(process.execPath, [
                '--conditions=happier-source', '--import', require.resolve('tsx/esm'), join(serverDir, 'sources/main.light.ts'),
            ], {
                cwd: serverDir,
                env: {
                    ...harness.envBase, NODE_OPTIONS: '', DOTENV_CONFIG_PATH: dotenvPath,
                    TSX_TSCONFIG_PATH: join(serverDir, 'tsconfig.exec.json'),
                    HAPPIER_SERVER_LIGHT_FILES_DIR: join(harness.baseDir, 'files'),
                    HAPPIER_SERVER_LIGHT_PRIVATE_FILES_DIR: join(harness.baseDir, 'private'),
                    HAPPIER_SQLITE_AUTO_MIGRATE: '1', HAPPIER_SERVER_HOST: '127.0.0.1', PORT: '0',
                    [SERVER_STARTUP_RECEIPT_PATH_ENV]: receiptPath, [SERVER_STARTUP_RECEIPT_NONCE_ENV]: nonce,
                    SERVER_ROLE: 'api', METRICS_ENABLED: 'false', REDIS_URL: '', HAPPIER_SOCKET_ADAPTER: 'memory',
                    HAPPIER_SERVER_LOG_FORMAT: 'json', HAPPIER_SERVER_LOG_LEVEL: 'info',
                    HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS: String(machineTimeoutMs),
                },
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            let output = '';
            child.stdout.on('data', chunk => { output += String(chunk); });
            child.stderr.on('data', chunk => { output += String(chunk); });
            const readDiagnostics = () => output.split('\n')
                .filter(line => !/token|secret|key|bearer|password|jws|seed|credential|authorization|:\/\//i.test(line))
                .slice(-20).join('\n');
            const closed = once(child, 'close');
            children.push({ child, closed });
            let port = 0;
            try {
                await Promise.race([
                    expect.poll(async () => {
                        const text = await readFile(receiptPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
                            if (error.code === 'ENOENT') return null;
                            throw error;
                        });
                        if (text === null) return 0;
                        const receipt = JSON.parse(text);
                        expect(receipt).toMatchObject({ nonce, pid: child.pid, host: '127.0.0.1' });
                        port = receipt.port;
                        return port;
                    }, { timeout: 120_000 }).toBeGreaterThan(0),
                    closed.then(([code, signal]) => { throw new Error(`Fixture Home exited (${code}/${signal})`); }),
                ]);
            } catch (error) {
                throw new Error(`Fixture Home did not start\n${readDiagnostics()}`, { cause: error });
            }
            return {
                origin: `http://127.0.0.1:${port}`,
                readDiagnostics,
                async stop() {
                    expect(child.kill('SIGTERM')).toBe(true);
                    expect(await closed).toEqual([0, null]);
                },
            };
        };

        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const compatibility = buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
        const createMachine = async () => {
            const { id } = await db.machine.create({ data: {
                id: randomUUID(), accountId, active: false,
                metadata: encodePlainMachineStoredContent({ host: 'restart-fixture', platform: 'linux',
                    happyCliVersion: 'test', homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }),
                dataEncryptionKey: Uint8Array.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            } });
            const auth = await enrollMachineForSocket(id);
            const read = () => db.machine.findUniqueOrThrow({ where: { id },
                select: { active: true, lastActiveAt: true, presenceTransitions: true } });
            const connect = async (home: Awaited<ReturnType<typeof startHome>>) => {
                const socket = io(home.origin, { path: '/v1/updates', transports: ['websocket'], auth: { ...auth, ...compatibility },
                    autoConnect: false, reconnection: false, forceNew: true });
                clients.push(socket);
                const connected = new Promise<void>((resolve, reject) => {
                    socket.once('connect', resolve);
                    socket.once('connect_error', reject);
                });
                socket.connect();
                try {
                    await connected;
                } catch (error) {
                    throw new Error(`Fixture Machine could not connect\n${home.readDiagnostics()}`, { cause: error });
                }
                return socket;
            };
            return { id, read, connect };
        };
        const returning = await createMachine();
        const silent = await createMachine();

        const firstHome = await startHome();
        await returning.connect(firstHome);
        await silent.connect(firstHome);
        await expect.poll(async () => (await returning.read()).active).toBe(true);
        await expect.poll(async () => (await silent.read()).active).toBe(true);
        const beforeStop = await returning.read();
        const silentBeforeStop = await silent.read();
        await firstHome.stop();
        const dueDuringDowntime = Date.now();

        // Seed the pending date with an earlier fixture clock. Both Home processes
        // and the scheduler pass use the real clock and the actual downtime instant.
        const automationId = randomUUID();
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(dueDuringDowntime - 60_000);
            await createAutomation({ accountId, input: {
                automationId, name: 'Run once', enabled: true,
                executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Run checks' }),
                assignments: [{ machineId: returning.id, enabled: true, priority: 1 }],
                triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'once', scheduledAt: dueDuringDowntime } } }],
            } });
        } finally {
            vi.useRealTimers();
        }

        const secondHome = await startHome();
        const dueBeforeReconnect = Date.now();
        const retained = await returning.read();
        expect(retained).toEqual(beforeStop);
        expect(await silent.read()).toEqual(silentBeforeStop);
        expect(classifyMachinePresenceAtInstant(retained, dueDuringDowntime)).toBe('present');
        const catchUp = await runAutomationScheduleWorkerPass({ now: new Date() });
        expect(catchUp).toMatchObject({ progressed: true, failed: false });
        const scheduled = await db.automationRun.findMany({ where: { automationId },
            select: { id: true, state: true, errorCode: true, causeScheduledFor: true } });
        expect(scheduled).toEqual([{
            id: expect.any(String), state: 'queued', errorCode: null, causeScheduledFor: new Date(dueDuringDowntime),
        }]);

        const socket = await returning.connect(secondHome);
        await expect.poll(async () => (await returning.read()).lastActiveAt.getTime()).toBeGreaterThan(beforeStop.lastActiveAt.getTime());
        const recovered = await returning.read();
        expect(recovered.presenceTransitions).toEqual(beforeStop.presenceTransitions);
        expect(classifyMachinePresenceAtInstant(recovered, dueBeforeReconnect)).toBe('present');

        await expect(claimAutomationRun({ accountId, machineId: silent.id, leaseDurationMs: 30_000, scope: 'workflow' }))
            .resolves.toMatchObject({ run: null });
        await expect(claimAutomationRun({ accountId, machineId: returning.id, leaseDurationMs: 30_000, scope: 'workflow' }))
            .resolves.toMatchObject({ run: { id: scheduled[0]?.id, state: 'claimed' } });
        await runAutomationScheduleWorkerPass({ now: new Date() });
        await expect(db.automationRun.count({ where: { automationId } })).resolves.toBe(1);

        socket.disconnect();
        await expect.poll(async () => (await returning.read()).active).toBe(false);
        expect(classifyMachinePresenceAtInstant(await returning.read(), Date.now())).toBe('offline');

        await expect.poll(async () => (await silent.read()).active, { timeout: machineTimeoutMs + 5_000 }).toBe(false);
        const expired = await silent.read();
        expect(expired.lastActiveAt).toEqual(silentBeforeStop.lastActiveAt);
        expect(classifyMachinePresenceAtInstant(expired, Date.now())).toBe('offline');
        expect(classifyMachinePresenceAtInstant(expired, dueDuringDowntime)).toBe('present');

        await secondHome.stop();
    } finally {
        for (const socket of clients) socket.disconnect();
        for (const { child, closed } of children) {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
            await closed;
        }
        await harness.close();
    }
}, 330_000);

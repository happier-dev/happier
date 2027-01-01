import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    decodeBase64,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqliteTransactionModes, observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { readManagedWakeTargets } from './managedWake';

describe('W28-H managed wake SQL cost contracts (SQLite)', () => {
    let harness: LightSqliteHarness;
    const homeId = `srv_${'e'.repeat(32)}`;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w28h-managed-wake-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    async function createFleetFixture(onlineCount: number, stoppedCount: number) {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controllerKeys = installationKeyPairFixture();
        const now = new Date();
        const controller = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                installationId: randomUUID(),
                active: true,
                lastActiveAt: now,
                installationMlDsa65PublicKey: new Uint8Array(controllerKeys.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: 'controller',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/home/c',
                    happyHomeDir: '/home/c/.happier',
                }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            },
        });
        const launch = {
            provider: { pluginId: 'fixture.compute', localId: 'vm' },
            schemaVersion: 1,
            name: 'Sandbox',
            choices: {},
        };
        const createGuest = async (online: boolean) => {
            const guestKeys = installationKeyPairFixture();
            const guest = await db.machine.create({
                data: {
                    id: randomUUID(),
                    accountId: account.id,
                    installationId: randomUUID(),
                    active: online,
                    lastActiveAt: online ? now : new Date(0),
                    installationMlDsa65PublicKey: new Uint8Array(guestKeys.publicKey),
                    metadata: encodePlainMachineStoredContent({
                        host: online ? 'online-guest' : 'stopped-guest',
                        platform: 'linux',
                        happyCliVersion: 'test',
                        homeDir: '/home/g',
                        happyHomeDir: '/home/g/.happier',
                    }),
                    dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                },
            });
            const managed = await db.managedMachine.create({
                data: {
                    id: randomUUID(),
                    homeId,
                    custodianAccountId: account.id,
                    controllerMachineId: controller.id,
                    controllerInstallationId: controller.installationId!,
                    admittedActionRequestId: randomUUID(),
                    admittedInput: {},
                    allocation: 'bound',
                    creationState: 'active',
                    launch,
                    resource: { contributionRef: launch.provider, schemaVersion: 1, value: {} },
                    enrolledMachineId: guest.id,
                    desired: online ? 'start' : 'stop',
                    retention: { kind: 'until-delete' },
                    wakeOnAcceptedMessage: true,
                    observation: {
                        observedAt: Date.now(),
                        availability: 'present',
                        power: online ? 'running' : 'stopped',
                        storage: 'retained',
                    },
                },
            });
            return { guest, managed };
        };
        const online = [];
        for (let i = 0; i < onlineCount; i += 1) online.push(await createGuest(true));
        const stopped = [];
        for (let i = 0; i < stoppedCount; i += 1) stopped.push(await createGuest(false));
        return { account, controller, online, stopped };
    }

    async function collectRequests<T>(run: () => Promise<T>): Promise<Readonly<{
        result: T;
        requests: ReadonlyArray<Readonly<{ model?: string; args: unknown }>>;
    }>> {
        const requests: Array<{ model?: string; args: unknown }> = [];
        const stop = observeSqliteRequests({
            before: request => {
                requests.push({ model: request.model, args: request.args });
            },
        });
        try {
            const result = await run();
            return { result, requests };
        } finally {
            stop();
        }
    }

    it('skips per-guest wake SQL queries when all managed sandboxes are already online', async () => {
        const fixture = await createFleetFixture(5, 0);
        const request = {
            homeId,
            controller: {
                machineId: fixture.controller.id,
                installationId: fixture.controller.installationId!,
            },
        };

        const scoped = await collectRequests(() =>
            readManagedWakeTargets({
                actorAccountId: fixture.account.id,
                request,
                managedIds: fixture.online.map(entry => entry.managed.id),
            }),
        );
        expect(scoped.result.targets).toEqual([]);
        const wastedScoped = scoped.requests
            .map(r => r.model)
            .filter((model): model is string =>
                Boolean(model && ['Session', 'AutomationRun', 'PluginWebhookDelivery', 'AccessKey'].includes(model)),
            );
        expect(wastedScoped).toEqual([]);

        const unscoped = await collectRequests(() =>
            readManagedWakeTargets({
                actorAccountId: fixture.account.id,
                request,
            }),
        );
        expect(unscoped.result.targets).toEqual([]);
        const unscopedModels = unscoped.requests.map(r => r.model);
        // Unscoped checks preset acquisitions with two AutomationRun reads, however many computers there are: one for runs
        // with a stored placement for this controller, one for older runs without a stored placement (c2dadca2b8a).
        // It must NOT issue per-guest Session, AccessKey, assigned-run, webhook-delivery, or reply-handoff reads.
        expect(unscopedModels.filter(model => model === 'Session')).toEqual([]);
        expect(unscopedModels.filter(model => model === 'AccessKey')).toEqual([]);
        const runReads = unscoped.requests.filter(r => r.model === 'AutomationRun');
        expect(runReads).toHaveLength(2);
        for (const { guest, managed } of fixture.online) {
            expect(JSON.stringify(runReads)).not.toContain(guest.id);
            expect(JSON.stringify(runReads)).not.toContain(managed.id);
        }
        expect(unscopedModels.filter(model => model === 'PluginWebhookDelivery')).toEqual([]);
    });

    it('scopes wake SQL binds strictly to parked candidate sandboxes and surfaces their queued work in one read snapshot', async () => {
        const fixture = await createFleetFixture(4, 1);
        const parked = fixture.stopped[0]!;
        const origin = await db.session.create({
            data: {
                accountId: fixture.account.id,
                tag: randomUUID(),
                encryptionMode: 'plain',
                metadata: '{}',
            },
        });
        const run = await db.automationRun.create({
            data: {
                accountId: fixture.account.id,
                state: 'queued',
                originKind: 'direct',
                causeKind: null,
                originSessionId: origin.id,
                workflowAcceptedSnapshotEnvelope: '{}',
                workflowCustodyState: 'pending',
                scheduledAt: new Date(),
                dueAt: new Date(),
            },
        });
        await db.automationRunAssignment.create({
            data: { runId: run.id, machineId: parked.guest.id },
        });
        const request = {
            homeId,
            controller: {
                machineId: fixture.controller.id,
                installationId: fixture.controller.installationId!,
            },
        };

        const txModes = await captureSqliteTransactionModes('ManagedMachine', () =>
            collectRequests(() =>
                readManagedWakeTargets({
                    actorAccountId: fixture.account.id,
                    request,
                }),
            ),
        );
        expect(txModes.readSnapshots).toBe(1);
        expect(txModes.writeTransactions).toBe(0);
        expect(txModes.result.result.targets).toHaveLength(1);
        expect(txModes.result.result.targets[0]?.managedId).toBe(parked.managed.id);

        // Ensure NONE of the 4 online guest IDs were bound into per-guest wake queries.
        const serializedWakeArgs = JSON.stringify(
            txModes.result.requests.filter(r =>
                r.model && ['Session', 'AutomationRun', 'PluginWebhookDelivery', 'AccessKey'].includes(r.model),
            ),
        );
        expect(serializedWakeArgs).toContain(parked.guest.id);
        for (const onlineEntry of fixture.online) {
            expect(serializedWakeArgs).not.toContain(onlineEntry.guest.id);
            expect(serializedWakeArgs).not.toContain(onlineEntry.managed.id);
        }
    });
});

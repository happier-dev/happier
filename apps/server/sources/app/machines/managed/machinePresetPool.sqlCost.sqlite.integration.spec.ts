import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { readSqlTelemetrySummary, withSqlTelemetryScope } from '@/utils/sqlTelemetry';
import type { MachineDaemonPresenceSocketServer } from '../machineDaemonPresence';
import { resolveManagedPresetPool } from './machinePresetPool';
import { storeOpaquePresetLaunch } from './managedRows';

const HOME_ID = `srv_${'p'.repeat(32)}`;
const LAUNCH = {
    provider: { pluginId: 'happier.machine.lima', localId: 'lima' },
    schemaVersion: 1 as const,
    name: 'Pool guest',
    choices: { image: 'linux' },
};

async function measureSql<T>(run: () => Promise<T>) {
    return await withSqlTelemetryScope(async () => {
        const result = await run();
        const summary = readSqlTelemetrySummary()!;
        const reads = (table: string) => summary.sqlFingerprints!.filter(statement =>
            statement.verb === 'SELECT' && statement.table === table).reduce((count, row) => count + row.count, 0);
        return { result, sqlCount: summary.sqlCount, txCount: summary.txCount,
            managedMachineReads: reads('ManagedMachine'), poolReads: reads('MachinePool') };
    });
}

function presenceIo(custodianAccountId: string, machineIds: readonly string[]): MachineDaemonPresenceSocketServer {
    return {
        in: () => ({
            fetchSockets: async () =>
                machineIds.map((machineId) => ({
                    data: { clientType: 'machine-scoped', userId: custodianAccountId, machineId },
                })),
        }),
    };
}

describe('machinePresetPool resolveManagedPresetPool SQL cost (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-preset-pool-sql-',
            initAuth: false,
            initEncrypt: false,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
        await getOrCreateServerIdentityId();
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    async function seedTeamPoolWithReusableTargets(controllerCount: number) {
        const suffix = `${controllerCount}-${randomUUID().slice(0, 8)}`;
        const custodianId = `pool-custodian-${suffix}`;
        const requesterId = `pool-requester-${suffix}`;
        await db.account.createMany({
            data: [
                { id: custodianId, publicKey: null, encryptionMode: 'plain' },
                { id: requesterId, publicKey: null, encryptionMode: 'plain' },
            ],
        });
        const team = await db.team.create({ data: { name: `Pool team ${suffix}` } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: custodianId, role: 'admin' },
                { teamId: team.id, accountId: requesterId, role: 'member' },
            ],
        });

        const controllers: Array<{ machineId: string; installationId: string; expectedManagedId: string }> = [];
        const poolId = randomUUID();
        const presetId = `preset-${suffix}`;

        for (let index = 0; index < controllerCount; index += 1) {
            const machineId = `ctrl-${suffix}-${index}`;
            const installationId = `inst-${suffix}-${index}`;
            await db.machine.create({
                data: {
                    id: machineId,
                    accountId: custodianId,
                    metadata: '{}',
                    kind: 'persistent',
                    active: true,
                    installationId,
                    installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
                },
            });
            controllers.push({ machineId, installationId, expectedManagedId: `managed-early-${suffix}-${index}` });
        }

        await db.machinePool.create({
            data: {
                id: poolId,
                accountId: custodianId,
                teamId: team.id,
                name: storedPlainPrivateLabel(`Team Pool ${suffix}`),
                members: {
                    create: controllers.map(({ machineId }) => ({
                        machineId,
                        priorityTier: 0,
                        enabled: true,
                    })),
                },
            },
        });

        await db.managedMachinePreset.create({
            data: {
                id: presetId,
                homeId: HOME_ID,
                teamId: team.id,
                teamAcquireDelegated: true,
                name: '',
                revision: 0,
                configurationRevision: 0,
                launch: storeOpaquePresetLaunch({
                    controllerPoolId: poolId,
                    contentEncryptionMode: 'plain',
                    content: { t: 'plain', v: { v: 1, name: `Preset ${suffix}`, launch: LAUNCH } },
                    recipients: [],
                }),
            },
        });

        const baseTime = Date.now() - 60_000;
        const reusableTargets = controllers.flatMap(({ machineId, installationId, expectedManagedId }) => [
            // An older row on a retired installation and a later valid row both lose.
            { id: `managed-retired-${machineId}`, installation: `old-${installationId}`, offset: 0 },
            { id: expectedManagedId, installation: installationId, offset: 1_000 },
            { id: `managed-later-${machineId}`, installation: installationId, offset: 2_000 },
        ].map(({ id, installation, offset }) => ({
            id,
            homeId: HOME_ID,
            custodianAccountId: custodianId,
            controllerMachineId: machineId,
            controllerInstallationId: installation,
            presetId,
            presetRevision: 0,
            presetConfigurationRevision: 0,
            admittedActionRequestId: id,
            admittedInput: {
                acquisitionMode: 'resource-bound',
                reuseIdle: true,
                resourceBoundSessionEnded: true,
                enrollmentAccountId: requesterId,
            },
            launch: { contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'x', launch: LAUNCH } }, recipients: [] },
            allocation: 'bound' as const,
            creationState: 'active' as const,
            desired: 'start' as const,
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false,
            createdAt: new Date(baseTime + offset),
        })));
        await db.managedMachine.createMany({ data: reusableTargets });

        return { custodianId, requesterId, poolId, presetId, controllers };
    }

    it('keeps resolveManagedPresetPool SQL count O(1) across K tier-0 controllers with repository locality', async () => {
        const small = await seedTeamPoolWithReusableTargets(2);
        const large = await seedTeamPoolWithReusableTargets(10);

        const runResolve = async (fixture: Awaited<ReturnType<typeof seedTeamPoolWithReusableTargets>>) => {
            const preferredMachineId = fixture.controllers[fixture.controllers.length - 1]!.machineId;
            const rpcCalls: Array<{ machineId: string; managedId: string }> = [];
            const forwardRpcForUser = async (req: { params: unknown }) => {
                const body = req.params as { machineId: string; managedId: string };
                rpcCalls.push({ machineId: body.machineId, managedId: body.managedId });
                return {
                    ok: true as const,
                    result: {
                        status: body.machineId === preferredMachineId ? ('present' as const) : ('absent' as const),
                    },
                };
            };

            const measured = await measureSql(() =>
                resolveManagedPresetPool({
                    accountId: fixture.requesterId,
                    input: {
                        purpose: 'managed-preset',
                        poolId: fixture.poolId,
                        requestKey: `req-${fixture.poolId}`,
                        preset: { homeId: HOME_ID, id: fixture.presetId, revision: 0 },
                    },
                    io: presenceIo(
                        fixture.custodianId,
                        fixture.controllers.map((c) => c.machineId),
                    ),
                    repositoryLookup: { repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier-dev/happier' }, forwardRpcForUser },
                }),
            );

            expect(measured.result.ok).toBe(true);
            expect(measured.result.value).toMatchObject({ kind: 'resolved' });
            if (measured.result.value.kind === 'resolved') {
                expect(measured.result.value.machineId).toBe(preferredMachineId);
                expect(measured.result.value.repositoryLocality).toBe('matched');
            }
            expect(
                rpcCalls.sort((a, b) => a.machineId.localeCompare(b.machineId)),
            ).toEqual(
                fixture.controllers
                    .map(({ machineId, expectedManagedId }) => ({ machineId, managedId: expectedManagedId }))
                    .sort((a, b) => a.machineId.localeCompare(b.machineId)),
            );
            const { result: _result, ...counts } = measured;
            return counts;
        };

        const smallSqlCount = await runResolve(small);
        const largeSqlCount = await runResolve(large);

        // K=10 must use the same set read as K=2.
        console.info({ K2: smallSqlCount, K10: largeSqlCount });
        // Pool placement needs the batched locality read only. The preset's last-used time is a display fact.
        expect([smallSqlCount.managedMachineReads, largeSqlCount.managedMachineReads]).toEqual([1, 1]);
        expect([smallSqlCount.poolReads, largeSqlCount.poolReads]).toEqual([2, 2]);
    });
});

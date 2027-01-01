import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { db, initDbPostgres } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { storeOpaquePresetLaunch } from './managedRows';
import { listMachinePresets, readMachinePresetRecipientCensus, readOwedMachinePresetRecipientCensuses } from './machinePresetService';
import { seedBundledManagedAvailability } from './managedProjectionVolume.composed.testkit';

/** Counts real database reads while keeping authority, declarations and projection real. */
async function measurePresetReads<T>(operation: () => Promise<T>) {
    const reads = new Map<string, number>();
    const original = db.$transaction;
    db.$transaction = new Proxy(original, { apply(target, receiver, args) {
        const callback: unknown = args[0];
        if (typeof callback !== 'function') return Reflect.apply(target, receiver, args);
        return Reflect.apply(target, receiver, [(tx: Tx) => callback(new Proxy(tx, { get(client, key, proxyReceiver) {
            const value: unknown = Reflect.get(client, key, proxyReceiver);
            if (!value || typeof value !== 'object' || !['machine', 'pluginMachineMaterialization', 'accountPluginIntent', 'accountPluginRelease'].includes(String(key))) {
                return typeof value === 'function' ? value.bind(client) : value;
            }
            return new Proxy(value, { get(model, method, modelReceiver) {
                const call: unknown = Reflect.get(model, method, modelReceiver);
                if (typeof call !== 'function') return call;
                return (...input: unknown[]) => {
                    if (String(method).startsWith('find')) reads.set(String(key), (reads.get(String(key)) ?? 0) + 1);
                    return Reflect.apply(call, model, input);
                };
            } });
        } })), ...args.slice(1)]);
    } });
    try { return { value: await operation(), reads }; }
    finally { db.$transaction = original; }
}

describe('preset projection cost on disposable PostgreSQL', () => {
    beforeAll(async () => {
        const disposableCluster = /^[a-f0-9]{64}$/.test(process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID ?? '')
            || process.env.PG_CLUSTER_CONF_ROOT;
        if (!disposableCluster || !process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        process.env.HAPPIER_SERVER_IDENTITY_ID = `srv_${'a'.repeat(32)}`;
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { await db.$disconnect(); });

    it('reads shared controller and Pool custody once each for owed E2EE Presets', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const manager = await createEnrolledE2eeFixtureAccount();
        const joining = await createEnrolledE2eeFixtureAccount();
        const team = await db.team.create({ data: { name: 'Owed Preset custody' }, select: { id: true } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: 'owner' } });
        const controller = { id: randomUUID(), installationId: randomUUID() };
        await db.machine.create({ data: { ...controller, accountId: manager.id, metadata: 'opaque' } });
        const poolId = randomUUID();
        await db.machinePool.create({ data: { id: poolId, teamId: team.id, accountId: manager.id, name: storedPlainPrivateLabel('Owed Preset Pool'),
            members: { create: { machineId: controller.id, priorityTier: 0 } } } });
        const owner = { kind: 'team' as const, teamId: team.id };
        const census = await readMachinePresetRecipientCensus({ accountId: manager.id, input: { homeId, owner } });
        if (census.kind !== 'ready') throw new Error('Expected manager census');
        const ids = Array.from({ length: 32 }, () => randomUUID()).sort();
        await db.managedMachinePreset.createMany({ data: await Promise.all(ids.map(async (id, index) => {
            const sealed = await sealManagedMachinePresetContentV1({ presetId: id, mode: 'e2ee', homeId, actor: null,
                content: { v: 1, name: 'Owed', setup: { scripts: [{ body: 'echo ready' }] } },
                recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes });
            return {
                id, homeId, teamId: team.id, name: '',
                ...(index % 2 === 0 ? { controllerMachineId: controller.id, controllerInstallationId: controller.installationId } : {}),
                launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee',
                    ...(index % 2 !== 0 ? { controllerPoolId: poolId } : {}),
                    content: sealed.content, recipients: [...sealed.recipients],
                }),
            };
        })) });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: joining.id, role: 'member' } });
        const custodyReads: string[] = [];
        const stopObserving = observePrismaRequests(db, { before: ({ model, action }) => {
            if (model === 'Machine' || model === 'MachinePool' || model === 'MachinePoolMember') custodyReads.push(`${model}.${action}`);
        } });
        try {
            const owed = await readOwedMachinePresetRecipientCensuses({ accountId: manager.id });
            expect(owed.items.map(item => item.id)).toEqual(ids);
            expect(custodyReads.sort()).toEqual(['Machine.findMany', 'MachinePool.findMany']);
        } finally {
            stopObserving();
        }
    });

    it('pages one Team preset collection without widening the cursor to other Teams', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Paged presets' } });
        const otherTeam = await db.team.create({ data: { name: 'Other presets' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const launch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Setup preset', setup: { scripts: [{ body: 'echo ready' }] } } } });
        const ids = Array.from({ length: 128 }, () => randomUUID()).sort();
        await db.managedMachinePreset.createMany({ data: [...ids.map(id => ({ id, homeId, teamId: team.id, name: '', launch })),
            { id: 'outside-team-preset', homeId, teamId: otherTeam.id, name: '', launch }] });
        const readPage = async (cursor?: string) => {
            const page = await listMachinePresets({ accountId: member.id, input: { homeId, sharedWithTeamId: team.id,
                limit: 50, ...(cursor ? { cursor } : {}) } });
            if (page.kind !== 'listed') throw new Error('Expected a full Team preset page');
            return page;
        };
        const first = await readPage();
        expect(first.presets.map(preset => preset.id)).toEqual(ids.slice(0, 50));
        expect(first.cursor).toBe(ids[49]);
        const second = await readPage(first.cursor);
        expect(second.presets.map(preset => preset.id)).toEqual(ids.slice(50, 100));
        expect(second.cursor).toBe(ids[99]);
        const last = await readPage(second.cursor);
        expect(last.presets.map(preset => preset.id)).toEqual(ids.slice(100));
        expect(last.cursor).toBeUndefined();
    });

    it('lists Account and Team presets without reading controller or provider state', async () => {
        const homeId = `srv_${'a'.repeat(32)}`;
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = { machineId: randomUUID(), installationId: randomUUID() };
        await db.machine.create({ data: { id: controller.machineId, accountId: owner.id, metadata: '{}', active: true,
            installationId: controller.installationId, installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
            pluginMaterializationRevision: 1n } });
        const manifest = await seedBundledManagedAvailability(owner.id, homeId, controller);
        const launch = { provider: { pluginId: manifest.id, localId: 'lima' }, schemaVersion: 1, name: 'Projected guest',
            choices: { instance: 'projection-guest', store: '/tmp/projection-guests', image: 'fixture:image', arch: 'x86_64',
                vmType: 'qemu', cpus: 2, memoryGiB: 4, diskGiB: 16, mounts: [] } };
        const team = await db.team.create({ data: { name: 'Projection cost' } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: owner.id, role: 'admin' },
            { teamId: team.id, accountId: member.id, role: 'member' }] });
        for (const collective of [false, true]) {
            await db.managedMachinePreset.createMany({ data: Array.from({ length: 128 }, () => {
                const id = randomUUID();
                const preset = sealManagedMachinePresetContentV1({ presetId: id, mode: 'plain',
                    content: { v: 1, name: 'Projected preset', launch } });
                return {
                    id, homeId, name: '',
                    launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: preset.content, recipients: [...preset.recipients] }),
                    ...(collective ? { teamId: team.id, teamAcquireDelegated: true } : { custodianAccountId: owner.id }),
                    controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
                };
            }) });
        }
        const read = (collective: boolean) => measurePresetReads(() => listMachinePresets({
            accountId: collective ? member.id : owner.id, input: { homeId,
                owner: collective ? { kind: 'team', teamId: team.id } : { kind: 'account', accountId: owner.id } },
        }));
        for (const collective of [false, true]) {
            const result = await read(collective);
            console.info('preset-projection-reads', JSON.stringify({ collective, ...Object.fromEntries(result.reads) }));
            expect(result.value.kind).toBe('listed');
            if (result.value.kind !== 'listed') throw new Error('Expected listed presets');
            expect(result.value.presets).toHaveLength(128);
            expect(result.reads.get('machine') ?? 0).toBe(0);
            expect(result.reads.get('pluginMachineMaterialization') ?? 0).toBe(0);
            expect(result.reads.get('accountPluginIntent') ?? 0).toBe(0);
        }
        // Distinct installations still require no controller reads for inventory.
        const controllerIds = [controller.machineId, ...Array.from({ length: 127 }, () => randomUUID())];
        const sample = await db.machine.findUniqueOrThrow({ where: { id: controller.machineId } });
        await db.machine.createMany({ data: controllerIds.slice(1).map(id => ({ id, accountId: owner.id, metadata: '{}', active: true,
            installationId: randomUUID(), installationMlDsa65PublicKey: sample.installationMlDsa65PublicKey, pluginMaterializationRevision: 1n })) });
        const controllers = await db.machine.findMany({ where: { id: { in: controllerIds } } });
        const materialization = await db.pluginMachineMaterialization.findFirstOrThrow({ where: { machineId: controller.machineId, pluginId: manifest.id } });
        await db.pluginMachineMaterialization.createMany({ data: controllers.filter(row => row.id !== controller.machineId).map(row => ({
            ...materialization, id: randomUUID(), machineId: row.id, materializationId: randomUUID(),
        })) });
        for (const collective of [false, true]) {
            const presets = await db.managedMachinePreset.findMany({ where: collective ? { teamId: team.id } : { custodianAccountId: owner.id } });
            for (const [index, preset] of presets.entries()) {
                await db.managedMachinePreset.update({ where: { id: preset.id }, data: {
                    controllerMachineId: controllers[index]!.id, controllerInstallationId: controllers[index]!.installationId!,
                } });
            }
            const result = await read(collective);
            console.info('preset-projection-distinct-reads', JSON.stringify({ collective, ...Object.fromEntries(result.reads) }));
            expect(result.value.kind === 'listed' && result.value.presets.length).toBe(128);
            expect(result.reads.get('machine') ?? 0).toBe(0);
            expect(result.reads.get('pluginMachineMaterialization') ?? 0).toBe(0);
            expect(result.reads.get('accountPluginIntent') ?? 0).toBe(0);
        }
        await db.machine.updateMany({ where: { id: { in: controllerIds } }, data: { revokedAt: new Date() } });
        const retired = await read(true);
        expect(retired.value).toMatchObject({ kind: 'listed' });
        if (retired.value.kind !== 'listed') throw new Error('Expected listed presets');
        expect(retired.value.presets).toHaveLength(128);
        expect(retired.reads.get('machine') ?? 0).toBe(0);
    }, 120_000);
});

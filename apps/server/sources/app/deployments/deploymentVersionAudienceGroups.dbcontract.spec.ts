import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { db, initDbMysql, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';

import { copyDeploymentVersionAudienceGroupsInTx } from './deploymentVersionLifecycle';

let sqlite: LightSqliteHarness | undefined;
beforeAll(async () => {
    const provider = process.env.HAPPIER_DB_PROVIDER;
    if (provider === 'postgres' || provider === 'mysql') {
        const testUrl = process.env[provider === 'postgres' ? 'HAPPIER_TEST_POSTGRES_DATABASE_URL' : 'HAPPIER_TEST_MYSQL_DATABASE_URL'];
        if (!testUrl || testUrl !== process.env.DATABASE_URL) throw new Error('Disposable database required');
        if (provider === 'postgres') initDbPostgres();
        else await initDbMysql();
        await db.$connect();
    } else sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-audience-groups-' });
}, 120_000);
afterAll(async () => { if (sqlite) await sqlite.close(); else await db.$disconnect(); });

it('copies the chosen group names and keeps the names the other Environment already knows', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const project = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
        serverId: `srv_${'e'.repeat(32)}`, requestKey: randomUUID(), name: 'Audience names', audience: [],
    }));
    if (!project.ok) throw new Error(project.error);
    const createEnvironment = () => db.deploymentEnvironment.create({ data: {
        projectSourceId: project.source.id, createdByAccountId: owner.id,
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', contentHeaderVersion: 1, contentBodyVersion: 1,
    } });
    const [source, target] = [await createEnvironment(), await createEnvironment()];
    await db.deploymentVersionAudienceGroup.createMany({ data: [
        ...['members', 'press', 'trade'].map(id => ({ environmentId: source.id, id, name: `Source ${id}` })),
        { environmentId: target.id, id: 'press', name: 'Target press' },
    ] });
    const names = async () => (await db.deploymentVersionAudienceGroup.findMany({
        where: { environmentId: target.id }, orderBy: { id: 'asc' }, select: { id: true, name: true },
    })).map(group => `${group.id}: ${group.name}`);

    await inTx(tx => copyDeploymentVersionAudienceGroupsInTx(tx, source.id, target.id, ['members', 'press', 'unknown']));
    expect(await names()).toEqual(['members: Source members', 'press: Target press']);
    await inTx(tx => copyDeploymentVersionAudienceGroupsInTx(tx, source.id, target.id));
    expect(await names()).toEqual(['members: Source members', 'press: Target press', 'trade: Source trade']);
});

import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, getDbProviderFromEnv, initDbMysql, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { listTeamsForActorInTx } from '@/app/teams/queries';
import { createProjectSourceInTx, readAdmittedProjectRepositorySetterAccountIdsInTx, readProjectSourceInTx, updateProjectSourceInTx, listProjectSourcesInTx } from './projectSourceService';
import { readProjectSourceDirectContentIdsInTx } from './projectSourceQuery';
import { runPostgresMigrationDeploy } from '../../../../scripts/migrate.full.deploy';
import { runMysqlMigrationDeployMain } from '../../../../scripts/migrate.mysql.deploy';

const provider = getDbProviderFromEnv(process.env, 'postgres');
const repository = { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'acme/retained', cloneUrl: 'https://github.com/acme/retained.git' }, protocol: 'https' };

describe.skipIf(provider !== 'postgres' && provider !== 'mysql')('Source owner provider storage', () => {
    let connected = false;
    beforeAll(async () => {
        const testUrl = provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID || !testUrl || process.env.DATABASE_URL !== testUrl) {
            throw new Error('Run with the disposable provider DB-contract harness');
        }
        if (provider === 'mysql') await initDbMysql();
        else initDbPostgres();
        await db.$connect();
        connected = true;
    });
    afterAll(async () => { if (connected) await db.$disconnect(); });

    it.skipIf(provider !== 'postgres')('uses one native Source presence statement for PostgreSQL directory pages of 1, 11 and 100 Teams', async () => {
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teams = Array.from({ length: 100 }, (_, index) => ({
            id: crypto.randomUUID(), name: `Directory ${String(index).padStart(3, '0')}`,
        }));
        await db.team.createMany({ data: teams });
        await db.teamMembership.createMany({ data: teams.map(({ id }) => ({
            accountId: viewer.id, teamId: id, role: 'member' as const,
        })) });
        const source = await db.projectSource.create({ data: {
            name: 'Visible directory Source', createdByAccountId: viewer.id,
            owner: { kind: 'team', teamId: teams[0]!.id }, attachments: [], audience: [], repository,
        } });
        try {
            for (const limit of [1, 11, 100]) {
                const bindings: number[] = [];
                const page = await inTx(tx => listTeamsForActorInTx(new Proxy(tx, { get(target, property, receiver) {
                    const value = Reflect.get(target, property, receiver);
                    if (property === '$queryRaw' && typeof value === 'function') return (...args: unknown[]) => {
                        const statement = args[0] as Prisma.Sql;
                        if (statement.sql?.includes('ProjectSource')) bindings.push(statement.values.length);
                        return Reflect.apply(value, target, args);
                    };
                    return typeof value === 'function' ? value.bind(target) : value;
                } }), { actorAccountId: viewer.id, v: 1, scope: 'member', archived: 'active', limit }));
                if (!page.ok) throw new Error(page.error);
                expect(page.page.items).toHaveLength(limit);
                expect(page.page.items.filter(row => row.hasSetup).map(row => row.id)).toEqual([teams[0]!.id]);
                expect(bindings).toHaveLength(1);
                console.info('hasSetup PostgreSQL', { teams: limit, bindings });
            }
        } finally {
            await db.projectSource.delete({ where: { id: source.id } });
            await db.team.deleteMany({ where: { id: { in: teams.map(({ id }) => id) } } });
        }
    });

    it('projects one shared Source onto both Teams while hiding a Group the viewer cannot read', async () => {
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const author = await db.account.create({ data: { encryptionMode: 'plain' } });
        const [owner, direct, groupOnly] = await Promise.all(['Source owner', 'Direct grant', 'Group only']
            .map(name => db.team.create({ data: { name } })));
        await db.teamMembership.createMany({ data: [owner, direct, groupOnly]
            .map(team => ({ accountId: viewer.id, teamId: team.id, role: 'member' as const })) });
        const hidden = await db.teamGroup.create({ data: { name: 'Other Group', teamId: groupOnly.id } });
        const source = await db.projectSource.create({ data: { name: 'Shared Source', createdByAccountId: author.id,
            owner: { kind: 'team', teamId: owner.id }, attachments: [], audience: [
                { principal: { kind: 'team', teamId: direct.id }, level: 'view' },
                { principal: { kind: 'group', teamId: groupOnly.id, groupId: hidden.id }, level: 'view' },
            ] } });

        try {
            const page = await inTx(tx => listTeamsForActorInTx(tx, {
                actorAccountId: viewer.id, v: 1, scope: 'member', archived: 'active',
            }));
            if (!page.ok) throw new Error(page.error);
            expect(Object.fromEntries(page.page.items.map(({ id, hasSetup }) => [id, hasSetup])))
                .toEqual({ [owner.id]: true, [direct.id]: true, [groupOnly.id]: false });
        } finally {
            await db.projectSource.delete({ where: { id: source.id } });
        }
    });

    it('creates, attaches and clears a repository with real SQL null, then preserves rows across two canonical deploys', async () => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const input = { serverId: 'home', requestKey: crypto.randomUUID(), name: 'Stored provider app' };
        const created = await inTx(tx => createProjectSourceInTx(tx, creator.id, input));
        expect(created).toMatchObject({ ok: true });
        if (!created.ok) throw new Error(created.error);
        expect(created.source).not.toHaveProperty('repository');
        const quote = (name: string) => provider === 'mysql' ? `\`${name}\`` : `"${name}"`;
        const assertSqlNull = async () => {
            const rows = await db.$queryRawUnsafe<Array<{ absent: number | bigint }>>(
                `SELECT COUNT(*) AS ${quote('absent')} FROM ${quote('ProjectSource')} WHERE ${quote('id')} = ${provider === 'mysql' ? '?' : '$1'} AND ${quote('repository')} IS NULL`, created.source.id);
            expect(Number(rows[0]?.absent)).toBe(1);
        };
        await assertSqlNull();
        expect(await inTx(tx => listProjectSourcesInTx(tx, creator.id, { serverId: 'home', query: input.name })))
            .toMatchObject({ ok: true, sources: [{ id: created.source.id }] });
        const attached = await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: created.source.revision, patch: { repository } }));
        expect(attached).toMatchObject({ ok: true, source: { repository } });
        if (!attached.ok) throw new Error(attached.error);
        const cleared = await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: attached.source.revision, patch: { repository: null } }));
        expect(cleared).toMatchObject({ ok: true, source: { revision: attached.source.revision + 1 } });
        if (!cleared.ok) throw new Error(cleared.error);
        expect(cleared.source).not.toHaveProperty('repository');
        await assertSqlNull();
        expect(await inTx(tx => createProjectSourceInTx(tx, creator.id, input))).toEqual(cleared);
        expect(await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: attached.source.revision, patch: { repository } })))
            .toMatchObject({ ok: false, error: 'source_conflict' });
        const count = await db.projectSource.count();
        for (let pass = 0; pass < 2; pass++) {
            if (provider === 'mysql') await runMysqlMigrationDeployMain();
            else await runPostgresMigrationDeploy(process.env);
        }
        expect(await db.projectSource.count()).toBe(count);
        expect(await inTx(tx => readProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id }))).toEqual(cleared);
        await assertSqlNull();
        await db.projectSource.delete({ where: { id: created.source.id } });
    });

    it('finds who chose the repository for people with access and keeps the Source after that Account is deleted', async () => {
        const account = () => db.account.create({ data: { encryptionMode: 'plain' } });
        const [creator, setter, member, outsider] = await Promise.all([account(), account(), account(), account()]);
        const team = await db.team.create({ data: { name: 'Repository setter' } });
        await db.teamMembership.createMany({ data: ([[creator, 'owner'], [setter, 'owner'], [member, 'member']] as const)
            .map(([{ id: accountId }, role]) => ({ teamId: team.id, accountId, role })) });
        const created = await inTx(tx => createProjectSourceInTx(tx, creator.id, { serverId: 'home', requestKey: crypto.randomUUID(),
            name: 'Chosen repository', owner: { kind: 'team', teamId: team.id }, audience: [] }));
        if (!created.ok) throw new Error(created.error);
        try {
            expect(await inTx(tx => updateProjectSourceInTx(tx, setter.id, { serverId: 'home', sourceId: created.source.id,
                expectedRevision: created.source.revision,
                patch: { repository: { ...repository, repository: { nameWithOwner: 'Acme/Chosen', cloneUrl: 'https://github.com/Acme/Chosen.git' } } } })))
                .toMatchObject({ ok: true });
            const identity = { kind: 'github', deployment: 'https://github.com', repository: 'acme/chosen' } as const;
            const settersFor = (accountId: string) => inTx(tx => readAdmittedProjectRepositorySetterAccountIdsInTx(tx, accountId, identity, {}));
            expect(await settersFor(member.id)).toEqual([setter.id]);
            expect(await settersFor(outsider.id)).toEqual([]);
            await db.account.delete({ where: { id: setter.id } });
            expect(await db.projectSource.findUniqueOrThrow({ where: { id: created.source.id } }))
                .toMatchObject({ repositorySetByAccountId: null, deletedAt: null, createdByAccountId: creator.id });
            expect(await settersFor(member.id)).toEqual([]);
        } finally {
            await db.projectSource.delete({ where: { id: created.source.id } });
        }
    });

    it('finds the Sources that carry a setup or telemetry collector pins', async () => {
        const author = await db.account.create({ data: { encryptionMode: 'plain' } });
        const setup = { purpose: 'setup', ref: { kind: 'doc', artifactId: 'setup-content' }, contentRevision: { headerVersion: 1, bodyVersion: 1 } };
        const pins = (contentArtifactId: string) => ({ v: 1, items: [],
            telemetryCollectorGrant: { contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const create = (name: string, attachments: Prisma.InputJsonValue) => db.projectSource.create({ data: { name, createdByAccountId: author.id,
            owner: { kind: 'account', accountId: author.id }, audience: [], attachments, repository } });
        const [setupSource, pinSource, bothSource, ...others] = await Promise.all([create('Setup', [setup]), create('Pins', pins('pin-content')),
            create('Both', { ...pins('pin-content'), items: [setup] }), create('Other pins', pins('other-content')), create('Empty', [])]);
        try {
            const find = async (ids: string[]) => new Set(await inTx(tx => readProjectSourceDirectContentIdsInTx(tx, ids)));
            await expect(find(['setup-content'])).resolves.toEqual(new Set([setupSource.id, bothSource.id]));
            await expect(find(['pin-content'])).resolves.toEqual(new Set([pinSource.id, bothSource.id]));
            await expect(find(['missing-content'])).resolves.toEqual(new Set());
        } finally {
            await db.projectSource.deleteMany({ where: { id: { in: [setupSource, pinSource, bothSource, ...others].map(({ id }) => id) } } });
        }
    });

    it('admits explicit Team ownership without audience inference and rejects stale or unadmitted owner changes', async () => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Workload owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: creator.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const owner = { kind: 'team', teamId: team.id };
        const input = { serverId: 'home', requestKey: crypto.randomUUID(), name: 'Explicit Team', repository, owner, audience: [] };
        const created = await inTx(tx => createProjectSourceInTx(tx, creator.id, input));
        expect(created).toMatchObject({ ok: true, source: { owner, audience: [] } });
        if (!created.ok) throw new Error(created.error);
        expect(await inTx(tx => createProjectSourceInTx(tx, creator.id, input))).toEqual(created);
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, { serverId: 'home', sourceId: created.source.id })))
            .toMatchObject({ ok: true, canManage: false, source: { owner } });
        expect(await inTx(tx => updateProjectSourceInTx(tx, member.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: created.source.revision, patch: { owner: { kind: 'account', accountId: member.id } } })))
            .toEqual({ ok: false, error: 'source_access_denied' });
        const updated = await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: created.source.revision, patch: { name: 'Current Team' } }));
        expect(updated).toMatchObject({ ok: true });
        expect(await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: created.source.revision, patch: { owner: { kind: 'account', accountId: creator.id } } })))
            .toMatchObject({ ok: false, error: 'source_conflict' });
    });
});

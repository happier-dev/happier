import { randomUUID } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import type { Prisma } from '@prisma/client';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { db, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import * as clientConstruction from '@/storage/prismaClientConstruction';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { listArtifactHeaderPageForCaller } from './artifactAccessService';

const provider = process.env.HAPPIER_TEST_MYSQL_DATABASE_URL ? 'mysql'
    : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL ? 'postgres' : 'sqlite';
const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
const boundValues = (value: unknown): number => Array.isArray(value) ? value.reduce<number>((sum, item) => sum + boundValues(item), 0)
    : value !== null && typeof value === 'object' && !(value instanceof Date) && !(value instanceof Uint8Array)
        ? Object.values(value).reduce<number>((sum, item) => sum + boundValues(item), 0)
        : typeof value === 'boolean' ? 0 : 1;
const transferredBytes = (value: unknown) => {
    let total = 0;
    JSON.stringify(value, (_key, item: unknown) => {
        if (item instanceof Uint8Array) { total += item.byteLength; return undefined; }
        if (typeof item === 'string') total += item.length;
        if (typeof item === 'bigint') return item.toString();
        return item;
    });
    return total;
};

/**
 * Cost contract of one shared-Artifact list page: what the page reads and binds is
 * bounded by the page, never by how many Artifacts every grant arm shares with the reader.
 */
describe(`shared Artifact list page cost (${provider})`, () => {
    it('reads one kind-filtered page without materializing every received grant', async () => {
        if (provider !== 'sqlite') {
            const url = provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
            if (process.env.DATABASE_URL !== url) throw new Error('Use the disposable DB-contract harness');
            if (provider === 'mysql') await initDbMysql(); else initDbPostgres();
            await db.$connect();
        }
        const harness = provider !== 'sqlite' ? { close: shutdownDbClient } : await createLightSqliteHarness({ tempDirPrefix: 'artifact-list-cost-',
            initAuth: false, env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' } });
        const plainAtRest = process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST;
        process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = 'none';
        const client = await createDbMaintenanceClient(provider, undefined, { log: [{ emit: 'event', level: 'query' }] });
        type Phase = 'snapshot' | 'positions' | 'projection' | 'coverage';
        let phase: Phase = 'snapshot';
        const statements: Array<{ query: string; params: string; duration: number; phase: Phase }> = [];
        const observeStatements = (observed: typeof db) => onDbClientQuery(observed, event => statements.push({ ...event,
            phase: /^\s*(?:SELECT|WITH)\b/i.test(event.query) ? phase : 'snapshot' }));
        // SQLite captures on its own lazy snapshot client, outside the primary transaction proxy.
        // Only enable logging on the real SQLite driver boundary.
        const createGeneratedClient = clientConstruction.createGeneratedPrismaClient;
        const sqliteReader = provider === 'sqlite' ? vi.spyOn(clientConstruction, 'createGeneratedPrismaClient')
            .mockImplementation(async (provider, url, options) => {
                const connected = await createGeneratedClient(provider, url, { ...options, log: [{ emit: 'event', level: 'query' }] });
                observeStatements(connected.client);
                return connected;
            }) : null;
        if (provider !== 'sqlite') observeStatements(client);
        const originalTransaction = db.$transaction;
        try {
            const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const team = await db.team.create({ data: { name: 'Shared inventory' } });
            const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Readers') } });
            await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true } });
            const template = (accountId: string, kind: string, updatedAt: Date) => ({ accountId, header: bytes({ kind }), kind: deriveArtifactStoredKindV1({ kind }),
                body: bytes({ body: 'private' }), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                headerVersion: 1, bodyVersion: 1, id: randomUUID(), updatedAt });
            const arms = ['account', 'team', 'group'] as const;
            const grant = (artifactId: string, arm: typeof arms[number]): Prisma.ArtifactGrantCreateManyInput => ({ artifactId, principalKind: arm,
                accessLevel: 'view', createdByAccountId: owner.id, ...(arm === 'account' ? { accountId: reader.id }
                    : arm === 'team' ? { teamId: team.id } : { teamGroupId: group.id }) });
            // The demanded rows are the oldest, so the page must look past every newer unrelated share.
            const wanted = [
                template(owner.id, 'cost.wanted.v1', new Date(1000)),
                template(owner.id, 'cost.wanted.v1', new Date(2000)),
                template(owner.id, 'cost.wanted.v1', new Date(3000)),
                template(reader.id, 'cost.wanted.v1', new Date(1500)),
            ];
            await db.artifact.createMany({ data: wanted });
            await db.artifactGrant.createMany({ data: [grant(wanted[0]!.id, 'account'), grant(wanted[1]!.id, 'team'), grant(wanted[2]!.id, 'group')] });
            const legacy = [reader.id, owner.id, owner.id, owner.id].map(accountId => ({
                ...template(accountId, 'cost.legacy.v1', new Date(0)), kind: null,
            }));
            // One row qualifies via all three arms and another only via the group. The
            // ungranted row and a retired row with a direct grant are outside coverage.
            const retired = { ...template(owner.id, 'cost.retired.v1', new Date(0)), kind: null, deletedAt: new Date(0) };
            await db.artifact.createMany({ data: [...legacy, retired] });
            await db.artifactGrant.createMany({ data: [...arms.map(arm => grant(legacy[1]!.id, arm)), grant(legacy[2]!.id, 'group'),
                grant(retired.id, 'account')] });
            const expected = [...wanted].sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime()).map(row => row.id);
            db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
                return Reflect.apply(client.$transaction, client, args);
            } });
            const unrelated = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.artifact.createMany({ data: Array.from({ length: 2500 }, (_, index) =>
                template(unrelated.id, 'cost.wanted.v1', new Date(5000 + index))) });
            const scales = (process.env.HAPPIER_ARTIFACT_LIST_COST_SCALES ?? '300,1500').split(',').map(Number);
            const measured: Array<{ shared: number; failed: string | null; statements: number; maxParams: number; paramChars: number;
                requests: number; maxRequestValues: number; grantRows: number; artifactRows: number; resultBytes: number; elapsedMs: number;
                phases: Record<Phase, { statements: number; driverMs: number; rows: number; resultBytes: number }> }> = [];
            let shared = 0;
            let coverageStatements: typeof statements = [];
            let artifactStatements: typeof statements = [];
            for (const scale of scales) {
                const noise = Array.from({ length: scale - shared }, (_, index) => ({
                    ...template(owner.id, 'cost.noise.v1', new Date(10_000 + shared + index)),
                    ...((shared + index) % 5 === 0 ? { kind: null } : {}),
                }));
                for (let offset = 0; offset < noise.length; offset += 2000) {
                    const chunk = noise.slice(offset, offset + 2000);
                    await db.artifact.createMany({ data: chunk });
                    await db.artifactGrant.createMany({ data: chunk.map((row, index) => grant(row.id, arms[(shared + offset + index) % 3]!)) });
                }
                shared = scale;
                for (const pass of ['warm', 'measured'] as const) {
                    statements.length = 0;
                    phase = 'snapshot';
                    const reads = { requests: 0, maxRequestValues: 0, grantRows: 0, artifactRows: 0, resultBytes: 0 };
                    const phases = { snapshot: { statements: 0, driverMs: 0, rows: 0, resultBytes: 0 },
                        positions: { statements: 0, driverMs: 0, rows: 0, resultBytes: 0 },
                        projection: { statements: 0, driverMs: 0, rows: 0, resultBytes: 0 },
                        coverage: { statements: 0, driverMs: 0, rows: 0, resultBytes: 0 } };
                    const stop = observePrismaRequests(db, { before: ({ action, model, args }) => {
                        if (model === 'Artifact' && action === 'findMany' && args && typeof args === 'object' && 'select' in args
                            && args.select && typeof args.select === 'object') {
                            phase = 'header' in args.select ? 'projection' : 'updatedAt' in args.select ? 'positions' : 'coverage';
                        } else if ((model === 'Artifact' && action === 'aggregate') || (action === 'queryRaw' && args && typeof args === 'object'
                            && 'query' in args && typeof args.query === 'string' && /COUNT\(/i.test(args.query))) phase = 'coverage';
                    }, after: (request, result) => {
                        reads.requests++;
                        reads.maxRequestValues = Math.max(reads.maxRequestValues, boundValues(request.args));
                        const rows = Array.isArray(result) ? result.length : result ? 1 : 0;
                        if (request.model === 'ArtifactGrant') reads.grantRows += rows;
                        if (request.model === 'Artifact') reads.artifactRows += rows;
                        const bytes = transferredBytes(result);
                        reads.resultBytes += bytes;
                        phases[phase].rows += rows;
                        phases[phase].resultBytes += bytes;
                    } });
                    const started = performance.now();
                    let page: Awaited<ReturnType<typeof listArtifactHeaderPageForCaller>> | Error;
                    try {
                        page = await listArtifactHeaderPageForCaller({ actorAccountId: reader.id, cursor: null, limit: 50, kinds: ['cost.wanted.v1'] });
                    } catch (error) {
                        page = error instanceof Error ? error : new Error(String(error));
                    } finally { stop(); }
                    const elapsedMs = performance.now() - started;
                    if (!(page instanceof Error)) {
                        expect(page.items.map(item => item.id)).toEqual(expected);
                        expect(page.coverage).toEqual({ status: 'partial', unclassifiedCount: 3 + Math.ceil(scale / 5),
                            reason: 'unclassified_legacy_rows' });
                    }
                    if (pass === 'warm') continue;
                    artifactStatements = statements.filter(statement => /\bFROM\s+(?:"main"\.)?"Artifact"/i.test(statement.query));
                    coverageStatements = statements.filter(statement => statement.phase === 'coverage');
                    for (const statement of statements) {
                        phases[statement.phase].statements++;
                        phases[statement.phase].driverMs += statement.duration;
                    }
                    measured.push({ shared: scale, failed: page instanceof Error ? page.message.split('\n').filter(Boolean).at(-1)! : null,
                        statements: statements.length,
                        maxParams: Math.max(0, ...statements.map(statement => (JSON.parse(statement.params) as unknown[]).length)),
                        paramChars: statements.reduce((sum, statement) => sum + statement.params.length, 0),
                        ...reads, phases, elapsedMs: Math.round(elapsedMs * 10) / 10 });
                }
            }
            if (provider === 'sqlite') {
                expect(artifactStatements.length).toBeGreaterThan(0);
                const scans: string[] = [];
                for (const statement of artifactStatements) {
                    const parameters: unknown = JSON.parse(statement.params);
                    if (!Array.isArray(parameters)) throw new Error('Expected bound Artifact parameters');
                    const rows = await client.$queryRawUnsafe<Array<{ detail: string }>>(
                        `EXPLAIN QUERY PLAN ${statement.query}`, ...parameters);
                    scans.push(...rows.map(row => row.detail).filter(detail =>
                        /\bSCAN (?:main\.|"main"\.)?(?:Artifact|a)(?:\s|$)/i.test(detail)));
                }
                expect(scans).toEqual([]);
            }
            console.info(`artifact list page cost ${provider} ${JSON.stringify(measured)}`);
            if (process.env.HAPPIER_ARTIFACT_LIST_COST_EXPLAIN === '1') {
                const explain = provider === 'postgres' ? 'EXPLAIN (FORMAT JSON)' : provider === 'mysql' ? 'EXPLAIN FORMAT=JSON' : 'EXPLAIN QUERY PLAN';
                for (const statement of coverageStatements) {
                    const parameters: unknown = JSON.parse(statement.params);
                    if (!Array.isArray(parameters)) throw new Error('Expected bound coverage parameters');
                    const plan: unknown = await client.$queryRawUnsafe(`${explain} ${statement.query}`, ...parameters);
                    console.info(`artifact coverage plan ${provider} ${JSON.stringify(plan, (_key, value: unknown) =>
                        typeof value === 'bigint' ? Number(value) : value)}`);
                }
            }
            // Same operations, statements and binds at every inventory size; grant rows never reach the app server.
            expect(measured.filter(row => row.failed !== null)).toEqual([]);
            const shape = (row: typeof measured[number]) => ({ requests: row.requests, maxRequestValues: row.maxRequestValues,
                statements: row.statements, maxParams: row.maxParams, grantRows: row.grantRows });
            const [first, ...rest] = measured;
            for (const row of rest) expect(shape(row)).toEqual(shape(first!));
            expect(first!.grantRows).toBe(0);
            for (const row of measured) {
                expect.soft(row.phases.coverage.statements, `${row.shared} shared rows: coverage SQL statements`).toBe(1);
                expect.soft(row.phases.coverage.rows, `${row.shared} shared rows: coverage results`).toBe(1);
            }
            const anotherOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const otherShared = { ...template(anotherOwner.id, 'cost.legacy.v1', new Date(0)), kind: 'other' };
            await db.artifact.create({ data: otherShared });
            await db.artifactGrant.create({ data: grant(otherShared.id, 'account') });
            const readAtEnd = (scope: { audience?: 'received'; ownerAccountId?: string }) => listArtifactHeaderPageForCaller({
                ...scope, actorAccountId: reader.id, kinds: ['cost.wanted.v1'], limit: 50, cursor: { updatedAt: new Date(0), id: '0' },
            });
            await expect(readAtEnd({ audience: 'received', ownerAccountId: owner.id })).resolves.toMatchObject({
                items: [], coverage: { unclassifiedCount: 2 + Math.ceil(shared / 5) },
            });
            await expect(readAtEnd({ audience: 'received' })).resolves.toMatchObject({
                items: [], coverage: { unclassifiedCount: 3 + Math.ceil(shared / 5) },
            });
            await expect(readAtEnd({ ownerAccountId: reader.id })).resolves.toMatchObject({
                items: [], coverage: { unclassifiedCount: 1 },
            });
        } finally {
            sqliteReader?.mockRestore();
            db.$transaction = originalTransaction;
            if (plainAtRest === undefined) delete process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST;
            else process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = plainAtRest;
            await client.$disconnect();
            await harness.close();
        }
    }, 600_000);
});


describe('owned Artifact list page cost (SQLite)', () => {
    it.skipIf(provider !== 'sqlite')('seeks to a middle cursor without sorting all eligible owned rows', async () => {
        const harness = await createLightSqliteHarness({ tempDirPrefix: 'owned-artifact-list-cost-', initAuth: false });
        const writer = new DatabaseSync(harness.dbPath);
        const prepare = DatabaseSync.prototype.prepare;
        const observed: Array<{ rows: number; steps: number; plan: string[] }> = [];
        const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql) {
            const statement = prepare.call(this, sql);
            if (!/^SELECT\b/i.test(sql.trim()) || !sql.includes('`main`.`Artifact`') || !/ORDER BY/i.test(sql)) return statement;
            const all = statement.all.bind(statement);
            statement.all = (...args: SQLInputValue[] | [Record<string, SQLInputValue>, ...SQLInputValue[]]) => {
                const rows = Reflect.apply(all, statement, args) as ReturnType<typeof statement.all>;
                const stat: unknown = Reflect.get(statement, 'stat');
                const steps: unknown = typeof stat === 'function' ? Reflect.apply(stat, statement, ['vmStep']) : 0;
                const explain = prepare.call(writer, 'EXPLAIN QUERY PLAN ' + sql);
                const plan = (Reflect.apply(explain.all, explain, args) as ReturnType<typeof explain.all>)
                    .map(row => String(row.detail));
                observed.push({ rows: rows.length, steps: typeof steps === 'number' ? steps : 0, plan });
                return rows;
            };
            return statement;
        });
        try {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const insert = writer.prepare(`INSERT INTO Artifact
                (id, accountId, kind, header, body, dataEncryptionKey, headerVersion, bodyVersion, createdAt, updatedAt)
                VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`);
            const kind = 'cost.owned.v1';
            const header = bytes({ kind });
            const body = bytes({ body: 'fixture' });
            const key = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
            const put = (id: string, at: number) => insert.run(id, owner.id, kind, header, body, key, at, at);
            const growAccount = (from: number, to: number) => {
                writer.exec('BEGIN');
                for (let i = from; i < to; i++) {
                    put(`new-${i}`, 101_000 + i);
                    put(`old-${i}`, 99_000 - i);
                }
                writer.exec('COMMIT');
                writer.exec('ANALYZE');
            };
            put('same-time-z', 100_002);
            put('same-time-m', 100_002);
            put('same-time-a', 100_002);
            put('older', 100_001);
            const readPage = async () => {
                observed.length = 0;
                const page = await listArtifactHeaderPageForCaller({ actorAccountId: owner.id,
                    cursor: { updatedAt: new Date(100_002), id: 'same-time-m' }, limit: 2 });
                expect(page.items.map(row => row.id)).toEqual(['same-time-a', 'older']);
                expect(observed.length).toBeGreaterThan(0);
                return {
                    rows: observed.reduce((total, statement) => total + statement.rows, 0),
                    steps: observed.reduce((total, statement) => total + statement.steps, 0),
                    plan: observed.flatMap(statement => statement.plan),
                };
            };
            growAccount(0, 1298);
            const small = await readPage();
            growAccount(1298, 39_998);
            const large = await readPage();
            expect(large.rows).toBe(small.rows);
            expect(large.steps).toBe(small.steps);
            for (const page of [small, large]) {
                expect(page.plan).toEqual(expect.arrayContaining([expect.stringMatching(/Artifact_accountId_updatedAt_idx.*accountId=\?.*updatedAt[<=>]/)]));
                expect(page.plan).not.toContain('MULTI-INDEX OR');
                expect(page.plan).not.toContain('USE TEMP B-TREE FOR ORDER BY');
            }
        } finally {
            spy.mockRestore();
            writer.close();
            await harness.close();
        }
    });
});

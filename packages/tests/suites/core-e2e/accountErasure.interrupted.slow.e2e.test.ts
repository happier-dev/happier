// @happier-test-required-tools docker
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createTestAuth, createTestAccountRecoveryAuth } from '../../src/testkit/auth';
import { applyEnvOverrides } from '../../src/testkit/env';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { waitFor } from '../../src/testkit/timing';

// The Server keeps its own compiler alias program; only this structural port crosses it.
const serverDbPath = '../../../../apps/server/sources/storage/db';
type Count = Readonly<{ count(args: Readonly<{ where: Readonly<Record<string, unknown>> }>): Promise<number> }>;
type CreateMany = Readonly<{ createMany(args: Readonly<{ data: readonly Readonly<Record<string, unknown>>[] }>): Promise<unknown> }>;
type RawQuery = Readonly<{ $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number> }>;
type AccountLookup = Readonly<{ where: Readonly<{ id: string }>; select: Readonly<{ id?: true; status?: true }> }>;
const { db, initDbPostgres, shutdownDbClient } = await import(serverDbPath) as {
  initDbPostgres(): void;
  shutdownDbClient(): Promise<void>;
  db: RawQuery & Readonly<{
    $connect(): Promise<void>;
    $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
    $queryRawUnsafe<T>(query: string, ...values: unknown[]): Promise<T>;
    $transaction<T>(run: (tx: RawQuery & Readonly<{ accountChange: Count }>) => Promise<T>): Promise<T>;
    account: Readonly<{
      create(args: Readonly<{ data: Readonly<{ encryptionMode: 'plain' }> }>): Promise<Readonly<{ id: string }>>;
      findUnique(args: AccountLookup): Promise<unknown>;
      findUniqueOrThrow(args: AccountLookup): Promise<unknown>;
    }>;
    accountChange: Count;
    artifact: Count & CreateMany;
    machine: Count & CreateMany;
    session: CreateMany;
    sessionMessage: Count & CreateMany;
    simpleCache: Count;
    usageEvent: CreateMany;
  }>;
};

const retainedChanges = 300_000;
/** The Server's default database transaction limit. */
const transactionLimitMs = 15_000;

/** Every row that names the Account in any `accountId`-like column of any table. */
async function readRowsNaming(accountId: string): Promise<Record<string, number>> {
  const columns = await db.$queryRaw<Array<{ table: string; column: string }>>`
    SELECT c.table_name AS "table", c.column_name AS "column" FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.data_type IN ('text', 'character varying')
      AND (c.column_name ILIKE '%accountid' OR c.column_name ILIKE '%userid')`;
  const found: Record<string, number> = {};
  for (const { table, column } of columns) {
    const [row] = await db.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM "${table}" WHERE "${column}" = $1`, accountId);
    if (row!.count > 0) found[`${table}.${column}`] = row!.count;
  }
  return found;
}

it('finishes erasing a large Account after the Server is killed halfway and started again', async () => {
  const testDir = await mkdtemp(join(tmpdir(), 'account-erasure-interrupted-'));
  const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  const databaseUrl = postgres.homeDatabaseUrl;
  const serverOptions = { testDir, dbProvider: 'postgres' as const, extraEnv: { DATABASE_URL: databaseUrl } };
  const restoreEnv = applyEnvOverrides({ HAPPIER_DB_PROVIDER: 'postgres', HAPPY_DB_PROVIDER: 'postgres', DATABASE_URL: databaseUrl });
  let server = await startServerLight(serverOptions);
  try {
    initDbPostgres();
    await db.$connect();
    // Without these indexes each deleted row reads the Home's whole change history, as on a
    // Home that is slow for any other reason. It keeps the erasure busy long enough to interrupt.
    await db.$executeRaw`DROP INDEX IF EXISTS "AccountChange_artifactId_idx", "AccountChange_machineId_idx"`;

    const person = await createTestAuth(server.baseUrl);
    const accountId = readAccountIdFromToken(person.token)!;
    const bystander = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.$executeRaw`
      INSERT INTO "AccountChange" ("accountId", "kind", "entityId", "cursor", "changedAt")
      SELECT ${bystander.id}, 'account', 'retained-' || n, n, now() FROM generate_series(1, ${retainedChanges}::int) AS n`;
    const scans: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const started = performance.now();
      await db.$transaction(async tx => {
        await tx.$executeRaw`SET LOCAL max_parallel_workers_per_gather = 0`;
        await tx.accountChange.count({ where: { artifactId: 'absent' } });
      });
      scans.push(performance.now() - started);
    }
    // Together about twice what one transaction could delete on this worker, and never under 600 of each.
    const each = Math.max(600, Math.ceil(transactionLimitMs / Math.min(...scans)));
    await db.artifact.createMany({ data: Array.from({ length: each }, () => ({ id: randomUUID(), accountId,
      header: new Uint8Array([1]), body: new Uint8Array([1]), dataEncryptionKey: new Uint8Array([1]) })) });
    await db.machine.createMany({ data: Array.from({ length: each }, () => ({ id: randomUUID(), accountId, metadata: '{}' })) });
    const sessionIds = Array.from({ length: 100 }, () => randomUUID());
    await db.session.createMany({ data: sessionIds.map(id => ({ id, accountId, tag: id, metadata: '{}' })) });
    await db.sessionMessage.createMany({ data: sessionIds.flatMap(sessionId => [1, 2, 3].map(seq => ({ sessionId, seq,
      content: { t: 'encrypted', c: 'AA==' } }))) });
    await db.usageEvent.createMany({ data: sessionIds.flatMap(sessionId => [1, 2, 3].map(() => ({ accountId, sessionId,
      observedAt: new Date(), agentId: 'codex', source: 'runtime', scope: 'turn_delta', totalTokens: 1 }))) });

    const readProfile = () => fetch(`${server.baseUrl}/v1/account/profile`, { headers: { authorization: `Bearer ${person.token}` } });
    expect((await readProfile()).status, 'The person is signed in before the erasure').toBe(200);
    const readLeft = async () => await db.artifact.count({ where: { accountId } }) + await db.machine.count({ where: { accountId } });
    const seeded = await readLeft();

    const startedAt = performance.now();
    const request = fetch(`${server.baseUrl}/v1/auth/account/delete`, { method: 'POST',
      headers: { authorization: `Bearer ${person.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ confirmation: 'DELETE', storeCancellationAcknowledged: true }) }).catch(() => null);
    await waitFor(async () => await readLeft() < seeded, { timeoutMs: 60_000, context: 'first committed deletion step' });
    expect((await readProfile()).status, 'The old sign-in ends with the first step').toBe(401);
    await expect(createTestAccountRecoveryAuth(server.baseUrl, person), 'The recovery key cannot sign in again').rejects.toThrow('login failed');

    await server.proc.stop('SIGKILL');
    await request;
    const left = await readLeft();
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(seeded);
    expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { status: true } })).toEqual({ status: 'disabled' });

    // Nobody asks again: the started Server finds the pending request itself.
    const restartedAt = performance.now();
    server = await startServerLight({ ...serverOptions, port: server.port, dataDirMode: 'reuse-existing' });
    expect((await readProfile()).status, 'A restart does not bring the sign-in back').toBe(401);
    await waitFor(async () => await db.account.findUnique({ where: { id: accountId }, select: { id: true } }) === null,
      { timeoutMs: 300_000, intervalMs: 250, context: 'erasure completed by the started Server' });
    console.info('ACCOUNT_ERASURE_INTERRUPTED', JSON.stringify({ seeded, leftAtKill: left,
      killedAfterMs: Math.round(restartedAt - startedAt), finishedAfterRestartMs: Math.round(performance.now() - restartedAt) }));

    await waitFor(async () => await db.simpleCache.count({ where: { key: { endsWith: accountId } } }) === 0,
      { timeoutMs: 30_000, context: 'erasure request cleared' });
    expect(await readRowsNaming(accountId)).toEqual({});
    expect(await db.sessionMessage.count({ where: { sessionId: { in: sessionIds } } })).toBe(0);
    expect(await db.accountChange.count({ where: { accountId: bystander.id } })).toBe(retainedChanges);
  } finally {
    await shutdownDbClient();
    await server.stop();
    await postgres.stop();
    restoreEnv();
  }
});

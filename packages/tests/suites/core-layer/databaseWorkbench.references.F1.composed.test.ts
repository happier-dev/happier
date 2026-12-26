import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';

import {
  DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_DESCRIBE_ACTION_ID_V1, DATABASE_EDITS_APPLY_ACTION_ID_V1,
  DATABASE_RELATIONS_LIST_ACTION_ID_V1, DATABASE_ROWS_EXPORT_ACTION_ID_V1, DATABASE_ROWS_READ_ACTION_ID_V1,
  DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1,
  DATABASE_STATS_READ_ACTION_ID_V1, DATABASE_STRUCTURE_READ_ACTION_ID_V1, type DatabaseActionIdV1,
} from '@happier-dev/database-protocol';
import { DatabaseOperationResultV1Schema, type DatabaseStatementV1, type DatabaseStatsReadV1 } from '@happier-dev/plugin-sdk/database';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import {
  ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1, AccountErasureErrorV1Schema, AccountErasureResponseV1Schema,
} from '@happier-dev/protocol/auth/accountErasure';
import { homeDomainActionTransportV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1, ACTION_OPERATION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ActionOperationCancelV1ResponseSchema, ActionOperationListV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { buildDbContainerPlan, parseDockerPortLine, sanitizeDockerEnv } from '../../scripts/extended-db-docker.plan.mjs';
import { EXTENDED_DB_OWNER_LABEL, extendedDbOwnerToken } from '../../scripts/extended-db-docker.ownership.mjs';
import { waitFor } from '../../src/testkit/timing';
import { incomingForeignKeyNavigation } from '../../../plugins/database-workbench/src/ui/location';
import { startDatabaseWorkbenchInsightsFixture } from '../../src/testkit/databaseWorkbench';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'core' });

type Fixture = Awaited<ReturnType<typeof startDatabaseWorkbenchInsightsFixture>>;
type Engine = 'postgresql' | 'mysql' | 'sqlite';

let sharedFixture: Fixture | undefined;

beforeAll(async () => {
  sharedFixture = await startDatabaseWorkbenchInsightsFixture({ testDir: run.testDir('dbw-references-f1') });
}, 0);

afterAll(async () => {
  const fixture = sharedFixture;
  if (!fixture) return;
  try {
    const headers = { Authorization: `Bearer ${fixture.owner.auth.token}`, 'Content-Type': 'application/json' };
    // The erasure endpoint protects the last Home owner. Its successor only
    // exists in this fixture's disposable Home database, removed by stop().
    const successor = await fixture.createAccount('fixture-successor');
    const accountId = readAccountIdFromToken(successor.auth.token);
    if (!accountId) throw new Error('DBW fixture successor token omitted its Account ID');
    const roleSet = homeDomainActionTransportV1('home.accounts.role.set');
    const promoted = await fetch(new URL(roleSet.path, fixture.server.baseUrl), {
      method: roleSet.method, headers, body: JSON.stringify({ accountId, homeRole: 'owner' }),
    });
    expect(promoted.status, 'DBW disposable Home successor promotion').toBe(200);
    const erase = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, fixture.server.baseUrl), {
      method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
    });
    const outcome: unknown = await erase.json();
    const refusal = AccountErasureErrorV1Schema.safeParse(outcome);
    expect(erase.status, refusal.success ? refusal.data.error : 'DBW disposable Account erasure').toBe(200);
    expect(AccountErasureResponseV1Schema.parse(outcome)).toMatchObject({ status: 'deleted' });
    const profile = await fetch(new URL('/v1/account/profile', fixture.server.baseUrl), { headers });
    expect(profile.status).toBe(401);
    console.info('DBW disposable Account erased and prior token refused');
  } finally {
    await fixture.stop();
  }
}, 0);

async function openTarget(engine: Engine, fixture: Fixture) {
  if (engine === 'postgresql') return {
    target: fixture.targets.selected, schema: 'public', foreignKey: 'dbw_references_f1_fk',
    sql: (statement: string) => fixture.postgres.sql('dbw_selected', statement),
    async stop() {},
  };
  if (engine === 'sqlite') {
    const file = join(fixture.machine.workspaceDir, 'd41.sqlite3');
    const sqlite = openSqliteDatabaseSync(file);
    try {
      const { target } = await fixture.connectDatabase(pathToFileURL(file).href, 'SQLite reference target');
      return {
        target, schema: 'main', foreignKey: 'd41_child_fk_0',
        async sql(statement: string) { sqlite.exec(statement); },
        async stop() { sqlite.close(); await rm(file); },
      };
    } catch (error) {
      sqlite.close();
      await rm(file);
      throw error;
    }
  }

  const exec = promisify(execFile);
  const plan = buildDbContainerPlan({ db: 'mysql', name: `happier-dbw-ledger-${randomUUID()}` });
  const env = sanitizeDockerEnv(process.env);
  const password = randomUUID();
  const rootPassword = randomUUID();
  const mysql = (...args: string[]) => exec('docker', args, { env: { ...env,
    MYSQL_PASSWORD: password, MYSQL_PWD: password, MYSQL_ROOT_PASSWORD: rootPassword,
  } });
  const { stdout } = await mysql('run', '--detach', '--rm', '--label', `${EXTENDED_DB_OWNER_LABEL}=${extendedDbOwnerToken()}`,
    '--name', plan.name, '--publish', plan.ports.publishSpec, '--env', 'MYSQL_DATABASE=dbw_selected', '--env', 'MYSQL_USER=dbw', '--env', 'MYSQL_PASSWORD',
    '--env', 'MYSQL_ROOT_PASSWORD', plan.image, '--innodb-use-native-aio=0');
  const container = stdout.trim();
  const stop = async () => { await mysql('stop', container); };
  const sql = async (statement: string) => (await mysql('exec', '--env', 'MYSQL_PWD', container, 'mysql',
    '--protocol=TCP', '--host=127.0.0.1', '--user=dbw', '--database=dbw_selected',
    '--batch', '--skip-column-names', '-e', statement)).stdout.trim();
  try {
    await waitFor(async () => await sql('SELECT 1') === '1', {
      timeoutMs: 60_000, context: 'DBW disposable MySQL TCP ready',
    }).catch(async error => {
      await mysql('logs', '--tail', '30', container).then(({ stdout, stderr }) => {
        console.error(`DBW disposable MySQL startup logs:\n${stdout}${stderr}`
          .replaceAll(password, '<fixture password>').replaceAll(rootPassword, '<fixture password>'));
      }, logError => console.error('Unable to read disposable MySQL startup logs', logError));
      throw error;
    });
    await exec('docker', ['exec', '--env', 'MYSQL_PWD', container, 'mysql', '--user=root', '-e',
      "GRANT SELECT ON performance_schema.* TO 'dbw'@'%'"], { env: { ...env, MYSQL_PWD: rootPassword } });
    const port = parseDockerPortLine((await mysql('port', container, '3306/tcp')).stdout).port;
    const { target } = await fixture.connectDatabase(`mysql://dbw:${password}@127.0.0.1:${port}/dbw_selected`, 'MySQL reference target');
    return { target, schema: 'dbw_selected', foreignKey: 'dbw_references_f1_fk', sql, stop };
  } catch (error) {
    await stop().catch(stopError => console.error('Unable to stop disposable MySQL after setup failure', stopError));
    throw error;
  }
}

it.each<Engine>(['postgresql', 'mysql', 'sqlite'])('F1 typed reference navigation on %s', async (engine) => {
  const fixture = sharedFixture;
  if (!fixture) throw new Error('DBW reference fixture failed to open');
  const database = await openTarget(engine, fixture);
  onTestFinished(database.stop);
  const { target, schema, foreignKey, sql } = database;
  await sql([
    'CREATE TABLE d41_parent (tenant VARCHAR(40), id bigint, PRIMARY KEY (tenant, id))',
    'CREATE TABLE d41_child (id int PRIMARY KEY, tenant VARCHAR(40), owner_id bigint, CONSTRAINT dbw_references_f1_fk FOREIGN KEY (tenant, owner_id) REFERENCES d41_parent (tenant, id))',
    "INSERT INTO d41_parent VALUES ('alpha', 9007199254740993), ('beta', 9007199254740993)",
    "INSERT INTO d41_child VALUES (1, 'alpha', 9007199254740993), (2, 'beta', 9007199254740993)",
  ].join('; '));
  const relation = { schema, name: 'd41_parent' };
  const arrival = await fixture.executeDatabase(DATABASE_RELATIONS_LIST_ACTION_ID_V1, {
    operation: 'relations.list', target, schema, search: 'd41_parent', page: { rows: 10 },
  });
  if (!arrival.ok) throw new Error(`F1 Browse refused (${arrival.errorCode})`);
  expect(DatabaseOperationResultV1Schema.parse(arrival.result)).toMatchObject({
    ok: true, operation: 'relations.list', relations: [{ relation }],
  });
  const page = { rows: 20 };
  const read = await fixture.executeDatabase(DATABASE_ROWS_READ_ACTION_ID_V1, {
    operation: 'rows.read', target, relation, columns: ['id', 'tenant'], order: [], page,
  });
  expect(read.ok).toBe(true);
  if (!read.ok) throw new Error(`F1 rows control refused (${read.errorCode})`);
  const control = DatabaseOperationResultV1Schema.parse(read.result);
  if (!control.ok || control.operation !== 'rows.read') throw new Error('F1 rows control did not settle');
  const selected = control.result.rows.find(row => row.cells.some(cell => cell.type === 'text' && cell.value === 'alpha'));
  expect(selected).toBeDefined();

  const describe = await fixture.executeDatabase(DATABASE_STRUCTURE_READ_ACTION_ID_V1, {
    operation: 'relation.structure', target, relation,
  });
  expect(describe.ok).toBe(true);
  if (!describe.ok) throw new Error(`F1 Structure refused (${describe.errorCode})`);
  const detail = DatabaseOperationResultV1Schema.parse(describe.result);
  if (!detail.ok || detail.operation !== 'relation.structure') throw new Error('F1 structure did not settle');
  expect(detail.structure.incomingForeignKeys).toEqual([{
    name: foreignKey,
    source: { schema, name: 'd41_child' },
    sourceColumns: ['tenant', 'owner_id'],
    targetColumns: ['tenant', 'id'],
  }]);
  const reference = detail.structure.incomingForeignKeys![0]!;
  const navigation = incomingForeignKeyNavigation({
    targetKey: 'selected', relation, mode: 'data', columns: ['id', 'tenant'], sort: [], page: { ...page, offset: 0 }, fkTrail: [],
  }, reference, control.result.columns.map(column => column.name), selected!.cells);
  if (navigation.status !== 'ready') throw new Error(`F1 incoming reference unavailable (${navigation.reason})`);
  const opened = await fixture.executeDatabase(DATABASE_ROWS_READ_ACTION_ID_V1, {
    operation: 'rows.read', target, relation: navigation.location.relation, columns: ['id'], order: [],
    filter: navigation.location.conditions, page,
  });
  expect(opened.ok).toBe(true);
  if (!opened.ok) throw new Error(`F1 reference read refused (${opened.errorCode})`);
  expect(DatabaseOperationResultV1Schema.parse(opened.result)).toMatchObject({
    ok: true, operation: 'rows.read', result: { rows: [{ cells: [{ type: 'integer', value: '1' }] }] },
  });
  console.info('D41 F1 reference jump passed', engine, fixture.runtime);
  if (engine !== 'postgresql') {
    await exerciseSelectedEngine(fixture, { target, relation, sql }, engine);
  }
});

async function exerciseSelectedEngine(
  fixture: Fixture,
  database: Pick<Awaited<ReturnType<typeof openTarget>>, 'target' | 'sql'> & { relation: { schema: string; name: string } },
  engine: Exclude<Engine, 'postgresql'>,
) {
  const { target, relation, sql } = database;
  async function invoke(action: DatabaseActionIdV1, input: unknown, request?: Parameters<Fixture['executeDatabase']>[2]) {
    const result = await fixture.executeDatabase(action, input, request);
    if (!result.ok) throw new Error(`DBW ${engine} ${action} refused (${result.errorCode})`);
    return result.result;
  }
  async function read(sql: string, request?: Parameters<Fixture['executeDatabase']>[2], parameters: DatabaseStatementV1['parameters'] = []) {
    return DatabaseOperationResultV1Schema.parse(await invoke(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
      operation: 'statement.run', target, mode: 'read', statement: { sql, parameters },
    }, request));
  }
  const described = await invoke(DATABASE_DESCRIBE_ACTION_ID_V1, { operation: 'describe', target });
  expect(described).toMatchObject({ ok: true, operation: 'describe', descriptor: { engine } });
  const select = "SELECT id, tenant FROM d41_parent WHERE tenant = 'alpha'";
  const selected = await read(select);
  expect(selected).toMatchObject({ ok: true, operation: 'statement.run', results: [{ rows: [{ cells: [
    { type: 'integer', value: '9007199254740993' }, { type: 'text', value: 'alpha' },
  ] }] }] });
  if (!selected.ok || selected.operation !== 'statement.run' || !selected.results[0]) {
    throw new Error('Expected selected Console result for export');
  }
  expect(await invoke(DATABASE_ROWS_EXPORT_ACTION_ID_V1, { format: 'csv', result: selected.results[0] }))
    .toMatchObject({ format: 'csv', rowCount: 1, content: 'id,tenant\r\n9007199254740993,alpha' });
  expect(await invoke(DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, {
    operation: 'statement.explain', target, mode: 'plan', accessMode: 'read', statement: { sql: select, parameters: [] },
  })).toMatchObject({ ok: true, operation: 'statement.explain', plan: expect.any(String) });
  expect(await read('SELECT missing_column FROM d41_parent')).toMatchObject({ ok: false, cause: { source: 'engine' } });

  async function observe(request: DatabaseStatsReadV1, data?: unknown) {
    expect(await invoke(DATABASE_STATS_READ_ACTION_ID_V1, { operation: 'stats.read', target, request }))
      .toMatchObject({ ok: true, observation: { status: 'available', engineId: engine, group: request.group,
        ...(data === undefined ? {} : { data }) } });
  }
  await observe({ kind: 'stats.read', group: 'size', selection: {} }, { bytes: expect.stringMatching(/^[1-9]\d*$/u) });
  await observe({ kind: 'stats.read', group: 'tables', selection: { relation } }, [{ relation }]);
  await observe({ kind: 'stats.read', group: 'indexes', selection: { relation } }, [{ relation, primary: true, columns: ['tenant', 'id'] }]);
  if (engine === 'mysql') {
    await observe({ kind: 'stats.read', group: 'statements', selection: { page: { rows: 20 }, order: 'calls' } });
    await observe({ kind: 'stats.read', group: 'activity', selection: { page: { rows: 10 } } });
  }
  console.info('DBW selected engine Insights groups passed', engine);
  expect(await invoke(DATABASE_ACCESS_SET_ACTION_ID_V1, { target, agentAccess: 'readWriteAsk' }))
    .toMatchObject({ ok: true, agentAccess: 'readWriteAsk' });
  await sql("ALTER TABLE d41_parent ADD COLUMN note VARCHAR(40) DEFAULT 'before'");
  const change = (tenant: string, before: string) => ({
    kind: 'update',
    key: [{ column: 'tenant', value: { type: 'text', value: tenant } },
      { column: 'id', value: { type: 'integer', value: '9007199254740993' } }],
    original: [{ column: 'note', value: { type: 'text', value: before } }],
    values: [{ column: 'note', value: { kind: 'value', cell: { type: 'text', value: 'edited' } } }],
  });
  const apply = (changes: ReturnType<typeof change>[]) => invoke(DATABASE_EDITS_APPLY_ACTION_ID_V1, {
    operation: 'edits.apply', target, relation, changes,
  });
  await sql("UPDATE d41_parent SET note = 'concurrent' WHERE tenant = 'beta'");
  expect(await apply([change('alpha', 'before'), change('beta', 'before')])).toMatchObject({
    ok: false, status: 'conflict', changeIndex: 1, reason: 'row_changed',
  });
  const notes = () => read('SELECT note FROM d41_parent ORDER BY tenant');
  expect(await notes()).toMatchObject({ ok: true, results: [{ rows: [
    { cells: [{ value: 'before' }] }, { cells: [{ value: 'concurrent' }] },
  ] }] });
  expect(await apply([change('alpha', 'before')])).toMatchObject({ ok: true, status: 'committed', updated: '1' });
  expect(await notes()).toMatchObject({ ok: true, results: [{ rows: [
    { cells: [{ value: 'edited' }] }, { cells: [{ value: 'concurrent' }] },
  ] }] });
  console.info('DBW selected engine Console, Explain, CSV, Insights, conflict and Apply passed', engine);

  const requestId = randomUUID();
  const mysqlLock = `dbw_cancel_${requestId}`;
  const waiter = new AbortController();
  // SQLite observes Cancel at a statement boundary. A deliberately long
  // read distinguishes that result from a query that completed before Cancel.
  const longRead = engine === 'mysql' ? 'SELECT GET_LOCK(?,0), SLEEP(60)'
    : 'WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<30000000) SELECT sum(n) FROM seq';
  const active = read(longRead, { actionRequestId: requestId, signal: waiter.signal },
    engine === 'mysql' ? [{ type: 'text', value: mysqlLock }] : []);
  // The promise can settle while the exact-operation receipt is being read.
  void active.catch(() => undefined);
  let operationId: string | undefined;
  try {
    // The existing MySQL driver test uses an advisory lock to witness native execution
    // and release. SQL admission can remove trailing comments from a statement.
    const isMysqlLockFree = async () => await sql(`SELECT IS_USED_LOCK('${mysqlLock}') IS NULL`) === '1';
    if (engine === 'mysql') {
      await waitFor(async () => !await isMysqlLockFree(), { context: 'DBW native MySQL query holds its lock' });
    }
    await waitFor(async () => {
      const arrival = await fixture.owner.execute(ACTION_OPERATION_LIST_ACTION_ID_V1, fixture.machine.target);
      if (!arrival.ok) throw new Error(`DBW ${engine} operation list refused (${arrival.errorCode})`);
      const operation = ActionOperationListV1ResponseSchema.parse(arrival.result).items.find(item => item.requestId === requestId);
      if (!operation) return false;
      expect(operation.cancellation).toBe('supported');
      operationId = operation.operationId;
      return true;
    }, { context: `DBW ${engine} selected operation is active` });
    if (!operationId) throw new Error('Missing selected operation receipt');
    const cancel = await fixture.owner.executeReviewed(ACTION_OPERATION_CANCEL_ACTION_ID_V1, {
      ...fixture.machine.target, operationId,
    });
    if (!cancel.ok) throw new Error(`DBW ${engine} cancellation refused (${cancel.errorCode})`);
    expect(ActionOperationCancelV1ResponseSchema.parse(cancel.result)).toEqual({ kind: 'requested' });
    if (engine === 'mysql') expect(await active).toMatchObject({ status: 'cancelled', code: 'database_cancelled' });
    // Nothing shows that SQLite's read has begun, so Cancel may also arrive before its handler starts.
    else expect(await active.then(result => 'code' in result ? result.code : 'completed', String))
      .toMatch(/^database_cancelled$|\(plugin_action_aborted\)$/u);
    if (engine === 'mysql') {
      expect(await isMysqlLockFree(), 'DBW MySQL Cancel released the native connection lock').toBe(true);
    }
  } finally {
    waiter.abort();
    await active.catch(() => undefined);
  }
  expect(await read('SELECT 1 AS recovered')).toMatchObject({ ok: true, operation: 'statement.run' });
  console.info('DBW selected engine Cancel and recovery passed', engine);
}

import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { openPostgresqlConnection } from './postgresql.js';

const run = promisify(execFile);
const binaries =
  process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';
const target = {
  kind: 'connection', ownerAccountId: 'account', connectionId: 'fixture',
} as const;

// The Workbench opens the catalogue's first schema (rail, Overview tables, Insights tables), so the connection's
// own schema leads the list; the rest stay alphabetical and paging neither repeats nor skips a schema.
it('lists the connection default schema first, then the others alphabetically across pages', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dbw-default-schema-'));
  const data = join(directory, 'data');
  const client = new Client({
    host: directory,
    user: 'fixture',
    database: 'postgres',
  });
  let started = false;
  try {
    await run(join(binaries, 'initdb'), [
      '-D',
      data,
      '-A',
      'trust',
      '-U',
      'fixture',
      '--no-locale',
      '-E',
      'UTF8',
    ]);
    await run(join(binaries, 'pg_ctl'), [
      '-D',
      data,
      '-l',
      join(directory, 'postgres.log'),
      '-o',
      `-c listen_addresses='' -k ${directory}`,
      '-w',
      'start',
    ]);
    started = true;
    await client.connect();
    await client.query(
      `CREATE SCHEMA analytics; CREATE SCHEMA auth; CREATE SCHEMA zeta;
       CREATE SCHEMA pgapp; CREATE SCHEMA pgjobs;
       CREATE TABLE pgapp.jobs(id bigint); CREATE TABLE pgjobs.jobs(id bigint)`,
    );

    const connection = await openPostgresqlConnection(
      `postgresql://fixture@localhost/postgres?host=${encodeURIComponent(directory)}`,
      undefined,
      { access: 'read' },
    );
    try {
      const first = await connection.execute({
        operation: 'schemas.list',
        target,
        page: { rows: 2 },
      });
      expect(first).toMatchObject({
        ok: true,
        schemas: [{ name: 'public' }, { name: 'analytics' }],
        completeness: {
          complete: false,
          reason: 'page',
          continuation: { after: 'analytics' },
        },
      });
      const second = await connection.execute({
        operation: 'schemas.list',
        target,
        page: { rows: 2, after: 'analytics' },
      });
      expect.soft(second).toMatchObject({
        ok: true,
        schemas: [{ name: 'auth' }, { name: 'pgapp' }],
        completeness: { complete: false, continuation: { after: 'pgapp' } },
      });
      expect.soft(await connection.execute({
        operation: 'schemas.list',
        target,
        page: { rows: 10 },
      })).toMatchObject({
        ok: true,
        schemas: ['public', 'analytics', 'auth', 'pgapp', 'pgjobs', 'zeta'].map(name => ({ name })),
        completeness: { complete: true },
      });
      const relations = { operation: 'relations.list', target, exactName: 'jobs', page: { rows: 10 } } as const;
      expect.soft(await connection.execute(relations)).toMatchObject({
        ok: true,
        relations: ['pgapp', 'pgjobs'].map(schema => ({ relation: { schema, name: 'jobs' } })),
        completeness: { complete: true },
      });
      expect(await connection.execute({ ...relations, schema: 'pgjobs' })).toMatchObject({
        ok: true, relations: [{ relation: { schema: 'pgjobs', name: 'jobs' } }],
      });
      for (const [schema, name] of [['pg_catalog', 'pg_class'], ['information_schema', 'tables']] as const) {
        expect(await connection.execute({ ...relations, exactName: name, schema })).toMatchObject({
          ok: true, relations: [{ relation: { schema, name } }],
        });
        expect(await connection.execute({ ...relations, exactName: name })).toMatchObject({ ok: true, relations: [] });
      }
      expect(await connection.execute({
        operation: 'schemas.list', target, page: { rows: 2, after: 'pgapp' },
      })).toMatchObject({ ok: true, schemas: [{ name: 'pgjobs' }, { name: 'zeta' }], completeness: { complete: true } });
      const searched = await connection.execute({
        operation: 'schemas.list',
        target,
        search: 'a',
        page: { rows: 10 },
      });
      expect(searched).toMatchObject({
        ok: true,
        schemas: [{ name: 'analytics' }, { name: 'auth' }, { name: 'pgapp' }, { name: 'zeta' }],
      });
    } finally {
      await connection.close();
    }
  } finally {
    await client.end().catch(() => undefined);
    if (started)
      await run(join(binaries, 'pg_ctl'), [
        '-D',
        data,
        '-m',
        'immediate',
        'stop',
      ]).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

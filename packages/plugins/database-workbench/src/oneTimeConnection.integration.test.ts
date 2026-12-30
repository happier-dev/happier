import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import type { PluginDynamicResourceRuntime, ResourcesService } from '@happier-dev/plugin-sdk/resources';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import { DatabaseBuiltinEngineIdV1Schema } from '@happier-dev/plugin-sdk/database';
import {
  databaseActionLocalIdV1,
  databaseActionMetadata,
} from '@happier-dev/plugin-sdk/actions';
import {
  DATABASE_CONNECTION_RESOURCE_ID_V1,
  DATABASE_DESCRIBE_ACTION_ID_V1,
  DATABASE_STATEMENT_RUN_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { projectTargetActionApprovalInput } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { readActionSecretInputAdmission } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { createWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { createMemoryDaemonStorageFixture } from './daemonStorage.testkit.js';
import { mintOneTimeConnectionId } from './targetIdentity.js';
import { PluginError } from '@happier-dev/plugin-sdk';
import { plugin as databasePlugin } from './manifest.js';
import { computerOwnerEngines } from './computerFiles.testkit.js';

/**
 * The deciding canary check: a one-time credential goes through connect, query and disconnect on every
 * built-in engine, and the canary appears in no result, refusal, log line or storage write. Account storage,
 * daemon storage, Saved Secrets and the logger are the boundaries; the plugin's Actions and owners are real.
 */
const run = promisify(execFile);
const pgBinaries =
  process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';
const docker = process.env.HAPPIER_TEST_DOCKER ?? 'docker';
const machine = {
  machineId: 'machine',
  installationId: 'installation',
} as const;
const placement = {
  accountId: 'person',
  serverId: 'server',
  ...machine,
} as const;
const person = {
  requesterAccount: { accountId: 'person' },
  chosenMachine: machine,
  agentCaller: false,
  authority: 'present_user' as const,
};
const agent = { ...person, agentCaller: true, sessionId: 'agent-session' };
const describeId = databaseActionLocalIdV1(DATABASE_DESCRIBE_ACTION_ID_V1);
const runId = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
const seedTable = 'CREATE TABLE IF NOT EXISTS once_written (id INTEGER)';

type Engine = Readonly<{
  label: string;
  engine: string;
  start(canary: string): Promise<string>;
  stop(): Promise<void>;
}>;

function postgres(): Engine {
  let directory = '';
  let started = false;
  return {
    label: 'postgresql', engine: 'postgresql',
    async start(canary) {
      directory = await mkdtemp(join(tmpdir(), 'dbw-once-pg-'));
      await writeFile(join(directory, 'password'), canary);
      await run(join(pgBinaries, 'initdb'), [
        '-D',
        join(directory, 'data'),
        '-A',
        'scram-sha-256',
        '--pwfile',
        join(directory, 'password'),
        '-U',
        'fixture',
        '--no-locale',
        '-E',
        'UTF8',
      ]);
      await run(join(pgBinaries, 'pg_ctl'), [
        '-D',
        join(directory, 'data'),
        '-l',
        join(directory, 'postgres.log'),
        '-o',
        `-c listen_addresses='' -k ${directory}`,
        '-w',
        'start',
      ]);
      started = true;
      await run(join(pgBinaries, 'psql'), ['-h', directory, '-U', 'fixture', '-d', 'postgres', '-c', seedTable], {
        env: { ...process.env, PGPASSWORD: canary },
      });
      return `postgresql://fixture:${encodeURIComponent(canary)}@localhost/postgres?host=${encodeURIComponent(directory)}`;
    },
    async stop() {
      if (started)
        await run(join(pgBinaries, 'pg_ctl'), [
          '-D',
          join(directory, 'data'),
          '-m',
          'immediate',
          '-w',
          'stop',
        ]);
      if (directory) await rm(directory, { recursive: true, force: true });
    },
  };
}

/** MySQL and MariaDB share the mysql scheme and driver; each runs as its own disposable container. */
function mysqlFamily(image: string): Engine {
  const name = `dbw-once-${image.replace(/[^a-z0-9]/gu, '-')}-${process.pid}`;
  let started = false;
  return {
    label: image, engine: 'mysql',
    async start(canary) {
      await run(docker, [
        'run',
        '-d',
        '--name',
        name,
        '-e',
        `MYSQL_ROOT_PASSWORD=${canary}`,
        '-e',
        `MARIADB_ROOT_PASSWORD=${canary}`,
        '-p',
        '127.0.0.1::3306',
        image,
        // Shared CI hosts can run out of kernel AIO contexts; synchronous I/O is enough for a disposable fixture.
        '--innodb-use-native-aio=0',
      ]);
      started = true;
      const { stdout } = await run(docker, ['port', name, '3306/tcp']);
      const port = stdout.trim().split('\n')[0]!.split(':').pop();
      // The server accepts its root login only once initialisation has finished.
      const client = image.startsWith('mariadb') ? 'mariadb' : 'mysql';
      for (let attempt = 0; ; attempt += 1) {
        try {
          await run(docker, [
            'exec',
            name,
            client,
            '-uroot',
            `-p${canary}`,
            '-h127.0.0.1',
            'mysql',
            '-e',
            seedTable,
          ]);
          break;
        } catch (error) {
          if (attempt > 120) {
            const { stdout: logs } = await run(docker, ['logs', '--tail', '40', name]).catch(() => ({ stdout: '' }));
            throw new Error(`${image} did not become ready: ${logs.replaceAll(canary, '<canary>')}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      return `mysql://root:${encodeURIComponent(canary)}@127.0.0.1:${port}/mysql`;
    },
    async stop() {
      if (started) await run(docker, ['rm', '-f', '-v', name]).catch(() => {});
    },
  };
}

function sqlite(): Engine {
  let directory = '';
  return {
    label: 'sqlite', engine: 'sqlite',
    async start(canary) {
      // SQLite has no login; the canary rides in the file path, which the one-time address equally keeps private.
      directory = await mkdtemp(join(tmpdir(), 'dbw-once-sqlite-'));
      const file = join(directory, `${canary}.sqlite`);
      const database = new DatabaseSync(file);
      try { database.exec(seedTable); }
      finally { database.close(); }
      return `sqlite://${file}`;
    },
    async stop() {
      if (directory) await rm(directory, { recursive: true, force: true });
    },
  };
}

/** Every built-in engine from the engine registry, each with every server family the scheme reaches. */
const engines: readonly Engine[] =
  (DatabaseBuiltinEngineIdV1Schema.jsonSchema as { enum: readonly string[] }).enum.flatMap((engine): Engine[] => {
    switch (engine) {
      case 'postgresql':
        return [postgres()];
      case 'mysql':
        return [
          mysqlFamily(process.env.HAPPIER_TEST_MYSQL_IMAGE ?? 'mysql:8.4'),
          mysqlFamily(process.env.HAPPIER_TEST_MARIADB_IMAGE ?? 'mariadb:11.4'),
        ];
      case 'sqlite':
        return [sqlite()];
      default:
        // A new built-in engine needs its own disposable fixture here before it ships one-time connect.
        throw new Error(`No one-time canary fixture for engine ${engine}`);
    }
  });

function boundaries() {
  const recorded: unknown[] = [];
  const record = (...values: unknown[]) => {
    recorded.push(values);
  };
  const logger: PluginServices['logger'] = {
    debug: record,
    info: record,
    warn: record,
    error: record,
    diagnostic: record,
  };
  const refuse = async (...values: unknown[]): Promise<never> => {
    record('secrets', values);
    throw new Error(
      'A one-time connection never reads or writes Saved Secrets',
    );
  };
  const secrets: SecretsService = {
    readSavedSecret: refuse,
    saveShared: refuse,
    status: refuse,
    get: refuse,
    set: refuse,
    delete: refuse,
  };
  // Every Collection the plugin declares in its manifest is backed in memory, and every call on it is recorded.
  const declared = new Set((databasePlugin.manifest.contributes.accountCollections ?? []).map(({ id }) => id));
  const collections = new Map<string, unknown>();
  const account: PluginAccountStorageScope = {
    get kv(): never {
      throw new Error('A one-time connection uses no Account KV');
    },
    collection(definition) {
      if (!declared.has(definition.id)) throw new Error(`Undeclared Collection ${definition.id}`);
      let collection = collections.get(definition.id);
      if (!collection) {
        const { collection: backing } = createWorkbenchAccountCollectionFixture({ definition, pluginId: databasePlugin.manifest.id });
        collection = new Proxy(backing, {
          get(target, key, receiver) {
            const value = Reflect.get(target, key, receiver);
            return typeof value === 'function'
              ? (...args: unknown[]) => {
                  record('collection', definition.id, key, args);
                  return value.apply(target, args);
                }
              : value;
          },
        });
        collections.set(definition.id, collection);
      }
      return collection as never;
    },
  };
  const daemon = createMemoryDaemonStorageFixture();
  return { recorded, logger, secrets, account, daemon };
}

function textOf(value: unknown): string {
  return (
    JSON.stringify(value, (_key, item: unknown) =>
      item instanceof Error
        ? {
            name: item.name,
            message: item.message,
            ...(item as unknown as Record<string, unknown>),
          }
        : item,
    ) ?? ''
  );
}

describe('one-time database connection keeps its credential out of every record', () => {
  beforeAll(async () => {
    for (const engine of engines) {
      const canary = `CANARY-${randomUUID()}`;
      (engine as { canary?: string }).canary = canary;
      (engine as { address?: string }).address = await engine.start(canary);
    }
  }, 600_000);
  afterAll(async () => {
    await Promise.all(engines.map((engine) => engine.stop()));
  });

  it('declares the operand confidential through the existing redaction owner', () => {
    const canary = `CANARY-${randomUUID()}`;
    const input = {
      operation: 'describe',
      subscriptionId: 'connection-test',
      target: {
        kind: 'connection',
        ownerAccountId: 'person',
        connectionId: mintOneTimeConnectionId(),
      },
      oneTimeConnection: {
        connectionString: `postgresql://u:${canary}@h/d`,
        placement,
      },
    };
    const declaration =
      databaseActionMetadata[DATABASE_DESCRIBE_ACTION_ID_V1];
    const admission = readActionSecretInputAdmission(declaration, input);
    // A one-time address is never a missing confidential choice for a saved connection.
    expect(
      readActionSecretInputAdmission(declaration, {
        ...input,
        oneTimeConnection: undefined,
      }).missingPaths,
    ).toEqual([]);
    expect(
      textOf(projectTargetActionApprovalInput(input, admission.paths)),
    ).not.toContain(canary);
  });

  it.each(
    engines.map((engine) => [engine.label, engine] as const),
  )(
    'connects, queries and disconnects %s once without leaking the canary',
    async (_label, engine) => {
      const { canary, address } = engine as unknown as {
        canary: string;
        address: string;
      };
      const world = boundaries();
      const controller = new AbortController();
      const target = { kind: 'connection', ownerAccountId: 'person', connectionId: mintOneTimeConnectionId() } as const;
      const subscriptionId = 'connected-surface';
      const context = createTestResourceInvocationContext({ databaseEngines: computerOwnerEngines,
        ...person, signal: controller.signal, secrets: world.secrets, accountStorage: world.account,
        context: { kind: 'surface', mountInstanceKey: subscriptionId, launchInput: { operation: 'describe', target } },
      });
      let producer: Awaited<ReturnType<NonNullable<PluginDynamicResourceRuntime['createProducer']>>> | undefined;
      // Substitute the Resource transport. The Action admission, demand producer and database connect are real.
      const resources: ResourcesService = {
        ...context.resources,
        async invokeDemand(input, options) {
          if (!producer?.invoke || input.subscriptionId !== subscriptionId) throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
          return await producer.invoke(input.input, { signal: options?.signal ?? controller.signal });
        },
        async notifyDemands(input) { await producer?.notify?.(input.input); },
      };
      const kit = await createPluginTestkit({
        manifest: databasePlugin.manifest,
        module: databasePlugin,
        services: { databaseEngines: computerOwnerEngines, logger: world.logger, secrets: world.secrets,
          storage: { ...world.daemon.storage, account: world.account }, resources },
      });
      const outcomes: unknown[] = [];
      const record = (value: unknown) => { outcomes.push(value); return value; };
      try {
        const demand = kit.registration('resources', DATABASE_CONNECTION_RESOURCE_ID_V1)!;
        producer = await demand.createProducer!(context);
        const oneTimeConnection = { connectionString: address, placement };
        const connect = { operation: 'describe', target, subscriptionId, oneTimeConnection };
        const read = { operation: 'statement.run', mode: 'read', target, subscriptionId,
          statement: { sql: 'SELECT 1 AS one', parameters: [] } };
        if (engine.engine !== 'sqlite') {
          const wrong = await kit.invokeAction(describeId, {
            ...connect, oneTimeConnection: { ...oneTimeConnection, connectionString: address.replace(
              encodeURIComponent(canary), `${encodeURIComponent(canary)}x`,
            ) },
          }, person).catch(record);
          expect(wrong).toBeInstanceOf(Error);
        }
        expect(record(await kit.invokeAction(describeId, connect, person))).toMatchObject({
          ok: true, operation: 'describe', descriptor: { target, engine: engine.engine },
        });
        expect(record(await kit.invokeAction(runId, read, person))).toMatchObject({ ok: true, operation: 'statement.run' });
        const write = { operation: 'statement.run', mode: 'write', target, subscriptionId, executionMode: 'transaction',
          statements: [{ sql: 'INSERT INTO once_written (id) VALUES (7)', parameters: [] }] };
        expect(record(await kit.invokeAction(runId, write, person))).toMatchObject({ ok: true, operation: 'statement.run' });
        expect(record(await kit.invokeAction(runId, { ...read, statement: {
          sql: 'SELECT id FROM once_written', parameters: [],
        } }, person))).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: '7' }] }] }] });
        for (const requester of [agent, { ...person, requesterAccount: { accountId: 'someone-else' } }]) {
          expect(await kit.invokeAction(runId, read, requester).catch(record)).toMatchObject({ code: 'database_target_unavailable' });
        }
        expect(await kit.invokeAction(runId, { ...read, oneTimeConnection }, person).catch(record))
          .toMatchObject({ code: 'database_target_unavailable' });
        controller.abort();
        await producer.dispose();
        producer = undefined;
        expect(await kit.invokeAction(runId, read, person).catch(record)).toMatchObject({ code: 'plugin_resource_demand_unavailable' });
        expect(await kit.invokeAction(describeId, { operation: 'describe', target, oneTimeConnection }, person).catch(record))
          .toMatchObject({ code: 'database_target_unavailable' });
      } finally {
        controller.abort();
        await producer?.dispose();
        await kit.dispose();
        // Every outcome, log line, Saved Secret call and storage call, scanned whichever way the flow ended.
        const scanned = textOf({
          outcomes,
          recorded: world.recorded,
          daemon: [...world.daemon.entries],
        });
        expect(scanned).not.toContain(canary);
        expect(
          world.recorded.filter(
            (entry) =>
              textOf(entry).includes('"collection"') &&
              /put|delete|set/u.test(textOf(entry)),
          ),
        ).toEqual([]);
      }
    },
    120_000,
  );
});

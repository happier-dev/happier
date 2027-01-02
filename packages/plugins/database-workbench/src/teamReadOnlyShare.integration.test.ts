import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { parseDatabaseConnectionUrl } from '@happier-dev/databases';
import { databaseActionLocalIdV1, DATABASE_TARGETS_FORGET_ACTION_ID_V1, type DatabaseTargetsForgetResultV1 } from '@happier-dev/database-protocol';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import {
  createWorkbenchAccountCollectionFixture,
  resolveWorkbenchAccountCollectionFixture,
} from './accountCollections.testkit.js';
import { createMemoryDaemonStorageFixture } from './daemonStorage.testkit.js';
import {
  DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1,
  DATABASE_CONNECTION_SHARED_SECRET_ID,
  DATABASE_CONNECTION_SHARED_SECRET_PURPOSE,
  DATABASE_CONNECTION_UNSHARE_ACTION_LOCAL_ID_V1,
} from './actionIdsDatabaseConnections.js';
import { openDatabaseConnection } from './connection.js';
import {
  databaseConnections,
  resolveConnection,
  type ConnectionCollection,
} from './databaseConnections.js';
import { plugin as databasePlugin } from './manifest.js';
import { computerOwnerEngines } from './computerFiles.testkit.js';

const run = promisify(execFile);
const binaries =
  process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';
const teamId = 'analytics';
const machine = {
  machineId: 'machine',
  installationId: 'installation',
} as const;
const workspace = {
  serverId: 'server',
  machineId: machine.machineId,
  workspaceId: 'workspace',
  rootPath: '/project',
} as const;
const originScope = {
  kind: 'worktree',
  accountId: 'owner',
  installationId: machine.installationId,
  projectKey: 'project',
  workspace,
} as const;
const ownerPassword = 'owner-fixture-password';

type StoredSecret = {
  value: string;
  ownerAccountId: string;
  teamGrants: readonly string[];
  groupGrants?: readonly string[];
};

/**
 * Saved Secret and Account Collection persistence are the server boundaries. Team membership decides
 * which shared rows and Saved Secrets each Account can read; the plugin's owners stay real above it.
 */
function createTeamWorld() {
  const secrets = new Map<string, StoredSecret>();
  const teams = new Map<string, readonly string[]>([
    ['member', [teamId]],
    ['supporter', ['support']],
    ['owner', [teamId]],
  ]);
  const groupReaders = new Map<string, readonly string[]>();
  const groups = new Map<string, { kind: 'group'; groupId: string; teamId: string }>();
  const grants = new Map<string, Set<string>>();
  const { collection: ownerCollection } =
    createWorkbenchAccountCollectionFixture({
      definition: databaseConnections,
      pluginId: databasePlugin.manifest.id,
    });
  const unavailable = () =>
    new PluginError({ code: 'collection_content_unavailable' });
  const sharing: ConnectionCollection['sharing'] = {
    ...ownerCollection.sharing,
    async setGrant(rowId, request) {
      const principal = request.principal;
      if (principal.kind === 'account') throw new Error('Unexpected Account grant');
      if (principal.kind === 'group') groups.set(principal.groupId, principal);
      const id = principal.kind === 'group' ? principal.groupId : principal.teamId;
      grants.set(rowId, new Set([...(grants.get(rowId) ?? []), id]));
      return { changed: true };
    },
    async listGrants(rowId) {
      return {
        ownerAccountId: 'owner',
        access: 'owner',
        grants: [...(grants.get(rowId) ?? [])].map((id) => ({
          principal: groups.get(id) ?? { kind: 'team', teamId: id },
          accessLevel: 'view',
          createdByAccountId: 'owner',
          createdAt: 1,
          display: { name: null },
        })),
      } as Awaited<ReturnType<ConnectionCollection['sharing']['listGrants']>>;
    },
    async revokeTeamGrants(rowIds) {
      let changed = false;
      for (const rowId of rowIds) {
        if (grants.delete(rowId)) changed = true;
      }
      return { changed };
    },
  };
  const owner = { ...ownerCollection, sharing } as ConnectionCollection;
  function accountStorage(accountId: string): PluginAccountStorageScope {
    const own =
      accountId === 'owner'
        ? owner
        : createWorkbenchAccountCollectionFixture({
            definition: databaseConnections,
            pluginId: databasePlugin.manifest.id,
          }).collection;
    const memberSharing: ConnectionCollection['sharing'] = {
      ...own.sharing,
      async get(address) {
        const row =
          address.ownerAccountId === 'owner'
            ? await ownerCollection.get(address.rowId)
            : null;
        const granted = [...(grants.get(address.rowId) ?? [])].some((id) =>
          teams.get(accountId)?.includes(id) || groupReaders.get(accountId)?.includes(id),
        );
        if (!row || !granted) throw unavailable();
        return { ...row, ownerAccountId: 'owner', access: 'view' } as Awaited<
          ReturnType<ConnectionCollection['sharing']['get']>
        >;
      },
    };
    const collection =
      accountId === 'owner'
        ? owner
        : ({ ...own, sharing: memberSharing } as ConnectionCollection);
    return {
      get kv(): never {
        throw new Error('Team sharing uses the connection Collection');
      },
      collection(declared) {
        return resolveWorkbenchAccountCollectionFixture(
          declared,
          databaseConnections,
          collection,
        );
      },
    };
  }
  function secretsFor(accountId: string): SecretsService {
    const refuse = async (): Promise<never> => {
      throw new Error('Unexpected Saved Secret operation');
    };
    return {
      async readSavedSecret(ref) {
        const stored = secrets.get(ref);
        const memberOf = teams.get(accountId) ?? [];
        if (
          !stored ||
          (stored.ownerAccountId !== accountId &&
            !stored.teamGrants.some((id) => memberOf.includes(id)) &&
            !stored.groupGrants?.some((id) => groupReaders.get(accountId)?.includes(id)))
        ) {
          throw new PluginError({ code: 'saved_secret_unavailable' });
        }
        return stored.value;
      },
      async saveShared(id, input) {
        expect(id).toBe(DATABASE_CONNECTION_SHARED_SECRET_ID);
        const ref = formatSharedSavedSecretRefV1(`team-read-${secrets.size}`);
        secrets.set(ref, {
          value: new TextDecoder().decode(input.bytes),
          ownerAccountId: accountId,
          teamGrants: input.audience.teamGrants ?? [],
          ...(input.audience.groupGrants?.length ? { groupGrants: input.audience.groupGrants } : {}),
        });
        return { ref, resourceRevision: 1 };
      },
      status: refuse,
      get: refuse,
      set: refuse,
      delete: refuse,
    };
  }
  return { secrets, grants, owner, accountStorage, secretsFor, groupReaders };
}

function resolution(
  world: ReturnType<typeof createTeamWorld>,
  accountId: string,
  requester: 'person' | 'agent' = 'person',
) {
  return {
    requesterAccount: { accountId },
    chosenMachine: machine,
    signal: new AbortController().signal,
    databaseEngines: computerOwnerEngines,
    ...(requester === 'agent'
      ? {
          agentCaller: true,
          authority: 'present_user' as const,
          sessionId: 'member-session',
        }
      : { agentCaller: false, authority: 'present_user' as const }),
    accountStorage: world.accountStorage(accountId),
    secrets: world.secretsFor(accountId),
  };
}

describe('read-only Team sharing enforced by the database', () => {
  let directory: string;
  let started = false;
  let ownerUrl: string;
  let limitedUrl: string;
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'dbw-team-ro-'));
    const passwordFile = join(directory, 'password');
    await writeFile(passwordFile, ownerPassword);
    await run(join(binaries, 'initdb'), [
      '-D',
      join(directory, 'data'),
      '-A',
      'scram-sha-256',
      '--pwfile',
      passwordFile,
      '-U',
      'fixture',
      '--no-locale',
      '-E',
      'UTF8',
    ]);
    await run(join(binaries, 'pg_ctl'), [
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
    ownerUrl = `postgresql://fixture:${ownerPassword}@localhost/postgres?host=${encodeURIComponent(directory)}`;
    limitedUrl = `postgresql://limited:limited-password@localhost/postgres?host=${encodeURIComponent(directory)}`;
    const setup = await openDatabaseConnection({ databaseEngines: computerOwnerEngines,
      connectionString: ownerUrl,
      access: 'write',
    });
    try {
      const target = {
        kind: 'connection',
        ownerAccountId: 'owner',
        connectionId: 'setup',
      } as const;
      expect(
        await setup.execute({
          operation: 'statement.run',
          target,
          mode: 'write',
          executionMode: 'transaction',
          statements: [
            {
              sql: 'CREATE TABLE items (id bigint PRIMARY KEY, note text)',
              parameters: [],
            },
            { sql: "INSERT INTO items VALUES (1, 'kept')", parameters: [] },
            {
              sql: "CREATE ROLE limited LOGIN PASSWORD 'limited-password'",
              parameters: [],
            },
            { sql: 'GRANT SELECT, INSERT ON items TO limited', parameters: [] },
          ],
        }),
      ).toMatchObject({ ok: true });
    } finally {
      await setup.close();
    }
  });
  afterAll(async () => {
    if (started)
      await run(join(binaries, 'pg_ctl'), [
        '-D',
        join(directory, 'data'),
        '-m',
        'immediate',
        '-w',
        'stop',
      ]);
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  async function loginWorks(connectionString: string): Promise<boolean> {
    try {
      const connection = await openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString, access: 'read' });
      await connection.close();
      return true;
    } catch {
      return false;
    }
  }

  async function ownerKit(world: ReturnType<typeof createTeamWorld>) {
    return createPluginTestkit({
      manifest: databasePlugin.manifest,
      module: databasePlugin,
      services: { databaseEngines: computerOwnerEngines,
        storage: {
          ...createMemoryDaemonStorageFixture().storage,
          account: world.accountStorage('owner'),
        },
        secrets: world.secretsFor('owner'),
      },
    });
  }

  async function seed(
    world: ReturnType<typeof createTeamWorld>,
    connectionId: string,
    value: string,
    engine: 'postgresql' | 'sqlite' = 'postgresql',
  ) {
    const savedSecretRef = `personal-${connectionId}`;
    world.secrets.set(savedSecretRef, {
      value,
      ownerAccountId: 'owner',
      teamGrants: [],
    });
    await world.owner.put(
      {
        connectionId,
        ownerAccountId: 'owner',
        label: 'Analytics',
        engine,
        placement: 'machine',
        savedSecretRef,
        agentAccess: 'read',
        projectKey: 'project',
        originScope,
      },
      { expectedRevision: 'absent' },
    );
    return { ref: { ownerAccountId: 'owner', connectionId }, savedSecretRef };
  }

  const shareInput = (ref: {
    ownerAccountId: string;
    connectionId: string;
  }) => ({
    target: ref,
    id: DATABASE_CONNECTION_SHARED_SECRET_ID,
    purpose: DATABASE_CONNECTION_SHARED_SECRET_PURPOSE,
    audience: { teamGrants: [teamId] },
  });
  const owner = {
    requesterAccount: { accountId: 'owner' },
    chosenMachine: machine,
    agentCaller: false,
    authority: 'present_user' as const,
  };

  it('shares a new read-only login: members and their agents read, the database refuses writes, the owner login stays private', async () => {
    const world = createTeamWorld();
    const { ref, savedSecretRef } = await seed(world, 'shared', ownerUrl);
    const kit = await ownerKit(world);
    try {
      expect(
        await kit.invokeAction(
          DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1,
          shareInput(ref),
          owner,
        ),
      ).toEqual({ ok: true });
    } finally {
      await kit.dispose();
    }
    const row = await world.owner.get(ref.connectionId);
    // The owner keeps their own login; the Team receives a distinct read-only login.
    expect(row?.value.savedSecretRef).toBe(savedSecretRef);
    const teamRef = row?.value.teamReadSecretRef;
    expect(teamRef).toEqual(expect.any(String));
    const shared = world.secrets.get(teamRef!)!;
    expect(shared.teamGrants).toEqual([teamId]);
    expect(parseDatabaseConnectionUrl(shared.value).username).toMatch(
      /^happier_ro_[a-f0-9]{16}$/u,
    );
    expect(
      [...world.secrets.values()].filter((secret) => secret.value === ownerUrl),
    ).toEqual([world.secrets.get(savedSecretRef)]);
    expect(world.grants.get(ref.connectionId)).toEqual(new Set([teamId]));

    const target = { kind: 'connection', ...ref } as const;
    for (const requester of ['person', 'agent'] as const) {
      const { connection } = await resolveConnection(
        target,
        'read',
        resolution(world, 'member', requester),
      );
      try {
        expect(
          await connection.execute({
            operation: 'statement.run',
            target,
            mode: 'read',
            statement: {
              sql: 'SELECT note FROM items WHERE id = 1',
              parameters: [],
            },
          }),
        ).toMatchObject({
          ok: true,
          results: [{ rows: [{ cells: [{ value: 'kept' }] }] }],
        });
      } finally {
        await connection.close();
      }
    }
    await expect(
      resolveConnection(target, 'write', resolution(world, 'member')),
    ).rejects.toBeInstanceOf(PluginError);

    // D1: the member reuses the shared Saved Secret privately; the database itself refuses the write.
    const reused = await openDatabaseConnection({ databaseEngines: computerOwnerEngines,
      connectionString: await world
        .secretsFor('member')
        .readSavedSecret(teamRef!),
      access: 'write',
    });
    try {
      const write = await reused.execute({
        operation: 'statement.run',
        target,
        mode: 'write',
        executionMode: 'transaction',
        statements: [
          {
            sql: "UPDATE items SET note = 'changed' WHERE id = 1",
            parameters: [],
          },
        ],
      });
      expect(write).toMatchObject({
        ok: false,
        code: 'database_engine_error',
        cause: { code: expect.stringMatching(/^(25006|42501)$/u) },
      });
    } finally {
      await reused.close();
    }

    // A foreign Account outside the Team reaches neither the connection nor its login.
    await expect(
      resolveConnection(target, 'read', resolution(world, 'stranger')),
    ).rejects.toMatchObject({ code: 'collection_content_unavailable' });
    await expect(
      world.secretsFor('stranger').readSavedSecret(teamRef!),
    ).rejects.toMatchObject({ code: 'saved_secret_unavailable' });

    // A second Team reads with the login the first one has; the first keeps reading.
    const again = await ownerKit(world);
    let bothRef: string | undefined;
    try {
      await again.invokeAction(
        DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1,
        { ...shareInput(ref), audience: { teamGrants: [teamId, 'support'] } },
        owner,
      );
      bothRef = (await world.owner.get(ref.connectionId))?.value.teamReadSecretRef;
      expect(world.secrets.get(bothRef!)).toMatchObject({ value: shared.value, teamGrants: [teamId, 'support'] });
      for (const account of ['member', 'supporter']) {
        const opened = await resolveConnection(target, 'read', resolution(world, account));
        await opened.connection.close();
      }
      // Unshare revokes both grants, detaches the login and names the shared Saved Secret to retire.
      expect(
        await again.invokeAction(
          DATABASE_CONNECTION_UNSHARE_ACTION_LOCAL_ID_V1,
          { target: ref },
          owner,
        ),
      ).toEqual({ ok: true, sharedSecretRef: bothRef, teamLogin: { status: 'disabled' } });
    } finally {
      await again.dispose();
    }
    expect(
      (await world.owner.get(ref.connectionId))?.value.teamReadSecretRef,
    ).toBeUndefined();
    expect(world.grants.get(ref.connectionId)?.size ?? 0).toBe(0);
    for (const account of ['member', 'supporter']) {
      await expect(
        resolveConnection(target, 'read', resolution(world, account)),
      ).rejects.toMatchObject({ code: 'collection_content_unavailable' });
    }
    // The member still holds the Saved Secret until the owner deletes it; the database refuses the login.
    await expect(loginWorks(shared.value)).resolves.toBe(false);
    await expect(loginWorks(ownerUrl)).resolves.toBe(true);
  });

  it('adds a Group to the PostgreSQL reader login and stops both audiences', async () => {
    const world = createTeamWorld();
    const { ref } = await seed(world, 'shared-with-group', ownerUrl);
    const kit = await ownerKit(world);
    const groupId = 'design-group';
    const group = { kind: 'group', groupId, teamId: 'another-team' } as const;
    const target = { kind: 'connection', ...ref } as const;
    try {
      expect(await kit.invokeAction(DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1, shareInput(ref), owner))
        .toEqual({ ok: true });
      const firstRef = (await world.owner.get(ref.connectionId))!.value.teamReadSecretRef!;
      const firstLogin = world.secrets.get(firstRef)!.value;
      expect(await kit.invokeAction(DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1, {
        ...shareInput(ref), audience: { principals: [{ kind: 'team', teamId }, group] },
      }, owner)).toEqual({ ok: true });
      const combinedRef = (await world.owner.get(ref.connectionId))!.value.teamReadSecretRef!;
      expect(world.secrets.get(combinedRef)).toMatchObject({ value: firstLogin, teamGrants: [teamId], groupGrants: [groupId] });
      expect(world.grants.get(ref.connectionId)).toEqual(new Set([teamId, groupId]));

      const rejectRead = (accountId: string) => expect(resolveConnection(target, 'read', resolution(world, accountId)))
        .rejects.toMatchObject({ code: 'collection_content_unavailable' });
      await rejectRead('group-guest');
      world.groupReaders.set('group-guest', [groupId]);
      for (const accountId of ['member', 'group-guest']) {
        const { connection } = await resolveConnection(target, 'read', resolution(world, accountId));
        try {
          expect(await connection.execute({ operation: 'statement.run', target, mode: 'read',
            statement: { sql: 'SELECT note FROM items WHERE id = 1', parameters: [] } }))
            .toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: 'kept' }] }] }] });
        } finally { await connection.close(); }
      }
      world.groupReaders.delete('group-guest');
      await rejectRead('group-guest');
      world.groupReaders.set('group-guest', [groupId]);
      expect(await kit.invokeAction(DATABASE_CONNECTION_UNSHARE_ACTION_LOCAL_ID_V1, { target: ref }, owner))
        .toEqual({ ok: true, sharedSecretRef: combinedRef, teamLogin: { status: 'disabled' } });
      await rejectRead('member');
      await rejectRead('group-guest');
      await expect(loginWorks(firstLogin)).resolves.toBe(false);
      await expect(loginWorks(ownerUrl)).resolves.toBe(true);
    } finally { await kit.dispose(); }
  });

  it('revokes Team access while the database is unreachable and retires the linked login on a second Stop', async () => {
    const world = createTeamWorld();
    const { ref, savedSecretRef } = await seed(world, 'unreachable', ownerUrl);
    const kit = await ownerKit(world);
    try {
      expect(await kit.invokeAction(DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1, shareInput(ref), owner)).toEqual({ ok: true });
      const teamRef = (await world.owner.get(ref.connectionId))!.value.teamReadSecretRef!;
      const teamLogin = world.secrets.get(teamRef)!.value;
      const original = world.secrets.get(savedSecretRef)!;
      world.secrets.set(savedSecretRef, { ...original, value: ownerUrl.replace(encodeURIComponent(directory), encodeURIComponent(join(directory, 'missing'))) });
      expect(await kit.invokeAction(DATABASE_CONNECTION_UNSHARE_ACTION_LOCAL_ID_V1, { target: ref }, owner)).toEqual({
        ok: true, sharedSecretRef: teamRef, teamLogin: { status: 'not_disabled', code: 'database_team_login_not_disabled', statement: expect.any(String) },
      });
      // Members lose the connection at once; the login stays attached so a later Unshare or Remove can retire it.
      expect(world.grants.get(ref.connectionId)?.size ?? 0).toBe(0);
      expect((await world.owner.get(ref.connectionId))?.value.teamReadSecretRef).toBe(teamRef);
      await expect(loginWorks(teamLogin)).resolves.toBe(true);
      world.secrets.set(savedSecretRef, original);
      expect(await kit.invokeAction(DATABASE_CONNECTION_UNSHARE_ACTION_LOCAL_ID_V1, { target: ref }, owner))
        .toEqual({ ok: true, sharedSecretRef: teamRef, teamLogin: { status: 'disabled' } });
      expect((await world.owner.get(ref.connectionId))?.value).toMatchObject({ savedSecretRef });
      expect((await world.owner.get(ref.connectionId))?.value.teamReadSecretRef).toBeUndefined();
      expect(world.grants.get(ref.connectionId)?.size ?? 0).toBe(0);
      await expect(loginWorks(teamLogin)).resolves.toBe(false);

      // Remove never strands a connection: a login it cannot disable is reported beside the removal.
      const forget = databaseActionLocalIdV1(DATABASE_TARGETS_FORGET_ACTION_ID_V1);
      const second = await seed(world, 'unreachable-remove', ownerUrl);
      expect(await kit.invokeAction(DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1, shareInput(second.ref), owner)).toEqual({ ok: true });
      const secondRef = (await world.owner.get(second.ref.connectionId))!.value.teamReadSecretRef!;
      const secondOwner = world.secrets.get(second.savedSecretRef)!;
      world.secrets.set(second.savedSecretRef, { ...secondOwner, value: ownerUrl.replace(encodeURIComponent(directory), encodeURIComponent(join(directory, 'missing'))) });
      const secondLogin = world.secrets.get(secondRef)!.value;
      const removed = await kit.invokeAction(forget, { target: { kind: 'connection', ...second.ref } }, owner) as DatabaseTargetsForgetResultV1;
      expect(removed).toEqual({
        ok: true, sharedSecretRef: secondRef, teamLogin: { status: 'not_disabled', code: 'database_team_login_not_disabled', statement: expect.any(String) },
      });
      expect(JSON.stringify(removed)).not.toContain(parseDatabaseConnectionUrl(secondLogin).password);
      expect(await world.owner.get(second.ref.connectionId)).toBeNull();
      // Nothing in Happier can end that login now; the statement the person is given does.
      await expect(loginWorks(secondLogin)).resolves.toBe(true);
      const { teamLogin: left } = removed;
      if (left?.status !== 'not_disabled' || !left.statement) throw new Error('Expected the statement that ends the login');
      const database = await openDatabaseConnection({ databaseEngines: computerOwnerEngines, connectionString: ownerUrl, access: 'write' });
      try {
        expect(await database.execute({ operation: 'statement.run', target: { kind: 'connection', ownerAccountId: 'owner', connectionId: 'setup' },
          mode: 'write', executionMode: 'transaction', statements: [{ sql: left.statement, parameters: [] }] })).toMatchObject({ ok: true });
      } finally { await database.close(); }
      await expect(loginWorks(secondLogin)).resolves.toBe(false);
    } finally {
      await kit.dispose();
    }
  });

  it('refuses read-only sharing with a typed reason when the engine or login cannot create roles', async () => {
    const world = createTeamWorld();
    const limited = await seed(world, 'limited', limitedUrl);
    const file = join(directory, 'local.sqlite');
    openSqliteDatabaseSync(file).close();
    const sqlite = await seed(
      world,
      'sqlite',
      pathToFileURL(file).toString(),
      'sqlite',
    );
    const kit = await ownerKit(world);
    try {
      await expect(
        kit.invokeAction(
          DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1,
          shareInput(limited.ref),
          owner,
        ),
      ).rejects.toMatchObject({ code: 'database_read_role_setup_failed' });
      await expect(
        kit.invokeAction(
          DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1,
          shareInput(sqlite.ref),
          owner,
        ),
      ).rejects.toMatchObject({ code: 'database_read_only_share_unsupported' });
    } finally {
      await kit.dispose();
    }
    // Nothing was shared and no grant was made.
    expect(
      [...world.secrets.keys()].filter((key) => !key.startsWith('personal-')),
    ).toEqual([]);
    expect(world.grants.size).toBe(0);
    // A member of another owner's Team cannot request the share at all.
    const memberKit = await ownerKit(world);
    try {
      await expect(
        memberKit.invokeAction(
          DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1,
          shareInput({ ownerAccountId: 'member', connectionId: 'limited' }),
          { ...owner, requesterAccount: { accountId: 'member' } },
        ),
      ).rejects.toMatchObject({ code: 'database_target_unavailable' });
    } finally {
      await memberKit.dispose();
    }
  });
});

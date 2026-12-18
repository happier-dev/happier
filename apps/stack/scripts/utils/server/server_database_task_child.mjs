// Child entry for `runServerDatabaseTask` (server_database_task.mjs). It runs with
// cwd = the server directory, reads one JSON request on stdin, opens that server's
// database, runs one task and prints one marked JSON line. Never run it directly.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { parseEnvToObject } from '../env/dotenv.mjs';
import { ensureEnvFileUpdated } from '../env/env_file.mjs';
import { getEnvValue } from '../env/values.mjs';
import { isCanonicalManagedPostgresAuthority, resolveEffectiveDbProvider } from './effective_db_provider.mjs';
import { coercePort } from './port.mjs';

const RESULT_KEY = 'happierServerDatabaseTask';
const serverDir = process.cwd();
const requireFromServer = createRequire(join(serverDir, 'package.json'));

async function importFromServer(specifier) {
  if (/^[a-z]+:/i.test(specifier)) return await import(specifier);
  return await import(pathToFileURL(requireFromServer.resolve(specifier)).href);
}

async function createClient({ access, provider, databaseUrl }) {
  if (access.kind === 'owner') {
    // The server's client-construction owner picks the driver adapter. It is the slim module
    // beside storage/prisma.ts, so a task does not load the server graph.
    const { createDbMaintenanceClient } = await import(pathToFileURL(join(serverDir, 'sources', 'storage', 'prismaClientConstruction.ts')).href);
    return await createDbMaintenanceClient(provider, databaseUrl);
  }
  // LEGACY(Prisma 6): `resolveServerDatabaseAccess` selects this only for a server
  // directory without the owner whose Prisma client is < 7; such a client reads
  // DATABASE_URL itself. Remove with that branch.
  process.env.DATABASE_URL = databaseUrl;
  const mod = await importFromServer(access.clientImport);
  const PrismaClient = mod?.PrismaClient ?? mod?.default?.PrismaClient;
  if (!PrismaClient) throw new Error(`PrismaClient export not found in ${access.clientImport}`);
  return new PrismaClient();
}

async function openDatabase(request, spec, cleanups) {
  let databaseUrl = spec.databaseUrl;
  if (spec.provider === 'pglite') {
    const { acquirePgliteDirLock, recoverPgliteFormatPublication } = await import('@happier-dev/cli-common/firstPartyRuntime/server');
    const releaseLock = await acquirePgliteDirLock(spec.pgliteDbDir, {
      purpose: spec.pgliteLockPurpose ?? 'stack:database task',
    });
    cleanups.unshift(() => releaseLock());
    const { FramedPgliteSocketServer } = await import(pathToFileURL(join(serverDir, 'sources', 'storage', 'pgliteFramedSocketServer.mjs')).href);
    let pglite;
    if (request.access.kind === 'owner') {
      const { openPgliteDatabase } = await import(pathToFileURL(join(serverDir, 'sources', 'storage', 'openPgliteDatabase.ts')).href);
      pglite = await openPgliteDatabase(releaseLock.databaseDir);
    } else {
      // The released Prisma 6 source has its own PGlite engine and cannot read PG19.
      if (await recoverPgliteFormatPublication(releaseLock.databaseDir) === '19') {
        throw new Error('[pglite] This server cannot open the published PG19 database. Use the upgraded server.');
      }
      const { PGlite } = await importFromServer('@electric-sql/pglite');
      pglite = new PGlite(releaseLock.databaseDir);
    }
    cleanups.unshift(() => pglite.close());
    await pglite.waitReady;
    const socketServer = new FramedPgliteSocketServer({ db: pglite, host: '127.0.0.1', port: 0 });
    await socketServer.start();
    cleanups.unshift(() => socketServer.stop());
    const raw = socketServer.getServerConn();
    const url = (() => {
      try {
        return new URL(raw);
      } catch {
        return new URL(`postgresql://postgres@${raw}/postgres?sslmode=disable`);
      }
    })();
    // PGlite serves one connection.
    url.searchParams.set('connection_limit', '1');
    databaseUrl = url.toString();
  }
  if (!databaseUrl) throw new Error(`Missing database URL for ${spec.provider} database task`);
  const db = await createClient({ access: request.access, provider: spec.provider, databaseUrl });
  cleanups.unshift(() => db.$disconnect());
  return db;
}

async function withDatabases(request, specs, run) {
  const cleanups = [];
  try {
    const dbs = [];
    for (const spec of specs) dbs.push(await openDatabase(request, spec, cleanups));
    return await run(...dbs);
  } finally {
    for (const cleanup of cleanups) {
      try {
        await cleanup();
      } catch {
        // Cleanup cannot change the task outcome.
      }
    }
  }
}

async function insertAccounts(db, accounts) {
  return await db.$transaction(async (tx) => {
    let insertedCount = 0;
    for (const a of accounts) {
      const existingById = await tx.account.findUnique({ where: { id: a.id }, select: { id: true, publicKey: true } });
      if (existingById) {
        if (existingById.publicKey !== a.publicKey) {
          throw new Error('account conflict: target Account id has a different public key');
        }
        continue;
      }
      if (a.publicKey != null) {
        const existingByPublicKey = await tx.account.findUnique({ where: { publicKey: a.publicKey }, select: { id: true } });
        if (existingByPublicKey) {
          throw new Error('account conflict: target public key belongs to a different Account');
        }
      }
      await tx.account.create({ data: { id: a.id, publicKey: a.publicKey } });
      insertedCount += 1;
    }
    return { sourceCount: accounts.length, insertedCount };
  });
}

async function installTargetMasterSecret({ secret, path }) {
  const directory = dirname(path);
  const tempFile = join(directory, `.handy-master-secret.${randomUUID()}.tmp`);
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(tempFile, secret + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await rename(tempFile, path);
  } catch (error) {
    await rm(tempFile, { force: true }).catch(() => {});
    throw new Error('[migrate] could not install the target master secret', { cause: error });
  }
}

async function readKeyringForMigration({ raw, path, key }) {
  if (!raw) {
    if (!path) return undefined;
    try {
      raw = await readFile(path, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return undefined;
      throw error;
    }
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`[migrate] ${key} contains invalid JSON`);
  }
}

function matchesLockedDestination(env, { databaseUrl, unpinnedPostgresPort }) {
  const serverComponentName = getEnvValue(env, 'HAPPIER_STACK_SERVER_COMPONENT') || 'happier-server-light';
  const provider = resolveEffectiveDbProvider({ serverComponentName, env });
  if (serverComponentName !== 'happier-server' || !provider.ok || provider.provider !== 'postgres') return false;
  const configuredUrl = getEnvValue(env, 'DATABASE_URL');
  if (configuredUrl) return configuredUrl === databaseUrl.trim();
  if (getEnvValue(env, 'DIRECT_URL')) return false;
  // An ephemeral managed port is held by the infrastructure started for this copy.
  return isCanonicalManagedPostgresAuthority({
    databaseUrl,
    env: { ...env, HAPPIER_STACK_PG_PORT: coercePort(env.HAPPIER_STACK_PG_PORT) ?? unpinnedPostgresPort },
  });
}

async function publishRecovery({ envPath, baseDir, keyrings, sourceSecret, sourceIdentityEnv }, occupied, target, access, sourceDb, targetDb) {
  const targetEnv = parseEnvToObject(await readFile(envPath, 'utf8'));
  if (!matchesLockedDestination(targetEnv, target)) {
    throw new Error('[migrate] target database configuration changed during staging');
  }
  if (access.kind === 'owner') {
    // Enrolled Account proofs are bound to the Home identity; the copy keeps the source Home's.
    const { carryServerIdentityIntoDatabaseCopy } = await import(
      pathToFileURL(join(serverDir, 'sources', 'app', 'serverIdentity', 'serverIdentity.ts')).href
    );
    await carryServerIdentityIntoDatabaseCopy({ source: sourceDb, sourceEnv: sourceIdentityEnv ?? {}, target: targetDb, targetEnv });
  }
  const managed = targetEnv.HAPPIER_STACK_MANAGED_INFRA !== '0';
  // Light uses a configured sealing secret verbatim. Managed targets trim both input forms.
  if (managed && sourceSecret !== sourceSecret.trim()) {
    throw new Error('[migrate] the managed target cannot preserve the source master secret verbatim');
  }
  const configuredSecret = managed ? getEnvValue(targetEnv, 'HANDY_MASTER_SECRET') : targetEnv.HANDY_MASTER_SECRET;
  if (!managed && !configuredSecret?.trim()) {
    throw new Error('[migrate] an unmanaged target must configure HANDY_MASTER_SECRET in its stack env');
  }
  let secretFile;
  let effectiveSecret = configuredSecret;
  if (managed && !configuredSecret) {
    const { readManagedServerMasterSecretFile, resolveManagedServerMasterSecretPath } = await import('./infra/happy_server_infra.mjs');
    secretFile = resolveManagedServerMasterSecretPath(baseDir, targetEnv.HAPPIER_STACK_HANDY_MASTER_SECRET_FILE);
    if (occupied) effectiveSecret = await readManagedServerMasterSecretFile(secretFile);
  }
  if ((occupied || effectiveSecret) && effectiveSecret !== sourceSecret) {
    throw new Error(occupied
      ? '[migrate] cannot merge into an occupied target unless its effective master secret matches the source'
      : '[migrate] target HANDY_MASTER_SECRET differs from the source master secret');
  }

  const updates = [];
  const startupKeyrings = {};
  for (const { key, sourceValue, sourcePath, targetPath } of keyrings) {
    const source = await readKeyringForMigration({ raw: sourceValue, path: sourcePath, key });
    const raw = getEnvValue(targetEnv, key);
    const existing = await readKeyringForMigration({ raw, path: targetPath, key });
    if (source !== undefined && existing !== undefined && !isDeepStrictEqual(source, existing)) {
      throw new Error(`[migrate] target ${key} differs from the source keyring`);
    }
    startupKeyrings[key] = JSON.stringify(source === undefined ? existing : source);
    if (source !== undefined && !raw) updates.push({ key, value: startupKeyrings[key] });
  }
  if (access.kind === 'owner') {
    const { readServerKeyrings } = await import(pathToFileURL(join(serverDir, 'sources', 'modules', 'serverKeyring.ts')).href);
    readServerKeyrings(startupKeyrings, sourceSecret);
  }
  const mode = updates.length ? 0o600 : undefined;
  if (secretFile) {
    await installTargetMasterSecret({ path: secretFile, secret: sourceSecret });
    updates.push({ key: 'HAPPIER_STACK_HANDY_MASTER_SECRET_FILE', value: secretFile });
  }
  await ensureEnvFileUpdated({ envPath, updates, mode });
}

async function copyLightToServer(sourceDb, targetDb, { force, access, recovery, target }) {
  // Keep the destination admission exclusive through recovery publication and commit.
  const [{ acquired }] = await targetDb.$queryRaw`
    SELECT pg_try_advisory_xact_lock(hashtextextended('happier-stack:light-to-server', 0)) AS acquired
  `;
  if (!acquired) {
    throw Object.assign(new Error('[migrate] another migration is copying into this target'), {
      code: 'EMIGRATIONTARGETBUSY',
    });
  }
  const existingAccounts = await targetDb.account.count();
  const existingSessions = await targetDb.session.count();
  const existingMessages = await targetDb.sessionMessage.count();
  const occupied = existingAccounts > 0 || existingSessions > 0 || existingMessages > 0;
  if (occupied && !force) {
    throw new Error(
      `[migrate] target database is not empty (accounts=${existingAccounts}, sessions=${existingSessions}, messages=${existingMessages}).\n`
        + 'Pass --force to attempt a merge with a matching master secret, or migrate into a fresh stack.',
    );
  }
  if (occupied && !recovery) {
    throw new Error('[migrate] cannot merge into an occupied target unless its effective master secret matches the source');
  }
  // Admit the same snapshot rows that will be copied, before publishing any recovery material.
  const sessionRows = await sourceDb.session.findMany();
  const hasTeamSession = sessionRows.some(row => row.primaryTeamId != null);
  const hasTeamGrant = !hasTeamSession && access.kind !== 'legacy-prisma6' && await sourceDb.sessionGrant.findFirst({
    where: { OR: [{ teamId: { not: null } }, { teamGroupId: { not: null } }] },
    select: { id: true },
  });
  if (hasTeamSession || hasTeamGrant) {
    throw Object.assign(new Error(
      '[migrate] The source contains Team-linked Sessions. Keep them on the source stack to preserve their Team sharing policy.',
    ), { code: 'EMIGRATIONTEAMSESSIONS' });
  }
  if (recovery) await publishRecovery(recovery, occupied, target, access, sourceDb, targetDb);
  const copyAll = async (model) => {
    const rows = await sourceDb[model].findMany();
    if (rows.length) await targetDb[model].createMany({ data: rows, skipDuplicates: true });
    return rows.length;
  };
  const accountRows = await sourceDb.account.findMany();
  const insertedAccounts = accountRows.length ? await targetDb.account.createManyAndReturn({
    data: accountRows, skipDuplicates: true, select: { id: true },
  }) : [];
  const insertedAccountIds = new Set(insertedAccounts.map(row => row.id));
  const authConflict = () => Object.assign(new Error(
    '[migrate] Account sign-in data conflicts with the target. Migrate into a fresh stack.',
  ), { code: 'EMIGRATIONAUTHCONFLICT' });
  const skippedAccounts = accountRows.filter(row => !insertedAccountIds.has(row.id));
  if (skippedAccounts.length) {
    const existing = await targetDb.account.findMany({
      where: { id: { in: skippedAccounts.map(row => row.id) } },
      select: { id: true, publicKey: true },
    });
    const publicKeysById = new Map(existing.map(row => [row.id, row.publicKey]));
    // Keyless IDs cannot prove the two databases refer to the same Account.
    if (skippedAccounts.some(row => !row.publicKey || publicKeysById.get(row.id) !== row.publicKey)) {
      throw authConflict();
    }
  }
  const authModels = access.kind === 'legacy-prisma6'
    ? [['accountIdentity', 'profile']]
    : [
      ['accountIdentity', 'profile'],
      ['accountEmail'],
      ['accountPasswordCredential'],
      ['accountSignIn', 'refreshCredentialHistory'],
    ];
  for (const [model, optionalJson] of authModels) {
    const rows = await sourceDb[model].findMany();
    if (!rows.length) continue;
    // A forced merge cannot add credentials to an existing Account or resurrect a revoked sign-in.
    if (rows.some(row => !insertedAccountIds.has(row.accountId))) throw authConflict();
    try {
      // Prisma reads SQL NULL as null but writes null JSON inputs as JSON null.
      const data = optionalJson ? rows.map(row => {
        const { [optionalJson]: value, ...rest } = row;
        return value === null ? rest : { ...rest, [optionalJson]: value };
      }) : rows;
      await targetDb[model].createMany({ data });
    } catch (error) {
      if (error?.code === 'P2002') throw authConflict();
      throw error;
    }
  }
  const machines = await copyAll('machine');
  if (sessionRows.length) {
    // Older Light databases can still expose the generated needsAttention column.
    // The target defaults provenance FKs to NULL because the copy omits the token and managed Machine records.
    const data = sessionRows.map(({
      needsAttention: _generated,
      createdByApiTokenId: _apiToken,
      managedCreationId: _managedCreation,
      ...row
    }) => row);
    await targetDb.session.createMany({ data, skipDuplicates: true });
  }
  // The released Prisma 6 schema kept the owner's key on Session itself.
  if (access.kind !== 'legacy-prisma6' || sourceDb.sessionDataKeyEnvelope) {
    await copyAll('sessionDataKeyEnvelope');
  }
  const accessKeys = await copyAll('accessKey');
  // Messages: stream in batches to avoid high memory.
  let messages = 0;
  const batchSize = 1000;
  let cursor = null;
  while (true) {
    const page = await sourceDb.sessionMessage.findMany({
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      take: batchSize,
    });
    if (!page.length) break;
    cursor = page[page.length - 1].id;
    await targetDb.sessionMessage.createMany({ data: page, skipDuplicates: true });
    messages += page.length;
    if (messages % (batchSize * 20) === 0) process.stderr.write(`[migrate] staged ${messages} messages...\n`);
  }
  await copyAll('sessionPendingMessage');
  return { accounts: accountRows.length, sessions: sessionRows.length, messages, machines, accessKeys };
}

const TASKS = {
  'account-count': async (request) => await withDatabases(request, [request],
    async db => ({ accountCount: await db.account.count() })),
  'list-accounts': async (request) => await withDatabases(request, [request],
    async db => await db.account.findMany({ select: { id: true, publicKey: true }, orderBy: { id: 'asc' } })),
  'insert-accounts': async (request) => await withDatabases(request, [request],
    async db => await insertAccounts(db, Array.isArray(request.accounts) ? request.accounts : [])),
  'migration-ledger': async (request) => await withDatabases(request, [request], async (db) => {
    const { readPrismaMigrationLedger } = await import('@happier-dev/cli-common/firstPartyRuntime/server');
    const rows = await readPrismaMigrationLedger(sql => db.$queryRawUnsafe(sql));
    // Only the admission facts cross the process boundary.
    return rows.map(row => ({
      migration_name: row.migration_name,
      finished_at: row.finished_at == null ? null : String(row.finished_at),
      rolled_back_at: row.rolled_back_at == null ? null : String(row.rolled_back_at),
    }));
  }),
  'copy-light-to-server': async (request) => await withDatabases(request, [request.source, request.target],
    async (sourceDb, targetDb) => {
      // Let large copies run past Prisma's five-second default, up to the Node timer maximum.
      return await targetDb.$transaction(tx => copyLightToServer(sourceDb, tx, {
        access: request.access,
        force: request.force === true,
        recovery: request.recovery,
        target: request.target,
      }), { timeout: 2_147_483_647, isolationLevel: 'ReadCommitted' });
    }),
};

try {
  const request = JSON.parse(readFileSync(0, 'utf8'));
  const task = TASKS[request.task];
  if (!task) throw new Error(`Unknown server database task: ${request.task}`);
  const result = await task(request);
  process.stdout.write(`\n${JSON.stringify({ [RESULT_KEY]: { ok: true, result } })}\n`);
  process.exit(0);
} catch (e) {
  process.stdout.write(`\n${JSON.stringify({ [RESULT_KEY]: { ok: false, error: { name: e?.name, message: e?.message, code: e?.code } } })}\n`);
  process.exit(1);
}

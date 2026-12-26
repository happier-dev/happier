import { createHash } from 'node:crypto';
import { constants, existsSync, lstatSync } from 'node:fs';
import { cp, mkdir, readFile, rename } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeOwnedDirectorySync } from '../utils/fs/fs.mjs';
import { runCommand } from '../utils/proc/proc.mjs';

export async function usesServerSources({ worktree, file, source, serverRoot, visited = new Set() }) {
  // Some CLI tests dynamically import a Server path held in a variable.
  if (source.includes('server/sources/')) return true;
  const { cliDistBuildManifest } = await import('../utils/cli/cliDistBuildManifestLoader.mjs');
  for (const specifier of cliDistBuildManifest.extractModuleSpecifiers(source)) {
    if (specifier === '@happier-dev/server' || specifier.startsWith('@happier-dev/server/')) return true;
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
    const target = resolve(worktree, dirname(file), specifier);
    if (target.startsWith(join(serverRoot, 'sources') + sep)) return true;
    // Composed suites also import shared test helpers that own their Server setup.
    if (!/\.(?:testkit|test-support)(?:\.[cm]?[jt]sx?)?$/u.test(specifier) || !target.startsWith(worktree + sep)) continue;
    for (const path of [target, `${target}.ts`, target.replace(/\.js$/u, '.ts')]) {
      if (visited.has(path)) continue;
      visited.add(path);
      const contents = await readFile(path, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (contents !== null && await usesServerSources({ worktree, file: relative(worktree, path),
        source: contents, serverRoot, visited })) return true;
    }
  }
  return false;
}

/** The server's Prisma generator (apps/server/scripts/generateClients.ts) writes
 * each client from one schema and stamps it with the sha256 of that schema. */
export const SERVER_GENERATED_CLIENTS = Object.freeze([
  { schema: 'apps/server/prisma/schema.prisma' },
  { schema: 'apps/server/prisma/sqlite/schema.prisma', client: 'apps/server/generated/sqlite-client' },
  { schema: 'apps/server/prisma/mysql/schema.prisma', client: 'apps/server/generated/mysql-client' },
]);
export const SERVER_GENERATED_CLIENT_STAMP = '.happier-source-schema.sha256';

export const SERVER_SCHEMA_SYNC = {
  entry: 'apps/server/scripts/schemaSync.ts',
  inputs: [SERVER_GENERATED_CLIENTS[0].schema, 'apps/server/sources/app/kv/userKvKeyStorage.ts'],
  outputs: [...SERVER_GENERATED_CLIENTS.slice(1).map(({ schema }) => schema), 'apps/server/sources/storage/enums.generated.ts'],
};
export const SERVER_GENERATED_CLIENT_INPUTS = [
  SERVER_SCHEMA_SYNC.entry, ...SERVER_SCHEMA_SYNC.inputs, ...SERVER_SCHEMA_SYNC.outputs,
  'apps/server/scripts/generateClients.ts', 'apps/server/scripts/prismaCli.ts',
  'apps/server/scripts/prismaInstallLayout.mjs', 'apps/server/prisma.config.ts',
  'apps/server/scripts/runCommand.ts', 'apps/server/package.json', 'apps/server/scripts/runTsx.mjs',
  'apps/server/tsconfig.exec.json', 'apps/server/tsconfig.json', 'apps/stack/scripts/utils/proc/pm.mjs',
];

export async function prepareRunLocalServerClients({ dir, env, signal }) {
  // The judged checkout uses its authored generator and borrows only the installation.
  const preparer = pathToFileURL(join(dir, 'apps/stack/scripts/utils/proc/pm.mjs')).href;
  const result = await runCommand(process.execPath, ['--conditions=happier-source', '--input-type=module', '--eval', `
    const [preparer, dir, serverDir] = process.argv.slice(1);
    const { ensureServerGeneratedProviderOutputs } = await import(preparer);
    await ensureServerGeneratedProviderOutputs(serverDir, dir, { runLocalOnly: true });
  `, '--', preparer, dir, join(dir, 'apps/server')], { cwd: dir, env, signal, stdio: 'inherit', ownedProcessGroup: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Exact Server provider preparation exited with ${result.signal ?? result.status}`);
}

/** Entry loads and exact validation both seed a clean tree before its own generator checks freshness. */
export async function serverGeneratedClientPaths({ dir, installIdentity, root }) {
  const inputs = await Promise.all(SERVER_GENERATED_CLIENT_INPUTS.map(async path => {
    try { return createHash('sha256').update(await readFile(join(dir, path))).digest('hex'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
  }));
  // The admitted installation identifies the Prisma CLI, client and JSON types generator together.
  const key = createHash('sha256').update(JSON.stringify([inputs, installIdentity])).digest('hex');
  const cacheDir = join(root, 'generated');
  return { key, cacheDir, cached: join(cacheDir, key), own: join(dir, 'apps/server/generated') };
}

function copyClients(from, to) {
  return cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE,
    filter: path => {
      if (lstatSync(path).isSymbolicLink()) throw new Error('Generated clients must be private files');
      return true;
    } });
}

// Keep only the last successful worker seed. Serialize copies and replacement,
// never the generator or the test. A killed publisher leaves only fixed staging.
async function copyWorkerClients({ cacheDir, cached, own }, publish, signal) {
  const { withBaseLock } = await import('./source_revision_install.mjs');
  const staging = cacheDir + '.building';
  try {
    return await withBaseLock(cacheDir, signal, async () => {
      if (publish) {
        removeOwnedDirectorySync(staging);
        if (existsSync(cacheDir)) {
          // A killed eviction must never leave a partially deleted key readable.
          await rename(cacheDir, staging);
          removeOwnedDirectorySync(staging);
        }
        await copyClients(own, staging);
        await mkdir(cacheDir, { recursive: true });
        await rename(staging, cached);
      } else {
        if (!existsSync(cached)) return false;
        await copyClients(cached, own);
      }
      return true;
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (!publish) removeOwnedDirectorySync(own);
    console.error(`[server generated clients] could not ${publish ? 'retain' : 'reuse'} worker Prisma clients (${error.code})`);
    return false;
  }
}

/** Seed a private checkout before its generator checks freshness. Unscoped
 * RED/GREEN still transfer their private copy within one command's scratch. */
export async function prepareExactServerClients({ dir, installIdentity, root, retain, workerRoot, signal }, generate) {
  if (!installIdentity || (!workerRoot && !retain && !existsSync(join(root, 'generated')))) return await generate();
  const paths = await serverGeneratedClientPaths({ dir, installIdentity, root: workerRoot ?? root });
  const { own, cached } = paths;
  // A tree that supplies its own outputs must reach its generator unchanged.
  if (lstatSync(own, { throwIfNoEntry: false })) return await generate();
  if (workerRoot) {
    const seeded = await copyWorkerClients(paths, false, signal);
    await generate();
    if (!seeded && existsSync(own)) await copyWorkerClients(paths, true, signal);
    return;
  }
  if (!retain && existsSync(cached)) {
    try { await rename(cached, own); }
    catch (error) { console.error(`[server generated clients] could not reuse Prisma clients (${error.code}), preparing fresh outputs`); }
  }
  await generate();
  if (retain && existsSync(own)) {
    try { await copyClients(own, cached); }
    catch (error) {
      // RED finishes before GREEN can start. Retire a failed copy before the next phase.
      console.error(`[server generated clients] could not retain Prisma clients (${error.code}), the build will generate its own`);
      removeOwnedDirectorySync(cached);
    }
  }
}

/** Resolve output placement through the server owner, including borrowed installations. */
export function resolveServerGeneratedClients({ repoDir, sourceDir = repoDir }) {
  // MIT artifact builds load this module with apps/server moved out of the checkout.
  const { resolveServerPrismaInstallLayout } = createRequire(import.meta.url)('../../../server/scripts/prismaInstallLayout.mjs');
  const requireFromServer = createRequire(join(sourceDir, 'apps/server/package.json'));
  return SERVER_GENERATED_CLIENTS.map(entry => ({
    schema: entry.schema,
    client: entry.client ?? relative(repoDir, resolveServerPrismaInstallLayout({
      serverRoot: join(repoDir, 'apps/server'), resolveInstalledPath: specifier => requireFromServer.resolve(specifier),
    }).defaultClientDir).split('\\').join('/'),
  }));
}

/**
 * The one reuse rule for generated server clients: a client serves a tree only
 * while its stamp names that tree's schema bytes. Readers are synchronous and
 * return bytes or null (`readSchema` from the judged tree, `readStamp` from where
 * the candidate client lives), so build captures and Git-tree checks share it.
 * @returns {string[]} the client directories that do not match
 */
export function readStaleServerGeneratedClients({ readSchema, readStamp,
  repoDir, clients }) {
  const stale = [];
  for (const entry of SERVER_GENERATED_CLIENTS) {
    const { schema } = entry;
    const source = readSchema(schema);
    if (!source) continue;
    clients ??= resolveServerGeneratedClients({ repoDir });
    const { client } = clients.find(candidate => candidate.schema === schema);
    const stamp = readStamp(`${client}/${SERVER_GENERATED_CLIENT_STAMP}`);
    if (stamp?.toString('utf8').trim() !== createHash('sha256').update(source).digest('hex')) stale.push(client);
  }
  return stale;
}

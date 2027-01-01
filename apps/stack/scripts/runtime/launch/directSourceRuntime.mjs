import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { cp, mkdtemp, readFile, rename, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  IROH_NATIVE_ROOT, PROCESS_CUSTODY_ROOT, isDaemonNativeBuildInput, sourceRuntimeCargoTarget, sourceRuntimeIrohInputDigest,
} from '../../build/sourceRuntimeNativeInputs.mjs';

import { sourceBuildNodeArgs } from '../../utils/proc/sourceBuildNodeArgs.mjs';
import { sourceGuestPackageLaunch, sourceGuestPackageWorkerArgs, SOURCE_GUEST_PACKAGE_WORKER } from '../../build/source_guest_package.mjs';

export { isDirectSourceRuntimeMode } from '../shared/runtime_mode.mjs';

const SOURCE_FILE = /\.(?:[cm]?ts|tsx|[cm]?js)$/u;
let directGeneration = 0;

/** Where the source loader (cli-common registerSourceRuntime) lists the checkout files one
 * generation loads. A replacement overlaps its predecessor, so the last few lists stay. */
function prepareLoadedSource({ stackBaseDir, component, identity }) {
  const directory = join(stackBaseDir, 'cache', 'direct-source-loaded', component);
  mkdirSync(directory, { recursive: true });
  const retired = readdirSync(directory).filter(name => name !== `${identity}.txt`).sort().slice(0, -3);
  for (const name of retired) rmSync(join(directory, name), { force: true });
  return { path: join(directory, `${identity}.txt`), preparedAtMs: Date.now() };
}

/** Whether an edit since `launch` was prepared can change what its process runs. The process
 * loads a module only through the source loader, so a module it never listed (a test, a file of
 * types, another component's code) cannot. Other files can be read without the loader. */
export async function directSourceEditsReach(launch, readChangedFiles, daemonRepoDir) {
  if (!launch?.loadedSource || !readChangedFiles) return true;
  const [changed, loaded] = await Promise.all([readChangedFiles(launch.loadedSource.preparedAtMs),
    readFile(launch.loadedSource.path, 'utf8').catch(() => null)]);
  if (!changed || !loaded) return true;
  if (daemonRepoDir && await daemonPreparationInputsReach(daemonRepoDir, changed.map(path => relative(daemonRepoDir, path)))) {
    return true;
  }
  const files = new Set(loaded.split('\n'));
  return changed.some(path => {
    if (!SOURCE_FILE.test(path)) return true;
    try { return files.has(realpathSync(path)); } catch { return files.has(path); }
  });
}

/** Daemon preparation reads files outside its loaded JavaScript graph. */
export async function daemonPreparationInputsReach(repoDir, changed) {
  const paths = changed.map(path => path.replaceAll('\\', '/'));
  if (paths.some(isDaemonNativeBuildInput)) return true;
  if (!paths.length || !existsSync(join(repoDir, 'packages/plugins'))) return false;
  const { sourceCliPluginUiInputsReach } = await import('../../../../cli/scripts/prepareSourcePluginUiArtifacts.mjs');
  return sourceCliPluginUiInputsReach(repoDir, paths);
}

/** The launch record a bundled source runtime would supply, pointing at the checkout. Each
 * preparation is a new generation: the reload owner must restart for every admitted change. */
export function resolveDirectSourceRuntimeLaunch({ repoDir, component, stackBaseDir, serverComponent, dbProvider, env = {} }) {
  const nodeArgs = ['--conditions=happier-source', '--import',
    pathToFileURL(join(repoDir, 'packages/cli-common/registerSourceRuntime.mjs')).href];
  const identity = `direct-${Date.now().toString(36)}-${(directGeneration += 1)}`;
  const loadedSource = stackBaseDir ? prepareLoadedSource({ stackBaseDir, component, identity }) : undefined;
  const loadedSourceEnv = loadedSource ? { HAPPIER_SOURCE_RUNTIME_LOADED_FILES: loadedSource.path } : {};
  if (component === 'daemon') {
    // resolveSourceRevisionCliRuntimeFlags (cli-common) owns the CLI loader flags for every
    // launcher, including the CLI's own detached daemon relaunch.
    return { identity, launch: { entrypoint: join(repoDir, 'apps/cli/src/index.ts'), cliDir: join(repoDir, 'apps/cli'),
      env: loadedSourceEnv, ...(loadedSource ? { loadedSource } : {}) } };
  }
  if (component !== 'server') throw new Error(`[direct-source] unsupported component: ${component}`);
  const serverDir = join(repoDir, 'apps/server');
  const guestPackage = env.HAPPIER_DEV_GUEST_CLI_EXPORT === '1' ? sourceGuestPackageLaunch({
    cwd: repoDir, env,
    homeEnvModule: pathToFileURL(join(serverDir, 'sources/app/home/settings/startupHomeEnv.ts')).href,
    args: sourceBuildNodeArgs({ repoDir, scriptPath: SOURCE_GUEST_PACKAGE_WORKER,
      args: sourceGuestPackageWorkerArgs({ directStackBaseDir: stackBaseDir, sourceRepoDir: repoDir }) }),
  }) : null;
  if (guestPackage) nodeArgs.push('--import', guestPackage.preload);
  return { identity, launch: { identity, serverComponent, dbProvider, serverDir, nodeArgs,
    entrypoint: join(serverDir, 'sources', serverComponent === 'happier-server' ? 'main.ts' : 'main.light.ts'),
    // The loader's existing retained-transform contract (as for revision-tree Homes):
    // a restart re-transforms only the files that changed.
    ...(loadedSource ? { loadedSource } : {}),
    // Only the light entry waits for its activation (apps/server flavors/light/activation.ts).
    loadsBeforeActivation: serverComponent !== 'happier-server',
    env: { ...loadedSourceEnv, ...guestPackage?.env, HAPPIER_SOURCE_RUNTIME_ONE_SHOT: '1',
      HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR: join(stackBaseDir, 'cache', 'direct-source-tsx') } } };
}

const PLUGIN_TOOLS = 'apps/cli/scripts/build-owned';

/** The folder whose `assets/bundled-plugin-manifests` fit the source this daemon loads: the checkout's when they do, which
 * a schema edited or landed a moment ago prevents, else the Stack's own, which the generator writes when needed: also when
 * the checkout's have changed since, because an old copy loads but lacks what was added after it. That
 * takes about three minutes, and the daemon that runs stays up meanwhile. */
async function preparePluginManifestRoot({ repoDir, stackBaseDir, env, signal, logger }) {
  const checkout = join(repoDir, 'apps/cli');
  const check = join(repoDir, PLUGIN_TOOLS, 'bundledPlugins/actionSurfaceParity.ts');
  if (!stackBaseDir || !existsSync(check)) return checkout;
  const { run, runCapture } = await import('../../utils/proc/proc.mjs');
  const output = join(stackBaseDir, 'cache', 'direct-plugin-manifests');
  const own = join(output, 'apps/cli');
  const nodeEnv = { ...env, HAPPIER_SOURCE_RUNTIME_ONE_SHOT: '1',
    HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR: join(stackBaseDir, 'cache', 'direct-source-tsx') };
  const code = `const { readBundledManifestFindings } = await import(${JSON.stringify(pathToFileURL(check).href)});
    console.log(JSON.stringify(${JSON.stringify([checkout, own])}.map(root => {
      try { return readBundledManifestFindings(root); } catch (error) { return [error.message]; }
    })));`;
  const made = `${output}.${process.pid}`;
  const madeAt = new Date();
  try {
    const [stored, last] = JSON.parse(await runCapture(process.execPath,
      sourceBuildNodeArgs({ repoDir, scriptPath: '--input-type=module', args: ['-e', code] }), { cwd: repoDir, signal, env: nodeEnv }));
    if (!stored.length) return checkout;
    const behind = `the stored plugin manifests don't fit the source (${stored[0]}${stored.length > 1 ? `, ${stored.length - 1} more` : ''})`;
    const manifests = join(checkout, 'assets/bundled-plugin-manifests');
    if (!last.length && readdirSync(manifests).every(name => statSync(join(manifests, name)).mtimeMs <= statSync(output).mtimeMs)) {
      logger.log(`[local] ${behind}; using this Stack's own`);
      return own;
    }
    logger.log(`[local] ${behind}; writing this Stack's own, about three minutes`);
    await run(process.execPath, sourceBuildNodeArgs({ repoDir, scriptPath: join(repoDir, PLUGIN_TOOLS, 'generateBundledPluginEntries.ts'),
      args: ['--mode', 'write', '--daemon-projections', '--daemon-output-root', made] }), { cwd: repoDir, env: nodeEnv, signal,
      stdio: ['ignore', 'ignore', 'inherit'], captureFailureDiagnostic: true, terminateGroupOnExit: true });
    await rm(output, { recursive: true, force: true });
    await rename(made, output);
    // Its sources were read from here on.
    await utimes(output, madeAt, madeAt);
    return own;
  } catch (error) {
    signal?.throwIfAborted();
    logger.warn(`[local] could not prepare plugin manifests of this Stack's own, using the stored ones: ${error.err?.trim() || error.message}`);
    return checkout;
  } finally {
    await rm(made, { recursive: true, force: true });
  }
}

/** Prepare host Session executables and bundled plugin screens before launching the daemon. */
export async function prepareDirectSourceDaemonLaunch({ repoDir, stackBaseDir, env = process.env, signal, logger = console }) {
  // Always named, so that a daemon which starts its own successor passes on what this start chose.
  const manifests = { HAPPIER_SOURCE_RUNTIME_PLUGIN_MANIFEST_ROOT: await preparePluginManifestRoot({ repoDir, stackBaseDir, env, signal, logger }) };
  // Source-runtime fixtures can omit the entire native source closure.
  if (existsSync(join(repoDir, PROCESS_CUSTODY_ROOT)) || existsSync(join(repoDir, IROH_NATIVE_ROOT, 'rust'))) {
    const { prepareNativeCustody, prepareSessionTargetCustody, prepareIrohNodeAddon } =
      await import('../../../../cli/scripts/prepareNativeCustody.ts');
    const { runCapture, redactFailureDiagnostic } = await import('../../utils/proc/proc.mjs');
    const { readSourceRuntimeIrohInputDigests } = await import('../../utils/fs/workspaceBuildInputs.mjs');
    const readIrohInputDigest = () => sourceRuntimeIrohInputDigest(readSourceRuntimeIrohInputDigests(repoDir));
    const cargoTarget = inputDigest => sourceRuntimeCargoTarget(join(dirname(stackBaseDir), 'source-bundles'), inputDigest);
    const run = (command, args, options) => runCapture(command, args, { ...options, signal });
    const log = line => { if (line.includes(' rebuilt ')) console.error(line); };
    const describeFailure = error => {
      const stderr = error.cause?.err ?? error.cause?.stderr;
      return redactFailureDiagnostic(typeof stderr === 'string' && stderr.trim()
        ? `${error.message.split('\n')[0]}: ${stderr.trim().split(/\r?\n/u).join(' ')}`
        : error.message.split('\n')[0], env);
    };
    try {
      await prepareNativeCustody(join(repoDir, 'apps/cli'), run, {
        env, sessionTargets: false, log, resolveCargoTargetDir: async () => cargoTarget(readIrohInputDigest()),
      });
    } catch (error) {
      throw new Error(describeFailure(error), { cause: error });
    }
    if (env.HAPPIER_DEV_GUEST_CLI_EXPORT === '1') {
      try {
        signal?.throwIfAborted();
        await prepareSessionTargetCustody(join(repoDir, 'apps/cli'), run, { env, log });
        signal?.throwIfAborted();
      } catch (error) {
        if (signal?.aborted) throw error;
        // A missing musl toolchain only affects Sessions placed on an SSH target.
        console.error(describeFailure(error));
      }
    }
    try {
      await prepareIrohNodeAddon(join(repoDir, 'apps/cli'), run,
        { env, log, readInputIdentity: readIrohInputDigest, resolveCargoTargetDir: cargoTarget });
    } catch (error) {
      if (signal?.aborted) throw error;
      // Optional: without it a Computer still accepts ordinary Sessions through the Home.
      console.error(describeFailure(error));
    }
  }
  if (existsSync(join(repoDir, 'packages/plugins'))) {
    try {
      const [{ prepareSourceCliPluginUiInOwnProcess }, { sourceRevisionTreesRoot }] = await Promise.all([
        import('../../build/source_revision_tree.mjs'), import('../../build/source_revision_install.mjs'),
      ]);
      await prepareSourceCliPluginUiInOwnProcess({ repoDir, compilerDir: fileURLToPath(new URL('../../../../../', import.meta.url)),
        treesRoot: sourceRevisionTreesRoot(stackBaseDir), env: { ...env, ...manifests }, signal });
    } catch (error) {
      // The publisher reports individual plugin failures. Its own failure is
      // optional too: a Computer still has to accept ordinary Sessions.
      const { redactFailureDiagnostic } = await import('../../utils/proc/proc.mjs');
      console.error(redactFailureDiagnostic(`[source-ui] Unable to prepare bundled plugin screens: ${error.message}`, env));
    }
  }
  const prepared = resolveDirectSourceRuntimeLaunch({ repoDir, stackBaseDir, component: 'daemon' });
  return { ...prepared, launch: { ...prepared.launch, env: { ...prepared.launch.env, ...manifests } } };
}

/** An edit made meanwhile can use a name it lost the import of. The Server starts with it and fails at the
 * first request that needs it, so a serving Home is not replaced by one. The note `HAPPIER_STACK_NOTE`
 * keeps a line about it until the names are back. A check that cannot run holds nothing up. */
export async function refuseUndefinedServerNames({ repoDir, stackName, env, signal, logger = console }) {
  const config = join(repoDir, 'apps/server/undefinedNames.oxlintrc.json');
  const oxlint = join(repoDir, 'node_modules/oxlint/bin/oxlint');
  if (!existsSync(config) || !existsSync(oxlint)) return;
  const { runCaptureResult } = await import('../../utils/proc/proc.mjs');
  const result = await runCaptureResult(process.execPath,
    [oxlint, '--threads=4', '--format=unix', '-c', config, 'apps/server/sources'], { cwd: repoDir, env, signal });
  signal?.throwIfAborted();
  const found = result.out.split('\n').filter(line => /^\S+:\d+:\d+: /u.test(line));
  if (!result.ok && !found.length) logger.warn(`[local] watch: could not look for undefined names: ${result.err || result.out}`);
  const text = found.length ? `${found.slice(0, 5).map(line => line.replace(/ \[[^\]]*\]$/u, '')).join('\n')}${
    found.length > 5 ? `\n(${found.length - 5} more)` : ''}` : null;
  const note = String(env.HAPPIER_STACK_NOTE ?? '').trim();
  try {
    // Loaded here: the published package does not have the repository's own scripts.
    if (note) (await import('../../../../../scripts/landed/ownLine.mjs')).writeOwnLine(resolve(repoDir, note),
      `${stackName} (writes this line itself):`, text && `keeps its running Home; the next change tries again: ${text}`);
  } catch (error) {
    logger.error(`[local] watch: could not write the note: ${error.message}`);
  }
  if (text) {
    throw Object.assign(new Error(`the running Home stays, the source has names nobody defines:\n${text}`),
      { code: 'direct_source_undefined_names' });
  }
}

const SQLITE_MIGRATIONS = 'apps/server/prisma/sqlite/migrations/';
const SERVER_SCHEMA = 'apps/server/prisma/schema.prisma';
const preparedDatabaseKeys = new Map();

/** Direct mode builds no bundle, so nothing else deploys migrations or regenerates the Prisma
 * clients before the Home starts (the Node light server does not migrate itself). Deploy the
 * committed SQLite migrations through the canonical deploy and let the server's generator owner
 * refresh its clients: on the first start of this process, then only when the committed migrations
 * or the Prisma schema change. Uncommitted migration folders stay out, as in captured source. The
 * client is generated from the checkout's schema, so an uncommitted schema refuses the start: its
 * client asks for columns the database lacks, and every Session then answers 500. */
export async function prepareDirectSourceServerDatabase({ repoDir, serverDir, dbProvider, env, signal }, {
  deployMigrations = async options => (await import('../../utils/server/infra/happy_server_infra.mjs'))
    .applyHappyServerMigrations(options),
  generateClients = async (...args) => (await import('../../utils/proc/pm.mjs'))
    .ensureServerGeneratedProviderOutputs(...args),
} = {}) {
  if (dbProvider !== 'sqlite') {
    throw Object.assign(new Error(`[direct-source] a direct Home needs SQLite; ${dbProvider} migrations are not deployed here`),
      { code: 'direct_source_database_unsupported' });
  }
  const [{ readCommittedMigrationSelection }, { gitBlobId }, { runCapture }] = await Promise.all([
    import('../../build/committed_migrations.mjs'), import('../../build/source_revision.mjs'), import('../../utils/proc/proc.mjs')]);
  const selection = await readCommittedMigrationSelection({ repoDir });
  const schema = await readFile(join(repoDir, SERVER_SCHEMA));
  const committed = await runCapture('git', ['-C', repoDir, 'rev-parse', `${selection.revision}:${SERVER_SCHEMA}`], { signal });
  if (gitBlobId(schema) !== committed.trim()) {
    // The edit may have reached the installed client already: refresh it at the next start, also when the schema is back.
    preparedDatabaseKeys.delete(repoDir);
    const diff = await runCapture('git', ['-C', repoDir, 'diff', '--no-ext-diff', '-U0', selection.revision, '--', SERVER_SCHEMA], { signal });
    const lines = diff.split('\n').filter(line => /^[+-](?![+-]{2} )/u.test(line));
    throw Object.assign(new Error(`${SERVER_SCHEMA} has edits that are not landed; the Home starts again from this checkout once they are landed with their migration or taken out:\n${
      lines.slice(0, 8).join('\n')}${lines.length > 8 ? `\n(${lines.length - 8} more lines)` : ''}`), { code: 'direct_source_schema_uncommitted' });
  }
  const hash = createHash('sha256').update(schema);
  for (const [path, { id }] of Object.entries(selection.tree).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (path.startsWith(SQLITE_MIGRATIONS)) hash.update(`${path}\0${id}\0`);
  }
  const key = hash.digest('hex');
  if (preparedDatabaseKeys.get(repoDir) === key) return false;
  // First the clients: in a fresh checkout the deploy itself has none to load.
  await generateClients(serverDir, repoDir, { env, signal, quiet: true });
  const staged = await mkdtemp(join(tmpdir(), 'hstack-direct-migrations-'));
  try {
    await Promise.all(selection.allowedFolders.filter(folder => folder.startsWith(SQLITE_MIGRATIONS))
      .map(folder => cp(join(repoDir, folder), join(staged, basename(folder)), { recursive: true })));
    // The deploy of an empty database stages this catalog again and needs its provider lock.
    await cp(join(repoDir, SQLITE_MIGRATIONS, 'migration_lock.toml'), join(staged, 'migration_lock.toml'));
    await deployMigrations({ serverDir, dbProvider, env: { ...env, HAPPIER_SQLITE_MIGRATIONS_DIR: staged } });
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  preparedDatabaseKeys.set(repoDir, key);
  return true;
}

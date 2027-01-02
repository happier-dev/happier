import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CLI_BINARY_TARGETS, resolveCliToolsPlatformDir, resolveCurrentBinaryTarget, resolveExecutableName } from '../../../../packages/cli-common/src/componentArtifacts/targets.ts';
import { resolveRuntimeDependencyRoots } from '../../../../packages/cli-common/workspaceRuntimeDependencies.mjs';
import { readBuildInputIdentity } from '../../../../scripts/workspaces/buildInputConvergence.mjs';
import { run, runCapture } from '../utils/proc/proc.mjs';
import { readSourceComponentBuildInputs } from '../utils/fs/workspaceBuildInputs.mjs';
import { removeOwnedDirectorySync, setBundleReadOnly } from '../utils/fs/fs.mjs';
import { cloneTree, withBaseLock } from './source_revision_install.mjs';

// Preserve the installer's existing flat or target-directory layout. The tools
// producer's platform metadata identifies a native flat payload without parsing
// executable ABIs or introducing another target setting.
export function readSourceGuestPayloadTargets(env) {
  const configuredRoot = String(env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT ?? '').trim();
  if (!configuredRoot) {
    return [{ target: resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS }), relativeDir: '' }];
  }
  const root = resolve(configuredRoot);
  const targets = CLI_BINARY_TARGETS.filter(target => {
    const path = join(root, `${target.os}-${target.arch}`);
    return existsSync(path) && statSync(path).isDirectory();
  }).map(target => ({ target, relativeDir: `${target.os}-${target.arch}` }));
  const manifestPath = join(root, 'tools/unpacked/.happier-tools-manifest.json');
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const target = CLI_BINARY_TARGETS.find(candidate => resolveCliToolsPlatformDir(candidate) === manifest.platformDir);
    if (!target) throw new Error('[source-bundle] guest payload tools metadata has an unsupported platform');
    if (!targets.some(item => item.target === target)) targets.unshift({ target, relativeDir: '' });
  }
  // Interpreter/manual flat roots have no canonical native target metadata.
  // Keep their existing override rather than inventing a target or attestation.
  if (!existsSync(manifestPath) && CLI_BINARY_TARGETS.some(target =>
    existsSync(join(root, resolveExecutableName({ baseName: 'happier', target }))))) return null;
  return targets.length ? targets : null;
}

// Registered archives come from this same producer on another native build host.
// Rebuilt targets keep their local producer; registration supplies only the others.
export function readSourceGuestPayloadArchiveImports(env, { logger = console } = {}) {
  if (env.HAPPIER_DEV_GUEST_CLI_EXPORT !== '1') return [];
  const archives = JSON.parse(env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA || '{}').archives ?? [];
  if (!Array.isArray(archives)) throw new Error('[source-bundle] guest archive metadata must contain an archive list');
  const rebuilt = readSourceGuestPayloadTargets(env) ?? [];
  const imports = new Map();
  for (const archive of archives) {
    const target = CLI_BINARY_TARGETS.find(target => target.os === archive?.target?.os && target.arch === archive?.target?.arch);
    if (!target || !/^[a-f0-9]{64}$/.test(archive.sha256 ?? '')
        || typeof archive.archivePath !== 'string' || !isAbsolute(archive.archivePath)) {
      throw new Error('[source-bundle] invalid registered guest archive metadata');
    }
    if (rebuilt.some(item => item.target.os === target.os && item.target.arch === target.arch)) {
      logger.error(`[source-bundle] registered guest archive skipped for ${target.os}/${target.arch}: local producer already builds this target`);
      continue;
    }
    imports.set(`${target.os}-${target.arch}`, { target: { os: target.os, arch: target.arch },
      sha256: archive.sha256, archivePath: archive.archivePath });
  }
  return [...imports.values()].sort((a, b) => `${a.target.os}-${a.target.arch}`.localeCompare(`${b.target.os}-${b.target.arch}`));
}

function guestArchivePath(outputDir, target) {
  return join(outputDir, 'guest-payload-archives', `${target.os}-${target.arch}.tar.gz`);
}

async function retainGuestArchive({ target, archivePath: source, sha256 }, outputDir, signal) {
  const archivePath = outputDir ? guestArchivePath(outputDir, target) : source;
  if (outputDir) {
    await mkdir(dirname(archivePath), { recursive: true });
    await copyFile(source, archivePath);
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archivePath, { signal })) hash.update(chunk);
  const digest = hash.digest('hex');
  if (sha256 && sha256 !== digest) throw new Error(`[source-bundle] registered guest archive checksum mismatch for ${target.os}/${target.arch}`);
  return { target: { os: target.os, arch: target.arch }, sha256: digest, archivePath };
}

export function sourceGuestPayloadEnvironment(payload) {
  return { HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: payload.root,
    HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: JSON.stringify({ root: payload.root,
      identity: payload.identity, ...(payload.targetIdentities ? { targetIdentities: payload.targetIdentities } : {}),
      ...(payload.archives ? { archives: payload.archives } : {}) }) };
}

// Revision tree references keep the shared payload alive for every Stack
// reading it. Neither a reload nor its remote installer writes to this tree.
export function sourceGuestPayloadRetainedRoot(baseDir) {
  return baseDir + '.guest-payload';
}

const guestPayloadRecordPath = path => join(path, 'payload.json');

function readGuestPayloadRecord(path) {
  return readFile(path, 'utf8').then(JSON.parse).catch(error =>
    error.code === 'ENOENT' ? null : Promise.reject(error));
}

async function findRetainedGuestPayload({ home, recipe, readCodeIdentity, signal }) {
  const entries = await readdir(home, { withFileTypes: true }).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  for (const entry of entries) {
    signal?.throwIfAborted();
    if (!entry.isDirectory() || !/^[a-f0-9]{64}$/u.test(entry.name)) continue;
    const directory = join(home, entry.name);
    const record = await readGuestPayloadRecord(guestPayloadRecordPath(directory));
    if (record?.recipe === recipe && entry.name === await readCodeIdentity(record.codeInputFiles)) return { directory, record };
  }
  return null;
}

async function buildRetainedGuestTargets(directory, targets, buildTarget) {
  const targetIdentities = {};
  const codeInputFiles = new Set();
  for (const entry of targets) {
    const built = await buildTarget(directory, entry, true);
    targetIdentities[`${entry.target.os}-${entry.target.arch}`] = built.identity;
    for (const path of built.codeInputFiles ?? []) codeInputFiles.add(path);
  }
  return { targetIdentities, codeInputFiles: [...codeInputFiles].sort() };
}

// The commit's own package command, run in the worker's copy of it. Stdout carries only the record and the archives.
// The package may contain only files of its own checkout, and a worker links the installed packages from elsewhere.
const WORKER_BUILD = `set -e
echo "[guest-package] building on this worker ($(getconf GNU_LIBC_VERSION 2>/dev/null || uname -s))" >&2
rm -rf node_modules
HAPPIER_INSTALL_SCOPE=ui,cli pnpm install --frozen-lockfile --prefer-offline >&2
out=$(mktemp -d)
HAPPIER_DEV_GUEST_CLI_EXPORT=1 node --conditions=happier-source --import="$PWD/packages/cli-common/registerSourceRuntime.mjs" \
  apps/stack/scripts/build/source_guest_package.mjs --build-source-guest-package "{\\"repoDir\\":\\"$PWD\\",\\"sourceRepoDir\\":\\"$PWD\\",\\"outputDir\\":\\"$out\\",
    \\"sourceCapture\\":{},\\"targets\\":$1,\\"retention\\":{\\"baseDir\\":\\"$out/base\\"}}" >&2
cd "$out"/base.guest-payload/*/
tar -cf - payload.json guest-payload-archives`;

/** Builds the package of the served commit and its open changes on a worker and unpacks it in `directory`. */
async function buildGuestPayloadOnWorker({ checkoutDir, treeDir, commit: { revision, overlayPaths }, targets, directory, env, signal }) {
  await mkdir(directory, { recursive: true });
  const patch = join(directory, 'overlay.patch');
  const index = join(directory, 'overlay.index');
  if (overlayPaths.length) {
    const git = (...args) => run('git', ['-C', checkoutDir, `--work-tree=${treeDir}`, ...args],
      { env: { ...env, GIT_INDEX_FILE: index }, signal, stdio: 'ignore', captureFailureDiagnostic: true });
    await git('read-tree', revision);
    await git('add', '-A', '-f', '--', ...overlayPaths.map(path => `:(top,literal)${path}`));
    await git('diff', '--cached', '--binary', '--full-index', `--output=${patch}`, revision);
  }
  console.error('[guest-package] asking for a free worker; the build starts when one has room');
  // The targets are those of this computer, so the worker has to be of the same type.
  // The launcher is the one of the commit: the checkout may still be at an earlier one, whose launcher waits by other rules.
  const answer = join(directory, 'worker.tar');
  await run('sh', ['-c', 'file=$0; "$@" >"$file" && tar -xf "$file" -C "${file%/*}"', answer,
    join(treeDir, 'apps/stack/bin/hstack-exec'), '--worker', '--large', '--queue-first', `--arch=${process.arch}`,
    `--repo=${checkoutDir}`, '--cwd=.', `--base=${revision}`, ...(overlayPaths.length ? [`--patch=${patch}`] : []),
    '--', 'sh', '-c', WORKER_BUILD, 'source_guest_package', JSON.stringify(targets)],
  { env, signal, stdio: ['ignore', 'ignore', 'inherit'], captureFailureDiagnostic: true, terminateGroupOnExit: true })
    .catch(error => { throw new Error(`the build on a worker failed, and this computer does not build it instead: ${error.message}`, { cause: error }); });
  await Promise.all([patch, index, answer].map(path => rm(path, { force: true })));
  for (const { target, relativeDir } of targets) {
    const archivePath = guestArchivePath(directory, target);
    await retainGuestArchive({ target, archivePath, sha256: JSON.parse(await readFile(archivePath + '.json', 'utf8')) }, null, signal);
    // The archive's top folder is the target's own folder.
    const parent = dirname(join(directory, 'guest-payload', relativeDir));
    await mkdir(parent, { recursive: true });
    await run('tar', ['-xzf', archivePath, '-C', parent], { signal, stdio: 'ignore', captureFailureDiagnostic: true });
  }
  return await readGuestPayloadRecord(guestPayloadRecordPath(directory));
}

async function retainLocalGuestPayload({ repoDir, checkoutDir, commit, env, retention, outputDir, targets, exportArchives, buildTarget, archiveTarget, reportTiming, signal }) {
  if (!retention) {
    const targetIdentities = {};
    const archives = [];
    for (const entry of targets) {
      const { target } = entry;
      targetIdentities[`${target.os}-${target.arch}`] = (await buildTarget(outputDir, entry, false)).identity;
      if (exportArchives) archives.push(await archiveTarget(outputDir, entry));
    }
    return { root: join(outputDir, 'guest-payload'), targetIdentities, archives };
  }

  const started = performance.now();
  const { baseDir, supportFingerprint, installIdentity } = retention;
  const recipePath = fileURLToPath(import.meta.url);
  const { files } = await readSourceComponentBuildInputs({ repoDir, component: 'daemon' });
  // Use the existing daemon capture membership for resolution, build tooling,
  // plugin declarations and shipped resources. Only the CLI compiler decides
  // which of the CLI's source modules contribute their bytes to the guest.
  const cliSource = path => path.startsWith('apps/cli/src/') && /\.[cm]?[jt]sx?$/u.test(path);
  const [inventory, recipeOwner] = await Promise.all([
    readBuildInputIdentity({ sourceDir: repoDir, files: files.filter(path => !cliSource(path)),
      options: [files.filter(cliSource)], ignoreFileWritePermissions: true }),
    readBuildInputIdentity({ sourceDir: dirname(recipePath), files: [basename(recipePath)],
      options: [supportFingerprint, installIdentity, process.version, targets] }),
  ]);
  const recipe = createHash('sha256').update(inventory).update(recipeOwner).digest('hex');
  const readCodeIdentity = files => readBuildInputIdentity({ sourceDir: repoDir, files, options: [recipe],
    ignoreFileWritePermissions: true });
  const home = sourceGuestPayloadRetainedRoot(baseDir);
  const lockDir = join(dirname(baseDir), 'guest-payload-input-locks');
  await mkdir(lockDir, { recursive: true });
  await mkdir(home, { recursive: true });
  return await withBaseLock(join(lockDir, recipe), signal, async () => {
    const lookup = { recipe, readCodeIdentity, signal };
    const staging = join(home, `${recipe}.building`);
    let found = await findRetainedGuestPayload({ ...lookup, home });
    if (!found) {
      removeOwnedDirectorySync(staging);
      try {
        const entries = await readdir(dirname(baseDir), { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory() || !/^[a-f0-9]{40,64}\.guest-payload$/u.test(entry.name)) continue;
          const donorBase = join(dirname(baseDir), entry.name.slice(0, -'.guest-payload'.length));
          if (donorBase === baseDir) continue;
          // Copy only a sealed donor while its existing base lock prevents its removal.
          found = await withBaseLock(donorBase, signal, async () => {
            const donor = await findRetainedGuestPayload({ ...lookup, home: sourceGuestPayloadRetainedRoot(donorBase) });
            if (!donor) return null;
            const directory = join(home, basename(donor.directory));
            await cloneTree(donor.directory, staging, { base: donor.directory, clone: directory, signal });
            return { directory, record: donor.record };
          });
          if (found) break;
        }
        for (const { target } of targets) reportTiming('guest-input-identity', target, started);
        if (!found) {
          // A checkout that names workers never builds here instead: the Home logs the failure and its next start tries again.
          const onWorker = commit && await runCapture('git', ['-C', checkoutDir, 'config', 'happier.workerConfig']).then(Boolean, () => false);
          const built = onWorker
            ? await buildGuestPayloadOnWorker({ checkoutDir, treeDir: repoDir, commit, targets, directory: staging, env, signal })
            : await buildRetainedGuestTargets(staging, targets, buildTarget);
          const directory = join(home, await readCodeIdentity(built.codeInputFiles));
          const record = { ...built, recipe };
          await writeFile(guestPayloadRecordPath(staging), JSON.stringify(record));
          found = { directory, record };
        } else {
          for (const { target } of targets) reportTiming('guest-payload-adoption', target, started);
        }
        await setBundleReadOnly(join(staging, 'guest-payload'), true);
        signal?.throwIfAborted();
        await rename(staging, found.directory);
      } finally {
        removeOwnedDirectorySync(staging);
      }
    } else {
      for (const { target } of targets) {
        reportTiming('guest-input-identity', target, started);
        reportTiming('guest-payload-adoption', target, started);
      }
    }
    const { directory, record } = found;
    const archives = [];
    if (exportArchives) for (const entry of targets) {
      const { target } = entry;
      const archivePath = guestArchivePath(directory, target);
      const archiveRecordPath = archivePath + '.json';
      const sha256 = await readGuestPayloadRecord(archiveRecordPath);
      if (sha256) {
        archives.push(await retainGuestArchive({ target, sha256, archivePath }, null, signal));
      } else {
        // An interrupted publisher can leave sealed bytes without a receipt.
        await rm(archivePath, { force: true });
        const archive = await archiveTarget(directory, entry, targets);
        await chmod(archive.archivePath, 0o444);
        signal?.throwIfAborted();
        await writeFile(archiveRecordPath + '.building', JSON.stringify(archive.sha256));
        await rename(archiveRecordPath + '.building', archiveRecordPath);
        archives.push(archive);
      }
    }
    return { root: join(directory, 'guest-payload'), targetIdentities: record.targetIdentities, archives };
  });
}

export const SOURCE_GUEST_TOOL_INPUTS = ['apps/cli/tools/archives', 'apps/cli/tools/licenses'];

export async function buildSourceGuestPayload({ repoDir, sourceRepoDir, dependencyRootDir, outputDir, targets, sourceCapture, env, signal, onTiming, retention, cargoTargetDir, commit }) {
  const nativeTarget = resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS });
  const foreignTarget = targets.find(({ target }) => target.os !== nativeTarget.os || target.arch !== nativeTarget.arch)?.target;
  if (foreignTarget) {
    throw new Error(`[source-bundle] guest executable requires a native builder for ${foreignTarget.os}-${foreignTarget.arch}; import a guest archive from that builder`);
  }
  const reportTiming = (phase, target, started) => onTiming?.({
    phase, target: `${target.os}-${target.arch}`, elapsedMs: Math.round(performance.now() - started),
  });
  const importedArchives = readSourceGuestPayloadArchiveImports(env);
  const exportArchives = env.HAPPIER_DEV_GUEST_CLI_EXPORT === '1';
  // A routed checkout can itself be a capture. Carry its installed source
  // through the nested guest capture unless the revision pinned its own.
  const installedSource = dependencyRootDir ?? resolveRuntimeDependencyRoots({
    physicalApprovedRoot: realpathSync(sourceRepoDir), env,
  }).dependencyRootDir;
  const captureContext = { HAPPIER_STACK_REPO_DIR: repoDir,
    // The pinned addon builder reads process.env before invoking runCommand.
    // Share Cargo intermediates only. Each payload stages its own native files.
    ...(cargoTargetDir ? { CARGO_TARGET_DIR: cargoTargetDir } : {}),
    HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR: installedSource || sourceRepoDir };
  const previousContext = Object.fromEntries(Object.keys(captureContext).map(key => [key, process.env[key]]));
  const captureEnv = { ...env, ...captureContext };
  // Vendor tool archives and their licenses retain their installed-input lifecycle. Every authored
  // compiler/tool script and every first-party native source comes from repoDir.
  let loader;
  try {
    Object.assign(process.env, captureContext);
    for (const path of SOURCE_GUEST_TOOL_INPUTS) {
      const tools = join(repoDir, path);
      if (existsSync(tools)) continue;
      await mkdir(dirname(tools), { recursive: true });
      await symlink(join(sourceRepoDir, path), tools, process.platform === 'win32' ? 'junction' : 'dir');
    }
    const { createCliSourceLoader } = await import(pathToFileURL(join(repoDir, 'packages/cli-common/cliSourceLoader.mjs')).href);
    loader = await createCliSourceLoader('source-runtime-guest-payload');
    const { buildCliBinaryArtifactPayload, stageCliBinaryArtifactCodePayload } = await loader.import(
      pathToFileURL(join(repoDir, 'packages/cli-common/src/componentArtifacts/buildCliBinaryArtifactPayload.ts')).href, import.meta.url);
    const { createScpReadyPayloadArchive } = await loader.import(
      pathToFileURL(join(repoDir, 'packages/cli-common/src/systemTasks/kinds/createScpReadyPayloadArchive.ts')).href, import.meta.url);
    const runCommand = (command, args, options) => run(command, args, {
      ...options, env: { ...captureEnv, ...options?.env }, signal, stdio: 'ignore', captureFailureDiagnostic: true,
      terminateGroupOnExit: true,
    });
    // Older pins build through their own full payload owner without retention.
    if (typeof stageCliBinaryArtifactCodePayload !== 'function') retention = null;
    const buildTarget = async (directory, { target, relativeDir }, recordCodeInputs) => {
      signal?.throwIfAborted();
      // The payload owner builds the Iroh addon and Session holders from repoDir's Rust sources.
      const started = performance.now();
      const payload = await buildCliBinaryArtifactPayload({
        repoRoot: repoDir, payloadDir: join(directory, 'guest-payload', relativeDir), target, runCommand,
        bundleDevelopmentTools: true,
        ...(recordCodeInputs ? { recordCodeInputs } : {}),
      });
      reportTiming('guest-native-payload', target, started);
      return payload;
    };
    const archiveTarget = async (directory, { target, relativeDir }, completeTargets) => {
      const started = performance.now();
      const excludeRootEntries = !relativeDir && completeTargets
        ? completeTargets.map(entry => entry.relativeDir).filter(Boolean) : undefined;
      const archive = await createScpReadyPayloadArchive(join(directory, 'guest-payload', relativeDir),
        undefined, { excludeRootEntries });
      try {
        const retained = await retainGuestArchive({ target,
          archivePath: join(archive.archiveStageRoot, archive.archiveFileName) }, directory, signal);
        reportTiming('guest-archive-export', target, started);
        return retained;
      } finally { await archive.cleanup(); }
    };
    const { root, targetIdentities, archives: exportedArchives } = await retainLocalGuestPayload({
      repoDir, checkoutDir: sourceRepoDir, commit, env, retention, outputDir, targets, exportArchives, buildTarget, archiveTarget, reportTiming, signal,
    });
    for (const archive of importedArchives) {
      signal?.throwIfAborted();
      const started = performance.now();
      exportedArchives.push(await retainGuestArchive(archive, outputDir, signal));
      reportTiming('guest-archive-import', archive.target, started);
    }
    const collection = targets.some(item => item.relativeDir);
    const identity = collection
      ? createHash('sha256').update(JSON.stringify(Object.entries(targetIdentities).sort(([a], [b]) => a.localeCompare(b)))).digest('hex')
      : Object.values(targetIdentities)[0];
    return { root, identity, sourceCapture, ...(collection ? { targetIdentities } : {}),
      ...(exportedArchives.length ? { archives: exportedArchives } : {}) };
  } finally {
    await loader?.unregister();
    for (const [key, value] of Object.entries(previousContext)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

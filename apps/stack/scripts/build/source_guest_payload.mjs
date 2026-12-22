import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CLI_BINARY_TARGETS, resolveCliToolsPlatformDir, resolveCurrentBinaryTarget, resolveExecutableName } from '../../../../packages/cli-common/src/componentArtifacts/targets.ts';
import { resolveRuntimeDependencyRoots } from '../../../../packages/cli-common/workspaceRuntimeDependencies.mjs';
import { readBuildInputIdentity } from '../../../../scripts/workspaces/buildInputConvergence.mjs';
import { run } from '../utils/proc/proc.mjs';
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

async function reuseNativeGuestPayload({ baseDir, fingerprint, directory, staging, signal }) {
  const treesRoot = dirname(baseDir);
  const entries = await readdir(treesRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[a-f0-9]{40,64}\.guest-payload$/u.test(entry.name)) continue;
    const sourceBase = join(treesRoot, entry.name.slice(0, -'.guest-payload'.length));
    if (sourceBase === baseDir) continue;
    const source = join(sourceGuestPayloadRetainedRoot(sourceBase), fingerprint);
    if (!existsSync(guestPayloadRecordPath(source))) continue;
    // The base sweeper can retire a donor during discovery. Copy the complete
    // product under that base's existing lock, then retain it with our base.
    const record = await withBaseLock(sourceBase, signal, async () => {
      const available = await readGuestPayloadRecord(guestPayloadRecordPath(source));
      if (available?.fingerprint !== fingerprint) return null;
      await cloneTree(source, staging, { base: source, clone: directory, signal });
      return available;
    });
    if (record) return record.identity;
  }
  return null;
}

async function retainLocalGuestPayload({ retention, outputDir, targets, exportArchives, buildTarget, archiveTarget, reportTiming, signal }) {
  if (!retention || targets.length !== 1) {
    const targetIdentities = {};
    const archives = [];
    for (const entry of targets) {
      targetIdentities[`${entry.target.os}-${entry.target.arch}`] = await buildTarget(outputDir, entry);
      if (exportArchives) archives.push(await archiveTarget(outputDir, entry));
    }
    return { root: join(outputDir, 'guest-payload'), targetIdentities, archives };
  }

  const [entry] = targets;
  const { target, relativeDir } = entry;
  const recipe = fileURLToPath(import.meta.url);
  const fingerprint = await readBuildInputIdentity({
    sourceDir: dirname(recipe), files: [basename(recipe)],
    options: [retention.inputIdentity, retention.supportFingerprint,
      process.version, target.os, target.arch, relativeDir],
  });
  const { baseDir } = retention;
  const directory = join(sourceGuestPayloadRetainedRoot(baseDir), fingerprint);
  const root = join(directory, 'guest-payload');
  // A selecting Stack tree pins this base. Coalesce identical input builds
  // across bases while leaving different payload inputs independent.
  const started = performance.now();
  const lockDir = join(dirname(baseDir), 'guest-payload-input-locks');
  await mkdir(lockDir, { recursive: true });
  await mkdir(dirname(directory), { recursive: true });
  return await withBaseLock(join(lockDir, fingerprint), signal, async () => {
    const current = await readGuestPayloadRecord(guestPayloadRecordPath(directory));
    let reused = current?.fingerprint === fingerprint;
    let identity = current?.identity;
    if (!reused) {
      const staging = directory + '.building';
      removeOwnedDirectorySync(staging);
      try {
        if (current) throw new Error('[source-bundle] retained guest payload identity mismatch');
        identity = await reuseNativeGuestPayload({ baseDir, fingerprint, directory, staging, signal });
        reused = identity !== null;
        if (!reused) {
          identity = await buildTarget(staging, entry);
          await writeFile(guestPayloadRecordPath(staging), JSON.stringify({ fingerprint, identity }));
        }
        await setBundleReadOnly(join(staging, 'guest-payload'), true);
        signal?.throwIfAborted();
        await rename(staging, directory);
      } finally {
        removeOwnedDirectorySync(staging);
      }
    }
    const archives = [];
    if (exportArchives) {
      const archiveRecordPath = join(directory, 'archive.json');
      const archivePath = guestArchivePath(directory, target);
      const sha256 = await readGuestPayloadRecord(archiveRecordPath);
      if (sha256) {
        archives.push(await retainGuestArchive({ target, sha256, archivePath }, null, signal));
      } else {
        // An interrupted publisher can leave sealed bytes without a receipt.
        await rm(archivePath, { force: true });
        const archive = await archiveTarget(directory, entry);
        await chmod(archive.archivePath, 0o444);
        signal?.throwIfAborted();
        await writeFile(archiveRecordPath + '.building', JSON.stringify(archive.sha256));
        await rename(archiveRecordPath + '.building', archiveRecordPath);
        archives.push(archive);
      }
    }
    if (reused) reportTiming('guest-payload-adoption', target, started);
    return { root, targetIdentities: { [`${target.os}-${target.arch}`]: identity }, archives };
  });
}

export async function buildSourceGuestPayload({ repoDir, sourceRepoDir, dependencyRootDir, outputDir, targets, sourceCapture, env, signal, onTiming, retention, cargoTargetDir }) {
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
  // Vendor tool archives retain their installed-input lifecycle. Every authored
  // compiler/tool script and every first-party native source comes from repoDir.
  let loader;
  let codeDir;
  try {
    Object.assign(process.env, captureContext);
    const archives = join(repoDir, 'apps/cli/tools/archives');
    if (!existsSync(archives)) {
      await mkdir(dirname(archives), { recursive: true });
      await symlink(join(sourceRepoDir, 'apps/cli/tools/archives'), archives, process.platform === 'win32' ? 'junction' : 'dir');
    }
    const { createCliSourceLoader } = await import(pathToFileURL(join(repoDir, 'packages/cli-common/cliSourceLoader.mjs')).href);
    loader = await createCliSourceLoader('source-runtime-guest-payload');
    const { buildCliBinaryArtifactPayload, prepareCliBinaryArtifactCodePayload } = await loader.import(
      pathToFileURL(join(repoDir, 'packages/cli-common/src/componentArtifacts/buildCliBinaryArtifactPayload.ts')).href, import.meta.url);
    const { createScpReadyPayloadArchive } = await loader.import(
      pathToFileURL(join(repoDir, 'packages/cli-common/src/systemTasks/kinds/createScpReadyPayloadArchive.ts')).href, import.meta.url);
    const runCommand = (command, args, options) => run(command, args, {
      ...options, env: { ...captureEnv, ...options?.env }, signal, stdio: 'ignore', captureFailureDiagnostic: true,
      terminateGroupOnExit: true,
    });
    // Older pinned revisions build the full payload without providing a retention input identity.
    if (typeof prepareCliBinaryArtifactCodePayload !== 'function') retention = null;
    let preparedCode;
    if (retention && targets.length === 1) {
      const { target } = targets[0];
      const started = performance.now();
      codeDir = await mkdtemp(join(outputDir, '.guest-code-'));
      const { code, inputIdentity } = await prepareCliBinaryArtifactCodePayload({
        repoRoot: repoDir, payloadDir: codeDir, target, runCommand, identifyInputs: true,
      });
      signal?.throwIfAborted();
      preparedCode = { payloadDir: codeDir, code };
      retention = { ...retention, inputIdentity };
      reportTiming('guest-input-identity', target, started);
    }
    const buildTarget = async (directory, { target, relativeDir }) => {
      signal?.throwIfAborted();
      // The payload owner builds the Iroh addon and Session holders from repoDir's Rust sources.
      const started = performance.now();
      const payload = await buildCliBinaryArtifactPayload({
        repoRoot: repoDir, payloadDir: join(directory, 'guest-payload', relativeDir), target, runCommand,
        ...(preparedCode ? { preparedCode } : {}),
      });
      reportTiming('guest-native-payload', target, started);
      return payload.identity;
    };
    const archiveTarget = async (directory, { target, relativeDir }) => {
      const started = performance.now();
      const archive = await createScpReadyPayloadArchive(join(directory, 'guest-payload', relativeDir));
      try {
        const retained = await retainGuestArchive({ target,
          archivePath: join(archive.archiveStageRoot, archive.archiveFileName) }, directory, signal);
        reportTiming('guest-archive-export', target, started);
        return retained;
      } finally { await archive.cleanup(); }
    };
    const { root, targetIdentities, archives: exportedArchives } = await retainLocalGuestPayload({
      retention, outputDir, targets, exportArchives, buildTarget, archiveTarget, reportTiming, signal,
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
    if (codeDir) removeOwnedDirectorySync(codeDir);
    await loader?.unregister();
    for (const [key, value] of Object.entries(previousContext)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

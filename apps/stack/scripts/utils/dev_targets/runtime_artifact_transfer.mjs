import { cp, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

import { transferOpenSshFile } from '@happier-dev/cli-common/ssh';
import { readReusableArtifactManifest, readComponentArtifactSupportReference } from '../../runtime/shared/artifact_manifest.mjs';
import { resolveStackComponentArtifactDir, resolveStackRuntimePaths } from '../../runtime/shared/runtime_paths.mjs';
import { readRuntimeManifest, validateRuntimeManifest, validateRuntimeTarget, writeRuntimePointer } from '../../runtime/shared/runtime_manifest.mjs';
import { pathExists } from '../fs/fs.mjs';
import { inspectActiveRuntimeSnapshot } from '../../runtime/launch/inspectActiveRuntimeSnapshot.mjs';
import { buildIntoTempThenReplace } from '../fs/atomic_dir_swap.mjs';
import { appendBoundedTail, redactFailureDiagnostic, spawnProc } from '../proc/proc.mjs';

// Runtime build and controlled placement share this closure transfer owner.
// SSH provides byte transport; the existing manifest/payload owner admits it.
export async function transferRuntimeFile({ target, direction, localPath, remotePath, signal }) {
  await transferOpenSshFile({
    target: target.ssh, sshConfigFile: target.sshConfigFile ?? undefined,
    auth: { mode: 'agent' }, knownHostsMode: 'system', direction,
    localPath, remotePath, signal, timeoutMs: null,
  });
}

/** Controller relay: the canonical nl3 publication, never a new export job.
 * Both endpoints use the source-web publication owner; SSH only moves bytes. */
export async function reuseSourceWebPublicationFromTarget({ sourceTarget, destinationTarget, repoDir,
  producerStackBaseDir, producerStackName, revision, functionalQa, buildOnSource, controlPreparation, env = process.env, signal, logger = console },
  { transferFile = transferRuntimeFile, runCommand } = {}) {
  if (!revision) return false;
  const { resolveRemoteStackStatePaths } = await import('./remote_commands.mjs');
  const execute = runCommand ?? (async (target, operation, input) => {
    const { runDevTargetCommand } = await import('./executor.mjs');
    let out = '';
    let err = '';
    const result = await runDevTargetCommand({ target, stackBaseDir: producerStackBaseDir, sourceDir: repoDir,
      toolingRepoDir: (await controlPreparation?.forTarget(target))?.root,
      commandArgs: ['node', '--conditions=happier-source', '--import=./apps/stack/bin/localSourceRuntimeBootstrap.mjs',
        './apps/stack/scripts/build/source_web_transfer.mjs', operation, JSON.stringify(input)],
      dependencyAdmission: 'skip', workspacePreparation: 'skip', provenance: 'skip',
      env, signal, silent: true, onLine: ({ stream, line }) => {
        if (stream === 'stderr') err = appendBoundedTail(err, `${line}\n`);
        if (stream === 'stdout' && line.startsWith('HSTACK_SOURCE_WEB_TRANSFER ')) out = line;
        if (stream === 'stderr' && line.startsWith('[source-ui] transferred publication verification failed')) logger.error(line);
      } });
    return { ...result, out, err: err || result.err };
  });
  const paths = target => resolveRemoteStackStatePaths(target, { stackName: producerStackName, runtimeMode: 'source-snapshot' });
  const succeeded = result => result.code === 0 && String(result.stdout ?? result.out ?? '')
    .split('\n').includes('HSTACK_SOURCE_WEB_TRANSFER {"ok":true}');
  if (destinationTarget) {
    const destination = paths(destinationTarget);
    if (succeeded(await execute(destinationTarget, 'has', { repoDir: destinationTarget.repoDir,
      stackBaseDir: destination.stackBaseDir, revision, functionalQa }))) return true;
  } else {
    const { hasSourceWebPublication } = await import('../../build/source_web_transfer.mjs');
    if (await hasSourceWebPublication({ repoDir, stackBaseDir: producerStackBaseDir, revision, functionalQa, env, signal })) return true;
  }
  if (!sourceTarget || sourceTarget.name === destinationTarget?.name) return false;
  const source = paths(sourceTarget);
  const remoteArchive = join(source.stackStorageDir, `source-web-transfer-${randomUUID()}.tar`);
  // Use retained controller storage, not a possibly quota-limited system tmpfs.
  await mkdir(producerStackBaseDir, { recursive: true });
  const temporary = await mkdtemp(join(producerStackBaseDir, '.web-transfer-'));
  let destinationArchive;
  let step = 'pack';
  try {
    const pack = () => execute(sourceTarget, 'pack', { repoDir: sourceTarget.repoDir,
      stackBaseDir: source.stackBaseDir, revision, functionalQa, archivePath: remoteArchive });
    let packed = await pack();
    const missing = result => result.code === 0 && String(result.stdout ?? result.out ?? '').split('\n')
      .includes('HSTACK_SOURCE_WEB_TRANSFER {"ok":false}');
    if (missing(packed) && buildOnSource) {
      // The existing primary producer reuses under its own publication lock;
      // consumers on other hosts never elect themselves as a second builder.
      await buildOnSource();
      packed = await pack();
      if (missing(packed)) throw new Error('primary producer returned without a reusable publication');
    }
    if (!succeeded(packed)) {
      if (missing(packed)) {
        logger.error(`[source-ui] nl3 has no verified publication for ${revision.revision}; using local export`);
        return false;
      }
      throw Object.assign(new Error(`publisher lookup failed (exit=${packed.code})`), {
        exitCode: packed.code, stderrTail: packed.err ?? packed.stderr,
      });
    }
    const localPath = join(temporary, 'web.tar');
    step = 'download';
    await transferFile({ target: sourceTarget, direction: 'download', localPath, remotePath: remoteArchive, signal });
    let imported;
    if (destinationTarget) {
      const destination = paths(destinationTarget);
      destinationArchive = `${destinationTarget.cliHomeDir}/source-web-transfer-${randomUUID()}.tar`;
      step = 'upload';
      await transferFile({ target: destinationTarget, direction: 'upload', localPath, remotePath: destinationArchive, signal });
      step = 'import';
      const result = await execute(destinationTarget, 'import', { repoDir: destinationTarget.repoDir,
        stackBaseDir: destination.stackBaseDir, revision, functionalQa, archivePath: destinationArchive });
      if (!succeeded(result)) throw Object.assign(new Error('transferred publication rejected'), {
        exitCode: result.code, stderrTail: result.err ?? result.stderr,
      });
      imported = true;
    } else {
      step = 'import';
      const { importSourceWebPublication } = await import('../../build/source_web_transfer.mjs');
      imported = await importSourceWebPublication({ repoDir, stackBaseDir: producerStackBaseDir, revision, functionalQa, archivePath: localPath, env, signal });
    }
    if (!imported) throw new Error('transferred publication rejected');
    logger.error(`[source-ui] nl3 publication imported rev=${revision.revision} host=${destinationTarget?.name ?? 'local'}`);
    return imported;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error?.sourceStack || error?.producerFailed) throw error;
    const exitCode = error?.exitCode ?? error?.status ?? (typeof error?.code === 'number' ? error.code : null);
    const stderrTail = redactFailureDiagnostic(appendBoundedTail('', error?.stderrTail ?? error?.stderr ?? error?.err ?? error?.message ?? String(error)), env);
    const failure = Object.assign(new Error(`[source-ui] source_web_transfer_failed step=${step} exit=${exitCode ?? 'unavailable'} cause=${error?.code ?? error?.name ?? 'Error'} rev=${revision.revision}: ${stderrTail}`, { cause: error }), {
      code: 'source_web_transfer_failed', component: 'ui', reason: 'publication_lookup_or_transfer_failed',
      step, exitCode, stderrTail, causeCode: error?.code ?? null,
      nextAction: `Resolve the reported ${step} failure and retry the cut export transfer; do not rebuild on another host.`,
    });
    logger.error(failure.message);
    throw failure;
  } finally {
    for (const [target, archive] of [[sourceTarget, remoteArchive], [destinationTarget, destinationArchive]]) {
      if (!archive) continue;
      try {
        const cleanup = await execute(target, 'remove', { archivePath: archive });
        if (cleanup.code !== 0) logger.error(`[source-ui] transfer archive cleanup failed (exit=${cleanup.code}): ${redactFailureDiagnostic(appendBoundedTail('', cleanup.err ?? cleanup.stderr ?? ''), env)}`);
      }
      catch (error) { logger.error(`[source-ui] transfer archive cleanup failed (${error.code ?? error.name}): ${redactFailureDiagnostic(error.message, env)}`); }
    }
    try { await rm(temporary, { recursive: true, force: true }); }
    catch (error) { logger.error(`[source-ui] local transfer cleanup failed (${error.code ?? error.name})`); }
  }
}

export async function removeRemoteRuntimeTransferArchives({ archivePaths, runCommand }) {
  const result = await runCommand(['node', '-e',
    'for (const path of process.argv.slice(1)) require("node:fs").rmSync(path,{force:true})', ...archivePaths]);
  if (result.code !== 0) throw new Error(`exit ${result.code}`);
}

export async function runRuntimeArchiveCommand(args, { cwd, env = process.env } = {}) {
  const child = spawnProc('runtime-transfer', 'tar', args, env, { cwd });
  const result = await child.completion;
  if (result.code !== 0) throw new Error(`[build] runtime archive operation failed (exit ${result.code}).`);
}

export async function resolveRuntimeArtifactClosure({ stackBaseDir, artifacts, target }) {
  const closure = new Map();
  const visit = async (component, fingerprint) => {
    const artifactDir = resolveStackComponentArtifactDir({ stackBaseDir, component, fingerprint });
    const manifest = await readReusableArtifactManifest({ artifactDir, artifactFingerprint: fingerprint });
    if (!manifest || manifest.component !== component) throw new Error(`[build] invalid transferred ${component} artifact: ${fingerprint}.`);
    if (!manifest.target || !validateRuntimeTarget(manifest, target).ok) {
      throw new Error(`[build] transferred ${component} artifact target does not match ${target.platform}/${target.arch}.`);
    }
    const key = `${component}/${fingerprint}`;
    if (closure.has(key)) return;
    closure.set(key, { artifactDir, manifest });
    const support = readComponentArtifactSupportReference(manifest);
    if (support) await visit(support.supportComponent, support.artifactFingerprint);
  };
  for (const [component, artifact] of Object.entries(artifacts)) {
    await visit(component, artifact.manifest.artifactFingerprint);
  }
  return [...closure.values()].sort((a, b) => Number(b.manifest.component.endsWith('-support')) - Number(a.manifest.component.endsWith('-support')));
}

export async function packRuntimeArtifactClosure({ stackBaseDir, artifacts, target, archivePath, env }) {
  const closure = await resolveRuntimeArtifactClosure({ stackBaseDir, artifacts, target });
  await runRuntimeArchiveCommand(['-cf', archivePath, '--', 'result.json', ...closure.map(({ artifactDir }) => relative(stackBaseDir, artifactDir))], { cwd: stackBaseDir, env });
}

export async function importRuntimeArtifactClosure({ sourceStackBaseDir, stackBaseDir, artifacts, target, snapshotId = null }) {
  // Validate the complete temporary graph before making any imported identity
  // visible. Relative owner-created links survive relocation and atomic rename.
  const closure = await resolveRuntimeArtifactClosure({ stackBaseDir: sourceStackBaseDir, artifacts, target });
  const snapshot = snapshotId ? await inspectTransferredSnapshot({ stackBaseDir: sourceStackBaseDir, snapshotId, target, artifacts }) : null;
  for (const { artifactDir: sourceDir, manifest } of closure) {
    const artifactDir = resolveStackComponentArtifactDir({ stackBaseDir, component: manifest.component, fingerprint: manifest.artifactFingerprint });
    const existing = await readReusableArtifactManifest({ artifactDir, artifactFingerprint: manifest.artifactFingerprint });
    if (existing) continue;
    await mkdir(artifactDir, { recursive: true });
    await buildIntoTempThenReplace(artifactDir, async temporary => {
      await cp(sourceDir, temporary, { recursive: true, dereference: false, verbatimSymlinks: true });
    });
  }
  const imported = {};
  for (const [component, artifact] of Object.entries(artifacts)) {
    const artifactDir = resolveStackComponentArtifactDir({ stackBaseDir, component, fingerprint: artifact.manifest.artifactFingerprint });
    const manifest = await readReusableArtifactManifest({ artifactDir, artifactFingerprint: artifact.manifest.artifactFingerprint });
    if (!manifest) throw new Error(`[build] imported ${component} artifact is incomplete.`);
    imported[component] = { artifactDir, manifest };
  }
  await resolveRuntimeArtifactClosure({ stackBaseDir, artifacts: imported, target });
  if (snapshot) {
    const destination = resolveStackRuntimePaths({ stackBaseDir, snapshotId });
    await mkdir(destination.buildsDir, { recursive: true });
    await buildIntoTempThenReplace(destination.snapshotDir, async temporary => {
      await cp(snapshot.paths.snapshotDir, temporary, { recursive: true, dereference: false, verbatimSymlinks: true });
    });
    await writeRuntimePointer({ currentPath: destination.currentPath, pointer: {
      version: 1, snapshotId, snapshotPath: destination.snapshotDir,
      sourceFingerprint: snapshot.manifest.sourceFingerprint,
    } });
  }
  return imported;
}

async function inspectTransferredSnapshot({ stackBaseDir, snapshotId, target, artifacts }) {
  const paths = resolveStackRuntimePaths({ stackBaseDir, snapshotId });
  const validation = validateRuntimeManifest(await readRuntimeManifest({ manifestPath: paths.manifestPath }), { requiredComponents: [] });
  if (!validation.ok || validation.manifest.snapshotId !== snapshotId) throw new Error('[runtime] transferred snapshot manifest is invalid');
  const manifest = validation.manifest;
  if (!manifest.target || !validateRuntimeTarget(manifest, target).ok) throw new Error('[runtime] transferred snapshot target does not match consumer target');
  for (const [component, directory] of [['web', 'ui'], ['server', 'server'], ['daemon', 'cli']]) {
    const entry = manifest.components[component];
    if (!entry) continue;
    if (entry.artifactFingerprint !== artifacts[component]?.manifest.artifactFingerprint) throw new Error(`[runtime] transferred ${component} snapshot reference differs from its artifact`);
    const expected = join(resolveStackComponentArtifactDir({ stackBaseDir, component, fingerprint: entry.artifactFingerprint }), 'payload');
    if (await realpath(join(paths.snapshotDir, directory)) !== await realpath(expected)
      || !await pathExists(join(paths.snapshotDir, entry.entrypoint))) throw new Error(`[runtime] transferred ${component} snapshot payload is incomplete or not canonical`);
  }
  return { paths, manifest };
}

export async function packControlledRuntimeSnapshot({ snapshot, target, archivePath, env }) {
  const stackBaseDir = snapshot.producerStackBaseDir;
  const artifacts = {};
  for (const [component, entry] of Object.entries(snapshot.manifest.components)) {
    const artifactDir = resolveStackComponentArtifactDir({ stackBaseDir, component, fingerprint: entry.artifactFingerprint });
    const manifest = await readReusableArtifactManifest({ artifactDir, artifactFingerprint: entry.artifactFingerprint });
    if (!manifest) throw new Error(`[runtime] selected ${component} artifact is incomplete`);
    artifacts[component] = { artifactDir, manifest };
  }
  const closure = await resolveRuntimeArtifactClosure({ stackBaseDir, artifacts, target });
  const inspection = await inspectTransferredSnapshot({ stackBaseDir, snapshotId: snapshot.snapshotId, target, artifacts });
  await runRuntimeArchiveCommand(['-cf', archivePath, '--', relative(stackBaseDir, inspection.paths.snapshotDir), ...closure.map(({ artifactDir }) => relative(stackBaseDir, artifactDir))], { cwd: stackBaseDir, env });
}

export async function importControlledRuntimeArchive({ archivePath, stackBaseDir, snapshotId, target = { platform: process.platform, arch: process.arch }, env, requiredComponents }) {
  // Stage the artifact closure on its destination filesystem. System temp can
  // be quota-limited tmpfs even when the retained Stack store has ample space.
  await mkdir(stackBaseDir, { recursive: true });
  const temporary = await mkdtemp(join(stackBaseDir, '.runtime-import-'));
  try {
    await runRuntimeArchiveCommand(['-xf', archivePath, '-C', temporary], { env });
    const paths = resolveStackRuntimePaths({ stackBaseDir: temporary, snapshotId });
    const validation = validateRuntimeManifest(await readRuntimeManifest({ manifestPath: paths.manifestPath }), { requiredComponents });
    if (!validation.ok) throw new Error('[runtime] transferred snapshot manifest is invalid');
    await writeRuntimePointer({ currentPath: paths.currentPath, pointer: {
      version: 1, snapshotId, snapshotPath: paths.snapshotDir, sourceFingerprint: validation.manifest.sourceFingerprint,
    } });
    const inspection = await inspectActiveRuntimeSnapshot({ stackBaseDir: temporary, target, requiredComponents });
    if (!inspection.valid) throw new Error(inspection.errors[0] || '[runtime] transferred snapshot is incomplete');
    const artifacts = {};
    for (const [component, entry] of Object.entries(validation.manifest.components)) {
      const artifactDir = resolveStackComponentArtifactDir({ stackBaseDir: temporary, component, fingerprint: entry.artifactFingerprint });
      const manifest = await readReusableArtifactManifest({ artifactDir, artifactFingerprint: entry.artifactFingerprint });
      if (!manifest) throw new Error(`[runtime] transferred ${component} artifact is incomplete`);
      artifacts[component] = { manifest };
    }
    await importRuntimeArtifactClosure({ sourceStackBaseDir: temporary, stackBaseDir, artifacts, target, snapshotId });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const value = name => process.argv.slice(2).find(arg => arg.startsWith(name + '='))?.slice(name.length + 1);
  const requiredComponents = value('--required-components')?.split(',');
  const archivePath = value('--archive');
  try {
    await importControlledRuntimeArchive({ archivePath, stackBaseDir: value('--stack-base-dir'), snapshotId: value('--snapshot-id'), requiredComponents });
  } finally {
    if (archivePath) await rm(archivePath, { force: true });
  }
}

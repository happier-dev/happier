import { lstat, mkdir, readdir, rm, symlink } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import {
  buildCliBinaryArtifactCodePayload,
  buildCliBinaryArtifactSupportPayload,
  CLI_BINARY_TARGETS,
  readCliBinaryArtifactSupportIdentity,
  resolveCurrentBinaryTarget,
  writeCliBinaryArtifactRuntimeAssetBuildManifest,
} from '@happier-dev/cli-common/componentArtifacts';
import { withWorkspaceBundleLock } from '@happier-dev/cli-common/workspaceBundleLock';
import { createWorkspaceBuildWaitNotifier } from '../utils/proc/workspaceBuildWaitNotifier.mjs';

import {
  artifactPayloadDir,
  readArtifactManifest,
  readReusableArtifactManifest,
  validateArtifactManifest,
  writeArtifactManifest,
} from '../runtime/shared/artifact_manifest.mjs';
import { resolveStackComponentArtifactDir } from '../runtime/shared/runtime_paths.mjs';
import { buildIntoTempThenReplace } from '../utils/fs/atomic_dir_swap.mjs';
import { runCapture } from '../utils/proc/proc.mjs';

import { assertDaemonSupportPayload, DAEMON_SUPPORT_DIRECTORIES } from '../runtime/shared/daemon_support_payload.mjs';

function readDaemonSupportWorkspaceRuntimeIdentity(manifest) {
  const workspaceRuntimeIdentity = String(manifest?.daemonWorkspaceRuntimeIdentity ?? '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(workspaceRuntimeIdentity)) {
    throw new Error('[build] daemon support artifact is missing its staged workspace runtime identity.');
  }
  return workspaceRuntimeIdentity;
}

function resolveDaemonArtifactRepoDir({ rootDir, sourceMetadata }) {
  return String(sourceMetadata?.repoDir ?? rootDir ?? '').trim();
}


export async function readDaemonSupportGoVersion({
  repoDir,
  env = process.env,
  runCaptureImpl = runCapture,
} = {}) {
  const version = String(await runCaptureImpl('go', ['version'], {
    cwd: repoDir,
    env,
    timeoutMs: 10_000,
  })).trim();
  if (!version) {
    throw new Error('[build] Go returned an empty version while collecting daemon support identity.');
  }
  return version;
}

/**
 * This is intentionally the daemon owner’s narrow support identity. E5 uses
 * only the resulting fingerprint when it composes a daemon code identity.
 */
export async function resolveDaemonSupportArtifactFingerprint({
  rootDir,
  sourceMetadata,
  target: runtimeTarget = { platform: process.platform, arch: process.arch },
  env = process.env,
  runCaptureImpl = runCapture,
  resolveCurrentBinaryTargetImpl = resolveCurrentBinaryTarget,
  readCliBinaryArtifactSupportIdentityImpl = readCliBinaryArtifactSupportIdentity,
  dependencyRootDir,
  sourceTree = false,
} = {}) {
  const repoDir = resolveDaemonArtifactRepoDir({ rootDir, sourceMetadata });
  if (!repoDir) throw new Error('[build] daemon support identity requires a repository directory.');
  const target = resolveCurrentBinaryTargetImpl({ availableTargets: CLI_BINARY_TARGETS, platform: runtimeTarget.platform, arch: runtimeTarget.arch });
  const goVersion = await readDaemonSupportGoVersion({
    repoDir,
    env,
    runCaptureImpl,
  });
  const identity = readCliBinaryArtifactSupportIdentityImpl({
    repoRoot: repoDir,
    target,
    goVersion,
    sourceTree,
    ...(dependencyRootDir ? { dependencyRootDir } : {}),
  });
  const fingerprint = String(identity?.fingerprint ?? '').trim();
  if (!fingerprint) throw new Error('[build] daemon support identity did not produce a fingerprint.');
  return fingerprint;
}

/**
 * Code artifacts intentionally contain only daemon code. These links are
 * created in an unpublished temporary artifact directory, so replacing them
 * cannot perturb an already selected runtime. Windows uses directory junctions
 * because unprivileged symlink creation is not a portable assumption there.
 */
export async function linkDaemonSupportPayload({
  codePayloadDir,
  supportPayloadDir,
  platform = process.platform,
  mkdirImpl = mkdir,
  rmImpl = rm,
  symlinkImpl = symlink,
} = {}) {
  await mkdirImpl(codePayloadDir, { recursive: true });
  const supportModules = join(supportPayloadDir, 'node_modules');
  const codeModules = join(codePayloadDir, 'node_modules');
  const [, entries] = await Promise.all([
    Promise.all(
      DAEMON_SUPPORT_DIRECTORIES.filter(name => name !== 'node_modules').map(async name => {
        const linkPath = join(codePayloadDir, name);
        await rmImpl(linkPath, { recursive: true, force: true });
        await symlinkImpl(
          platform === 'win32' ? join(supportPayloadDir, name) : relative(dirname(linkPath), join(supportPayloadDir, name)),
          linkPath,
          platform === 'win32' ? 'junction' : 'dir',
        );
      }),
    ),
    readdir(supportModules, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    }),
  ]);
  const linkDependency = async (source, destination) => {
    const existing = await lstat(destination).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (existing?.isDirectory()) {
      const children = await readdir(source);
      await Promise.all(children.map(child => linkDependency(join(source, child), join(destination, child))));
      return;
    }
    if (existing) throw new Error('[build] daemon support conflicts with a code-owned dependency: ' + destination);
    await mkdirImpl(dirname(destination), { recursive: true });
    await symlinkImpl(platform === 'win32' ? source : relative(dirname(destination), source), destination,
      platform === 'win32' ? 'junction' : 'dir');
  };
  await Promise.all(entries.map(async entry => {
    const source = join(supportModules, entry.name);
    if (entry.name.startsWith('@') && entry.isDirectory()) {
      const dependencies = await readdir(source);
      await Promise.all(dependencies.map(dependency =>
        linkDependency(join(source, dependency), join(codeModules, entry.name, dependency)),
      ));
    } else {
      await linkDependency(source, join(codeModules, entry.name));
    }
  }));
}

async function buildDaemonSupportArtifact({
  stackBaseDir,
  supportArtifactFingerprint,
  sourceMetadata,
  target,
  runtimeTarget,
  env,
  runCaptureImpl,
  buildDaemonSupportArtifactPayloadImpl,
  dependencyRootDir,
  sourceTree = false,
}) {
  const artifactDir = resolveStackComponentArtifactDir({
    stackBaseDir,
    component: 'daemon-support',
    fingerprint: supportArtifactFingerprint,
  });
  const supportLockPath = `${artifactDir}.lock`;
  return await withWorkspaceBundleLock(async () => {
    // Every caller rechecks from inside the per-support immutable-artifact
    // lock. Different daemon code identities can therefore race safely while
    // still sharing exactly one stable support publication.
    const existing = await readReusableArtifactManifest({
      artifactDir,
      artifactFingerprint: supportArtifactFingerprint,
    });
    if (existing) {
      if (existing.component !== 'daemon-support') {
        throw new Error('[build] daemon support artifact fingerprint collides with another component.');
      }
      const payloadDir = artifactPayloadDir(artifactDir);
      await assertDaemonSupportPayload({ supportPayloadDir: payloadDir });
      return {
        artifactDir,
        manifest: existing,
        payloadDir,
        workspaceRuntimeIdentity: readDaemonSupportWorkspaceRuntimeIdentity(existing),
      };
    }

    const repoDir = resolveDaemonArtifactRepoDir({ rootDir: null, sourceMetadata });
    const goVersion = await readDaemonSupportGoVersion({
      repoDir,
      env,
      runCaptureImpl,
    });
    await buildIntoTempThenReplace(artifactDir, async (tmpArtifactDir) => {
      const payloadDir = artifactPayloadDir(tmpArtifactDir);
      const built = await buildDaemonSupportArtifactPayloadImpl({
        repoRoot: repoDir,
        payloadDir,
        target,
        env,
        supportArtifactFingerprint,
        goVersion,
        sourceTree,
        ...(dependencyRootDir ? { dependencyRootDir } : {}),
      });
      await writeArtifactManifest({
        artifactDir: tmpArtifactDir,
        manifest: {
          version: 1,
          component: 'daemon-support',
          target: runtimeTarget,
          artifactFingerprint: supportArtifactFingerprint,
          sourceFingerprint: sourceMetadata.sourceFingerprint,
          createdAt: sourceMetadata.builtAt,
          source: sourceMetadata,
          payloadDir: 'payload',
          entrypoint: built.entrypoint,
          daemonWorkspaceRuntimeIdentity: built.workspaceRuntimeIdentity,
        },
      });
    });

    const manifest = await readArtifactManifest({ artifactDir });
    const payloadDir = artifactPayloadDir(artifactDir);
    await assertDaemonSupportPayload({ supportPayloadDir: payloadDir });
    return {
      artifactDir,
      manifest,
      payloadDir,
      workspaceRuntimeIdentity: readDaemonSupportWorkspaceRuntimeIdentity(manifest),
    };
  }, {
    lockPath: supportLockPath,
    errorLabel: 'daemon support artifact build lock',
    onWait: createWorkspaceBuildWaitNotifier({ env, label: 'daemon support artifact build', kind: 'lock' }),
  });
}

/**
 * Native support for source revision trees, which mount their own packages. Uses
 * the sources at `repoDir`, built once per support identity under `stackBaseDir`.
 * @returns {Promise<{ fingerprint: string, payloadDir: string }>}
 */
export async function ensureDaemonSupportArtifact({ stackBaseDir, repoDir, dependencyRootDir, env = process.env,
  runtimeTarget = { platform: process.platform, arch: process.arch } }) {
  const inputs = { dependencyRootDir, sourceTree: true };
  const fingerprint = await resolveDaemonSupportArtifactFingerprint({ sourceMetadata: { repoDir }, env, target: runtimeTarget,
    ...inputs });
  // The support identity is derived from these sources alone.
  const sourceMetadata = { repoDir, sourceFingerprint: fingerprint, builtAt: new Date().toISOString() };
  const support = await buildDaemonSupportArtifact({ stackBaseDir, supportArtifactFingerprint: fingerprint, sourceMetadata,
    target: resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS, platform: runtimeTarget.platform, arch: runtimeTarget.arch }),
    runtimeTarget, env, runCaptureImpl: runCapture, buildDaemonSupportArtifactPayloadImpl: buildCliBinaryArtifactSupportPayload,
    ...inputs });
  return { fingerprint, payloadDir: support.payloadDir };
}

export async function buildDaemonArtifact({
  rootDir,
  stackBaseDir,
  artifactDir,
  artifactFingerprint,
  supportArtifactFingerprint,
  sourceMetadata,
  target: runtimeTarget = { platform: process.platform, arch: process.arch },
  forceRebuild = false,
  env = process.env,
  resolveDaemonSupportArtifactFingerprintImpl = resolveDaemonSupportArtifactFingerprint,
  buildDaemonSupportArtifactPayloadImpl = buildCliBinaryArtifactSupportPayload,
  buildCliBinaryArtifactPayloadImpl = buildCliBinaryArtifactCodePayload,
  writeCliBinaryArtifactRuntimeAssetBuildManifestImpl = writeCliBinaryArtifactRuntimeAssetBuildManifest,
  runCaptureImpl = runCapture,
}) {
  void forceRebuild;
  const existing = await readReusableArtifactManifest({ artifactDir, artifactFingerprint });
  const resolvedStackBaseDir = String(stackBaseDir ?? '').trim();
  if (!resolvedStackBaseDir) {
    throw new Error('[build] daemon runtime artifact requires its producer artifact store path.');
  }
  const repoDir = resolveDaemonArtifactRepoDir({ rootDir, sourceMetadata });
  const resolvedSupportArtifactFingerprint = String(
    supportArtifactFingerprint
      ?? await resolveDaemonSupportArtifactFingerprintImpl({ rootDir, sourceMetadata, env, target: runtimeTarget }),
  ).trim();
  if (!resolvedSupportArtifactFingerprint) {
    throw new Error('[build] daemon runtime artifact requires a daemon support identity.');
  }

  if (existing) {
    if (existing.daemonSupportArtifactFingerprint === resolvedSupportArtifactFingerprint) {
      return { artifactDir, manifest: existing };
    }
    throw new Error(
      '[build] immutable daemon artifact fingerprint is already bound to a different support artifact.',
    );
  }

  // Payload damage does not release an immutable artifact's recorded binding.
  const recorded = validateArtifactManifest(await readArtifactManifest({ artifactDir })).manifest;
  if (recorded?.artifactFingerprint === artifactFingerprint
    && recorded.daemonSupportArtifactFingerprint != null
    && recorded.daemonSupportArtifactFingerprint !== resolvedSupportArtifactFingerprint) {
    throw new Error('[build] immutable daemon artifact fingerprint is already bound to a different support artifact.');
  }

  const target = resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS, platform: runtimeTarget.platform, arch: runtimeTarget.arch });
  const externals = String(env.HAPPIER_CLI_BUN_EXTERNALS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  await buildIntoTempThenReplace(artifactDir, async (tmpArtifactDir) => {
    const payloadDir = artifactPayloadDir(tmpArtifactDir);
    // Native dependencies and authored code have separate output owners.
    const supportArtifact = await buildDaemonSupportArtifact({
      stackBaseDir: resolvedStackBaseDir,
      supportArtifactFingerprint: resolvedSupportArtifactFingerprint,
      sourceMetadata,
      target,
      runtimeTarget,
      env,
      runCaptureImpl,
      buildDaemonSupportArtifactPayloadImpl,
    });
    const built = await buildCliBinaryArtifactPayloadImpl({
      repoRoot: repoDir,
      payloadDir,
      target,
      externals,
      env,
    });
    await linkDaemonSupportPayload({
      codePayloadDir: payloadDir,
      supportPayloadDir: supportArtifact.payloadDir,
    });
    writeCliBinaryArtifactRuntimeAssetBuildManifestImpl({
      payloadDir,
      relativePath: built.runtimeAssetRelativePath,
    });
    await writeArtifactManifest({
      artifactDir: tmpArtifactDir,
      manifest: {
        version: 1,
        component: 'daemon',
        target: runtimeTarget,
        artifactFingerprint,
        daemonSupportArtifactFingerprint: resolvedSupportArtifactFingerprint,
        sourceFingerprint: sourceMetadata.sourceFingerprint,
        createdAt: sourceMetadata.builtAt,
        source: sourceMetadata,
        payloadDir: 'payload',
        entrypoint: built.entrypoint,
      },
    });
  });

  const manifest = await readArtifactManifest({ artifactDir });
  return { artifactDir, manifest };
}

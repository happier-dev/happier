import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

import { pathExists } from '../../utils/fs/fs.mjs';

export function validateRuntimeSnapshotId(value, { allowEmpty = false } = {}) {
  const snapshotId = String(value ?? '').trim();
  if (!snapshotId) {
    return allowEmpty
      ? { ok: true, snapshotId: '', error: null }
      : { ok: false, snapshotId: '', error: '[runtime] snapshot id is required.' };
  }
  if (snapshotId === '.' || snapshotId === '..' || /[\\/\u0000]/.test(snapshotId)) {
    return {
      ok: false,
      snapshotId,
      error: '[runtime] snapshot id must be a single path segment.',
    };
  }
  return { ok: true, snapshotId, error: null };
}

export function assertRuntimeSnapshotId(value, options) {
  const validation = validateRuntimeSnapshotId(value, options);
  if (!validation.ok) throw new Error(validation.error);
  return validation.snapshotId;
}

export function validateRuntimeArtifactFingerprint(value, { allowEmpty = false } = {}) {
  const artifactFingerprint = String(value ?? '').trim();
  if (!artifactFingerprint) {
    return allowEmpty
      ? { ok: true, artifactFingerprint: '', error: null }
      : { ok: false, artifactFingerprint: '', error: '[runtime] artifact fingerprint is required.' };
  }
  if (artifactFingerprint === '.' || artifactFingerprint === '..' || /[\\/\u0000]/.test(artifactFingerprint)) {
    return {
      ok: false,
      artifactFingerprint,
      error: '[runtime] artifact fingerprint must be a single managed-store path segment.',
    };
  }
  return { ok: true, artifactFingerprint, error: null };
}

export function assertRuntimeArtifactFingerprint(value, options) {
  const validation = validateRuntimeArtifactFingerprint(value, options);
  if (!validation.ok) throw new Error(validation.error);
  return validation.artifactFingerprint;
}

export function resolveStackSourceRuntimeDir(stackBaseDir) {
  return join(stackBaseDir, 'source-runtime');
}

export function sourceBundleBuildLockPath(bundleRoot, fingerprint) {
  return join(bundleRoot, `build-${fingerprint}.lock`);
}

export function sourceRuntimeProducerBuildLockPath(stackBaseDir) {
  return sourceBundleBuildLockPath(join(dirname(stackBaseDir), 'source-bundles'), 'producer');
}

export function resolveStackDefaultUiBuildDir(stackBaseDir) {
  return join(stackBaseDir, 'ui');
}

export function resolveStackArtifactsDir({ stackBaseDir }) {
  return join(String(stackBaseDir ?? '').trim(), 'artifacts');
}

export function resolveStackComponentArtifactDir({ stackBaseDir, component, fingerprint }) {
  return join(
    resolveStackArtifactsDir({ stackBaseDir }),
    String(component ?? '').trim(),
    assertRuntimeArtifactFingerprint(fingerprint),
  );
}

export function resolveStackRuntimePaths({ stackBaseDir, snapshotId = '' }) {
  const runtimeDir = join(String(stackBaseDir ?? '').trim(), 'runtime');
  const buildsDir = join(runtimeDir, 'builds');
  const currentDir = join(runtimeDir, 'current');
  const currentPath = join(runtimeDir, 'current.json');
  const currentManifestPath = join(currentDir, 'manifest.json');
  const lockPath = join(runtimeDir, 'build.lock');
  const normalizedSnapshotId = assertRuntimeSnapshotId(snapshotId, { allowEmpty: true });
  const snapshotDir = normalizedSnapshotId ? join(buildsDir, normalizedSnapshotId) : '';

  return {
    runtimeDir,
    buildsDir,
    currentDir,
    currentPath,
    currentManifestPath,
    lockPath,
    snapshotDir,
    manifestPath: snapshotDir ? join(snapshotDir, 'manifest.json') : '',
  };
}

function isWithinPhysicalDirectory({ parentPath, childPath }) {
  const relativePath = relative(parentPath, childPath);
  return (
    !isAbsolute(relativePath)
    && relativePath !== '..'
    && !relativePath.startsWith(`..${sep}`)
  );
}

export async function getRuntimeSnapshotPhysicalContainmentError({ buildsDir, snapshotDir }) {
  if (!(await pathExists(snapshotDir))) return null;

  try {
    const [physicalBuildsDir, physicalSnapshotDir] = await Promise.all([
      realpath(buildsDir),
      realpath(snapshotDir),
    ]);
    return isWithinPhysicalDirectory({ parentPath: physicalBuildsDir, childPath: physicalSnapshotDir })
      ? null
      : '[runtime] runtime snapshot resolves outside the producer runtime builds directory.';
  } catch {
    return '[runtime] runtime snapshot physical path could not be resolved.';
  }
}

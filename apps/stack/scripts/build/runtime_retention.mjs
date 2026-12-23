import { readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { withWorkspaceBundleLock } from '@happier-dev/cli-common/workspaceBundleLock';

import {
  readArtifactManifest,
  readComponentArtifactSupportReference,
  validateArtifactManifest,
} from '../runtime/shared/artifact_manifest.mjs';
import { readRuntimeManifest, readRuntimePointer, validateRuntimeManifest } from '../runtime/shared/runtime_manifest.mjs';
import { resolveStackArtifactsDir, resolveStackRuntimePaths } from '../runtime/shared/runtime_paths.mjs';

const DEFAULT_RETENTION_COUNT = 2;

function resolveKeepCount(rawValue, defaultValue) {
  const raw = String(rawValue ?? '').trim();
  if (!raw) return defaultValue;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.max(1, Math.floor(parsed));
}

function sortNewestFirst(a, b) {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? 1 : -1;
  }
  return a.id < b.id ? 1 : -1;
}

function normalizeReferencedSnapshotIds(manifest) {
  if (!Array.isArray(manifest?.reusedSnapshotIds)) return [];
  return [...new Set(
    manifest.reusedSnapshotIds
      .map((value) => String(value ?? '').trim())
      .filter(Boolean),
  )];
}

function preserveSnapshotWithReferences(snapshotId, snapshotById, keep, seen = new Set()) {
  const normalizedSnapshotId = String(snapshotId ?? '').trim();
  if (!normalizedSnapshotId || seen.has(normalizedSnapshotId)) return;
  seen.add(normalizedSnapshotId);
  keep.add(normalizedSnapshotId);
  const snapshot = snapshotById.get(normalizedSnapshotId);
  for (const referencedSnapshotId of snapshot?.referencedSnapshotIds ?? []) {
    preserveSnapshotWithReferences(referencedSnapshotId, snapshotById, keep, seen);
  }
}

async function listChildDirectories(parentDir) {
  try {
    const entries = await readdir(parentDir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

async function resolveCreatedAtOrMtime(targetPath, rawCreatedAt) {
  const createdAt = String(rawCreatedAt ?? '').trim();
  if (createdAt) return createdAt;
  const entryStat = await stat(targetPath);
  return entryStat.mtime.toISOString();
}

async function collectValidRuntimeSnapshots({ stackBaseDir, removeInvalid = false }) {
  const runtimePaths = resolveStackRuntimePaths({ stackBaseDir });
  const snapshotIds = await listChildDirectories(runtimePaths.buildsDir);
  const inspected = await Promise.all(snapshotIds.map(async (snapshotId) => {
    const snapshotDir = join(runtimePaths.buildsDir, snapshotId);
    const manifest = await readRuntimeManifest({ manifestPath: join(snapshotDir, 'manifest.json') });
    const validation = validateRuntimeManifest(manifest, { requiredComponents: [] });
    if (!validation.ok) {
      if (removeInvalid) {
        await rm(snapshotDir, { recursive: true, force: true });
        return { kind: 'removed', id: snapshotId };
      }
      return { kind: 'invalid' };
    }
    return {
      kind: 'valid',
      snapshot: {
        id: snapshotId,
        dir: snapshotDir,
        manifest: validation.manifest,
        createdAt: await resolveCreatedAtOrMtime(snapshotDir, manifest?.createdAt),
        referencedSnapshotIds: normalizeReferencedSnapshotIds(manifest),
      },
    };
  }));
  const validSnapshots = [];
  const removedEntries = [];
  for (const item of inspected) {
    if (item.kind === 'valid') validSnapshots.push(item.snapshot);
    else if (item.kind === 'removed') removedEntries.push(item.id);
  }
  return { validSnapshots, removedEntries };
}

export function resolveRuntimeRetentionPolicy({ env = process.env } = {}) {
  return {
    runtimeSnapshotKeepCount: resolveKeepCount(env.HAPPIER_STACK_RUNTIME_SNAPSHOT_KEEP_COUNT, DEFAULT_RETENTION_COUNT),
    artifactKeepCount: resolveKeepCount(env.HAPPIER_STACK_RUNTIME_ARTIFACT_KEEP_COUNT, DEFAULT_RETENTION_COUNT),
  };
}

export async function collectExternalRuntimeSnapshotReferences({ producerStackBaseDir, stacksStorageRoot = '' }) {
  const normalizedProducerBaseDir = String(producerStackBaseDir ?? '').trim();
  const storageRoot = String(stacksStorageRoot ?? '').trim();
  if (!normalizedProducerBaseDir || !storageRoot) return [];
  const producerStackName = basename(normalizedProducerBaseDir);
  const stackNames = await listChildDirectories(storageRoot);
  const candidates = stackNames.filter((consumerStackName) => consumerStackName !== producerStackName);
  const inspected = await Promise.all(candidates.map(async (consumerStackName) => {
    const consumerBaseDir = join(storageRoot, consumerStackName);
    const pointer = await readRuntimePointer({
      currentPath: resolveStackRuntimePaths({ stackBaseDir: consumerBaseDir }).currentPath,
    });
    if (String(pointer?.producerStackName ?? '').trim() !== producerStackName) return null;
    const snapshotId = String(pointer?.snapshotId ?? '').trim();
    return snapshotId ? { consumerStackName, snapshotId } : null;
  }));
  return inspected.filter(Boolean);
}

export async function assertRuntimeProducerCanBeRemoved({ producerStackBaseDir, stacksStorageRoot, operation = 'archive' }) {
  const references = await collectExternalRuntimeSnapshotReferences({
    producerStackBaseDir,
    stacksStorageRoot,
  });
  if (references.length === 0) return { ok: true, references: [] };

  const consumers = [...new Set(references.map((reference) => reference.consumerStackName))].sort();
  throw new Error(
    `[runtime] cannot ${operation} runtime producer while these stacks depend on it: ${consumers.join(', ')}. `
    + 'Select another runtime snapshot for those stacks first.',
  );
}

async function collectRetainedRuntimeSnapshots({
  stackBaseDir,
  keepCount,
  preserveSnapshotIds = [],
  externalReferenceStorageRoot = '',
  removeInvalid = false,
}) {
  const runtimePaths = resolveStackRuntimePaths({ stackBaseDir });
  const [{ validSnapshots, removedEntries }, externalReferences, activePointer] = await Promise.all([
    collectValidRuntimeSnapshots({ stackBaseDir, removeInvalid }),
    collectExternalRuntimeSnapshotReferences({
      producerStackBaseDir: stackBaseDir,
      stacksStorageRoot: externalReferenceStorageRoot,
    }),
    readRuntimePointer({ currentPath: runtimePaths.currentPath }),
  ]);
  const snapshotById = new Map(validSnapshots.map((snapshot) => [snapshot.id, snapshot]));
  const keep = new Set((preserveSnapshotIds ?? []).map((value) => String(value ?? '').trim()).filter(Boolean));
  for (const reference of externalReferences) keep.add(reference.snapshotId);
  const activeSnapshotId = String(activePointer?.snapshotId ?? '').trim();

  for (const snapshotId of [...keep]) {
    preserveSnapshotWithReferences(snapshotId, snapshotById, keep);
  }
  if (activeSnapshotId) {
    preserveSnapshotWithReferences(activeSnapshotId, snapshotById, keep);
  }

  validSnapshots.sort(sortNewestFirst);
  // Preserve each target's available component sets. A newer server-only
  // publication cannot evict its complete snapshot used by default consumers.
  const newestByTarget = new Map();
  for (const snapshot of validSnapshots) {
    const target = snapshot.manifest.target;
    if (!target) continue;
    const requiredComponents = Object.keys(snapshot.manifest.components).sort();
    const key = `${target.platform}/${target.arch}/${requiredComponents.join(',')}`;
    if (newestByTarget.has(key)) continue;
    const { validatePublishedRuntimeSnapshot } = await import('./activate_runtime_snapshot.mjs');
    try {
      await validatePublishedRuntimeSnapshot({ producerStackBaseDir: stackBaseDir, snapshotId: snapshot.id, target, requiredComponents });
      newestByTarget.set(key, snapshot.id);
    } catch {
      // A damaged newer publication cannot displace a complete target snapshot.
    }
  }
  for (const snapshotId of newestByTarget.values()) preserveSnapshotWithReferences(snapshotId, snapshotById, keep);
  const desiredKeepCount = Math.max(1, keepCount);
  for (const snapshot of validSnapshots) {
    if (keep.size >= desiredKeepCount) break;
    preserveSnapshotWithReferences(snapshot.id, snapshotById, keep);
  }

  return { validSnapshots, keep, removedEntries };
}

async function collectRetainedComponentArtifactFingerprints({
  stackBaseDir,
  runtimeSnapshotKeepCount,
  externalReferenceStorageRoot,
}) {
  const { validSnapshots, keep } = await collectRetainedRuntimeSnapshots({
    stackBaseDir,
    keepCount: runtimeSnapshotKeepCount,
    externalReferenceStorageRoot,
  });
  const fingerprintsByComponent = new Map();
  const remember = (component, fingerprint) => {
    const normalizedComponent = String(component ?? '').trim();
    const normalizedFingerprint = String(fingerprint ?? '').trim();
    if (!normalizedComponent || !normalizedFingerprint) return;
    const fingerprints = fingerprintsByComponent.get(normalizedComponent) ?? new Set();
    fingerprints.add(normalizedFingerprint);
    fingerprintsByComponent.set(normalizedComponent, fingerprints);
  };

  const artifactsRoot = resolveStackArtifactsDir({ stackBaseDir });
  const uniqueReads = new Map();
  for (const snapshot of validSnapshots) {
    if (!keep.has(snapshot.id)) continue;
    for (const component of ['web', 'server', 'daemon']) {
      const artifactFingerprint = snapshot.manifest.components?.[component]?.artifactFingerprint;
      if (!artifactFingerprint) continue;
      const fingerprintStr = String(artifactFingerprint);
      remember(component, fingerprintStr);
      const readKey = `${component}\0${fingerprintStr}`;
      if (!uniqueReads.has(readKey)) {
        uniqueReads.set(readKey, { component, artifactDir: join(artifactsRoot, component, fingerprintStr) });
      }
    }
  }
  const supportReferences = await Promise.all([...uniqueReads.values()].map(async ({ component, artifactDir }) => {
    const artifactManifest = await readArtifactManifest({ artifactDir });
    const validation = validateArtifactManifest(artifactManifest);
    if (!validation.ok || validation.manifest.component !== component) return null;
    return readComponentArtifactSupportReference(validation.manifest);
  }));
  for (const supportReference of supportReferences) {
    if (supportReference) {
      remember(supportReference.supportComponent, supportReference.artifactFingerprint);
    }
  }

  return fingerprintsByComponent;
}

export async function pruneRuntimeSnapshots({
  stackBaseDir,
  keepCount,
  preserveSnapshotIds = [],
  externalReferenceStorageRoot = '',
}) {
  return await withWorkspaceBundleLock(() => pruneRuntimeSnapshotsUnderLock({
    stackBaseDir, keepCount, preserveSnapshotIds, externalReferenceStorageRoot,
  }), { lockPath: resolveStackRuntimePaths({ stackBaseDir }).lockPath,
    errorLabel: 'runtime snapshot retention lock' });
}

async function pruneRuntimeSnapshotsUnderLock({ stackBaseDir, keepCount, preserveSnapshotIds, externalReferenceStorageRoot }) {
  const { validSnapshots, keep, removedEntries } = await collectRetainedRuntimeSnapshots({
    stackBaseDir,
    keepCount,
    preserveSnapshotIds,
    externalReferenceStorageRoot,
    removeInvalid: true,
  });

  const removableSnapshots = validSnapshots.filter((snapshot) => !keep.has(snapshot.id));
  await Promise.all(removableSnapshots.map((snapshot) => rm(snapshot.dir, { recursive: true, force: true })));
  for (const snapshot of removableSnapshots) removedEntries.push(snapshot.id);

  return {
    keptSnapshotIds: validSnapshots.filter((snapshot) => keep.has(snapshot.id)).map((snapshot) => snapshot.id),
    removedEntries,
  };
}

export async function pruneComponentArtifacts({
  stackBaseDir,
  component,
  keepCount,
  runtimeSnapshotKeepCount = DEFAULT_RETENTION_COUNT,
  externalReferenceStorageRoot = '',
  unusedArtifactProcRoot,
  dryRun = false,
}) {
  const prune = () => pruneComponentArtifactsContents({
    stackBaseDir, component, keepCount, runtimeSnapshotKeepCount, externalReferenceStorageRoot, unusedArtifactProcRoot, dryRun,
  });
  // An observational inventory must not create even a publication lock.
  if (dryRun) return await prune();
  return await withWorkspaceBundleLock(prune, { lockPath: resolveStackRuntimePaths({ stackBaseDir }).lockPath,
    errorLabel: 'runtime artifact retention lock' });
}

async function pruneComponentArtifactsContents({ stackBaseDir, component, keepCount, runtimeSnapshotKeepCount, externalReferenceStorageRoot, unusedArtifactProcRoot, dryRun }) {
  const normalizedComponent = String(component ?? '').trim();
  const componentDir = join(resolveStackArtifactsDir({ stackBaseDir }), normalizedComponent);
  const [artifactIds, retainedFingerprintsByComponent] = await Promise.all([
    listChildDirectories(componentDir),
    collectRetainedComponentArtifactFingerprints({
      stackBaseDir,
      runtimeSnapshotKeepCount,
      externalReferenceStorageRoot,
    }),
  ]);
  const referencedFingerprints = retainedFingerprintsByComponent.get(normalizedComponent) ?? new Set();
  const keep = new Set(referencedFingerprints);
  const validArtifacts = [];
  const removedEntries = [];
  const eligibleIds = [];
  const entries = dryRun ? [] : null;

  const inspectedArtifacts = await Promise.all(artifactIds.map(async (artifactId) => {
    // atomic_dir_swap owns private staging/rollback directories until commit.
    // They are not published artifacts and may belong to a concurrent build.
    const artifactDir = join(componentDir, artifactId);
    if (artifactId.startsWith('.tmp.') || artifactId.startsWith('.backup.')) {
      return { kind: 'in_progress', artifactId, artifactDir };
    }
    const manifest = await readArtifactManifest({ artifactDir });
    const validation = validateArtifactManifest(manifest);
    if (!validation.ok) {
      return { kind: 'invalid', artifactId, artifactDir };
    }
    return {
      kind: 'valid',
      artifact: {
        id: artifactId,
        dir: artifactDir,
        createdAt: await resolveCreatedAtOrMtime(artifactDir, manifest?.createdAt),
      },
    };
  }));
  for (const item of inspectedArtifacts) {
    if (item.kind === 'in_progress') {
      entries?.push({ component: normalizedComponent, fingerprint: item.artifactId, directory: item.artifactDir, disposition: 'keep', reason: 'publication_in_progress' });
    } else if (item.kind === 'invalid') {
      // The snapshot graph owns references even when this artifact's own
      // manifest is damaged or missing. Validation cannot withdraw that reference.
      const referenced = referencedFingerprints.has(item.artifactId);
      if (!referenced) eligibleIds.push(item.artifactId);
      entries?.push({ component: normalizedComponent, fingerprint: item.artifactId, directory: item.artifactDir, disposition: referenced ? 'keep' : 'candidate', reason: referenced ? 'retained_snapshot_reference' : 'invalid_manifest' });
    } else {
      validArtifacts.push(item.artifact);
    }
  }

  validArtifacts.sort(sortNewestFirst);
  for (const artifact of validArtifacts.slice(0, Math.max(1, keepCount))) {
    keep.add(artifact.id);
  }

  for (const artifact of validArtifacts) {
    entries?.push({ component: normalizedComponent, fingerprint: artifact.id, directory: artifact.dir, disposition: keep.has(artifact.id) ? 'keep' : 'candidate', reason: referencedFingerprints.has(artifact.id) ? 'retained_snapshot_reference' : keep.has(artifact.id) ? 'newest_artifact' : 'unreferenced' });
    if (keep.has(artifact.id)) continue;
    eligibleIds.push(artifact.id);
  }

  if (dryRun) {
    // Predictions describe retention eligibility; apply still proves process
    // non-use when its caller supplies the existing process-observation owner.
    return {
      keptFingerprints: validArtifacts.filter((artifact) => keep.has(artifact.id)).map((artifact) => artifact.id),
      removedEntries,
      entries,
    };
  }
  if (unusedArtifactProcRoot && eligibleIds.length > 0) {
    const { reapHistoricalTempRoots } = await import('../utils/dev_targets/historical_temp_roots.mjs');
    // Count/reference retention owns eligibility. Custody proves the entire
    // component batch unused with two shared process censuses.
    const result = await reapHistoricalTempRoots(componentDir, unusedArtifactProcRoot, {
      candidateNames: eligibleIds, minimumAgeMs: 0,
    });
    const reclaimed = new Set(result.reclaimedNames);
    for (const artifactId of eligibleIds) {
      if (reclaimed.has(artifactId)) removedEntries.push(artifactId);
      else keep.add(artifactId);
    }
  } else {
    await Promise.all(eligibleIds.map((artifactId) => rm(join(componentDir, artifactId), { recursive: true, force: true })));
    for (const artifactId of eligibleIds) removedEntries.push(artifactId);
  }

  return {
    keptFingerprints: validArtifacts.filter((artifact) => keep.has(artifact.id)).map((artifact) => artifact.id),
    removedEntries,
  };
}

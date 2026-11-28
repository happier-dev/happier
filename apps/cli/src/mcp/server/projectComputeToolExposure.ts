import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { ActionId } from '@happier-dev/protocol';
import type { ProjectAccountSnapshotV1 } from '@happier-dev/protocol/projects/projectAccountSnapshotV1';
import { PROJECT_COMPUTE_GUIDANCE_DIRECT_ACTION_IDS_V1 } from '@happier-dev/protocol/workspaces/projectAgentGuidanceV1';
import { readProjectManifestDocument } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { getActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';

export const MAX_PROJECT_MANIFEST_BYTES = 256 * 1024;
const MANIFEST_PROBE_CACHE_TTL_MS = 5_000;
const MAX_MANIFEST_CACHE_ENTRIES = 64;
const MAX_PREFERENCE_CACHE_ENTRIES = 128;

type ManifestProbeCacheEntry =
  | Readonly<{
      kind: 'present';
      mtimeMs: number;
      size: number;
      hasPortableScripts: boolean;
      checkedAtMs: number;
    }>
  | Readonly<{
      kind: 'absent';
      hasPortableScripts: false;
      checkedAtMs: number;
    }>;

const manifestPortableScriptsCache = new Map<string, ManifestProbeCacheEntry>();

const observedWorkspaceWorkerPreferencesEnabled = new Map<string, boolean>();

export function resetProjectComputeToolExposureCachesForTests(): void {
  manifestPortableScriptsCache.clear();
  observedWorkspaceWorkerPreferencesEnabled.clear();
}

function setManifestProbeCacheEntry(rootPath: string, entry: ManifestProbeCacheEntry): void {
  if (manifestPortableScriptsCache.size >= MAX_MANIFEST_CACHE_ENTRIES && !manifestPortableScriptsCache.has(rootPath)) {
    const oldestKey = manifestPortableScriptsCache.keys().next().value;
    if (oldestKey !== undefined) manifestPortableScriptsCache.delete(oldestKey);
  }
  manifestPortableScriptsCache.set(rootPath, entry);
}

function isRealPathStrictlyWithinRoot(realRoot: string, realTarget: string): boolean {
  const rel = relative(realRoot, realTarget);
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function workerPreferenceKey(workspace: Readonly<{ serverId: string; workspaceId: string }>): string {
  return `${workspace.serverId}\0${workspace.workspaceId}`;
}

export function recordObservedWorkspaceWorkerPreferencesEnabled(
  workspace: Readonly<{ serverId: string; workspaceId: string }>,
  enabled: boolean,
): void {
  const serverId = workspace.serverId.trim();
  const workspaceId = workspace.workspaceId.trim();
  if (!serverId || !workspaceId) return;
  if (observedWorkspaceWorkerPreferencesEnabled.size >= MAX_PREFERENCE_CACHE_ENTRIES) {
    observedWorkspaceWorkerPreferencesEnabled.clear();
  }
  observedWorkspaceWorkerPreferencesEnabled.set(workerPreferenceKey({ serverId, workspaceId }), enabled);
}

function hasPortableScriptsInLocalManifest(rootPath: string | null | undefined): boolean {
  const trimmed = typeof rootPath === 'string' ? rootPath.trim() : '';
  if (!trimmed) return false;
  const now = Date.now();
  const cached = manifestPortableScriptsCache.get(trimmed);
  if (cached && now - cached.checkedAtMs < MANIFEST_PROBE_CACHE_TTL_MS) {
    return cached.hasPortableScripts;
  }

  const happierDir = join(trimmed, '.happier');
  const manifestPath = join(happierDir, 'project.json');
  const cacheAbsent = (): false => {
    setManifestProbeCacheEntry(trimmed, { kind: 'absent', hasPortableScripts: false, checkedAtMs: now });
    return false;
  };
  try {
    const dirStat = lstatSync(happierDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return cacheAbsent();
    }
    const fileStat = lstatSync(manifestPath);
    if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.size > MAX_PROJECT_MANIFEST_BYTES) {
      return cacheAbsent();
    }
    const realRoot = realpathSync(trimmed);
    const realManifest = realpathSync(manifestPath);
    if (!isRealPathStrictlyWithinRoot(realRoot, realManifest)) {
      return cacheAbsent();
    }
    if (
      cached?.kind === 'present'
      && cached.mtimeMs === fileStat.mtimeMs
      && cached.size === fileStat.size
    ) {
      setManifestProbeCacheEntry(trimmed, { ...cached, checkedAtMs: now });
      return cached.hasPortableScripts;
    }
    const raw = readFileSync(manifestPath, 'utf8');
    const document = readProjectManifestDocument(raw);
    const hasPortableScripts = document.status === 'valid'
      && Object.values(document.manifest.scripts ?? {}).some((declaration) => declaration.execution === 'portable');
    setManifestProbeCacheEntry(trimmed, {
      kind: 'present',
      mtimeMs: fileStat.mtimeMs,
      size: fileStat.size,
      hasPortableScripts,
      checkedAtMs: now,
    });
    return hasPortableScripts;
  } catch {
    return cacheAbsent();
  }
}

type WorkspaceWorkerSnapshot = Pick<ProjectAccountSnapshotV1, 'workspaceRefs' | 'relationships'>;

function hasConfiguredWorkspaceWorkers(
  sessionWorkspace: WorkspaceAddressV1 | null | undefined,
  projectAccountRows?: WorkspaceWorkerSnapshot | null,
): boolean {
  if (!sessionWorkspace) return false;
  if (observedWorkspaceWorkerPreferencesEnabled.get(workerPreferenceKey(sessionWorkspace)) === true) {
    return true;
  }
  const snapshot = projectAccountRows === undefined ? getActiveProjectAccountRowsSnapshot() : projectAccountRows;
  if (!snapshot || snapshot.relationships.length === 0 || snapshot.workspaceRefs.length === 0) return false;
  const sameHomeRefIds = new Set(
    snapshot.workspaceRefs
      .filter((ref) => ref.serverId === sessionWorkspace.serverId)
      .map((ref) => ref.id),
  );
  if (!sameHomeRefIds.has(sessionWorkspace.workspaceId)) return false;
  return snapshot.relationships.some((relationship) => (
    relationship.enabled === true
    && sameHomeRefIds.has(relationship.alphaWorkspaceRefId)
    && sameHomeRefIds.has(relationship.betaWorkspaceRefId)
    && (
      relationship.alphaWorkspaceRefId === sessionWorkspace.workspaceId
      || relationship.betaWorkspaceRefId === sessionWorkspace.workspaceId
    )
  ));
}

export function hasProjectComputeConfigurationForSession(params: Readonly<{
  sessionRootPath?: string | null;
  sessionWorkspace?: WorkspaceAddressV1 | null;
  projectAccountRows?: WorkspaceWorkerSnapshot | null;
}>): boolean {
  if (hasConfiguredWorkspaceWorkers(params.sessionWorkspace, params.projectAccountRows)) {
    return true;
  }
  return hasPortableScriptsInLocalManifest(params.sessionWorkspace?.rootPath ?? params.sessionRootPath);
}

export function resolveProjectComputeDirectActionIds(params: Readonly<{
  surface?: 'agent' | 'voice';
  sessionRootPath?: string | null;
  sessionWorkspace?: WorkspaceAddressV1 | null;
  projectAccountRows?: WorkspaceWorkerSnapshot | null;
}>): readonly ActionId[] {
  if ((params.surface ?? 'agent') !== 'agent') return [];
  return hasProjectComputeConfigurationForSession(params)
    ? PROJECT_COMPUTE_GUIDANCE_DIRECT_ACTION_IDS_V1
    : [];
}

export function mergeRequiredDirectActionIds(
  base?: readonly ActionId[],
  extra?: readonly ActionId[],
): readonly ActionId[] | undefined {
  if (!extra || extra.length === 0) return base;
  if (!base || base.length === 0) return extra;
  const seen = new Set<ActionId>(base);
  const additions = extra.filter((id) => !seen.has(id));
  if (additions.length === 0) return base;
  return [...base, ...additions];
}

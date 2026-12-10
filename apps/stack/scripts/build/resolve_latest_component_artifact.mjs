import { readdir } from 'node:fs/promises';

import { readReusableArtifactManifest } from '../runtime/shared/artifact_manifest.mjs';
import { resolveStackArtifactsDir } from '../runtime/shared/runtime_paths.mjs';
import { join } from 'node:path';
import { validateRuntimeTarget } from '../runtime/shared/runtime_manifest.mjs';

function compareArtifactRecency(left, right) {
  const leftTime = Number(Date.parse(String(left?.manifest?.createdAt ?? ''))) || 0;
  const rightTime = Number(Date.parse(String(right?.manifest?.createdAt ?? ''))) || 0;
  if (leftTime !== rightTime) return rightTime - leftTime;
  return String(right?.manifest?.artifactFingerprint ?? '').localeCompare(String(left?.manifest?.artifactFingerprint ?? ''));
}

export async function resolveLatestComponentArtifact({ stackBaseDir, component, target = { platform: process.platform, arch: process.arch } }) {
  const componentDir = join(resolveStackArtifactsDir({ stackBaseDir }), String(component ?? '').trim());
  const entries = await readdir(componentDir, { withFileTypes: true }).catch(() => []);
  const candidates = (await Promise.all(
    entries.filter(entry => entry.isDirectory()).map(async entry => {
      const artifactDir = join(componentDir, entry.name);
      const manifest = await readReusableArtifactManifest({ artifactDir, artifactFingerprint: entry.name, stackBaseDir });
      if (!manifest || manifest.component !== component) return null;
      if (!validateRuntimeTarget(manifest, target).ok) return null;
      if (component === 'web' && manifest.entrypoint !== 'index.html') return null;
      return { artifactDir, manifest };
    }),
  )).filter(Boolean);

  candidates.sort(compareArtifactRecency);
  return candidates[0] ?? null;
}

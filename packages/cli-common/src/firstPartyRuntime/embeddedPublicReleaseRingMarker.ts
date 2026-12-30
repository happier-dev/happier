import { lstatSync, readFileSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { normalizePublicReleaseRingId, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import { EMBEDDED_PUBLIC_RELEASE_RING_MARKER_FILE } from './installLayoutContract.js';

function readOptionalTrimmedFileSync(path: string): string | null {
  let markerExists = false;
  try {
    markerExists = lstatSync(path, { throwIfNoEntry: false }) !== undefined;
    if (!markerExists) return null;
    return readFileSync(path, 'utf8').trim();
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error) {
      if (!markerExists && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
      throw new Error(`Cannot read release ring marker at ${path} (${error.code}).`, { cause: error });
    }
    throw new Error(`Cannot read release ring marker at ${path}.`, { cause: error });
  }
}

function resolveEmbeddedMarkerSearchDirectories(rawPath: string | null | undefined): readonly string[] {
  const candidate = String(rawPath ?? '').trim();
  if (!candidate) return [];

  const directories = [
    candidate,
    dirname(candidate),
    dirname(dirname(candidate)),
    dirname(dirname(dirname(candidate))),
  ];

  return [...new Set(directories.filter((value) => value.length > 0))];
}

export function readEmbeddedPublicReleaseRingFromPath(rawPath: string | null | undefined): PublicReleaseRingId | '' {
  for (const directory of resolveEmbeddedMarkerSearchDirectories(rawPath)) {
    const markerPath = join(directory, EMBEDDED_PUBLIC_RELEASE_RING_MARKER_FILE);
    const markerValue = readOptionalTrimmedFileSync(markerPath);
    if (markerValue === null) continue;
    const releaseRing = normalizePublicReleaseRingId(markerValue);
    if (!releaseRing) throw new Error(`Invalid release ring marker at ${markerPath}.`);
    return releaseRing;
  }
  return '';
}

export async function writeEmbeddedPublicReleaseRingMarker(params: Readonly<{
  payloadRoot: string;
  releaseRing: PublicReleaseRingId;
}>): Promise<void> {
  const markerPath = join(params.payloadRoot, EMBEDDED_PUBLIC_RELEASE_RING_MARKER_FILE);
  await writeFile(markerPath, `${params.releaseRing}\n`, 'utf8');
  // Publication can create this file after the payload permissions are set.
  if (process.platform !== 'win32') await chmod(markerPath, 0o644);
}

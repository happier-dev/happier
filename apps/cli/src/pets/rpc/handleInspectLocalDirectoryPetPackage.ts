import path from 'node:path';

import {
  DaemonPetInspectLocalDirectoryRequestV1Schema,
  PET_PACKAGE_FORMAT_CODEX_ATLAS_V1,
  type DaemonPetInspectLocalDirectoryResponseV1,
} from '@happier-dev/protocol';

import { createPetSourceKey } from '../discovery/createPetSourceKey';
import type { PetPackageDiscoveryCache } from '../discovery/petPackageDiscoveryCache';
import { inspectLocalPetDirectory } from '../storage/importLocalPetDirectory';
import { toDiscoveredPetPackageDto } from './petSourceDto';
import type { PetRpcRateLimiter } from './petRpcRateLimiter';

export async function handleInspectLocalDirectoryPetPackage(
  raw: unknown,
  deps: Readonly<{
    discoveryCache?: PetPackageDiscoveryCache;
    rateLimiter?: PetRpcRateLimiter;
  }> = {},
): Promise<DaemonPetInspectLocalDirectoryResponseV1> {
  if (deps.rateLimiter?.tryConsume('inspectLocalDirectory') === false) {
    return { ok: false, errorCode: 'rate_limited', error: 'Pet directory inspection is rate limited.' };
  }

  const parsed = DaemonPetInspectLocalDirectoryRequestV1Schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
  }
  if (!path.isAbsolute(parsed.data.packagePath)) {
    return { ok: false, errorCode: 'invalid_request', error: 'Pet directory path must be absolute.' };
  }

  const inspected = await inspectLocalPetDirectory(parsed.data.packagePath);
  if (!inspected.ok) {
    return {
      ok: false,
      errorCode: 'validation_failed',
      error: 'Pet package validation failed.',
      validation: { ok: false, issues: inspected.issues },
    };
  }
  const inspection = inspected.inspection;
  const sourceKey = createPetSourceKey(['localDirectory', inspection.packagePath, inspection.digest]);
  const entry = {
    sourceKey,
    petId: inspection.manifest.id,
    displayName: inspection.manifest.displayName,
    packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1,
    manifest: inspection.manifest,
    source: {
      kind: 'localDirectory' as const,
      packagePath: inspection.packagePath,
      sourceKey,
    },
    packagePath: inspection.packagePath,
    spritesheetPath: inspection.manifest.spritesheetPath,
    mediaType: inspection.mediaType,
    digest: inspection.digest,
    sizeBytes: inspection.sizeBytes,
  };
  deps.discoveryCache?.remember([entry]);
  return {
    ok: true,
    package: toDiscoveredPetPackageDto(entry),
  };
}

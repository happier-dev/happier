import { constants as bufferConstants } from 'node:buffer';
import { gzipSync, gunzipSync } from 'node:zlib';

import { encodeBase64, decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { encodeContentValue, decodeContentValue } from '@happier-dev/protocol/crypto/contentByteCodec';
import { WorkspaceManifestSchema, type WorkspaceManifest } from '@happier-dev/protocol/workspaces/manifestSchema';

/** Retain exact copied identities in the existing owning record without expanding every metadata update. */
export function encodeWorkspaceSyncSeedBaseline(manifest: WorkspaceManifest): string {
  return encodeBase64(encodeContentValue(manifest, gzipSync));
}

export function decodeWorkspaceSyncSeedBaseline(encoded: string): WorkspaceManifest {
  const decoded = decodeContentValue(decodeBase64(encoded), gunzipSync, bufferConstants.MAX_LENGTH);
  if (decoded.status === 'authenticated') {
    const manifest = WorkspaceManifestSchema.safeParse(decoded.value);
    if (manifest.success) return manifest.data;
  }
  throw Object.assign(new Error('The original copied project baseline is unavailable'), { code: 'baseline_unavailable' });
}

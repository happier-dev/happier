import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { openSessionOwnerMetadataEnvelopeV1, projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import type { SessionV2ById } from './sessions.js';
import { decryptLegacyBase64Normalized } from './decryptLegacyBase64Normalized.js';
import { encodeBase64 } from './messageCrypto';

export async function writeCliSessionAttachFile(opts: Readonly<{
  cliHome: string;
  sessionId: string;
  secret: Uint8Array;
  encryptionVariant?: 'legacy' | 'dataKey';
}>): Promise<string> {
  const attachDir = resolve(join(opts.cliHome, 'tmp', 'session-attach'));
  await mkdir(attachDir, { recursive: true });

  const attachFile = resolve(join(attachDir, `attach-${opts.sessionId}-${randomUUID()}.json`));
  await writeFile(
    attachFile,
    JSON.stringify({
      encryptionKeyBase64: encodeBase64(opts.secret),
      encryptionVariant: opts.encryptionVariant ?? 'legacy',
    }),
    { mode: 0o600 },
  );

  return attachFile;
}

/** The legacy Session key opens the shared summary. The attaching Account owns the remaining fields. */
export function readAttachedSessionMetadata(session: SessionV2ById, secret: Uint8Array) {
  const opened = openSessionOwnerMetadataEnvelopeV1({
    accountMode: 'e2ee',
    envelope: session.ownerMetadata,
    material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) },
  });
  if (!opened.ok) throw new Error(`Cannot open attached Session owner metadata: ${opened.reason}`);
  return projectSessionOwnerCompatibilityViewV1({
    sharedMetadata: decryptLegacyBase64Normalized(session.metadata, secret),
    ownerMetadata: opened.ownerMetadata,
  });
}

import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { projectUsageSessionTimingV1, type UsageSessionTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';

import { SESSION_METADATA_LAYOUT_VERSION_V1, createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionDisplayV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayProjectionV1';
import { sealSessionSharedDisplayEnvelopeV1Sync, sealSessionOwnerDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { SessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1, SessionDisplayProjectionV1, SessionSentSecretsV1 } from '@happier-dev/protocol';

import { encodeBase64, encrypt } from '@/api/encryption';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/ui/logger';
import { resolveSessionOwnerContentWriteScope, withSessionOwnerContentMaterial } from './sessionOwnerContentMaterial';

/** Home's and this client's typed refusal when a Session's metadata or key needs the current privacy format. */
export const SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE = 'metadata_privacy_upgrade_required';

export class SessionMetadataPrivacyUpgradeRequiredError extends Error {
  readonly code = SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE;
  readonly unsupportedFields: readonly string[];

  constructor(unsupportedFields: readonly string[]) {
    super('Session metadata requires a privacy-compatible client');
    this.name = 'SessionMetadataPrivacyUpgradeRequiredError';
    this.unsupportedFields = unsupportedFields;
  }
}

type SessionMetadataEnvelopeBuildBaseParams = Readonly<{
  credentials: StoredCredentials;
  accountEncryptionMode: 'plain' | 'e2ee';
  metadata: unknown;
  preparedFinalSessionId?: string;
  /** What a start on another person's computer sends there. */
  sentSecrets?: SessionSentSecretsV1;
  /** The keys of that computer this start checked. The person's open App answers only a computer that still has them. */
  scopedInstallation?: SessionOwnerMetadataV1['scopedInstallation'];
  agentState: unknown | null;
  writePolicy: AdmittedAccountWritePolicy;
}>;

type SessionMetadataEnvelopeBuildParams =
  | SessionMetadataEnvelopeBuildBaseParams & Readonly<{
      storedContentMode: 'plain';
    }>
  | SessionMetadataEnvelopeBuildBaseParams & Readonly<{
      storedContentMode: 'e2ee';
      encryptionKey: Uint8Array;
      encryptionVariant: 'legacy' | 'dataKey';
    }>;

type SessionMetadataEnvelopeFields = Readonly<{
  usageTimingV1: UsageSessionTimingV1;
  metadataLayoutVersion: typeof SESSION_METADATA_LAYOUT_VERSION_V1;
  sharedMetadata: Readonly<{ ciphertext: string }>;
  ownerMetadata: SessionOwnerMetadataEnvelopeV1;
  agentState: string | null;
  displayProjectionV1: SessionDisplayProjectionV1 | null;
}>;

export type SessionMetadataEnvelopeTupleFields = SessionMetadataEnvelopeFields & Readonly<{
  ownerMetadataValue: SessionOwnerMetadataV1;
}>;

export function buildSessionMetadataEnvelopeFields(
  params: SessionMetadataEnvelopeBuildParams,
): SessionMetadataEnvelopeTupleFields {
  const scope = resolveSessionOwnerContentWriteScope(params.accountEncryptionMode, params.writePolicy);
  return withSessionOwnerContentMaterial(params.credentials, scope, material =>
    buildSessionMetadataEnvelopeFieldsWithMaterial(params, material));
}

function buildSessionMetadataEnvelopeFieldsWithMaterial(
  params: SessionMetadataEnvelopeBuildParams,
  material: AccountScopedContentCryptoMaterial | null,
): SessionMetadataEnvelopeTupleFields {
  if (params.accountEncryptionMode === 'e2ee' && !material) {
    throw new SessionMetadataPrivacyUpgradeRequiredError(['accountEncryptionMaterial']);
  }
  const sharedMetadata = projectSessionSharedMetadataV1({
    metadata: params.metadata,
    agentState: params.agentState,
  });
  const ownerMetadata = createSessionOwnerMetadataV1({
    metadata: params.metadata,
  });
  if (!ownerMetadata.ok) {
    throw new SessionMetadataPrivacyUpgradeRequiredError(
      ownerMetadata.unsupportedFields,
    );
  }
  const sealedOwnerMetadata = params.storedContentMode === 'e2ee' && params.preparedFinalSessionId
    ? { ...ownerMetadata.ownerMetadata,
        ...nameSessionInOwnerMetadataV1(params.preparedFinalSessionId, params.encryptionVariant === 'dataKey' ? params.encryptionKey : null),
        ...(params.sentSecrets ? { sentSecrets: params.sentSecrets } : {}),
        ...(params.scopedInstallation ? { scopedInstallation: params.scopedInstallation } : {}) }
    : ownerMetadata.ownerMetadata;
  // Both full documents and display leaves describe this exact create tuple.
  let displayProjectionV1: SessionDisplayProjectionV1 | null = null;
  try {
    const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata: ownerMetadata.ownerMetadata,
      accountMode: params.accountEncryptionMode });
    if (!display.owner) throw new SessionMetadataPrivacyUpgradeRequiredError(['ownerDisplay']);
    const sharedDisplay = sealSessionSharedDisplayEnvelopeV1Sync({
      sessionMode: params.storedContentMode,
      display: display.shared,
      ...(params.storedContentMode === 'e2ee' ? {
        encryptPayload: (payload: unknown) => encodeBase64(encrypt(params.encryptionKey, params.encryptionVariant, payload)),
      } : {}),
    });
    const ownerDisplay = sealSessionOwnerDisplayEnvelopeV1({
      accountMode: params.accountEncryptionMode,
      display: display.owner,
      material,
      writePolicy: params.writePolicy,
      randomBytes: length => nodeRandomBytes(length),
    });
    if (!sharedDisplay.ok || !ownerDisplay.ok) {
      throw new SessionMetadataPrivacyUpgradeRequiredError([
        ...(!sharedDisplay.ok ? ['sharedDisplay'] : []),
        ...(!ownerDisplay.ok ? ['ownerDisplay'] : []),
      ]);
    }
    displayProjectionV1 = { v: 1, sourceMetadataVersion: 0, metadataLayoutVersion: 1,
      shared: sharedDisplay.envelope, owner: ownerDisplay.envelope };
  } catch {
    logger.warn('[SessionDisplay] Projection unavailable; creating the full metadata tuple without display');
  }
  const sharedMetadataCiphertext = params.storedContentMode === 'plain'
    ? JSON.stringify(sharedMetadata)
    : encodeBase64(encrypt(
        params.encryptionKey,
        params.encryptionVariant,
        sharedMetadata,
      ));
  const agentStateCiphertext = params.agentState === null
    ? null
    : params.storedContentMode === 'plain'
      ? JSON.stringify(params.agentState)
      : encodeBase64(encrypt(
          params.encryptionKey,
          params.encryptionVariant,
          params.agentState,
        ));

  return {
    usageTimingV1: projectUsageSessionTimingV1({ metadata: params.metadata, agentState: params.agentState ?? {} }),
    metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
    sharedMetadata: { ciphertext: sharedMetadataCiphertext },
    ownerMetadata: !material
      ? createPlainSessionOwnerMetadataEnvelopeV1(
          ownerMetadata.ownerMetadata,
        )
      : sealSessionOwnerMetadataEnvelopeV1({
          material,
          writePolicy: params.writePolicy,
          ownerMetadata: sealedOwnerMetadata,
          randomBytes: (length) => nodeRandomBytes(length),
        }),
    agentState: agentStateCiphertext,
    displayProjectionV1,
    ownerMetadataValue: sealedOwnerMetadata,
  };
}

export function buildSessionMetadataEnvelopeCreateFields(
  params: SessionMetadataEnvelopeBuildParams,
): SessionMetadataEnvelopeFields {
  const {
    ownerMetadataValue: _ownerMetadataValue,
    ...fields
  } = buildSessionMetadataEnvelopeFields(params);
  return fields;
}

import { API_TOKEN_ENCRYPTED_CONTENT_REFUSAL } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ExternalActionApiTokenContentAccessV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';

const tokenContentAccess = Symbol('sameTokenContentAccess');
type Custody = Readonly<{
  contentPublicKey: string;
  wrappingSecret: Uint8Array;
  readOwnAccountXWingPublicKey?: () => Promise<string | null>;
}>;
type CurrentFrameSource = Readonly<{
  requestCiphertext: string;
  contentRoot?: Uint8Array;
  resolveAccountId(): string | null | undefined | Promise<string | null | undefined>;
}>;
type Authorization = ExternalActionExecutionAuthorizationV1 & { [tokenContentAccess]?: Custody };

/** The strict encrypted opener is the sole producer; custody ends with that invocation. */
export function retainApiTokenDeploymentContentAccess(authorization: ExternalActionExecutionAuthorizationV1,
  access: ExternalActionApiTokenContentAccessV2, source?: CurrentFrameSource): () => void {
  const root = authorization.binding;
  if (!('credentialId' in root) || root.accountEncryptionMode !== 'e2ee'
    || root.sessionActionOrigin || root.workflowActionOrigin) {
    throw Object.assign(new Error('invalid_encrypted_envelope'), { code: 'invalid_encrypted_envelope' });
  }
  const wrappingSecret = decodeBase64(access.wrappingSecret, 'base64url');
  let live = true;
  const sourceRoot = source?.contentRoot;
  const custody: Custody = {
    contentPublicKey: access.contentPublicKey,
    wrappingSecret,
    // At this point ingress has authenticated the exact frame with its local crypto material.
    ...(source && sourceRoot && source.requestCiphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)
      && root.accountId === root.custodianAccountId ? {
        readOwnAccountXWingPublicKey: async () => {
          if (!live || await source.resolveAccountId() !== root.accountId || !live) return null;
          const key = await deriveAccountXWingDraft11PublicKey(sourceRoot);
          return live ? encodeBase64(key, 'base64url') : null;
        },
      } : {}),
  };
  Object.defineProperty(authorization, tokenContentAccess, { get: () => live ? custody : null,
    enumerable: false });
  return () => { live = false; wrappingSecret.fill(0); };
}

export function readApiTokenDeploymentContentAccess(authorization: ExternalActionExecutionAuthorizationV1): Custody | null {
  return (authorization as Authorization)[tokenContentAccess] ?? null;
}

/**
 * One public refusal when an end-to-end encrypted Account's content-consuming root
 * carries no same-token encryption access: a plain hap_v1 bearer, or a sealed request
 * without content access. It names the missing credential, never Account content.
 */
export function apiTokenEncryptionAccessRequired() {
  return { ok: false as const, errorCode: 'client_required' as const, effectAttempted: false,
    error: API_TOKEN_ENCRYPTED_CONTENT_REFUSAL,
    details: { requiredFact: 'api_token_encryption_access', remedy: API_TOKEN_ENCRYPTED_CONTENT_REFUSAL } };
}

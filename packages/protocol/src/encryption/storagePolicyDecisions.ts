import type {
  AccountEncryptionMode,
  EncryptionStoragePolicy,
} from '../features/payload/capabilities/encryptionCapabilities.js';

export type SessionEncryptionMode = AccountEncryptionMode;
export type SessionStoredContentKind = 'encrypted' | 'plain';

export function resolveStoredContentKindForSessionEncryptionMode(
  mode: SessionEncryptionMode,
): SessionStoredContentKind {
  return mode === 'plain' ? 'plain' : 'encrypted';
}

export function resolveEffectiveDefaultAccountEncryptionMode(
  storagePolicy: EncryptionStoragePolicy,
  configuredDefaultMode: AccountEncryptionMode,
): AccountEncryptionMode {
  if (storagePolicy === 'required_e2ee') return 'e2ee';
  if (storagePolicy === 'plaintext_only') return 'plain';
  return configuredDefaultMode;
}

export function isSessionEncryptionModeAllowedByStoragePolicy(
  storagePolicy: EncryptionStoragePolicy,
  mode: SessionEncryptionMode,
): boolean {
  if (storagePolicy === 'required_e2ee') return mode === 'e2ee';
  if (storagePolicy === 'plaintext_only') return mode === 'plain';
  return true;
}

/** A review notice: once this Account is encrypted, its Home doesn't let it be turned off again. */
export const ACCOUNT_ENCRYPTION_OPT_OUT_UNAVAILABLE = 'account_encryption_opt_out_unavailable';

/**
 * Whether an Account may change its encryption mode on its Home. Turning encryption off needs the Home's opt-out,
 * which exists only where both modes are allowed; turning it on needs no more than that both are allowed.
 */
export function canChangeAccountEncryptionMode(params: Readonly<{
  storagePolicy: EncryptionStoragePolicy | null;
  accountOptOut: boolean;
  mode: AccountEncryptionMode | null;
}>): boolean {
  return params.accountOptOut || (params.storagePolicy === 'optional' && params.mode === 'plain');
}

export function isStoredContentKindAllowedForSessionByStoragePolicy(
  storagePolicy: EncryptionStoragePolicy,
  sessionEncryptionMode: SessionEncryptionMode,
  contentKind: SessionStoredContentKind,
): boolean {
  if (storagePolicy === 'required_e2ee') {
    return sessionEncryptionMode === 'e2ee' && contentKind === 'encrypted';
  }
  if (storagePolicy === 'plaintext_only') {
    return sessionEncryptionMode === 'plain' && contentKind === 'plain';
  }

  const expected = resolveStoredContentKindForSessionEncryptionMode(sessionEncryptionMode);
  return contentKind === expected;
}

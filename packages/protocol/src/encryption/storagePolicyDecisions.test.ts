import { describe, expect, it } from 'vitest';

import {
  canChangeAccountEncryptionMode,
  isSessionEncryptionModeAllowedByStoragePolicy,
  isStoredContentKindAllowedForSessionByStoragePolicy,
  resolveEffectiveDefaultAccountEncryptionMode,
  resolveStoredContentKindForSessionEncryptionMode,
} from './storagePolicyDecisions.js';

describe('storagePolicyDecisions', () => {
  it('required_e2ee allows only e2ee sessions with encrypted content', () => {
    expect(isSessionEncryptionModeAllowedByStoragePolicy('required_e2ee', 'e2ee')).toBe(true);
    expect(isSessionEncryptionModeAllowedByStoragePolicy('required_e2ee', 'plain')).toBe(false);

    expect(isStoredContentKindAllowedForSessionByStoragePolicy('required_e2ee', 'e2ee', 'encrypted')).toBe(true);
    expect(isStoredContentKindAllowedForSessionByStoragePolicy('required_e2ee', 'e2ee', 'plain')).toBe(false);
    expect(isStoredContentKindAllowedForSessionByStoragePolicy('required_e2ee', 'plain', 'plain')).toBe(false);
  });

  it('plaintext_only allows only plain sessions with plain content', () => {
    expect(isSessionEncryptionModeAllowedByStoragePolicy('plaintext_only', 'plain')).toBe(true);
    expect(isSessionEncryptionModeAllowedByStoragePolicy('plaintext_only', 'e2ee')).toBe(false);

    expect(isStoredContentKindAllowedForSessionByStoragePolicy('plaintext_only', 'plain', 'plain')).toBe(true);
    expect(isStoredContentKindAllowedForSessionByStoragePolicy('plaintext_only', 'plain', 'encrypted')).toBe(false);
    expect(isStoredContentKindAllowedForSessionByStoragePolicy('plaintext_only', 'e2ee', 'encrypted')).toBe(false);
  });

  it('optional allows both session modes but requires mode and content kind to match', () => {
    expect(isSessionEncryptionModeAllowedByStoragePolicy('optional', 'e2ee')).toBe(true);
    expect(isSessionEncryptionModeAllowedByStoragePolicy('optional', 'plain')).toBe(true);

    expect(isStoredContentKindAllowedForSessionByStoragePolicy('optional', 'e2ee', 'encrypted')).toBe(true);
    expect(isStoredContentKindAllowedForSessionByStoragePolicy('optional', 'e2ee', 'plain')).toBe(false);
    expect(isStoredContentKindAllowedForSessionByStoragePolicy('optional', 'plain', 'plain')).toBe(true);
    expect(isStoredContentKindAllowedForSessionByStoragePolicy('optional', 'plain', 'encrypted')).toBe(false);
  });

  it.each([
    // An unencrypted Account may turn encryption on wherever both modes are allowed; off again needs the opt-out.
    ['optional', false, 'plain', true],
    ['optional', false, 'e2ee', false],
    ['optional', true, 'plain', true],
    ['optional', true, 'e2ee', true],
    ['plaintext_only', false, 'plain', false],
    ['required_e2ee', false, 'e2ee', false],
    ['required_e2ee', false, 'plain', false],
    // Until the Home or the Account has answered, nothing is offered on a guess.
    ['optional', false, null, false],
    [null, false, 'plain', false],
  ] as const)('on a %s Home with opt-out %s, an Account in mode %s can change its mode: %s', (storagePolicy, accountOptOut, mode, expected) => {
    expect(canChangeAccountEncryptionMode({ storagePolicy, accountOptOut, mode })).toBe(expected);
  });

  it('maps session encryption modes to stored content kinds', () => {
    expect(resolveStoredContentKindForSessionEncryptionMode('e2ee')).toBe('encrypted');
    expect(resolveStoredContentKindForSessionEncryptionMode('plain')).toBe('plain');
  });

  it('resolves an effective default account mode for each storage policy', () => {
    expect(resolveEffectiveDefaultAccountEncryptionMode('required_e2ee', 'plain')).toBe('e2ee');
    expect(resolveEffectiveDefaultAccountEncryptionMode('plaintext_only', 'e2ee')).toBe('plain');
    expect(resolveEffectiveDefaultAccountEncryptionMode('optional', 'plain')).toBe('plain');
    expect(resolveEffectiveDefaultAccountEncryptionMode('optional', 'e2ee')).toBe('e2ee');
  });
});

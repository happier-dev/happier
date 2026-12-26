import tweetnacl from 'tweetnacl';

import { encodeBase64 } from '../crypto/base64.js';
import { deriveAccountContentRootV2, deriveKey } from '../crypto/keyDerivation.js';

const VERSION = 1;
const KEY_BYTES = tweetnacl.secretbox.keyLength;
const NONCE_BYTES = tweetnacl.secretbox.nonceLength;
const BOX_OVERHEAD = NONCE_BYTES + tweetnacl.secretbox.overheadLength;
const LEGACY_SECRETBOX_OFFSET = 1 + KEY_BYTES;
const ROOTS_OFFSET = LEGACY_SECRETBOX_OFFSET + BOX_OVERHEAD + KEY_BYTES;
const KEY_USAGE = 'Happier Recovery History';

type RecoveryHistoryScope = Readonly<{
  homeId: string;
  accountId: string;
  locator: Uint8Array;
}>;

export type RecoveryContentHistory = Readonly<{
  legacyContentKey: Uint8Array;
  predecessorContentRoots: readonly Uint8Array[];
}>;

export type RecoverySelectedResealHistory = RecoveryContentHistory & Readonly<{
  legacySecretboxKey?: Uint8Array;
}>;

/** Release the secret byte arrays of one selected recovery history lease. */
export function clearRecoverySelectedResealHistory(history: RecoverySelectedResealHistory | null | undefined): void {
  history?.legacyContentKey.fill(0);
  history?.legacySecretboxKey?.fill(0);
  for (const root of history?.predecessorContentRoots ?? []) root.fill(0);
}

/** Borrow at most one authenticated history lease for a finite operation. */
export function createRecoverySelectedResealHistoryReader(
  readHistory?: () => Promise<RecoverySelectedResealHistory | null>,
) {
  let pending: Promise<RecoverySelectedResealHistory | null> | undefined;
  let selected: RecoverySelectedResealHistory | null = null;
  let disposed = false;
  return {
    async read(): Promise<RecoverySelectedResealHistory | null> {
      if (!readHistory || disposed) return null;
      pending ??= readHistory().then(history => {
        if (disposed) {
          clearRecoverySelectedResealHistory(history);
          return null;
        }
        selected = history;
        return history;
      });
      await pending;
      return selected;
    },
    dispose(): void {
      disposed = true;
      clearRecoverySelectedResealHistory(selected);
      selected = null;
    },
  };
}


function hasHistoryScope(scope: RecoveryHistoryScope): boolean {
  return scope.homeId.length > 0 && scope.accountId.length > 0 && scope.locator.byteLength === KEY_BYTES;
}

function historyKeyPath(scope: RecoveryHistoryScope): readonly string[] {
  return [scope.homeId, scope.accountId, encodeBase64(scope.locator, 'base64url')];
}

function sealBox(key: Uint8Array, plaintext: Uint8Array, nonce: Uint8Array): Uint8Array {
  const ciphertext = tweetnacl.secretbox(plaintext, nonce, key);
  const sealed = new Uint8Array(NONCE_BYTES + ciphertext.byteLength);
  sealed.set(nonce);
  sealed.set(ciphertext, NONCE_BYTES);
  return sealed;
}

function openBox(key: Uint8Array, sealed: Uint8Array): Uint8Array | null {
  return tweetnacl.secretbox.open(sealed.subarray(NONCE_BYTES), sealed.subarray(0, NONCE_BYTES), key);
}

/** A replacement capsule holds one recovery-only legacy key and the accumulated content history. */
export function sealAccountRecoveryHistoryV1(input: RecoveryContentHistory & Readonly<{
  scope: RecoveryHistoryScope;
  recoverySecret: Uint8Array;
  legacySecretboxKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Uint8Array {
  if (!hasHistoryScope(input.scope) || input.legacyContentKey.byteLength !== KEY_BYTES
    || input.legacySecretboxKey.byteLength !== KEY_BYTES || input.predecessorContentRoots.length === 0
    || input.predecessorContentRoots.some(root => root.byteLength !== KEY_BYTES)) {
    throw new RangeError('Invalid Account recovery history material');
  }
  const path = historyKeyPath(input.scope);
  const root = deriveAccountContentRootV2(input.recoverySecret);
  const outerKey = deriveKey(root, KEY_USAGE, ['v1', ...path]);
  const legacyKey = deriveKey(input.recoverySecret, KEY_USAGE, ['v1', 'legacy-secretbox', ...path]);
  const plaintext = new Uint8Array(ROOTS_OFFSET + input.predecessorContentRoots.length * KEY_BYTES);
  try {
    const legacySecretbox = sealBox(legacyKey, input.legacySecretboxKey, input.randomBytes(NONCE_BYTES));
    plaintext[0] = VERSION;
    plaintext.set(input.legacyContentKey, 1);
    plaintext.set(legacySecretbox, LEGACY_SECRETBOX_OFFSET);
    for (const [index, predecessor] of input.predecessorContentRoots.entries()) {
      plaintext.set(predecessor, ROOTS_OFFSET + index * KEY_BYTES);
    }
    return sealBox(outerKey, plaintext, input.randomBytes(NONCE_BYTES));
  } finally {
    root.fill(0);
    outerKey.fill(0);
    legacyKey.fill(0);
    plaintext.fill(0);
  }
}

/** Each rotation retains exactly the outgoing root in the replacement capsule. */
export function isNextAccountRecoveryHistoryCapsuleV1Length(
  previousLength: number | null,
  replacementLength: number,
): boolean {
  return replacementLength === (previousLength ?? ROOTS_OFFSET + BOX_OVERHEAD) + KEY_BYTES;
}

export function isAccountRecoveryHistoryCapsuleV1Length(length: number): boolean {
  const rootBytes = length - BOX_OVERHEAD - ROOTS_OFFSET;
  return rootBytes >= KEY_BYTES && rootBytes % KEY_BYTES === 0;
}

function openAuthenticatedHistory(scope: RecoveryHistoryScope, contentRoot: Uint8Array, capsule: Uint8Array): Uint8Array | null {
  if (!hasHistoryScope(scope) || contentRoot.byteLength !== KEY_BYTES || !isAccountRecoveryHistoryCapsuleV1Length(capsule.byteLength)) return null;
  const key = deriveKey(contentRoot, KEY_USAGE, ['v1', ...historyKeyPath(scope)]);
  try {
    const plaintext = openBox(key, capsule);
    if (!plaintext || plaintext[0] === VERSION) return plaintext;
    plaintext.fill(0);
    return null;
  } finally {
    key.fill(0);
  }
}

/** Content-only custody opens only L and its predecessor roots, on an exact historical read. */
export function openAccountRecoveryHistoryV1(input: Readonly<{
  scope: RecoveryHistoryScope;
  contentRoot: Uint8Array;
  capsule: Uint8Array;
}>): RecoveryContentHistory | null {
  const plaintext = openAuthenticatedHistory(input.scope, input.contentRoot, input.capsule);
  if (!plaintext) return null;
  try {
    const predecessorContentRoots: Uint8Array[] = [];
    for (let offset = ROOTS_OFFSET; offset < plaintext.byteLength; offset += KEY_BYTES) {
      predecessorContentRoots.push(plaintext.slice(offset, offset + KEY_BYTES));
    }
    return { legacyContentKey: plaintext.slice(1, LEGACY_SECRETBOX_OFFSET), predecessorContentRoots };
  } finally {
    plaintext.fill(0);
  }
}

/** Open the original secret for incumbent key proofs or released legacy secretbox content. */
export function openAccountRecoveryHistoryLegacySecretV1(input: Readonly<{
  scope: RecoveryHistoryScope;
  recoverySecret: Uint8Array;
  capsule: Uint8Array;
}>): Uint8Array | null {
  if (input.recoverySecret.byteLength !== KEY_BYTES) return null;
  const root = deriveAccountContentRootV2(input.recoverySecret);
  try {
    const plaintext = openAuthenticatedHistory(input.scope, root, input.capsule);
    if (!plaintext) return null;
    const key = deriveKey(input.recoverySecret, KEY_USAGE, ['v1', 'legacy-secretbox', ...historyKeyPath(input.scope)]);
    try {
      return openBox(key, plaintext.subarray(LEGACY_SECRETBOX_OFFSET, ROOTS_OFFSET));
    } finally {
      key.fill(0);
      plaintext.fill(0);
    }
  } finally {
    root.fill(0);
  }
}

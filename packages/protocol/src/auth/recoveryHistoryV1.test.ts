import { describe, expect, it } from 'vitest';

import { encodeBase64 } from '../crypto/base64';
import { deriveAccountContentRootV2 } from '../crypto/keyDerivation';
import {
  openAccountRecoveryHistoryV1,
  openAccountRecoveryHistoryLegacySecretV1,
  sealAccountRecoveryHistoryV1,
} from './recoveryHistoryV1';

const scope = {
  homeId: 'home-a',
  accountId: 'account-a',
  locator: Uint8Array.from({ length: 32 }, (_, index) => index + 32),
};
const currentSecret = Uint8Array.from({ length: 32 }, (_, index) => index);
const firstSecret = new Uint8Array(32).fill(11);
const legacyContentKey = new Uint8Array(32).fill(21);
const firstRoot = new Uint8Array(32).fill(31);
const contentHistory = { legacyContentKey, predecessorContentRoots: [firstRoot] };
// Python's HMAC-SHA512 and libsodium crypto_secretbox_easy, with nonce bytes 0–23 (inner) and 24–47 (outer).
const firstCapsuleBase64Url = 'GBkaGxwdHh8gISIjJCUmJygpKissLS4vGXxdLlsdjgO1ggOdAQFGAObG8u5X1r9FJlzOpw6fOVc4zAU3Y4CxEt_VEg5QYJ3WZUxms8rPYeXRgCvlVLrFBMi-GK4rhp-Gw4_ap7pMdueLjn7Cm4RPJI6iiB8MW4LxKNAESyJ5f9KcgW19dYGA3V6ShWfast3zOOFr6ZgadR72zxRichnFk5_4cDNaWuW5DrxvNUDOlp6z';

function nonceSource() {
  let next = 0;
  return (size: number) => Uint8Array.from({ length: size }, () => next++);
}

function sealFirstRotation() {
  return sealAccountRecoveryHistoryV1({
    scope,
    recoverySecret: currentSecret,
    ...contentHistory,
    legacySecretboxKey: firstSecret,
    randomBytes: nonceSource(),
  });
}

function openForRecovery(recoverySecret: Uint8Array, capsule: Uint8Array) {
  return openAccountRecoveryHistoryLegacySecretV1({ scope, recoverySecret, capsule });
}

function openForContent(contentRoot: Uint8Array, capsule: Uint8Array) {
  return openAccountRecoveryHistoryV1({ scope, contentRoot, capsule });
}

describe('Account recovery history capsule', () => {
  it('matches the independent sealed-byte vector and keeps raw legacy custody recovery-only', () => {
    const capsule = sealFirstRotation();
    expect(encodeBase64(capsule, 'base64url')).toBe(firstCapsuleBase64Url);
    const contentRoot = deriveAccountContentRootV2(currentSecret);
    expect(openForContent(contentRoot, capsule)).toEqual(contentHistory);
    expect(openForRecovery(contentRoot, capsule)).toBeNull();
    expect(openForRecovery(currentSecret, capsule)).toEqual(firstSecret);
  });

  it('reseals both predecessor roots and the original legacy secret with only the latest custody', () => {
    const outgoingCapsule = sealFirstRotation();
    const outgoingRoot = deriveAccountContentRootV2(currentSecret);
    const previousLegacySecretboxKey = openForRecovery(currentSecret, outgoingCapsule);
    const previousContentHistory = openForContent(outgoingRoot, outgoingCapsule);
    expect(previousLegacySecretboxKey).not.toBeNull();
    expect(previousContentHistory).not.toBeNull();
    if (!previousContentHistory || !previousLegacySecretboxKey) throw new Error('Expected authenticated history');

    const latestSecret = new Uint8Array(32).fill(18);
    const latestRoot = deriveAccountContentRootV2(latestSecret);
    const nextCapsule = sealAccountRecoveryHistoryV1({
      scope,
      recoverySecret: latestSecret,
      legacyContentKey: previousContentHistory.legacyContentKey,
      predecessorContentRoots: [...previousContentHistory.predecessorContentRoots, outgoingRoot],
      legacySecretboxKey: previousLegacySecretboxKey,
      randomBytes: nonceSource(),
    });
    expect(openForContent(outgoingRoot, nextCapsule)).toBeNull();
    expect(openForContent(firstRoot, nextCapsule)).toBeNull();
    expect(openForRecovery(currentSecret, nextCapsule)).toBeNull();
    expect(openForContent(latestRoot, nextCapsule)).toEqual({
      legacyContentKey,
      predecessorContentRoots: [firstRoot, outgoingRoot],
    });
    expect(openForRecovery(latestSecret, nextCapsule)).toEqual(firstSecret);
  });

  it('refuses a transplanted or modified capsule before returning any predecessor keys', () => {
    const capsule = sealFirstRotation();
    const contentRoot = deriveAccountContentRootV2(currentSecret);
    for (const otherScope of [
      { ...scope, homeId: 'home-b' },
      { ...scope, accountId: 'account-b' },
      { ...scope, locator: firstRoot },
    ]) {
      expect(openAccountRecoveryHistoryV1({ scope: otherScope, contentRoot, capsule })).toBeNull();
    }
    const modified = capsule.slice();
    modified[24] = modified[24]! ^ 0x80;
    expect(openForContent(contentRoot, modified)).toBeNull();
    expect(openForRecovery(currentSecret, modified)).toBeNull();
  });
});

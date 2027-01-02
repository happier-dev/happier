import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';

import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '../../crypto/accountScopedCipher.js';
import {
  openSessionOwnerDisplayEnvelopeV1, sealSessionOwnerDisplayEnvelopeV1,
  openSessionSharedDisplayEnvelopeV1, sealSessionSharedDisplayEnvelopeV1,
  openSessionSharedDisplayEnvelopeV1Sync, sealSessionSharedDisplayEnvelopeV1Sync,
  SessionSharedDisplayV1Schema, SessionOwnerDisplayV1Schema,
} from './sessionDisplayEnvelopesV1.js';
import { projectSessionDisplayV1 } from './sessionDisplayProjectionV1.js';

// These callbacks are the real Session secretbox boundary, with deterministic test keys/nonces.
function sessionCipher(key: Uint8Array) {
  return {
    encryptPayload(payload: unknown): string {
      const nonce = new Uint8Array(tweetnacl.secretbox.nonceLength).fill(3);
      const box = tweetnacl.secretbox(new TextEncoder().encode(JSON.stringify(payload)), nonce, key);
      const bytes = new Uint8Array(1 + nonce.length + box.length);
      bytes.set(nonce, 1); bytes.set(box, 1 + nonce.length);
      return encodeBase64(bytes, 'base64');
    },
    decryptPayload(ciphertext: string): unknown {
      const bytes = decodeBase64(ciphertext, 'base64');
      if (bytes[0] !== 0) return null;
      const plaintext = tweetnacl.secretbox.open(bytes.slice(25), bytes.slice(1, 25), key);
      return plaintext ? JSON.parse(new TextDecoder().decode(plaintext)) : null;
    },
  };
}

describe('Session display content envelopes', () => {
  const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(7) };
  const sharedKey = new Uint8Array(32).fill(8);
  const sharedDisplay = SessionSharedDisplayV1Schema.parse({ v: 1, summaryText: 'Recipient title' });
  const ownerDisplay = SessionOwnerDisplayV1Schema.parse({ v: 1, name: 'Private name', path: '/private' });
  const randomBytes = (length: number) => new Uint8Array(length).fill(4);

  it.each(['sync', 'async'] as const)('seals again when the random start of a ciphertext reads like Account content (%s)', async kind => {
    // An older Session key puts the bare nonce first, and one nonce in 256 starts with this byte.
    const nonces = [new Uint8Array(24).fill(0xa1), new Uint8Array(24).fill(7)];
    const encryptPayload = (payload: unknown) => {
      const nonce = nonces.shift()!;
      const box = tweetnacl.secretbox(new TextEncoder().encode(JSON.stringify(payload)), nonce, sharedKey);
      return encodeBase64(new Uint8Array([...nonce, ...box]), 'base64');
    };
    const input = { sessionMode: 'e2ee' as const, display: sharedDisplay, encryptPayload };
    const sealed = kind === 'sync' ? sealSessionSharedDisplayEnvelopeV1Sync(input) : await sealSessionSharedDisplayEnvelopeV1(input);
    expect(sealed).toMatchObject({ ok: true, envelope: { t: 'encrypted' } });
  });

  it('seals both fresh-create leaves before a final Session ID exists', async () => {
    const cipher = sessionCipher(sharedKey);
    const retry = { turnId: 'turn-1', phase: 'retrying', attempt: 2, reason: 'connection_failed', nextRetryAtMs: 1_767_000_045_000 } as const;
    const expectedSharedDisplay = { ...sharedDisplay, sessionTurnProgressV1: retry };
    const display = projectSessionDisplayV1({ sharedMetadata: {
      v: 1, summary: { text: 'Recipient title', updatedAt: 1 }, sessionTurnProgressV1: retry,
    } });
    const shared = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', display: display.shared, ...cipher });
    const owner = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), accountMode: 'e2ee', display: ownerDisplay, material, randomBytes });
    expect(shared.ok && owner.ok).toBe(true);
    if (!shared.ok || !owner.ok || shared.envelope.t !== 'encrypted' || owner.envelope.t !== 'encrypted') {
      throw new Error('Expected fresh-create display ciphertexts');
    }
    expect(cipher.decryptPayload(shared.envelope.c)).toEqual({
      v: 1, audience: 'shared', purpose: 'session_shared_display', display: expectedSharedDisplay,
    });
    expect(openAccountScopedBlobCiphertext({ kind: 'session_owner_display', material, ciphertext: owner.envelope.c })?.value).toEqual({
      v: 1, audience: 'owner', purpose: 'session_owner_display', display: ownerDisplay,
    });
    expect(await openSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', envelope: shared.envelope, ...cipher })).toEqual({ ok: true, display: expectedSharedDisplay });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: owner.envelope, material })).toEqual({ ok: true, display: ownerDisplay });
  });

  it('opens genuine ciphertexts only with the Session key or Account material and correct audience and purpose', async () => {
    const cipher = sessionCipher(sharedKey);
    const shared = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', display: sharedDisplay, ...cipher });
    const owner = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), accountMode: 'e2ee', display: ownerDisplay, material, randomBytes });
    expect(shared.ok && owner.ok).toBe(true);
    if (!shared.ok || !owner.ok) throw new Error('Expected valid display ciphertexts');
    expect(await openSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', envelope: shared.envelope, ...cipher })).toEqual({ ok: true, display: sharedDisplay });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: owner.envelope, material })).toEqual({ ok: true, display: ownerDisplay });
    expect(await openSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', envelope: shared.envelope, ...sessionCipher(new Uint8Array(32).fill(9)) })).toEqual({ ok: false, reason: 'invalid_ciphertext' });
    expect(await openSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', envelope: owner.envelope, ...cipher })).toEqual({ ok: false, reason: 'invalid_envelope' });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: shared.envelope, material })).toEqual({ ok: false, reason: 'invalid_envelope' });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: owner.envelope, material: { type: 'dataKey', machineKey: sharedKey } })).toEqual({ ok: false, reason: 'invalid_ciphertext' });
    if (owner.envelope.t !== 'encrypted') throw new Error('Expected Account ciphertext');
    expect(openAccountScopedBlobCiphertext({ kind: 'session_owner_metadata', material, ciphertext: owner.envelope.c })).toBeNull();
    const wrongPurpose = sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'session_owner_display', material, randomBytes,
      payload: { v: 1, audience: 'shared', purpose: 'session_shared_display', display: ownerDisplay } });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: { t: 'encrypted', c: wrongPurpose }, material })).toEqual({ ok: false, reason: 'invalid_envelope' });
    const wrongSharedPurpose = cipher.encryptPayload({ v: 1, audience: 'owner', purpose: 'session_owner_display', display: sharedDisplay });
    expect(await openSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', envelope: { t: 'encrypted', c: wrongSharedPurpose }, ...cipher })).toEqual({ ok: false, reason: 'invalid_envelope' });
  });

  it('opens and seals current owner display with Account current-root-only material', () => {
    const current = { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(10) };
    const accountMode = 'e2ee' as const;
    const ciphertext = sealAccountScopedBlobCiphertext({ kind: 'session_owner_display',
      material: { ...material, contentRoot: current.contentRoot }, randomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      payload: { v: 1, audience: 'owner', purpose: 'session_owner_display', display: ownerDisplay } });
    const envelope = { t: 'encrypted' as const, c: ciphertext };
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode, envelope, material: current })).toEqual({ ok: true, display: ownerDisplay });
    const writePolicy = admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: 1 });
    expect(sealSessionOwnerDisplayEnvelopeV1({ accountMode, display: ownerDisplay, material: current, randomBytes, writePolicy }))
      .toEqual({ ok: true, envelope });
  });

  it('reads a title written with fields it does not know, and still refuses a wrong known field', async () => {
    const cipher = sessionCipher(sharedKey);
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const sharedPayload = (display: object) => ({ v: 1, audience: 'shared', purpose: 'session_shared_display', display, later: 1 });
    const ownerPayload = (display: object) => ({ v: 1, audience: 'owner', purpose: 'session_owner_display', display, later: 1 });
    const sealOwner = (payload: unknown) => ({ t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      writePolicy, kind: 'session_owner_display', material, randomBytes, payload }) });
    const sealShared = (payload: unknown) => ({ t: 'encrypted', c: cipher.encryptPayload(payload) });
    const laterShared = sharedPayload({ ...sharedDisplay, later: 'x', sessionTurnProgressV1: {
      turnId: 'turn-1', phase: 'retrying', attempt: 2, reason: 'connection_failed', nextRetryAtMs: 5, later: true } });
    const readShared = { ...sharedDisplay, sessionTurnProgressV1: {
      turnId: 'turn-1', phase: 'retrying', attempt: 2, reason: 'connection_failed', nextRetryAtMs: 5 } };
    const laterOwner = ownerPayload({ ...ownerDisplay, later: 'x' });

    expect(await openSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', envelope: sealShared(laterShared), ...cipher })).toEqual({ ok: true, display: readShared });
    expect(openSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'e2ee', envelope: sealShared(laterShared), ...cipher })).toEqual({ ok: true, display: readShared });
    expect(openSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain', envelope: { t: 'plain', v: laterShared } })).toEqual({ ok: true, display: readShared });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: sealOwner(laterOwner), material })).toEqual({ ok: true, display: ownerDisplay });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'plain', envelope: { t: 'plain', v: laterOwner } })).toEqual({ ok: true, display: ownerDisplay });

    const refused = { ok: false, reason: 'invalid_envelope' };
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: sealOwner(ownerPayload({ ...ownerDisplay, name: 7 })), material })).toEqual(refused);
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: sealOwner({ ...laterOwner, audience: 'shared' }), material })).toEqual(refused);
    expect(await openSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', envelope: sealShared({ ...laterShared, purpose: 'session_owner_display' }), ...cipher })).toEqual(refused);
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: { t: 'plain', v: laterOwner }, material })).toEqual({ ok: false, reason: 'account_mode_mismatch' });
    // What is written stays exact.
    expect(() => sealSessionOwnerDisplayEnvelopeV1({ writePolicy, accountMode: 'e2ee', material, randomBytes, display: { ...ownerDisplay, later: 'x' } as typeof ownerDisplay })).toThrow();
  });

  it('keeps Account mode independent of plain Session mode and never needs a key for plain Account content', () => {
    const shared = sealSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain', display: sharedDisplay });
    const encryptedOwner = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), accountMode: 'e2ee', display: ownerDisplay, material, randomBytes });
    const plainOwner = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), accountMode: 'plain', display: ownerDisplay });
    expect(shared.ok && encryptedOwner.ok && plainOwner.ok).toBe(true);
    if (!shared.ok || !encryptedOwner.ok || !plainOwner.ok) throw new Error('Expected valid independent envelopes');
    expect(shared.envelope.t).toBe('plain');
    expect(encryptedOwner.envelope.t).toBe('encrypted');
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'plain', envelope: plainOwner.envelope })).toEqual({ ok: true, display: ownerDisplay });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: plainOwner.envelope, material })).toEqual({ ok: false, reason: 'account_mode_mismatch' });
    expect(openSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'e2ee', envelope: shared.envelope })).toEqual({ ok: false, reason: 'session_mode_mismatch' });
    const encryptedShared = sealSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'e2ee', display: sharedDisplay, ...sessionCipher(sharedKey) });
    expect(encryptedShared.ok && encryptedShared.envelope.t).toBe('encrypted');
    expect(openSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain', envelope: shared.envelope })).toEqual({ ok: true, display: sharedDisplay });
  });
});

import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

import {
  admitAccountWritePolicy,
  deriveAutomationTriggerEvidenceEqualityKeyV1,
  deriveDeploymentEnvironmentCreateCommitmentV1,
  derivePluginCollectionIdentityTagV1,
  deriveReviewCommentMutationCommitmentV1,
  deriveReviewCommentPublicationIdentityV1,
  openAccountScopedBlobCiphertext,
  openAccountScopedStoragePredecessor,
  readAccountScopedCiphertextKindByte,
  resolveAccountContentSecretKey,
  sealAccountScopedBlobCiphertext,
} from './accountScopedCipher.js';
import { encodeBase64 } from './base64.js';
import { ACCOUNT_SCOPED_KIND_BYTE, type AccountScopedBlobKind } from './accountScopedCipherEnvelope.js';
import { openAccountRecoveryHistoryV1, sealAccountRecoveryHistoryV1 } from '../auth/recoveryHistoryV1.js';
import { deriveAccountContentRootV2 } from './keyDerivation.js';
import { prepareAccountSettingsReseal } from '../account/settings/accountSettingsReseal.js';
import { decryptSecretValueForAccount, deriveSettingsSecretsKeySetV1, encryptSecretStringV1, resealAccountSettingsSecretsForWrite } from './settingsSecretStringsV1.js';

const secret = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const legacy = { type: 'legacy', secret } as const;
const material = { ...legacy, contentRoot: new Uint8Array(32).fill(0x42) };
const payload = { current: true };
const randomBytes = (length: number) => Uint8Array.from({ length }, (_, index) => index);

// Fixed nonce and root, computed with Python HMAC-SHA-512 and libsodium crypto_secretbox_easy.
const settingsV2 = 'pqc2:ogEAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhccmFDBZHvylW8bS4ColvZXBt4K6sirIHo0Y3mE2+YEEQ==';

describe('Account-scoped ciphertext dispatch', () => {
  it('keeps the original Account key read-only after recovery rotation', () => {
    const recoverySecret = new Uint8Array(32).fill(0x43);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const legacyContentKey = resolveAccountContentSecretKey(legacy);
    const scope = { homeId: 'home', accountId: 'account', locator: new Uint8Array(32).fill(0x44) };
    const capsule = sealAccountRecoveryHistoryV1({
      scope, recoverySecret, legacyContentKey, legacySecretboxKey: secret,
      predecessorContentRoots: [material.contentRoot], randomBytes,
    });
    const history = openAccountRecoveryHistoryV1({ scope, capsule, contentRoot });
    if (!history) throw new Error('Expected authenticated Account history');
    const rotated = { type: 'legacy' as const, secret: recoverySecret, contentRoot, legacyContentKey: history.legacyContentKey };
    for (const kind of Object.keys(ACCOUNT_SCOPED_KIND_BYTE) as AccountScopedBlobKind[]) {
      if (kind === 'connected_service_quota_snapshot') continue;
      const input = { kind, payload, randomBytes };
      const stored = sealAccountScopedBlobCiphertext({ ...input, material: legacy, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) });
      expect(openAccountScopedBlobCiphertext({ kind, ciphertext: stored, material: rotated })?.value).toEqual(payload);
      const current = sealAccountScopedBlobCiphertext({ ...input, material: rotated, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
      expect(openAccountScopedBlobCiphertext({
        kind, ciphertext: current, material: { type: 'contentRoot', contentRoot },
      })).toMatchObject({ format: 'account_scoped_v2', value: payload });
      expect(openAccountScopedBlobCiphertext({ kind, ciphertext: current, material })).toBeNull();
      expect.soft(() => sealAccountScopedBlobCiphertext({
        ...input, material: rotated, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      }), kind).toThrow(expect.objectContaining({ code: 're_link_required' }));
    }
    expect(resealAccountSettingsSecretsForWrite({ _isSecretValue: true, value: 'current' }, undefined, {
      material: rotated, randomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    })).toBeNull();
  });

  it('admits only canonical v2 framing and its allocated kind', () => {
    expect(readAccountScopedCiphertextKindByte(settingsV2, 'canonical')).toBe(1);
    expect(readAccountScopedCiphertextKindByte(settingsV2.replace('==', ''))).toBeNull();
    expect(readAccountScopedCiphertextKindByte('pqc2:ogE=')).toBeNull();
    expect(readAccountScopedCiphertextKindByte(settingsV2.replace('pqc2:ogE', 'pqc2:oQE'))).toBeNull();
  });

  it('opens the v2 vector without regard to the Account write policy', () => {
    const open = (ciphertext: string) => openAccountScopedBlobCiphertext({
      kind: 'account_settings', material, ciphertext,
    });
    expect(open(settingsV2)).toEqual({ format: 'account_scoped_v2', kindTag: 'canonical', value: payload });
    expect(open(settingsV2.replace('+YEEQ==', '+YEEA=='))).toBeNull();
    expect(open(settingsV2.replace('==', ''))).toBeNull();
    expect(openAccountScopedBlobCiphertext({
      kind: 'automation_template_payload', material, ciphertext: settingsV2,
    })).toBeNull();
    expect(() => openAccountScopedBlobCiphertext({
      kind: 'account_settings', material: legacy, ciphertext: settingsV2,
    })).toThrow(expect.objectContaining({ code: 're_link_required' }));
  });

  it('seals current Settings with C2-only custody and refuses predecessor writes', () => {
    const currentOnly = { type: 'contentRoot', contentRoot: material.contentRoot } as const;
    const input = { kind: 'account_settings' as const, material: currentOnly, payload, randomBytes };
    expect(sealAccountScopedBlobCiphertext({ ...input, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) })).toBe(settingsV2);
    expect(openAccountScopedBlobCiphertext({ ...input, ciphertext: settingsV2 })).toMatchObject({ value: payload });
    expect(() => sealAccountScopedBlobCiphertext({ ...input, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) })).toThrow(expect.objectContaining({ code: 're_link_required' }));
    expect(openAccountScopedBlobCiphertext({
      ...input, ciphertext: sealAccountScopedBlobCiphertext({ ...input, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: legacy }),
    })).toBeNull();
  });

  it('reseals an exact rotated Settings revision and its predecessor SecretStrings', () => {
    const current = { type: 'contentRoot', contentRoot: new Uint8Array(32).fill(0x43) } as const;
    const history = { legacyContentKey: resolveAccountContentSecretKey(legacy), predecessorContentRoots: [material.contentRoot] };
    const outgoingSecret = resealAccountSettingsSecretsForWrite({ _isSecretValue: true, value: 'outgoing' }, undefined, {
      material, randomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
    });
    const previous = {
      current: true,
      released: { _isSecretValue: true as const,
        encryptedValue: encryptSecretStringV1('released', deriveSettingsSecretsKeySetV1(material).writeKey, randomBytes) },
      outgoing: outgoingSecret,
    };
    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'account_settings', material, payload: previous, randomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
    });
    const selection = {
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 12 }),
      snapshot: { version: 5, content: { t: 'encrypted' as const, c: ciphertext } },
      material: current, randomBytes,
    };
    expect(prepareAccountSettingsReseal(selection)).toEqual({ status: 'unreadable' });
    const replacement = prepareAccountSettingsReseal({ ...selection, history });
    expect(replacement).toMatchObject({ status: 'replace', expectedVersion: 5 });
    if (replacement.status !== 'replace') throw new Error('Expected selected replacement');
    const opened = openAccountScopedBlobCiphertext({ kind: 'account_settings', material: current, ciphertext: replacement.content.c });
    expect(opened?.value).toEqual(replacement.document);
    expect(opened?.value).toMatchObject({ current: true });
    const { released, outgoing } = opened?.value as typeof previous;
    expect(decryptSecretValueForAccount(released, current)).toBe('released');
    expect(decryptSecretValueForAccount(outgoing, current)).toBe('outgoing');
    expect(prepareAccountSettingsReseal({
      ...selection, snapshot: { ...selection.snapshot, content: replacement.content },
    })).toEqual({ status: 'current' });
  });

  it('reseals released raw Settings only with the separately authenticated recovery secretbox key', () => {
    const current = { type: 'contentRoot', contentRoot: new Uint8Array(32).fill(0x43) } as const;
    const selection = {
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 12 }),
      snapshot: { version: 5, content: {
        t: 'encrypted' as const,
        c: 'ogECAwQFBgcICQoLDA0ODxAREhMUFRYXpaOeso2+fVt2pYSto8FEj4v2/XsrX5YZV2jWDQRTUAs=',
      } },
      material: current, randomBytes,
    };
    const history = { legacyContentKey: resolveAccountContentSecretKey(legacy), predecessorContentRoots: [material.contentRoot] };
    expect(prepareAccountSettingsReseal({ ...selection, history })).toEqual({ status: 'unreadable' });
    expect(prepareAccountSettingsReseal({ ...selection, history: { ...history, legacySecretboxKey: secret } }))
      .toMatchObject({ status: 'replace', expectedVersion: 5, document: payload });
  });

  it('refuses an Account-scoped seal without an admitted write policy', () => {
    const input = { kind: 'account_settings' as const, material, payload, randomBytes };
    expect(() => sealAccountScopedBlobCiphertext(input as Parameters<typeof sealAccountScopedBlobCiphertext>[0]))
      .toThrow(TypeError);
    const callerChosenPolicy: unknown = { ...input, writeRule: 'predecessor' };
    expect(() => sealAccountScopedBlobCiphertext(callerChosenPolicy as Parameters<typeof sealAccountScopedBlobCiphertext>[0]))
      .toThrow(TypeError);
  });

  it('admits a canonical Account ciphertext only for switched E2EE currentness', () => {
    const input = { kind: 'account_settings' as const, material, payload, randomBytes };
    const switched = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    const unswitched = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const plain = admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: 1 });

    expect(sealAccountScopedBlobCiphertext({ ...input, writePolicy: switched })).toBe(settingsV2);
    expect(sealAccountScopedBlobCiphertext({ ...input, writePolicy: unswitched })).not.toMatch(/^pqc2:/);
    expect(plain.writeRule).toBe('predecessor');
  });

  it('keeps the predecessor writer until the Account policy switches', () => {
    const input = { kind: 'account_settings' as const, material, payload, randomBytes };
    const predecessor = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const current = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    expect(sealAccountScopedBlobCiphertext({ ...input, writePolicy: predecessor })).not.toMatch(/^pqc2:/);
    expect(sealAccountScopedBlobCiphertext({ ...input, writePolicy: current })).toBe(settingsV2);
    expect(() => sealAccountScopedBlobCiphertext({ ...input, material: legacy, writePolicy: current }))
      .toThrow(expect.objectContaining({ code: 're_link_required' }));
  });

  it('opens released Settings and Automation bytes only through trusted stored fields', () => {
    // The 0.2 secretbox reader tries L and then S for a recovery holder.
    // These nonces begin with 0xa2. Both plaintexts intentionally have the same shape.
    const settings = 'ogECAwQFBgcICQoLDA0ODxAREhMUFRYXpaOeso2+fVt2pYSto8FEj4v2/XsrX5YZV2jWDQRTUAs=';
    const automation = 'ogECAwQFBgcICQoLDA0ODxAREhMUFRYXDJz/MNcUX+So4IbqtQOjuJjI9QhN6Vy4t+fkNALy8p8=';
    for (const [kind, ciphertext] of [
      ['account_settings', settings],
      ['automation_template_payload', automation],
    ] as const) {
      expect(openAccountScopedBlobCiphertext({ kind, ciphertext, material })).toBeNull();
      const stored = { kind, ciphertext, material, source: 'trusted_stored_field' as const };
      expect(openAccountScopedBlobCiphertext(stored)).toEqual({
        format: 'legacy_secretbox', kindTag: 'untagged_legacy', value: payload,
      });
      expect(openAccountScopedBlobCiphertext({ ...stored, ciphertext: `pqc2:${ciphertext}` })).toBeNull();
    }
  });

  it('asks for an older key for unmarked released bytes only in their own trusted stored field', async () => {
    const nonce = new Uint8Array(24).fill(7);
    const ciphertext = encodeBase64(Uint8Array.from([...nonce,
      ...tweetnacl.secretbox(new TextEncoder().encode(JSON.stringify(payload)), nonce, secret)]), 'base64');
    let reads = 0;
    const readHistory = async () => {
      reads += 1;
      return { legacyContentKey: resolveAccountContentSecretKey(legacy), legacySecretboxKey: secret.slice(),
        predecessorContentRoots: [material.contentRoot.slice()] };
    };
    const source = 'trusted_stored_field' as const;
    for (const kind of ['account_settings', 'automation_template_payload'] as const) {
      await expect(openAccountScopedStoragePredecessor({ kind, ciphertext, source }, readHistory))
        .resolves.toMatchObject({ kindTag: 'untagged_legacy', value: payload });
    }
    expect(reads).toBe(2);
    await expect(openAccountScopedStoragePredecessor({ kind: 'account_settings', ciphertext }, readHistory)).resolves.toBeNull();
    await expect(openAccountScopedStoragePredecessor({ kind: 'connected_service_credential', ciphertext, source }, readHistory)).resolves.toBeNull();
    await expect(openAccountScopedStoragePredecessor({ kind: 'account_settings', ciphertext: `pqc2:${ciphertext}`, source }, readHistory)).resolves.toBeNull();
    expect(reads).toBe(2);
  });

  it('opens released Action snapshots with their original authenticated byte and purpose', () => {
    const ciphertext = 'oQkAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcxwrLzCUja6yOamXE3ADapM0LslY3VWIehebr9ZSnWkw==';
    expect(openAccountScopedBlobCiphertext({ kind: 'action_operation_snapshot', material, ciphertext, source: 'trusted_stored_field' })?.value)
      .toEqual(payload);
    expect(openAccountScopedBlobCiphertext({ kind: 'qualified_connected_account_configuration', material, ciphertext }))
      .toBeNull();
  });
});

it('keeps identity and commitment derivations keyed to the predecessor content key', () => {
  const account = { accountId: 'account', mode: 'e2ee' as const, components: ['file', 'é'] };
  const rotated = {
    type: 'legacy' as const,
    secret: new Uint8Array(32).fill(0x43),
    contentRoot: new Uint8Array(32).fill(0x44),
    legacyContentKey: resolveAccountContentSecretKey(legacy),
  };
  for (const custody of [legacy, material, rotated]) {
    expect(deriveReviewCommentPublicationIdentityV1({ ...account, material: custody, purpose: 'target' }))
      .toBe('jpGxDivym29IN3FvdgE9u26ixrBjiyHD6Vu3_qPT-8c');
    expect(deriveReviewCommentMutationCommitmentV1({ ...account, material: custody, purpose: 'effect' }))
      .toBe('h8rLqTmVV90vEmEh6mul_sLdKuKpeVEYBYVMHlTak_U');
    expect(deriveDeploymentEnvironmentCreateCommitmentV1({ ...account, material: custody, intent: { name: 'copy' } }))
      .toBe('-5pY4qXV-8fW8-dB4ud14ikcQMMNDr-nbIkga1mFMus');
    expect(encodeBase64(deriveAutomationTriggerEvidenceEqualityKeyV1({ material: custody }), 'base64url'))
      .toBe('QvP1O_K720TGVjjEeaNt1yfYIo0Y92vmt10xFN_oePI');
    expect(derivePluginCollectionIdentityTagV1({
      accountEncryptionMode: 'e2ee', material: custody,
      pluginId: 'plugin', collectionId: 'collection', field: 'field', components: account.components,
    })).toBe('4w7yleTs2nx7tkoVa7o8UU_BJiW9ajQyi6sY76i13S2');
  }
});

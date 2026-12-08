import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { resolveTerminalProvisioningMaterial } from './terminalProvisioningMaterial';

describe('authenticated Account provisioning mode', () => {
  const machineKey = new Uint8Array(32).fill(3);
  const contentRoot = new Uint8Array(32).fill(91);
  const credentials = { token: 'fixture', encryption: { type: 'dataKey' as const,
    publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey, machineKey, contentRoot } };
  const e2ee = { mode: 'e2ee' as const, contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(credentials.encryption.publicKey) };
  it('never exports retained historical keys from a plain Account', async () => {
    await expect(resolveTerminalProvisioningMaterial(credentials, { mode: 'plain', contentKeyFingerprint: null })).resolves.toEqual({ type: 'tokenOnly' });
  });
  it('exports genuine material only for an authenticated E2EE Account', async () => {
    await expect(resolveTerminalProvisioningMaterial(credentials, e2ee)).resolves.toEqual({ type: 'dataKey', key: machineKey, contentRoot });
    await expect(resolveTerminalProvisioningMaterial({ token: 'fixture', encryption: null }, e2ee)).rejects.toThrow();
    await expect(resolveTerminalProvisioningMaterial(credentials, null)).rejects.toThrow();
    await expect(resolveTerminalProvisioningMaterial(credentials, { ...e2ee, contentKeyFingerprint: null })).rejects.toThrow();
  });
  it('refuses a retained key that differs from current Account content fingerprint', async () => {
    await expect(resolveTerminalProvisioningMaterial(credentials, { ...e2ee, contentKeyFingerprint: 'aemk1_another-key' })).rejects.toThrow();
  });

});

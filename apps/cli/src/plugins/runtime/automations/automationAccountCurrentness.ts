import { createCliAccountScopedCryptoMaterialSnapshot } from '@/auth/accountScopedCryptoMaterial';
import type { AccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveValidatedAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';

export { isAvailableE2eeAutomationAccountEncryptionV1, resolveValidatedAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
export type { AdmittedAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
export type { AvailableE2eeAutomationAccountEncryptionV1, AvailableAutomationAccountEncryptionV1, ValidatedAutomationAccountEncryptionV1 } from '@happier-dev/protocol';

/**
 * Captures the Account-content owner material for one prospective Automation
 * host evidence attempt. The caller must first establish current E2EE mode;
 * this adapter never derives or caches Account mode from local credentials.
 */
export function createAutomationAccountEncryptionMaterialSnapshotV1(
    credentials: StoredCredentials,
): AccountScopedCryptoMaterialSnapshotV1 | null {
    try {
        return createCliAccountScopedCryptoMaterialSnapshot(credentials, true);
    } catch {
        return null;
    }
}

/** One daemon Account-currentness/material owner shared by Automation execution and Workflow preflight. */
export async function resolveAutomationWorkerAccountEncryption(params: Readonly<{
  token: string;
  credentials?: StoredCredentials;
  signal?: AbortSignal;
}>) {
  const controller = params.signal ? null : new AbortController();
  const signal = params.signal ?? controller!.signal;
  return await resolveValidatedAutomationAccountEncryptionV1({
    signal,
    resolveAccountEncryptionCurrentness: async (currentnessSignal) =>
      await readAccountEncryptionCurrentnessForRead({
        token: params.token,
        credentials: params.credentials,
        signal: currentnessSignal,
      }),
    resolveAccountEncryptionMaterial: async () => (
      params.credentials
        ? createAutomationAccountEncryptionMaterialSnapshotV1(params.credentials)
        : null
    ),
  });
}

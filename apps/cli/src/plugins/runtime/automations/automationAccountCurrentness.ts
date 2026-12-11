import { createCliAccountScopedCryptoMaterialSnapshot } from '@/auth/accountScopedCryptoMaterial';
import type { AccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isAvailableE2eeAutomationAccountEncryptionV1, resolveValidatedAutomationAccountEncryptionV1,
  type ValidatedAutomationAccountEncryptionV1,
} from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';

export { isAvailableE2eeAutomationAccountEncryptionV1, resolveValidatedAutomationAccountEncryptionV1 };
export type { AdmittedAutomationAccountEncryptionV1, AvailableAutomationAccountEncryptionV1,
  AvailableE2eeAutomationAccountEncryptionV1, ValidatedAutomationAccountEncryptionV1,
} from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';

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
  serverBaseUrl?: string;
  signal?: AbortSignal;
  readCurrentness?: typeof readAccountEncryptionCurrentnessForRead;
}>): Promise<ValidatedAutomationAccountEncryptionV1> {
  const { token, credentials } = params;
  const serverBaseUrl = params.serverBaseUrl ?? resolveServerHttpBaseUrl();
  const signal = params.signal ?? new AbortController().signal;
  const reading = (params.readCurrentness ?? readAccountEncryptionCurrentnessForRead)({ token, credentials, signal, serverBaseUrl });
  const admitted = await resolveValidatedAutomationAccountEncryptionV1({
    signal,
    resolveAccountEncryptionCurrentness: () => reading,
    resolveAccountEncryptionMaterial: async () => credentials ? createAutomationAccountEncryptionMaterialSnapshotV1(credentials) : null,
  });
  if (admitted.kind !== 'available' || !isAvailableE2eeAutomationAccountEncryptionV1(admitted)
    || !credentials || credentials.token !== token) return admitted;
  const currentness = await reading;
  if (!currentness.rotatedContentKeyFingerprint) return admitted;
  return { ...admitted, readPredecessorHistory: async () => {
    const storage = await resolveCliAccountContentStorageForIdentity({ currentness, credentials, signal,
      predecessorHistoryHome: { serverBaseUrl } });
    return await storage.readPredecessorHistory?.() ?? null;
  } };
}

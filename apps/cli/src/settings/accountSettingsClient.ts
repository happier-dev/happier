import type { Credentials } from '@/persistence';
import { logger } from '@/ui/logger';
import { withAccountSettingsEncryptionMaterial } from './accountSettings/accountSettingsEncryptionMaterial';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { openAccountScopedBlobCiphertext, type createAccountScopedStoredContentHistoryReader } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';

function isAccountSettingsDebugEnabled(): boolean {
  const environment = sessionProcessEnvironment();
  const raw = typeof environment.HAPPIER_DEBUG_ACCOUNT_SETTINGS === 'string'
    ? environment.HAPPIER_DEBUG_ACCOUNT_SETTINGS.trim().toLowerCase()
    : '';
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

export async function decryptAccountSettingsCiphertext(params: Readonly<{
  credentials: Credentials;
  ciphertext: string;
  source?: 'trusted_stored_field';
  history?: ReturnType<typeof createAccountScopedStoredContentHistoryReader>;
}>): Promise<Record<string, unknown> | null> {
  const { credentials, ciphertext } = params;
  const decode = (predecessorHistory?: RecoverySelectedResealHistory) => withAccountSettingsEncryptionMaterial(credentials, material => openAccountScopedBlobCiphertext({
    kind: 'account_settings', material, ciphertext, source: params.source, predecessorHistory,
  }));
  const opened = params.history
    ? (await params.history.open({ kind: 'account_settings', mode: 'e2ee', content: { t: 'encrypted', c: ciphertext }, source: params.source },
      predecessorHistory => {
        const decoded = decode(predecessorHistory);
        return { status: decoded ? 'opened' : 'unavailable', decoded };
      })).decoded
    : decode();
  if (opened?.value && typeof opened.value === 'object' && !Array.isArray(opened.value)) {
    if (isAccountSettingsDebugEnabled()) {
      logger.debug('[accountSettings] decrypt: protocol open success', {
        encryptionType: credentials.encryption.type,
        format: opened.format,
        keyCount: Object.keys(opened.value as Record<string, unknown>).length,
      });
    }
    return opened.value as Record<string, unknown>;
  }

  return null;
}

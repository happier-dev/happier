import type { Credentials } from '@/persistence';
import { logger } from '@/ui/logger';
import { withAccountSettingsEncryptionMaterial } from './accountSettings/accountSettingsEncryptionMaterial';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { openAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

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
}>): Promise<Record<string, unknown> | null> {
  const { credentials, ciphertext } = params;
  const opened = withAccountSettingsEncryptionMaterial(credentials, material => openAccountScopedBlobCiphertext({
    kind: 'account_settings', material, ciphertext,
    ...(params.source ? { source: params.source } : {}),
  }));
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

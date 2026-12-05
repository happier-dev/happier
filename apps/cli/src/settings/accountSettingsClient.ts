import type { Credentials } from '@/persistence';
import { logger } from '@/ui/logger';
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
  const opened = openAccountScopedBlobCiphertext({
    kind: 'account_settings',
    material:
      credentials.encryption.type === 'legacy'
        ? { type: 'legacy', secret: credentials.encryption.secret }
        : { type: 'dataKey', machineKey: credentials.encryption.machineKey },
    ciphertext,
    ...(params.source ? { source: params.source } : {}),
  });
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

/** Identity and native delivery names owned by the Kimi Code service. */
export {
  KIMI_CONNECTED_ACCOUNT_SERVICE,
  KIMI_CODE_API_KEY_ENV,
  KIMI_SELECTED_CODE_API_KEY_ENV,
  KIMI_CODE_API_BASE_ENV,
  KIMI_CODE_ANTHROPIC_BASE_ENV,
} from '@happier-dev/plugin-sdk/connected-accounts';

export const KIMI_ACCESS_TOKEN_ENV = 'HAPPIER_KIMI_ACCESS_TOKEN';
export const KIMI_ACCESS_TOKEN_EXPIRY_ENV = 'HAPPIER_KIMI_ACCESS_TOKEN_EXPIRES_AT_MS';
export const KIMI_NATIVE_OAUTH = Object.freeze({ storage: 'file', key: 'oauth/kimi-code' });
export const KIMI_NATIVE_OAUTH_FILE = 'kimi-code.json';
export const KIMI_RENEWED_ACCESS_TOKEN = 'renewed_access_token';

export function readKimiRenewableAccessToken(accessToken: unknown, expiresAtMs: unknown) {
  const expiry = typeof expiresAtMs === 'string' ? Number(expiresAtMs) : expiresAtMs;
  return typeof accessToken === 'string' && accessToken.length > 0
    && typeof expiry === 'number' && Number.isSafeInteger(expiry) && expiry > 0
    ? { accessToken, expiresAtMs: expiry } : null;
}

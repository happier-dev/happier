import { isAbsolute, join } from 'node:path';
import { isRecord } from '@happier-dev/plugin-sdk';
import { openSqliteDatabaseSync, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';

const KIRO_BUILDER_ID_PROFILE_ARN = 'arn:aws:codewhisperer:us-east-1:638616132270:profile/AAAACCCCXXXX';
const KIRO_NATIVE_OIDC_KEY = 'kirocli:odic:token';
const KIRO_NATIVE_SOCIAL_KEY = 'kirocli:social:token';
const KIRO_NATIVE_EXTERNAL_KEY = 'kirocli:external-idp:token';
const KIRO_NATIVE_PROFILE_KEY = 'api.codewhisperer.profile';
const KIRO_ACP_TOKEN_MARGIN_MS = 3 * 60 * 1000;

export const KIRO_CREDENTIAL_FIELDS = ['accessToken', 'expiresAt', 'profileArn', 'provider'] as const;
type KiroProvider = 'BuilderId' | 'Google' | 'Github' | 'Enterprise' | 'ExternalIdp' | 'Internal';
export type KiroAcpCredential = Readonly<{
  accessToken: string;
  expiresAt: string;
  profileArn: string;
  provider: KiroProvider;
  authMethod?: 'external_idp';
}>;

export function isKiroAcpCredentialCurrent(expiresAt: string, nowMs: number): boolean {
  return Date.parse(expiresAt) > nowMs + KIRO_ACP_TOKEN_MARGIN_MS;
}

export function readKiroAcpCredential(input: unknown, nowMs: number): KiroAcpCredential | null {
  if (!isRecord(input)) return null;
  const { accessToken, expiresAt, profileArn, provider } = input;
  if (typeof accessToken !== 'string' || !accessToken || /\s/u.test(accessToken)
      || typeof expiresAt !== 'string' || !isKiroAcpCredentialCurrent(expiresAt, nowMs)
      || typeof profileArn !== 'string' || !/^arn:aws(?:-[a-z0-9-]+)?:codewhisperer:[a-z0-9-]+:\d{12}:profile\/[a-z\d]+$/iu.test(profileArn)
      || (provider !== 'BuilderId' && provider !== 'Google' && provider !== 'Github'
        && provider !== 'Enterprise' && provider !== 'ExternalIdp' && provider !== 'Internal')) return null;
  return {
    accessToken, expiresAt: new Date(expiresAt).toISOString(), profileArn, provider,
    ...(provider === 'ExternalIdp' ? { authMethod: 'external_idp' } : {}),
  };
}

function nativeProvider(key: unknown, token: Record<string, unknown>): KiroProvider | null {
  if (key === KIRO_NATIVE_EXTERNAL_KEY) return 'ExternalIdp';
  if (key === KIRO_NATIVE_SOCIAL_KEY) {
    if (token.provider === 'google') return 'Google';
    if (token.provider === 'github') return 'Github';
    return null;
  }
  if (key !== KIRO_NATIVE_OIDC_KEY || typeof token.start_url !== 'string') return null;
  if (token.start_url === 'https://view.awsapps.com/start') return 'BuilderId';
  if (token.start_url === 'https://amzn.awsapps.com/start') return 'Internal';
  return 'Enterprise';
}

function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string') return null;
  const parsed: unknown = JSON.parse(value);
  return isRecord(parsed) ? parsed : null;
}

export function readKiroNativeCredential(databasePath: string, nowMs: number): KiroAcpCredential | null {
  const db = openSqliteDatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT auth.key, auth.value, profile.value AS activeProfile FROM auth_kv AS auth
      LEFT JOIN state AS profile ON profile.key = ? WHERE auth.key IN (?, ?, ?)`)
      .all(KIRO_NATIVE_PROFILE_KEY, KIRO_NATIVE_OIDC_KEY, KIRO_NATIVE_SOCIAL_KEY, KIRO_NATIVE_EXTERNAL_KEY);
    // Login buckets may coexist. A stale credential must not stand in for the selected native identity.
    if (rows.length !== 1) return null;
    const [row] = rows;
    if (!isRecord(row)) return null;
    const token = readRecord(row.value);
    if (!token) return null;
    const provider = nativeProvider(row.key, token);
    const profile = provider !== 'BuilderId' && token.profile_arn === undefined ? readRecord(row.activeProfile) : null;
    return readKiroAcpCredential({
      accessToken: token.access_token,
      expiresAt: token.expires_at,
      profileArn: provider === 'BuilderId' ? KIRO_BUILDER_ID_PROFILE_ARN : token.profile_arn ?? profile?.arn ?? profile?.profile_arn,
      provider,
    }, nowMs);
  } finally {
    db.close();
  }
}

export function resolveKiroNativeAuthDatabase(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  // The Kiro 3 Linux CLI's XDG data store has the credential records characterized here.
  if (platform !== 'linux') return null;
  const xdg = env.XDG_DATA_HOME;
  const data = xdg && isAbsolute(xdg) ? xdg : join(resolveHomeDirFromEnvironment(env), '.local', 'share');
  return join(data, 'kiro-cli', 'data.sqlite3');
}

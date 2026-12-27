import { isLegacyHomeAccountToken } from '@/auth/context/credentialAuthority';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import {
  TokenStorage,
  isLegacyAuthCredentials,
  type AuthCredentials,
  type LegacyAuthCredentials,
} from '@/auth/storage/tokenStorage';
import { decodeBase64 } from '@/encryption/base64';
import { getActiveServerSnapshot, readActiveServerTransportFields } from '@/sync/domains/server/serverRuntime';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { homeTransportFields, type HomeTransportFields } from '@/sync/runtime/homeCarrier';
import { isAppliedActiveServerCredentialAdmitted } from '@/sync/runtime/orchestration/connectionManager';
import { parseToken } from '@/utils/auth/parseToken';

/** The Home the stored credential belongs to, captured before any request. */
export type LegacyHomeCredentialExchangeTarget = HomeTransportFields & Readonly<{
  serverUrl: string;
  serverId: string;
}>;

// One shared attempt per Home and stored credential. An answered outcome is kept for this app
// process; an attempt that failed is tried again by the next Action that needs the new sign-in.
const attempts = new Map<string, Promise<boolean>>();

/**
 * Quietly replace a released 0.2 Home bearer with a current signed-provenance one,
 * proven with the Account key this device already stores (key-challenge v2, existing
 * Account only). Any failure keeps the stored 0.2 credential: it still serves ordinary
 * Home routes, so nobody is signed out. Resolves true once the replacement is stored.
 * Runs only for a credential the connection owner currently admits on that Home, so a
 * bearer the Home revoked (or never verified) is never traded for a new one.
 */
export function exchangeLegacyHomeCredentialOnce(
  target: LegacyHomeCredentialExchangeTarget,
  credentials: AuthCredentials,
): Promise<boolean> {
  if (
    !isLegacyAuthCredentials(credentials) ||
    !isLegacyHomeAccountToken(credentials.token) ||
    !isAppliedActiveServerCredentialAdmitted(target.serverId, credentials)
  )
    return Promise.resolve(false);
  const homeScopeId = resolveServerProfileScopeIdForIdentifier(target.serverId);
  const key = `${homeScopeId}\u0000${resolveAuthCredentialsScopeKey(credentials)}`;
  let attempt = attempts.get(key);
  if (!attempt) {
    attempt = exchange(target, credentials).catch(() => {
      attempts.delete(key);
      return false;
    });
    attempts.set(key, attempt);
  }
  return attempt;
}

/** The same shared attempt for the open Home: started when the App opens it, joined by an Action that needs its result. */
export function exchangeOpenHomeLegacyCredentialOnce(credentials: AuthCredentials): Promise<boolean> {
  const { serverUrl, serverId } = getActiveServerSnapshot();
  return exchangeLegacyHomeCredentialOnce({ serverUrl, serverId, ...readActiveServerTransportFields() }, credentials);
}

async function exchange(
  target: LegacyHomeCredentialExchangeTarget,
  credentials: LegacyAuthCredentials,
): Promise<boolean> {
  const accountId = parseToken(credentials.token);
  const secret = decodeBase64(credentials.secret, 'base64url');
  try {
    if (secret.length !== 32) return false;
    const home = resolveHomeAuthenticationTarget({
      kind: 'saved_profile',
      profileRef: target.serverId,
    });
    const issued = await authGetTokenAtEndpoint({
      ...(home ?? {
        endpointUrl: target.serverUrl,
        canonicalServerUrl: target.serverUrl,
      }),
      serverId: target.serverId,
      ...homeTransportFields(target),
      secret,
      expectedAccountId: accountId,
      requireExistingAccount: true,
      replacesBearer: credentials.token,
    });
    // A Home that answers with another pre-marker bearer is not upgraded; storing it would
    // only re-arm this exchange under a new credential fingerprint.
    if (parseToken(issued.token) !== accountId || isLegacyHomeAccountToken(issued.token)) return false;
    // Same Account, same key and custody: only the bearer changes, and only while this
    // Home still holds the credential the exchange started from.
    const stored = await TokenStorage.commitHomeKeyChallengeRenewal(
      target.serverUrl,
      { serverId: target.serverId, preserveHistoricalEncryption: true },
      credentials,
      issued.token,
    );
    if (!stored) throw new Error('Could not store the exchanged Home credential');
    return true;
  } finally {
    secret.fill(0);
  }
}

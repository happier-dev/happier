import { createHash } from "node:crypto";
import { HttpStatusError } from '@/api/client/httpStatusError';
import { readRestrictedMachineCredentialScope } from './restrictedMachineCredentialScope';
import { fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import {
  ACCOUNT_MACHINE_REFRESH_BOOTSTRAP_HTTP_PATH_V1,
  ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1,
  ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
  AccountMachineRefreshBootstrapResponseV1Schema,
  AccountRefreshCredentialErrorV1Schema,
  AccountRefreshCredentialResponseV1Schema,
  PredecessorMachineCredentialScopeV1Schema,
} from '@happier-dev/protocol/auth/refreshCredential';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { configuration } from '@/configuration';
import { decodeJwtPayload, readAccountIdFromToken, readAccountSignInIdFromToken, sameAccountSignIn, tokenExpiresSoon } from '@/cloud/decodeJwtPayload';
import { readInstallationIdentityIfExists } from '@/daemon/identity/store';
import { readMachineRegistration, resolveRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { signPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { logger } from '@/ui/logger';
import { assertSavedHttpHomeAnswering } from '@/api/client/savedHttpHomeAnswer';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { withAbortTimeout } from '@/diagnostics/httpClient';
import { fetchWithRecheckedHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { hasStoredSessionCredentialProvenance, readStoredCredentialsForServerId, replaceStoredCredentialsForServerIdIfCurrent, type StoredCredentials } from '@/persistence';

// Match the existing stored-bearer validation request window; refresh is best effort.
const REFRESH_REQUEST_TIMEOUT_MS = 5_000;

type RefreshResponse = Readonly<{ ok: boolean; status: number; data: unknown }>;

function readPredecessorMachineClaim(claims: Record<string, unknown> | null) {
  const extras = claims?.extras;
  return PredecessorMachineCredentialScopeV1Schema.safeParse(claims?.predecessorMachine
    ?? (extras && typeof extras === 'object' && 'predecessorMachine' in extras ? extras.predecessorMachine : undefined));
}

async function bootstrapRetainedTerminal(
  serverId: string,
  current: StoredCredentials,
  request: (path: string, init: RequestInit) => Promise<RefreshResponse | null>,
): Promise<StoredCredentials | null> {
  const claims = decodeJwtPayload(current.token);
  const accountId = readAccountIdFromToken(current.token);
  const provenance = readAuthTokenProvenance(claims, { allowLegacyHome: true });
  if (!accountId || provenance?.provenance.kind !== 'terminal' || readPredecessorMachineClaim(claims).success) return current;

  const registration = await readMachineRegistration(serverId);
  const machineId = resolveRegisteredMachineId(registration);
  if (!machineId || (registration.accountId && registration.accountId !== accountId)) return current;
  const identity = await readInstallationIdentityIfExists();
  if (!identity) return current;

  const path = ACCOUNT_MACHINE_REFRESH_BOOTSTRAP_HTTP_PATH_V1;
  const body = { legacyCredentialDigest: createHash('sha256').update(current.token).digest('base64url') };
  const signed = signPluginInstallationPublisherHeader({ identity, machineId, path, body });
  const response = await request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${current.token}`,
      [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: signed,
    },
    body: JSON.stringify(body),
  });
  if (!response?.ok) {
    // Older Homes do not offer this mode. Keep their existing reconnect behavior.
    if (response?.status !== 404) logger.warn('[AUTH] Retained Machine credential bootstrap unavailable', { status: response?.status });
    return current;
  }
  const parsed = AccountMachineRefreshBootstrapResponseV1Schema.safeParse(response.data);
  if (!parsed.success) return current;
  const token = parsed.data.token;
  const scoped = readPredecessorMachineClaim(decodeJwtPayload(token));
  if (readAccountIdFromToken(token) !== accountId || !scoped.success
    || scoped.data.machineId !== machineId || scoped.data.installationId !== identity.installationId) return current;
  return await replaceStoredCredentialsForServerIdIfCurrent(serverId, current, { ...current, token });
}

export class StoredSignInRenewalRefused extends HttpStatusError {
  readonly code = 'invalid_refresh_credential';

  constructor() {
    super(401, 'Home refused to renew this sign-in');
  }
}

type RenewalOptions = Readonly<{
  request?: (path: string, init: RequestInit) => Promise<Response>;
  serverHttpBaseUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  throwOnSignInRefusal?: boolean;
}>;

export async function renewStoredCredentialsForServerId(
  serverId: string, input: RenewalOptions = {},
): Promise<StoredCredentials | null> {
  const current = await readStoredCredentialsForServerId(serverId);
  return current && await renewStoredProfileCredential(serverId, current, input);
}

/** Renew the saved sign-in already selected for an ordinary Action invocation. */
export async function renewCredentialForActionInvocation(
  serverId: string,
  current: StoredCredentials,
  input: Pick<RenewalOptions, 'serverHttpBaseUrl' | 'signal'>,
): Promise<StoredCredentials> {
  if (!current.refreshCredential) return current;
  const renewed = await renewStoredProfileCredential(serverId, current, input).catch(() => null);
  // A concurrent sign-in can replace the profile during renewal. Keep this
  // invocation bound to the identity that selected the Home.
  return renewed && sameAccountSignIn(current.token, renewed.token) ? renewed : current;
}

/** Whether a saved Account sign-in is due for renewal, or has yet to become renewable. */
export function storedSignInNeedsRenewal(credentials: StoredCredentials): boolean {
  if (credentials.refreshCredential) return tokenExpiresSoon(credentials.token);
  // A password sign-in saves the recovery key with a token that ends; a key sign-in without an end stays as it is.
  return Boolean(readAccountSignInIdFromToken(credentials.token))
    && (credentials.encryption?.type !== 'legacy' || typeof decodeJwtPayload(credentials.token)?.exp === 'number');
}

export async function renewStoredProfileCredential(
  serverId: string, current: StoredCredentials, input: RenewalOptions,
): Promise<StoredCredentials | null> {
  if (input.signal?.aborted) return current;
  if (readRestrictedMachineCredentialScope(current.token) !== undefined) return current;
  // The requester's own app renews their sign-in; the daemon then rewrites this Session's private file.
  if (current.requesterSessionCredentialScope) return current;
  const refreshCredential = current.refreshCredential;
  const detectRenewalRefusal = Boolean(refreshCredential && input.throwOnSignInRefusal);
  const serverHttpBaseUrl = input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const request = input.request ?? ((path: string, init: RequestInit) =>
    fetchWithCredentialRedirectRefusal(`${serverHttpBaseUrl}${path}`, init,
      fetchWithRecheckedHomeTransport, new Set(['authorization', PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1])));
  const readResponse = async (path: string, init: RequestInit): Promise<RefreshResponse | null> =>
    await withAbortTimeout(Math.min(input.timeoutMs ?? REFRESH_REQUEST_TIMEOUT_MS, REFRESH_REQUEST_TIMEOUT_MS), async (signal) => {
      // The renewal credential travels in the body, where the shared transport cannot see it.
      await assertSavedHttpHomeAnswering(serverHttpBaseUrl, { signal, serverId });
      const response = await request(path, { ...init, signal });
      return { ok: response.ok, status: response.status,
        data: response.ok || (detectRenewalRefusal && response.status === 401)
          ? await response.json().catch(() => null) : null };
    }, input.signal).catch(() => null);
  if (!refreshCredential && !readAccountSignInIdFromToken(current.token)) {
    return await bootstrapRetainedTerminal(serverId, current, readResponse);
  }
  if (!storedSignInNeedsRenewal(current)) return current;
  const response = await readResponse(refreshCredential ? ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1
    : ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json',
      ...(!refreshCredential ? { Authorization: `Bearer ${current.token}` } : {}) },
    body: JSON.stringify(refreshCredential ? { refreshCredential } : {}),
  });
  if (!response?.ok) {
    if (detectRenewalRefusal && response?.status === 401
      && AccountRefreshCredentialErrorV1Schema.safeParse(response.data).success) {
      throw new StoredSignInRenewalRefused();
    }
    return current;
  }
  const parsed = AccountRefreshCredentialResponseV1Schema.safeParse(response.data);
  if (!parsed.success) return current;
  if (input.signal?.aborted) return current;
  return await replaceStoredCredentialsForServerIdIfCurrent(serverId, current,
    { ...current, token: parsed.data.token, refreshCredential: parsed.data.refreshCredential });
}

export async function renewStoredCredentialsForActiveHome(input: Omit<RenewalOptions, 'serverHttpBaseUrl'> & Readonly<{
  selectedCredentials?: StoredCredentials;
}> = {}): Promise<StoredCredentials | null> {
  const serverId = configuration.activeServerId;
  const selected = input.selectedCredentials;
  // Reuse only a credential already selected from the active Home’s saved sign-in.
  if (selected && hasStoredSessionCredentialProvenance(selected)) {
    return await renewStoredProfileCredential(serverId, selected, input);
  }
  return await renewStoredCredentialsForServerId(serverId, input);
}

/**
 * The token the Home currently accepts for the sign-in `token` names. A Session keeps its launch token as
 * the name of its sign-in while the stored token is renewed. A signed-out, replaced or unreadable sign-in
 * keeps the given token, so the Home refuses it and another sign-in is never borrowed.
 */
export async function readCurrentSignInToken(token: string): Promise<string> {
  if (!readAccountIdFromToken(token) || !readAccountSignInIdFromToken(token)) return token;
  const stored = await readStoredCredentialsForServerId(configuration.activeServerId).catch(() => null);
  if (!stored || !sameAccountSignIn(token, stored.token)) return token;
  const renewed = await renewStoredCredentialsForActiveHome().catch(() => null);
  return renewed && sameAccountSignIn(token, renewed.token) ? renewed.token : token;
}

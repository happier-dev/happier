import { createHash } from "node:crypto";
import { HttpStatusError } from '@/api/client/httpStatusError';
import { readRestrictedMachineCredentialScope } from './readRestrictedMachineCredentialScope';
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
import { normalizeServerHttpBaseUrl, readInvocationServerProfileId, resolveActiveHomeHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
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
  registerMachine?: RenewalOptions['registerMachine'],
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
  const ask = () => request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${current.token}`,
      [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: signPluginInstallationPublisherHeader({ identity, machineId, path, body }),
    },
    body: JSON.stringify(body),
  });
  let response = await ask();
  if (response?.status === 401 && registerMachine) {
    // The Home checks this request with a key that a computer from 0.2 only names when it registers.
    try {
      await registerMachine({ credentials: current, machineId });
      response = await ask();
    } catch (error) {
      logger.warn('[AUTH] This computer could not register before its sign-in was renewed', {
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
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

export class StoredSignInRenewalUnavailable extends Error {
  constructor() {
    super('Could not reach the Home to renew this sign-in');
  }
}

/** Authentication's 401, before the operation runs. A route or publisher's own refusal cannot be replayed. */
export function isStoredSignInBearerRefusal(status: number, body: unknown): boolean {
  return status === 401 && typeof body === 'object' && body !== null && 'error' in body
    && !('authorizationRefusal' in body)
    && (body.error === 'invalid_token' || body.error === 'authentication_failed' || body.error === 'Invalid token');
}

type RefusedSignIn = {
  credentials: StoredCredentials;
  renewal: Promise<StoredCredentials>;
};

// A confirmed refusal is stable for that saved renewal credential. An unavailable Home is tried again on demand.
const refusedSignIns = new Map<string, RefusedSignIn>();

function readRefusedSignInRenewal(serverId: string, credentials: StoredCredentials): Promise<StoredCredentials> | undefined {
  const pending = refusedSignIns.get(serverId);
  return pending?.credentials.token === credentials.token && pending.credentials.refreshCredential === credentials.refreshCredential
    ? pending.renewal : undefined;
}

function isRenewableAccountBearer(token: string): boolean {
  const kind = readAuthTokenProvenance(decodeJwtPayload(token), { allowLegacyHome: true })?.provenance.kind;
  return kind === 'terminal' || kind === 'account';
}

/** The active Home owning an already scoped HTTP or socket request. Match its full mounted path. */
export function readRefusedSignInHome(
  requestUrl: string, verified?: Readonly<{ serverId: string; url: string }>,
): string | undefined {
  const serverId = configuration.activeServerId;
  const invokedProfile = readInvocationServerProfileId();
  if (invokedProfile !== undefined && invokedProfile !== serverId) return undefined;
  if (verified && verified.serverId !== serverId) return undefined;
  const home = verified ? normalizeServerHttpBaseUrl(verified.url) : resolveActiveHomeHttpBaseUrl();
  const url = normalizeServerHttpBaseUrl(requestUrl);
  return url === home || url.startsWith(`${home}/`) || url.startsWith(`${home}?`) ? home : undefined;
}

/** Recover one authenticated refusal on a selected Home, or adopt the saved successor from another process. */
export async function renewRefusedStoredSignIn(
  serverId: string, token: string, serverHttpBaseUrl: string,
): Promise<StoredCredentials | undefined> {
  if (!isRenewableAccountBearer(token)) return undefined;
  const current = await readStoredCredentialsForServerId(serverId);
  if (!current?.refreshCredential || current.requesterSessionCredentialScope
    || !isRenewableAccountBearer(current.token) || !sameAccountSignIn(token, current.token)) return undefined;
  if (token !== current.token) return current;

  const pending = readRefusedSignInRenewal(serverId, current);
  if (pending) return await pending;
  const renewal = (async () => {
    try {
      const updated = await renewStoredProfileCredential(serverId, current, {
        serverHttpBaseUrl, throwOnSignInRefusal: true, refusedBearer: true,
      });
      if (updated && updated.token !== token && sameAccountSignIn(token, updated.token)) return updated;
    } catch (error) {
      if (!(error instanceof StoredSignInRenewalRefused)) throw error;
      // The Home permits a concurrent rotation. Check the same local CAS owner before reporting sign-out.
      const winner = await readStoredCredentialsForServerId(serverId);
      if (winner?.refreshCredential && winner.token !== token && sameAccountSignIn(token, winner.token)) return winner;
      throw error;
    }
    throw new StoredSignInRenewalUnavailable();
  })();
  refusedSignIns.set(serverId, { credentials: current, renewal });
  void renewal.then(forget, error => { if (!(error instanceof StoredSignInRenewalRefused)) forget(); });
  function forget() {
    if (refusedSignIns.get(serverId)?.renewal === renewal) refusedSignIns.delete(serverId);
  }
  return await renewal;
}

type RenewalOptions = Readonly<{
  request?: (path: string, init: RequestInit) => Promise<Response>;
  serverHttpBaseUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  throwOnSignInRefusal?: boolean;
  refusedBearer?: true;
  /** Registers this computer's keys at the Home. Only the starting daemon supplies it. */
  registerMachine?: (input: Readonly<{ credentials: StoredCredentials; machineId: string }>) => Promise<void>;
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
    return await bootstrapRetainedTerminal(serverId, current, readResponse, input.registerMachine);
  }
  if (!(input.refusedBearer && refreshCredential) && !storedSignInNeedsRenewal(current)) return current;
  const pending = refreshCredential && !input.refusedBearer ? readRefusedSignInRenewal(serverId, current) : undefined;
  if (pending) {
    try {
      return await pending;
    } catch (error) {
      if (error instanceof StoredSignInRenewalUnavailable
        || (!input.throwOnSignInRefusal && error instanceof StoredSignInRenewalRefused)) return current;
      throw error;
    }
  }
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
  if (input.refusedBearer && !sameAccountSignIn(current.token, parsed.data.token)) return current;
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
    const saved = selected.refreshCredential ? await readStoredCredentialsForServerId(serverId) : null;
    const current = saved && sameAccountSignIn(selected.token, saved.token) ? saved : selected;
    return await renewStoredProfileCredential(serverId, current, input);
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

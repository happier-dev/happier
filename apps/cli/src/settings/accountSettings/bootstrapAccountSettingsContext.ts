import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { createExternalActionHeaderRefusalError } from '@/api/externalActionHeaderRefusal';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';
import { HttpStatusError, readServerRefusalCode } from '@/api/client/httpStatusError';
import { readAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { admitCliReportedAccountMode } from '@/api/client/accountModeAdmission';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isAccountModeDowngradeUnverifiedError, waitForAccountEncryptionObservation } from '@happier-dev/sync-client/account/accountEncryptionCurrentnessObservation';

import type { AgentId } from '@happier-dev/agents';
import { computeManagedConnectionBackoffMs, DEFAULT_MANAGED_CONNECTION_POLICY, readRetryLaterHints, type RetryLaterHints } from '@happier-dev/connection-supervisor';
import { AxiosHeaders } from 'axios';
import { createAccountScopedStoredContentHistoryReader } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import type { AccountSettings, AccountSettingsV2GetResponse, BackendTargetRefV1 } from '@happier-dev/protocol';
import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import type { ProviderConnectionsCatalogSnapshotV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { ConnectedAccountCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import type { PromptLibraryCatalogSnapshotV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { McpServerCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import type { RemoteHostCatalogSnapshotV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import type { NotificationChannelCatalogSnapshotV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import type { ConnectedPresentationCatalogSnapshotV1, ConnectedAcknowledgementsCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';

import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountE2eeCustody, type Credentials, type StoredCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { assertBackendEnabledByAccountSettings } from '@/settings/backendEnabled';
import { applyAccountSettingsToProcessEnv } from '@/settings/applyAccountSettingsToProcessEnv';
import { readAccountSettingsSecretReadCustody, type AccountSettingsSecretReadCustody } from '@/settings/secrets/settingsSecretsKey';
import type {
  SavedSecretCatalogResourceInputV1,
  SavedSecretCatalogState,
} from '@/settings/secrets/savedSecretCatalog';

import {
  type AccountSettingsCache,
  type AccountSettingsCacheV1,
  type AccountSettingsCacheWriteOptions,
  type AccountSettingsContentEnvelope,
  readAccountSettingsCache,
  resolveAccountSettingsCachePath,
  writeAccountSettingsCacheAtomic,
} from './accountSettingsCache';
import {
  captureAccountSettingsBootstrapIncumbent,
  commitActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken,
  isFirstActiveAccountSettingsSnapshotPublication,
  resetActiveAccountSettingsSnapshotForTests,
  sameAccountSettingsReadCustody,
  type AccountSettingsReadCustody,
  type ActiveAccountSettingsSnapshot,
} from './activeAccountSettingsSnapshot';
import { resolveAccountSettingsHttpBaseUrl } from './resolveAccountSettingsHttpBaseUrl';
import { AccountSettingsContentInvalidError, AccountSettingsStaleError, isAccountSettingsContentInvalidError } from './accountSettingsRefreshError';
import {
  assertAccountEncryptionModeAllowedByEffectiveClientRequirement,
  isClientE2eeRequiredError,
} from './resolveEffectiveClientEncryptionRequirement';
import {
  isAccountSettingsVersionAtLeast,
  normalizeAccountSettingsVersionHint,
} from './accountSettingsVersion';
import { createAccountSettingsScopeKey } from './accountSettingsScopeKey';
import { ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS } from './accountSettingsRequestTimeout';
import { readWithCommandHomeWait } from '@/api/client/silentHomeWait';
import {
  isAccountSettingsEncryptionMaterialUnavailableError,
  requireAccountSettingsEncryptionCredentials,
} from './accountSettingsEncryptionMaterial';

const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

export type AccountSettingsBootstrapMode = 'blocking' | 'fast';
export type AccountSettingsRefreshMode = 'auto' | 'force';

export type AccountSettingsContext = Readonly<{
  source: 'network' | 'cache' | 'none';
  /** Preferences admitted for a hosted requester launch without a live Account snapshot. */
  sessionHostLaunchOnly?: true;
  settings: AccountSettings;
  rawSettings?: Readonly<Record<string, unknown>>;
  settingsVersion: number;
  loadedAtMs: number;
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretCatalogState?: SavedSecretCatalogState;
  profileCatalog?: ProfileCatalogSnapshotV1;
  approvalProfileCatalog?: readonly import('@happier-dev/protocol/actions/approvalProfiles').ReadableApprovalProfileV1[];
  providerConnectionsCatalog?: ProviderConnectionsCatalogSnapshotV1;
  promptLibraryCatalog?: PromptLibraryCatalogSnapshotV1;
  acpCatalog?: AcpCatalogSnapshotV1;
  mcpServerCatalog?: McpServerCatalogSnapshotV1;
  connectedConfigurationCatalog?: ConnectedAccountCatalogSnapshotV1;
  connectedPurposeCatalog?: ConnectedAccountCatalogSnapshotV1;
  remoteHostCatalog?: RemoteHostCatalogSnapshotV1;
  notificationChannelCatalog?: NotificationChannelCatalogSnapshotV1;
  connectedPresentationCatalog?: ConnectedPresentationCatalogSnapshotV1;
  connectedAcknowledgementsCatalog?: ConnectedAcknowledgementsCatalogSnapshotV1;
  scopeKey?: string;
  whenRefreshed: Promise<AccountSettingsContext> | null;
}> & AccountSettingsReadCustody & AccountSettingsSecretReadCustody;

type ApplyAccountSettingsV2UpdateDeps = Readonly<{
  resolveCachePath: (credentials: StoredCredentials) => string;
  decryptCiphertext: (args: { credentials: Credentials; ciphertext: string }) => Promise<Record<string, unknown> | null>;
}>;

const decryptStoredAccountSettings: ApplyAccountSettingsV2UpdateDeps['decryptCiphertext'] = async (input) => {
  const { decryptAccountSettingsCiphertext } = await import('@/settings/accountSettingsClient');
  // Settings stay under the replaced key until they are resealed; only then does the open borrow the Home's history.
  const history = createAccountScopedStoredContentHistoryReader(async () => {
    const { readCliAccountPredecessorHistory } = await import('@/api/client/accountKvJsonTransport');
    return readCliAccountPredecessorHistory({ credentials: input.credentials });
  });
  try {
    return await decryptAccountSettingsCiphertext({ ...input, source: 'trusted_stored_field', history });
  } finally {
    history.dispose();
  }
};

type AccountSettingsLiveApplyError = Error & Readonly<{
  code: 'ACCOUNT_SETTINGS_DECRYPT_FAILED' | 'ACCOUNT_SETTINGS_SCOPE_CHANGED' | 'ACCOUNT_SETTINGS_SOURCE_STALE';
}>;

function createAccountSettingsLiveApplyError(
  code: AccountSettingsLiveApplyError['code'],
  message: string,
): AccountSettingsLiveApplyError {
  return Object.assign(new Error(message), { code });
}

function createAccountSettingsScopeChangedError(
  branch: 'live_lifetime_before_commit' | 'live_scope_before_commit' | 'live_unscoped_before_commit'
    | 'live_side_effects_before' | 'live_side_effects_after'
    | 'bootstrap_side_effects_before' | 'bootstrap_side_effects_after'
    | 'bootstrap_lifetime_before_commit' | 'bootstrap_scope_before_commit' | 'bootstrap_custody_after_commit'
    | 'bootstrap_reuse' | 'bootstrap_cache_write',
  message: string,
) {
  logger.infoFile('[accountSettings] Scope refused', { branch });
  const error = createAccountSettingsLiveApplyError('ACCOUNT_SETTINGS_SCOPE_CHANGED', message);
  return Object.assign(error, { branch }, branch.startsWith('bootstrap_') ? {
    failureCause: { code: error.code, phase: 'client_start', failureReason: 'account_changed', retryable: true },
  } : {});
}

function isAccountSettingsContentUnavailableError(error: unknown): boolean {
  if (isAccountSettingsEncryptionMaterialUnavailableError(error) || isAccountSettingsContentInvalidError(error)
    || isAccountModeDowngradeUnverifiedError(error)) return true;
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  return error.code === 'ACCOUNT_SETTINGS_DECRYPT_FAILED'
    || error.code === 'ACCOUNT_SETTINGS_SCOPE_CHANGED'
    || error.code === 'ACCOUNT_SETTINGS_SOURCE_STALE';
}

function contextFromActiveSnapshot(active: NonNullable<ReturnType<typeof getActiveAccountSettingsSnapshot>>): AccountSettingsContext {
  return {
    ...active,
    whenRefreshed: null,
  };
}

// Schema rejection is a data refusal, independent of network/cache fallback policy.
function parseBootstrapAccountSettings(raw: unknown): AccountSettings {
  try {
    return accountSettingsParse(raw);
  } catch (error) {
    throw new AccountSettingsContentInvalidError(error);
  }
}

function readRawAccountSettingsObject(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

export class AccountSettingsV2RequestError extends HttpStatusError {
  readonly status: number;
  /** The server's `Retry-After`, honoured as the earliest next refresh. */
  readonly retryAfterMs: number | undefined;

  constructor(status: number, hints: RetryLaterHints = {}, readonly code?: string) {
    super(status, `Failed to fetch /v2/account/settings (${status})`, code ?? null);
    this.status = status;
    this.retryAfterMs = hints.retryAfterMs;
  }
}

async function requestAccountSettingsV2(
  credentials: StoredCredentials,
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET';
    path: string;
  }>) => Readonly<Record<string, string>> | null,
  signal?: AbortSignal,
): Promise<AccountSettingsV2GetResponse> {
  const path = '/v2/account/settings';
  const authorizationHeaders = resolveAuthorizationHeaders?.({ method: 'GET', path })
    ?? (resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${credentials.token}` });
  if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
  const serverUrl = resolveAccountSettingsHttpBaseUrl();
  const response = await readWithCommandHomeWait(serverUrl, { timeoutMs: ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS, signal },
    timeout => axios.get(`${serverUrl}${path}`, {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        ...authorizationHeaders,
        'Content-Type': 'application/json',
      },
      signal,
      timeout,
      validateStatus: () => true,
    }));
  if (response.status < 200 || response.status >= 300) {
    throw new AccountSettingsV2RequestError(response.status,
      readRetryLaterHints(AxiosHeaders.from(response.headers as Parameters<typeof AxiosHeaders.from>[0])),
      readServerRefusalCode(response.data) ?? undefined);
  }
  try {
    return accountSettingsV2Answer.parse(response.data);
  } catch (error) {
    throw new AccountSettingsContentInvalidError(error);
  }
}

function settingsKeyMaterialChangedDuringRead(
  activeAtStart: ActiveAccountSettingsSnapshot | null,
  active: ActiveAccountSettingsSnapshot | null,
  custody: AccountSettingsReadCustody,
): boolean {
  return active !== null && active !== activeAtStart
    && (!activeAtStart || !sameAccountSettingsReadCustody(activeAtStart, active))
    && !sameAccountSettingsReadCustody(active, custody);
}

function resolveLiveApplyDisposition(params: Readonly<{
  active: ReturnType<typeof getActiveAccountSettingsSnapshot>;
  activeAtStart: ReturnType<typeof getActiveAccountSettingsSnapshot>;
  activeLifetimeToken: number;
  activeLifetimeTokenAtStart: number;
  scopeKey: string;
  settingsVersion: number;
}> & AccountSettingsReadCustody): AccountSettingsContext | null {
  const {
    active,
    activeAtStart,
    activeLifetimeToken,
    activeLifetimeTokenAtStart,
    scopeKey,
    settingsVersion,
  } = params;
  if (activeLifetimeToken !== activeLifetimeTokenAtStart && !isFirstActiveAccountSettingsSnapshotPublication(params)) {
    throw createAccountSettingsScopeChangedError(
      'live_lifetime_before_commit',
      'The active account lifetime changed before the live settings update could be applied.',
    );
  }
  if (!active) return null;
  const incompatibleIncumbent = active.scopeKey === scopeKey && active.settingsVersion >= settingsVersion
    && !sameAccountSettingsReadCustody(active, params);
  if ((active.scopeKey && active.scopeKey !== scopeKey)
    || settingsKeyMaterialChangedDuringRead(activeAtStart, active, params)
    || incompatibleIncumbent) {
    throw createAccountSettingsScopeChangedError(
      'live_scope_before_commit',
      'The active account changed before the live settings update could be applied.',
    );
  }
  if (!active.scopeKey && active !== activeAtStart) {
    throw createAccountSettingsScopeChangedError(
      'live_unscoped_before_commit',
      'The unscoped active account settings snapshot changed before the live update could be applied.',
    );
  }
  // Home's read of the same revision confirms a disk-cached snapshot; the commit
  // owner admits exactly that confirmation (commitActiveAccountSettingsSnapshot).
  if (active.scopeKey === scopeKey && (active.settingsVersion > settingsVersion
    || active.settingsVersion === settingsVersion && active.source === 'network')) {
    return contextFromActiveSnapshot(active);
  }
  return null;
}

/**
 * Apply an authoritative user-scoped settings projection to this process.
 * Live updates intentionally do not write the durable cache; bootstrap remains its sole owner.
 */
export async function applyAccountSettingsV2Update(params: Readonly<{
  credentials: StoredCredentials;
  update: AccountSettingsV2GetResponse;
  publication?: 'active' | 'invocation';
  expectedAccountEncryptionMode?: 'plain' | 'e2ee';
  shouldCommit?: () => boolean;
  nowMs?: number;
  deps?: Partial<ApplyAccountSettingsV2UpdateDeps>;
}>): Promise<AccountSettingsContext> {
  const nowMs = params.nowMs ?? Date.now();
  const resolveCachePath = params.deps?.resolveCachePath ?? resolveAccountSettingsCachePath;
  const decryptCiphertext = params.deps?.decryptCiphertext ?? decryptStoredAccountSettings;
  const cachePath = resolveCachePath(params.credentials);
  const scopeKey = createAccountSettingsScopeKey({ cachePath, token: params.credentials.token });
  const activeAtStart = getActiveAccountSettingsSnapshot();
  const activeLifetimeTokenAtStart = getActiveAccountSettingsSnapshotLifetimeToken();
  const custody = readAccountSettingsSecretReadCustody(params.credentials);
  const reusableAtStart = params.publication === 'invocation' ? null : resolveLiveApplyDisposition({
    active: activeAtStart,
    activeAtStart,
    activeLifetimeToken: activeLifetimeTokenAtStart,
    activeLifetimeTokenAtStart,
    scopeKey,
    settingsVersion: params.update.version,
    ...custody,
  });
  if (reusableAtStart) return reusableAtStart;

  const content = params.update.content;
  if (content && params.expectedAccountEncryptionMode
    && (params.expectedAccountEncryptionMode === 'plain' ? content.t !== 'plain' : content.t !== 'encrypted')) {
    throw new AccountSettingsContentInvalidError(new Error('account_settings_mode_mismatch'));
  }
  let rawSettings: unknown = null;
  if (content?.t === 'plain') {
    if (params.expectedAccountEncryptionMode === undefined) {
      await admitCliReportedAccountMode('plain', params.credentials);
    }
    rawSettings = content.v;
  } else if (content?.t === 'encrypted') {
    const encryptionCredentials = requireAccountSettingsEncryptionCredentials(params.credentials);
    rawSettings = await decryptCiphertext({
      credentials: encryptionCredentials,
      ciphertext: content.c,
    });
    if (!rawSettings) {
      throw createAccountSettingsLiveApplyError(
        'ACCOUNT_SETTINGS_DECRYPT_FAILED',
        'The live account settings payload could not be decrypted.',
      );
    }
  }
  const settings = accountSettingsParse(rawSettings ?? {});
  if (content?.t === 'plain') {
    assertAccountEncryptionModeAllowedByEffectiveClientRequirement('plain', settings);
  }

  if (params.shouldCommit && !params.shouldCommit()) {
    throw createAccountSettingsLiveApplyError(
      'ACCOUNT_SETTINGS_SOURCE_STALE',
      'The live account settings source closed before the update could be committed.',
    );
  }
  if (params.publication === 'invocation') {
    return { source: 'network', settings, rawSettings: readRawAccountSettingsObject(rawSettings),
      settingsVersion: params.update.version, loadedAtMs: nowMs, scopeKey,
      ...custody, whenRefreshed: null };
  }
  const reusableBeforeCommit = resolveLiveApplyDisposition({
    active: getActiveAccountSettingsSnapshot(),
    activeAtStart,
    activeLifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
    activeLifetimeTokenAtStart,
    scopeKey,
    settingsVersion: params.update.version,
    ...custody,
  });
  if (reusableBeforeCommit) return reusableBeforeCommit;

  const committed = commitActiveAccountSettingsSnapshot({
    source: 'network',
    settings,
    rawSettings: readRawAccountSettingsObject(rawSettings),
    settingsVersion: params.update.version,
    loadedAtMs: nowMs,
    ...custody,
    scopeKey,
  });
  const committedContext = contextFromActiveSnapshot(committed.snapshot);
  if (!sameAccountSettingsReadCustody(committed.snapshot, custody)) {
    throw createAccountSettingsScopeChangedError('live_scope_before_commit', 'The current Account Settings require different encryption material.');
  }
  if (!committed.didCommit) return committedContext;

  const committedLifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const publication = { snapshot: committed.snapshot, lifetimeToken: committedLifetimeToken };
  if (!activeSnapshotPublicationIsCurrent(publication)) {
    const active = getActiveAccountSettingsSnapshot();
    if (active?.scopeKey === scopeKey && sameAccountSettingsReadCustody(active, custody)) return contextFromActiveSnapshot(active);
    throw createAccountSettingsScopeChangedError(
      'live_side_effects_before',
      'The active account changed before the live settings update side effects could be applied.',
    );
  }
  applyAccountSettingsToProcessEnv({ settings: committed.snapshot.settings });
  const active = getActiveAccountSettingsSnapshot();
  if (active && activeSnapshotPublicationIsCurrent(publication)) {
    const context = contextFromActiveSnapshot(active);
    rememberInMemoryAccountSettingsContext(
      scopeKey,
      context,
      committedLifetimeToken,
      active,
    );
    return context;
  }
  if (active?.scopeKey === scopeKey && sameAccountSettingsReadCustody(active, custody)) return contextFromActiveSnapshot(active);
  throw createAccountSettingsScopeChangedError(
    'live_side_effects_after',
    'The active account changed while the live settings update side effects were applied.',
  );
}

/** Request-only convergence for a live session; no durable cache reads or writes. */
export async function refreshActiveAccountSettingsFromServer(params: Readonly<{
  credentials: StoredCredentials;
  minSettingsVersion?: number | null;
  shouldCommit?: () => boolean;
  signal?: AbortSignal;
  nowMs?: number;
}>): Promise<AccountSettingsContext> {
  const update = await requestAccountSettingsV2(params.credentials, undefined, params.signal);
  const minimum = normalizeAccountSettingsVersionHint(params.minSettingsVersion);
  if (!shouldTreatVersionAsFresh(update.version, minimum)) {
    throw new AccountSettingsStaleError();
  }
  return applyAccountSettingsV2Update({
    credentials: params.credentials,
    update,
    shouldCommit: params.shouldCommit,
    nowMs: params.nowMs,
  });
}

type BootstrapDeps = Readonly<{
  resolveCachePath: (credentials: StoredCredentials) => string;
  readCache: (path: string) => Promise<AccountSettingsCache | null>;
  writeCache: (
    path: string,
    cache: AccountSettingsCache,
    options?: AccountSettingsCacheWriteOptions,
  ) => Promise<void>;
  fetchFromServer: (args: { credentials: StoredCredentials; signal?: AbortSignal }) => Promise<
    | { settingsCiphertext: string | null; settingsVersion: number }
    | { settingsContent: AccountSettingsContentEnvelope | null; settingsVersion: number }
  >;
  decryptCiphertext: (args: { credentials: Credentials; ciphertext: string }) => Promise<Record<string, unknown> | null>;
  applySideEffects: (args: {
    settings: AccountSettings;
    agentId?: AgentId;
    backendTarget?: BackendTargetRefV1;
    source: AccountSettingsContext['source'];
    settingsVersion: number;
    loadedAtMs: number;
  }) => void;
}>;

type RequesterSettingsRead = Readonly<{
  settingsContent: AccountSettingsContentEnvelope | null;
  settingsVersion: number;
  parsed: Readonly<{ rawSettings: Readonly<Record<string, unknown>>; settings: AccountSettings }>;
}>;

// Only outstanding reads live here. Each requester still admits its own
// version floor and publication, with independent cancellation/currentness.
const requesterSettingsReads = new Map<string, {
  pending: Promise<RequesterSettingsRead>;
  controller: AbortController;
  readers: number;
}>();

function readAccountSettingsModeFromEnv(environment: NodeJS.ProcessEnv): 'auto' | 'never' {
  const raw = typeof environment.HAPPIER_ACCOUNT_SETTINGS_MODE === 'string'
    ? environment.HAPPIER_ACCOUNT_SETTINGS_MODE.trim().toLowerCase()
    : '';
  if (raw === 'never') return 'never';
  return 'auto';
}

function readTtlMsFromEnvOrDefault(environment: NodeJS.ProcessEnv): number {
  const raw = typeof environment.HAPPIER_ACCOUNT_SETTINGS_TTL_MS === 'string'
    ? environment.HAPPIER_ACCOUNT_SETTINGS_TTL_MS.trim()
    : '';
  const parsed = raw ? Number(raw) : NaN;
  if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
  return 5 * 60_000;
}

function shouldTreatCacheAsFresh(cache: AccountSettingsCache, nowMs: number, ttlMs: number): boolean {
  if (ttlMs <= 0) return false;
  const age = nowMs - cache.cachedAt;
  return Number.isFinite(age) && age >= 0 && age < ttlMs;
}

function shouldTreatVersionAsFresh(current: number | null | undefined, minimum: number | null): boolean {
  return isAccountSettingsVersionAtLeast(current, minimum);
}

type InMemoryAccountSettingsContext = Readonly<{
  lifetimeToken: number;
  snapshot: NonNullable<ReturnType<typeof getActiveAccountSettingsSnapshot>>;
  /** Last accepted observation; equal revisions do not republish the snapshot. */
  validatedAtMs: number;
}>;

const inMemoryByScopeKey = new Map<string, InMemoryAccountSettingsContext>();

function sameSettingsPublication(left: ActiveAccountSettingsSnapshot, right: ActiveAccountSettingsSnapshot): boolean {
  // Catalog refreshes replace the aggregate snapshot, not the accepted
  // preference observation. They must not discard its existing freshness.
  return left.scopeKey === right.scopeKey && left.source === right.source
    && left.settingsVersion === right.settingsVersion && left.settings === right.settings
    && left.rawSettings === right.rawSettings && sameAccountSettingsReadCustody(left, right);
}

function activeSnapshotPublicationIsCurrent(params: Readonly<{
  snapshot: NonNullable<ReturnType<typeof getActiveAccountSettingsSnapshot>>;
  lifetimeToken: number;
}>): boolean {
  const active = getActiveAccountSettingsSnapshot();
  // Catalog subscribers can replace the aggregate synchronously during
  // publication. They do not retire unchanged Settings in this Account lifetime.
  return active !== null && sameSettingsPublication(active, params.snapshot)
    && getActiveAccountSettingsSnapshotLifetimeToken() === params.lifetimeToken;
}

function rememberInMemoryAccountSettingsContext(
  scopeKey: string,
  context: AccountSettingsContext,
  lifetimeToken: number,
  snapshot: NonNullable<ReturnType<typeof getActiveAccountSettingsSnapshot>>,
  validatedAtMs?: number,
): void {
  const previous = inMemoryByScopeKey.get(scopeKey);
  const previousValidation = previous?.lifetimeToken === lifetimeToken && sameSettingsPublication(previous.snapshot, snapshot)
    ? previous.validatedAtMs : context.loadedAtMs;
  inMemoryByScopeKey.set(scopeKey, Object.freeze({ lifetimeToken, snapshot,
    validatedAtMs: Math.max(previousValidation, validatedAtMs ?? context.loadedAtMs) }));
}

// A failed refresh keeps serving the cache, which stays stale, so without this
// every caller re-read the server (a 502ing server saw ~1 read/s for hours).
// Failures back off on the server reconnect policy; success, a forced refresh,
// a required minimum version or a reconnect (reset) try the server at once.
type RefreshBackoff = Readonly<{ consecutiveFailures: number; nextAttemptAtMs: number }>;
const refreshBackoffByScopeKey = new Map<string, RefreshBackoff>();

function recordRefreshFailure(scopeKey: string, nowMs: number, retryAfterMs?: number): RefreshBackoff {
  const consecutiveFailures = (refreshBackoffByScopeKey.get(scopeKey)?.consecutiveFailures ?? 0) + 1;
  const retryInMs = computeManagedConnectionBackoffMs({
    attempt: consecutiveFailures,
    minMs: DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs,
    maxMs: DEFAULT_MANAGED_CONNECTION_POLICY.backoffMaxMs,
    jitterRatio: DEFAULT_MANAGED_CONNECTION_POLICY.jitterRatio,
  });
  // The server's Retry-After is the earliest next read, as the server-features client honours it.
  const backoff = { consecutiveFailures, nextAttemptAtMs: nowMs + Math.max(retryInMs, retryAfterMs ?? 0) };
  refreshBackoffByScopeKey.set(scopeKey, backoff);
  return backoff;
}

/** Reconnect boundary: the next Settings read tries the server at once. */
export function resetAccountSettingsRefreshBackoff(): void {
  refreshBackoffByScopeKey.clear();
}

export function resetInMemoryAccountSettingsContextForTests(): void {
  inMemoryByScopeKey.clear();
  refreshBackoffByScopeKey.clear();
  resetActiveAccountSettingsSnapshotForTests();
}

export async function bootstrapAccountSettingsContext(params: Readonly<{
  credentials: StoredCredentials;
  signal?: AbortSignal;
  homeConnection?: HomeReadConnection | null;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET';
    path: string;
  }>) => Readonly<Record<string, string>> | null;
  agentId?: AgentId;
  backendTarget?: BackendTargetRefV1;
  mode?: AccountSettingsBootstrapMode;
  refresh?: AccountSettingsRefreshMode;
  /** Propagate refresh failures when the caller requires network authority, independently of a known Settings floor. */
  allowCacheFallback?: boolean;
  /** Finite requester admission reads must not retarget the daemon's Account or process defaults. */
  publication?: 'active' | 'invocation';
  caller?: 'requester_session_admission' | 'requester_action_admission' | 'requester_settings_recovery';
  expectedAccountEncryptionMode?: 'plain' | 'e2ee';
  /**
   * When false, ignore `HAPPIER_ACCOUNT_SETTINGS_MODE` (defense-in-depth for
   * security-sensitive surfaces like external MCP, where the spawning client
   * may control process env).
   */
  honorAccountSettingsModeEnv?: boolean;
  minSettingsVersion?: number;
  /**
   * Live callers may retain a narrower Account incumbent while a refresh is
   * in flight. The canonical publication owner checks this immediately before
   * every active-snapshot commit.
   */
  shouldCommit?: () => boolean;
  nowMs?: number;
  ttlMs?: number;
  deps?: Partial<BootstrapDeps>;
}>): Promise<AccountSettingsContext> {
  const environment = sessionProcessEnvironment();
  const nowMs = typeof params.nowMs === 'number' ? params.nowMs : Date.now();
  const ttlMs = typeof params.ttlMs === 'number' ? params.ttlMs : readTtlMsFromEnvOrDefault(environment);
  const modeFromEnv = params.honorAccountSettingsModeEnv !== false ? readAccountSettingsModeFromEnv(environment) : 'auto';
  const refresh = params.refresh ?? 'auto';
  const mode = params.mode ?? 'blocking';
  const minSettingsVersion = normalizeAccountSettingsVersionHint(params.minSettingsVersion);
  const custody = readAccountSettingsSecretReadCustody(params.credentials);

  // File-only phase facts deliberately exclude Account content, paths and errors.
  const bootstrapId = randomUUID();
  const bootstrapStartedAt = performance.now();
  const beginPhase = (phase: 'cache_read' | 'network_read' | 'content_parse' | 'publication' | 'cache_write') => {
    const startedAt = performance.now();
    const record = (status: 'started' | 'completed' | 'failed') => logger.infoFile('[accountSettings] Bootstrap phase', {
      bootstrapId, caller: params.caller ?? params.publication ?? 'active', phase, status,
      durationMs: Math.round(performance.now() - startedAt),
      elapsedMs: Math.round(performance.now() - bootstrapStartedAt),
    });
    record('started');
    return record;
  };
  const observePhase = async <T>(phase: Parameters<typeof beginPhase>[0], work: () => Promise<T>): Promise<T> => {
    const record = beginPhase(phase);
    try {
      const result = await work();
      record('completed');
      return result;
    } catch (error) {
      record('failed');
      throw error;
    }
  };

  const deps: BootstrapDeps = {
    resolveCachePath: params.deps?.resolveCachePath ?? resolveAccountSettingsCachePath,
    readCache: params.deps?.readCache ?? readAccountSettingsCache,
    writeCache: params.deps?.writeCache ?? writeAccountSettingsCacheAtomic,
    fetchFromServer: params.deps?.fetchFromServer ?? (async ({ credentials, signal }) => {
      try {
        const update = await requestAccountSettingsV2(credentials, params.resolveAuthorizationHeaders, signal);
        return { settingsContent: update.content, settingsVersion: update.version };
      } catch (err) {
        if (!(err instanceof AccountSettingsV2RequestError) || err.status !== 404) throw err;
        const path = '/v1/account/settings';
        const fallbackAuthorizationHeaders = params.resolveAuthorizationHeaders?.({
          method: 'GET',
          path,
        }) ?? (params.resolveAuthorizationHeaders
          ? null
          : { Authorization: `Bearer ${credentials.token}` });
        if (!fallbackAuthorizationHeaders) throw createExternalActionHeaderRefusalError();
        const serverUrl = resolveAccountSettingsHttpBaseUrl();
        const response = await readWithCommandHomeWait(serverUrl, { timeoutMs: ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS, signal },
          timeout => axios.get(`${serverUrl}${path}`, {
            headers: {
              ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
              ...fallbackAuthorizationHeaders,
              'Content-Type': 'application/json',
            },
            signal,
            timeout,
          }));
        const body = response.data as { settings: string | null; settingsVersion: number };
        const settingsVersion = typeof body?.settingsVersion === 'number' && Number.isFinite(body.settingsVersion)
          ? body.settingsVersion
          : 0;
        const settingsCiphertext = typeof body?.settings === 'string' ? body.settings : null;
        return { settingsCiphertext, settingsVersion };
      }
    }),
    decryptCiphertext: params.deps?.decryptCiphertext ?? decryptStoredAccountSettings,
    applySideEffects: params.deps?.applySideEffects ?? (({ settings, agentId, backendTarget }) => {
      if (agentId || backendTarget) {
        assertBackendEnabledByAccountSettings({ agentId, backendTarget, settings });
      }
      applyAccountSettingsToProcessEnv({ settings });
    }),
  };

  const cachePath = deps.resolveCachePath(params.credentials);
  const requestOrigin = resolveAccountSettingsHttpBaseUrl();
  // This disk projection is owned by the configured Home. An invocation may
  // carry another verified origin while borrowing the same credential path.
  const canReuseHomeProjection = params.publication !== 'invocation'
    || requestOrigin === normalizeServerHttpBaseUrl(configuration.apiServerUrl);
  const scopeKey = createAccountSettingsScopeKey({ cachePath, token: params.credentials.token });
  const readIncumbent = captureAccountSettingsBootstrapIncumbent(params.publication === 'invocation' ? undefined : scopeKey);
  const readCurrentPublication = captureAccountSettingsBootstrapIncumbent();
  const initialIncumbent = readIncumbent();
  const incumbentUsesDifferentKeys = initialIncumbent.snapshot?.scopeKey === scopeKey
    && initialIncumbent.snapshot !== getActiveAccountSettingsSnapshot()
    && !sameAccountSettingsReadCustody(initialIncumbent.snapshot, custody);
  type PublishedAccountSettingsContext = Readonly<{
    context: AccountSettingsContext;
    didCommit: boolean;
    snapshot: NonNullable<ReturnType<typeof getActiveAccountSettingsSnapshot>>;
    lifetimeToken: number;
    lifetimeEpoch: number;
  }>;
  const currentPublicationForScope = (): PublishedAccountSettingsContext | null => {
    const { snapshot: active, lifetimeToken, lifetimeEpoch } = readCurrentPublication();
    if (!active || active.scopeKey !== scopeKey
      || !sameAccountSettingsReadCustody(active, custody)) return null;
    return {
      context: contextFromActiveSnapshot(active),
      didCommit: false,
      snapshot: active,
      lifetimeToken,
      lifetimeEpoch,
    };
  };
  const applyPublicationSideEffects = (
    publication: PublishedAccountSettingsContext,
  ): PublishedAccountSettingsContext => {
    if (!activeSnapshotPublicationIsCurrent(publication)) {
      throw createAccountSettingsScopeChangedError(
        'bootstrap_side_effects_before',
        'The active account changed before Settings bootstrap side effects could be applied.',
      );
    }
    deps.applySideEffects({
      settings: publication.context.settings,
      agentId: params.agentId,
      backendTarget: params.backendTarget,
      source: publication.context.source,
      settingsVersion: publication.context.settingsVersion,
      loadedAtMs: publication.context.loadedAtMs,
    });
    if (!activeSnapshotPublicationIsCurrent(publication)) {
      throw createAccountSettingsScopeChangedError(
        'bootstrap_side_effects_after',
        'The active account changed while Settings bootstrap side effects were applied.',
      );
    }
    rememberInMemoryAccountSettingsContext(
      scopeKey,
      publication.context,
      publication.lifetimeToken,
      publication.snapshot,
    );
    return publication;
  };
  const publishContext = (
    candidate: AccountSettingsContext,
    start = initialIncumbent,
    openedEncryptedNetworkContent = false,
  ): PublishedAccountSettingsContext => {
    if (params.publication === 'invocation') {
      if (params.shouldCommit?.() === false) {
        throw createAccountSettingsLiveApplyError('ACCOUNT_SETTINGS_SOURCE_STALE', 'Requester policy admission is no longer current.');
      }
      const context = { ...candidate, scopeKey };
      return { context, didCommit: false, snapshot: context,
        lifetimeToken: start.lifetimeToken, lifetimeEpoch: start.lifetimeEpoch };
    }
    if (params.shouldCommit?.() === false) {
      throw createAccountSettingsLiveApplyError(
        'ACCOUNT_SETTINGS_SOURCE_STALE',
        'The Account Settings publication lifetime ended before Settings bootstrap could be committed.',
      );
    }
    const { snapshot: activeBeforeCommit, lifetimeToken: lifetimeBeforeCommit, lifetimeEpoch: epochBeforeCommit } = readIncumbent();
    const { snapshot: activeAtBootstrapStart, lifetimeToken: activeLifetimeTokenAtBootstrapStart, lifetimeEpoch: epochAtBootstrapStart } = start;
    const firstSameScopePublication = isFirstActiveAccountSettingsSnapshotPublication({
      activeAtStart: activeAtBootstrapStart, active: activeBeforeCommit,
      activeLifetimeTokenAtStart: activeLifetimeTokenAtBootstrapStart, activeLifetimeToken: lifetimeBeforeCommit,
      activeLifetimeEpochAtStart: epochAtBootstrapStart, activeLifetimeEpoch: epochBeforeCommit,
      scopeKey, ...custody,
    });
    if (lifetimeBeforeCommit !== activeLifetimeTokenAtBootstrapStart && !firstSameScopePublication) {
      const currentPublication = currentPublicationForScope();
      if (!currentPublication) {
        throw createAccountSettingsScopeChangedError(
          'bootstrap_lifetime_before_commit',
          'The active account lifetime changed before Settings bootstrap could be committed.',
        );
      }
      if (!shouldTreatVersionAsFresh(currentPublication.context.settingsVersion, minSettingsVersion)) {
        throw new AccountSettingsStaleError();
      }
      return applyPublicationSideEffects(currentPublication);
    }
    // Refreshing the captured incumbent's preferences does not change its
    // Account and cannot veto an explicit bootstrap into the requested scope.
    if (
      activeBeforeCommit !== activeAtBootstrapStart
      && ((activeBeforeCommit?.scopeKey !== scopeKey
          && (!activeBeforeCommit?.scopeKey || activeBeforeCommit.scopeKey !== activeAtBootstrapStart?.scopeKey))
        || settingsKeyMaterialChangedDuringRead(activeAtBootstrapStart, activeBeforeCommit, custody))
    ) {
      throw createAccountSettingsScopeChangedError(
        'bootstrap_scope_before_commit',
        'The active account changed before Settings bootstrap could be committed.',
      );
    }
    const committed = commitActiveAccountSettingsSnapshot({
      source: candidate.source,
      settings: candidate.settings,
      ...(candidate.rawSettings ? { rawSettings: candidate.rawSettings } : {}),
      settingsVersion: candidate.settingsVersion,
      loadedAtMs: candidate.loadedAtMs,
      ...custody,
      scopeKey,
    }, openedEncryptedNetworkContent);
    if (!sameAccountSettingsReadCustody(committed.snapshot, custody)) {
      throw createAccountSettingsScopeChangedError(
        'bootstrap_custody_after_commit',
        'The current Account Settings require different encryption material.',
      );
    }
    const context = contextFromActiveSnapshot(committed.snapshot);
    if (!shouldTreatVersionAsFresh(context.settingsVersion, minSettingsVersion)) {
      throw new AccountSettingsStaleError();
    }
    const { lifetimeToken, lifetimeEpoch } = readCurrentPublication();
    return applyPublicationSideEffects({
      context,
      didCommit: committed.didCommit,
      snapshot: committed.snapshot,
      lifetimeToken,
      lifetimeEpoch,
    });
  };

  if (modeFromEnv === 'never') {
    if (minSettingsVersion !== null && minSettingsVersion > 0) {
      throw new AccountSettingsStaleError();
    }
    const settings = accountSettingsParse({});
    const ctx: AccountSettingsContext = {
      source: 'none',
      settings,
      rawSettings: {},
      settingsVersion: 0,
      loadedAtMs: nowMs,
      ...custody,
      whenRefreshed: null,
    };
    return publishContext(ctx).context;
  }

  const active = getActiveAccountSettingsSnapshot();
  const activeLifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const inMemory = inMemoryByScopeKey.get(scopeKey);
  const inMemoryIsCurrent = inMemory?.lifetimeToken === activeLifetimeToken
    && active !== null && sameSettingsPublication(inMemory.snapshot, active);
  const existing = active?.scopeKey === scopeKey
    ? contextFromActiveSnapshot(active)
    : null;
  const backoff = refreshBackoffByScopeKey.get(scopeKey);
  if (
    refresh === 'auto'
    && canReuseHomeProjection
    && existing
    // A failed read publishes its fallback as active. That is no answer for a caller that accepts none, and none after the pause.
    && (existing.source === 'network' || params.allowCacheFallback !== false && (!backoff || nowMs < backoff.nextAttemptAtMs))
    && sameAccountSettingsReadCustody(existing, custody)
    && shouldTreatCacheAsFresh({ version: 2, cachedAt: inMemoryIsCurrent ? inMemory.validatedAtMs : existing.loadedAtMs,
      settingsContent: null, settingsVersion: existing.settingsVersion }, nowMs, ttlMs)
    && shouldTreatVersionAsFresh(existing.settingsVersion, minSettingsVersion)
  ) {
    const currentPublication = currentPublicationForScope();
    if (!currentPublication) {
      throw createAccountSettingsScopeChangedError(
        'bootstrap_reuse',
        'The active account changed before fresh Settings could be reused.',
      );
    }
    return params.publication === 'invocation'
      ? currentPublication.context
      : applyPublicationSideEffects(currentPublication).context;
  }

  const readCache = canReuseHomeProjection && !incumbentUsesDifferentKeys
    ? await observePhase('cache_read', () => deps.readCache(cachePath))
    : null;
  const cache =
    readCache?.version === 2 && readCache.settingsContent?.t === 'plain'
      ? null
      : readCache;

  const cacheContent: AccountSettingsContentEnvelope | null = cache?.version === 2
    ? cache.settingsContent
    : cache?.settingsCiphertext ? { t: 'encrypted', c: cache.settingsCiphertext } : null;
  const { expectedAccountEncryptionMode } = params;
  // Retained keys still open history. Only active custody permits reusing an
  // encrypted projection as current Settings without Home.
  const staleCache = cacheContent?.t === 'encrypted'
    && (expectedAccountEncryptionMode === 'plain' || readAccountE2eeCustody(params.credentials) !== 'active');

  const parseFromContent = async (content: AccountSettingsContentEnvelope | null): Promise<Readonly<{
    rawSettings: Readonly<Record<string, unknown>>;
    settings: AccountSettings;
  }>> => {
    const parseSettings = (raw: Readonly<Record<string, unknown>>): AccountSettings => {
      // Reuse only the current Account owner's already-admitted projection.
      // Fresh HTTP/decryption and publication still run; changed raw content or
      // a different Account/Home scope must go through the canonical parser.
      const { snapshot: active } = readIncumbent();
      return active?.scopeKey === scopeKey && active.rawSettings !== undefined
        && sameAccountSettingsReadCustody(active, custody)
        && isDeepStrictEqual(active.rawSettings, raw)
        ? active.settings
        : parseBootstrapAccountSettings(raw);
    };
    if (content && expectedAccountEncryptionMode
      && (expectedAccountEncryptionMode === 'plain' ? content.t !== 'plain' : content.t !== 'encrypted')) {
      throw new AccountSettingsContentInvalidError(new Error('account_settings_mode_mismatch'));
    }
    if (!content) {
      const rawSettings = {};
      return {
        rawSettings,
        settings: parseSettings(rawSettings),
      };
    }
    if (content.t === 'plain') {
      const rawSettings = readRawAccountSettingsObject(content.v);
      const settings = parseSettings(rawSettings);
      assertAccountEncryptionModeAllowedByEffectiveClientRequirement('plain', settings);
      return {
        rawSettings,
        settings,
      };
    }
    const ciphertext = typeof content.c === 'string' ? content.c : '';
    const encryptionCredentials = requireAccountSettingsEncryptionCredentials(params.credentials);
    const decrypted = await deps.decryptCiphertext({ credentials: encryptionCredentials, ciphertext });
    if (!decrypted) {
      throw createAccountSettingsLiveApplyError(
        'ACCOUNT_SETTINGS_DECRYPT_FAILED',
        'The account settings payload could not be decrypted.',
      );
    }
    return {
      rawSettings: decrypted,
      settings: parseSettings(decrypted),
    };
  };

  const useCache = async (): Promise<PublishedAccountSettingsContext> => {
    params.signal?.throwIfAborted();
    const parsed = await parseFromContent(cacheContent);
    const settingsVersion = cache?.settingsVersion ?? 0;
    const ctx: AccountSettingsContext = {
      source: cache ? 'cache' : 'none',
      settings: parsed.settings,
      rawSettings: parsed.rawSettings,
      settingsVersion,
      loadedAtMs: nowMs,
      ...custody,
      whenRefreshed: null,
    };
    const publication = publishContext(ctx);
    if (params.publication !== 'invocation' && cache?.settingsVersion === publication.context.settingsVersion
      && activeSnapshotPublicationIsCurrent(publication)) {
      rememberInMemoryAccountSettingsContext(scopeKey, publication.context, publication.lifetimeToken,
        publication.snapshot, cache.cachedAt);
    }
    return publication;
  };

  const fetchAndParse = async (signal?: AbortSignal): Promise<RequesterSettingsRead> => {
    signal?.throwIfAborted();
    const fetched = await observePhase('network_read', () => deps.fetchFromServer({ credentials: params.credentials, signal }));
    signal?.throwIfAborted();
    const settingsVersion = typeof fetched.settingsVersion === 'number' ? fetched.settingsVersion : 0;
    const settingsContent: AccountSettingsContentEnvelope | null =
      'settingsContent' in fetched
        ? (fetched.settingsContent ?? null)
        : (fetched.settingsCiphertext ? { t: 'encrypted', c: fetched.settingsCiphertext } : null);
    const parsed = await observePhase('content_parse', () => parseFromContent(settingsContent));
    signal?.throwIfAborted();
    return { settingsContent, settingsVersion, parsed };
  };

  const readRequesterSettings = async (): Promise<RequesterSettingsRead> => {
    params.signal?.throwIfAborted();
    // Signed Action authorization and injected transports have distinct read
    // authority; they cannot borrow an ordinary bearer request's result.
    if (params.resolveAuthorizationHeaders || params.deps?.fetchFromServer || params.deps?.decryptCiphertext) {
      return fetchAndParse(params.signal);
    }
    const readKey = createHash('sha256').update(JSON.stringify([
      scopeKey, resolveAccountSettingsHttpBaseUrl(), params.credentials.token,
      custody.settingsCurrentContentFingerprint ?? null,
      custody.settingsSecretsReadKeys.map(key => Buffer.from(key).toString('base64')),
      expectedAccountEncryptionMode ?? null,
    ])).digest('hex');
    let flight = requesterSettingsReads.get(readKey);
    if (!flight) {
      const controller = new AbortController();
      const pending = fetchAndParse(controller.signal).finally(() => {
        if (requesterSettingsReads.get(readKey)?.pending === pending) requesterSettingsReads.delete(readKey);
      });
      flight = { pending, controller, readers: 0 };
      requesterSettingsReads.set(readKey, flight);
    }
    flight.readers++;
    try {
      return await (params.signal ? waitForAccountEncryptionObservation(flight.pending, params.signal) : flight.pending);
    } finally {
      if (--flight.readers === 0 && requesterSettingsReads.get(readKey) === flight) {
        requesterSettingsReads.delete(readKey);
        flight.controller.abort();
      }
    }
  };

  const fetchAndPersist = async (start = initialIncumbent): Promise<AccountSettingsContext> => {
    const isCurrentInvocationCacheScope = () => !params.signal?.aborted && params.shouldCommit?.() !== false
      && requestOrigin === normalizeServerHttpBaseUrl(configuration.apiServerUrl)
      && deps.resolveCachePath(params.credentials) === cachePath;
    const { settingsContent, settingsVersion, parsed } = await readAfterHomeReconnect(params.homeConnection, params.signal,
      () => params.publication === 'invocation' ? readRequesterSettings() : fetchAndParse(params.signal));
    // Admit against this caller's custody after any shared requester read.
    if (settingsContent?.t === 'plain' && expectedAccountEncryptionMode === undefined) {
      await admitCliReportedAccountMode('plain', params.credentials);
    }
    params.signal?.throwIfAborted();
    const candidate: AccountSettingsContext = {
      source: 'network',
      settings: parsed.settings,
      rawSettings: parsed.rawSettings,
      settingsVersion,
      loadedAtMs: nowMs,
      ...custody,
      whenRefreshed: null,
    };
    if (!shouldTreatVersionAsFresh(candidate.settingsVersion, minSettingsVersion)) {
      throw new AccountSettingsStaleError();
    }
    refreshBackoffByScopeKey.delete(scopeKey);
    const recordPublication = beginPhase('publication');
    let publication: ReturnType<typeof publishContext>;
    try {
      publication = publishContext(candidate, start, settingsContent?.t === 'encrypted');
      recordPublication('completed');
    } catch (error) {
      recordPublication('failed');
      throw error;
    }
    if (!publication.didCommit && publication.context.settingsVersion > candidate.settingsVersion) {
      return publication.context;
    }
    const isInvocation = params.publication === 'invocation';
    // A routine refresh may renew the exact configured Home's encrypted disk cache.
    // Forced policy reads and explicitly scoped authorization keep their own authority.
    if (isInvocation
      ? refresh === 'auto' && !params.resolveAuthorizationHeaders && settingsContent?.t === 'encrypted'
        && isCurrentInvocationCacheScope()
      : settingsContent?.t !== 'plain') {
      try {
        await observePhase('cache_write', () => deps.writeCache(cachePath, {
          version: 2,
          cachedAt: nowMs,
          settingsContent,
          settingsVersion,
        }, {
          shouldCommit: isInvocation ? isCurrentInvocationCacheScope : () => params.shouldCommit?.() !== false
            && activeSnapshotPublicationIsCurrent(publication),
        }));
      } catch (err) {
        logger.debug('[accountSettings] cache write failed; continuing without persistence', serializeAxiosErrorForLog(err));
      }
    }
    if (isInvocation) {
      params.signal?.throwIfAborted();
      if (params.shouldCommit?.() === false) {
        throw createAccountSettingsLiveApplyError('ACCOUNT_SETTINGS_SOURCE_STALE', 'Requester policy admission is no longer current.');
      }
      return publication.context;
    }
    const activeAfterWrite = getActiveAccountSettingsSnapshot();
    if (activeAfterWrite?.scopeKey === scopeKey && sameAccountSettingsReadCustody(activeAfterWrite, custody)) {
      const context = contextFromActiveSnapshot(activeAfterWrite);
      if (activeAfterWrite === publication.snapshot && activeAfterWrite.settingsVersion === settingsVersion
        && activeSnapshotPublicationIsCurrent(publication) && params.shouldCommit?.() !== false) {
        rememberInMemoryAccountSettingsContext(scopeKey, context, publication.lifetimeToken, activeAfterWrite, nowMs);
      }
      return context;
    }
    throw createAccountSettingsScopeChangedError(
      'bootstrap_cache_write',
      'The active account changed while Settings bootstrap was writing its cache.',
    );
  };

  const cacheFresh = cache
    ? shouldTreatCacheAsFresh(cache, nowMs, ttlMs) && shouldTreatVersionAsFresh(cache.settingsVersion, minSettingsVersion)
    : false;
  const shouldForceFetch = refresh === 'force';
  const refreshBackedOff = !shouldForceFetch && minSettingsVersion === null && params.allowCacheFallback !== false
    && backoff !== undefined && nowMs < backoff.nextAttemptAtMs;
  const logRefreshFailure = (message: string, err: unknown) => {
    const { consecutiveFailures, nextAttemptAtMs } = recordRefreshFailure(scopeKey, nowMs,
      err instanceof AccountSettingsV2RequestError ? err.retryAfterMs : undefined);
    logger.debug(message, { ...serializeAxiosErrorForLog(err), consecutiveFailures, retryInMs: nextAttemptAtMs - nowMs });
  };
  const effectiveMode = minSettingsVersion !== null || incumbentUsesDifferentKeys ? 'blocking' : mode;

  const cacheBeforeFetch = params.allowCacheFallback !== false && !incumbentUsesDifferentKeys
    && ((!shouldForceFetch && cacheFresh) || refreshBackedOff);

  if (effectiveMode === 'fast' && !staleCache) {
    const basePublication = await useCache();
    const base = basePublication.context;
    const needsRefresh = shouldForceFetch || !cacheFresh;
    if (!needsRefresh || refreshBackedOff) return base;

    // Fire refresh immediately; expose promise for long-running processes.
    // The cache publication establishes this Session's Account incumbent. Fence
    // the later refresh against that publication's lifetime.
    const whenRefreshed = fetchAndPersist(basePublication).catch(async (err) => {
      params.signal?.throwIfAborted();
      if (isClientE2eeRequiredError(err)) throw err;
      if (params.allowCacheFallback === false || minSettingsVersion !== null || isAccountSettingsContentUnavailableError(err)) {
        throw err;
      }
      logRefreshFailure('[accountSettings] background refresh failed; using cache', err);
      return base;
    });
    // Fast callers can keep the starting snapshot without observing its refresh.
    void whenRefreshed.catch(() => undefined);
    return { ...base, whenRefreshed };
  }

  // blocking mode
  if (cacheBeforeFetch && !staleCache) return (await useCache()).context;

  try {
    return await fetchAndPersist();
  } catch (err) {
    params.signal?.throwIfAborted();
    if (isClientE2eeRequiredError(err)) throw err;
    if (incumbentUsesDifferentKeys || params.allowCacheFallback === false || minSettingsVersion !== null
      || isAccountSettingsContentUnavailableError(err) || staleCache) {
      throw err;
    }
    logRefreshFailure('[accountSettings] fetch failed; falling back to cache', err);
    return (await useCache()).context;
  }
}

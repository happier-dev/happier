import { isAxiosError } from 'axios';
import axios from '@/api/client/credentialAxios';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { $ZodError } from 'zod/v4/core';
import { createActionExecuteFailureError, parseActionExecuteFailure, projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { AccountSettingsPersistedObject } from '@happier-dev/protocol/account/settings/accountSettingsPersistedObject';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { loadProviderConnectionsCatalogV1, providerConnectionsSourceNeedsCleanupV1 } from '@happier-dev/protocol/providers/connections/providerConnectionsCatalogV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema,
  ProviderConnectionsRowMutationV1Schema, ProviderConnectionsRowMutationResponseV1Schema,
  sealProviderConnectionsContentV1, listProviderConnectionsCatalogSavedSecretRefsV1, readRetainedProviderConnectionsCatalogV1,
  rewriteProviderConnectionsCatalogSavedSecretRefsV1,
  type ProviderConnectionsCatalogSnapshotV1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { createAuthenticationHttpStatusError, isAuthenticationStatus, readHomeRefusalCode, readHttpStatus, readServerRefusalCode } from '@/api/client/httpStatusError';
import { isRetryableAccountEncryptionCurrentnessError } from '@/api/client/accountEncryptionCurrentness';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { commitActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readAccountSettingsV2Raw, replaceAccountSettingsV2RawForOwnerCutover } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { normalizeCliAccountSettingsHistoryAfterTransfer } from '@/settings/accountSettings/accountSettingsHistoryNormalization';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { SavedSecretOperationAdmissionError } from '@/settings/secrets/savedSecretCatalogRead';
import { logger } from '@/ui/logger';

import { createProviderErrorV1, createSavedSecretProviderErrorV1 } from '@happier-dev/protocol/providers/errors';

/** A failed Saved Secret read, before any write. The Home's answer, or its silence, is not a decision about the selected key. */
export function projectProviderSavedSecretReadFailure(error: unknown): ActionExecuteFailure {
  // The credential transport already projected a signed request's refusal.
  const carried = parseActionExecuteFailure(error);
  if (carried) return { ...carried, effectAttempted: false };
  const httpStatus = readHttpStatus(error);
  if (httpStatus !== null || isAxiosError(error) || error instanceof $ZodError) {
    const body: unknown = isAxiosError(error) ? error.response?.data : undefined;
    const failureCause = projectActionFailureCauseV1(error, 'providers.connections.save');
    const scopeDenial = httpStatus === null ? null : readActionCredentialScopeDeniedHttpFailureV1(httpStatus, body);
    if (scopeDenial) return { failureCause, ...scopeDenial, effectAttempted: false };
    const refusal = isAuthenticationStatus(httpStatus) ? createAuthenticationHttpStatusError(httpStatus, 'not_authenticated', body).code : null;
    const errorCode = httpStatus === null ? error instanceof $ZodError ? 'home_invalid' : 'home_unreachable'
      : refusal ?? readHomeRefusalCode(error) ?? readServerRefusalCode(body) ?? 'home_unknown';
    return { ok: false, errorCode, error: errorCode, effectAttempted: false,
      ...(httpStatus === null ? {} : { details: { httpStatus } }), failureCause };
  }
  const details = createSavedSecretProviderErrorV1(error instanceof SavedSecretOperationAdmissionError
    ? error.reason : 'reference_unavailable');
  return { ok: false, errorCode: details.code, error: details.code, effectAttempted: false, details };
}

type CatalogReadPhase = 'admission_currentness' | 'account_currentness' | 'storage_currentness' | 'row' | 'source' | 'history';

/** Single-pass raw Settings capture shared only within one Account's migration/read pass. */
export type ProviderCatalogObservedSourceSnapshot = Readonly<{
  raw: AccountSettingsPersistedObject;
  version: number;
  envelopeKind: 'plain' | 'encrypted';
  mode: 'plain' | 'e2ee';
  material: Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>['material'];
  writePolicy: Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>['admittedWritePolicy'];
}>;

export function projectProviderCatalogReadFailure(error: unknown, signal?: AbortSignal):
  Extract<ProviderConnectionsCatalogSnapshotV1, { status: 'unavailable' }> {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return { status: 'unavailable', reason: signal?.aborted ? 'cancelled'
    : code === 'not_authenticated' || code === 'unauthorized' ? 'unauthorized'
    : code === 'scope-retired' || code === 'forbidden' || code === 'unsupported' || code === 'account-mode-mismatch' ? code
    : isRetryableAccountEncryptionCurrentnessError(error) ? 'unreachable'
    : code === 'account_storage_currentness_unavailable' || code === 'account_encryption_currentness_unavailable' ? 'encryption-material-unavailable'
    : error instanceof $ZodError ? 'invalid-stored-content' : 'unreachable' };
}

/** File-only catalog observations never serialize Account content or transport errors. */
export async function observeProviderCatalogPhase<T>(input: Readonly<{ catalogReadId: string; phase: CatalogReadPhase }>, work: () => Promise<T>): Promise<T> {
  const startedAt = performance.now();
  const record = (status: 'started' | 'completed' | 'failed') => logger.infoFile('[PROVIDER] Catalog phase', {
    ...input, status, durationMs: Math.round(performance.now() - startedAt),
  });
  record('started');
  try { const result = await work(); record('completed'); return result; }
  catch (error) { record('failed'); throw error; }
}

/** The daemon Account's existing lifetime owns both Home transport and admission. */
export function createCliProviderConnectionsStore(input: Readonly<{
  credentials: StoredCredentials; signal?: AbortSignal; isCredentialCurrent?(): boolean | Promise<boolean>;
}>) {
  const scopeKey = resolveAccountSettingsScopeKey(input.credentials);
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const isCredentialCurrent = input.isCredentialCurrent;
  return createCapturedStore({ ...input, scopeKey, serverHttpBaseUrl: resolveServerHttpBaseUrl(), assertCurrent: () => {
    input.signal?.throwIfAborted();
    if (getActiveAccountSettingsSnapshot()?.scopeKey !== scopeKey || getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken) retired();
  }, verifyCurrent: isCredentialCurrent ? async () => {
    if (!await isCredentialCurrent()) throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
  } : undefined });
}

/** An issued invocation owner never borrows the daemon's ambient Account. */
export function createCliProviderConnectionsStoreForOperation(input: Readonly<{ operationContext: SavedSecretOperationContextV1; signal?: AbortSignal }>) {
  const context = input.operationContext;
  const scopeKey = context.readSnapshot()?.scopeKey;
  if (!scopeKey) retired();
  return createCapturedStore({ ...input, credentials: context.credentials, scopeKey, serverHttpBaseUrl: context.serverHttpBaseUrl,
    assertCurrent: () => {
      input.signal?.throwIfAborted();
      if (context.readSnapshot()?.scopeKey !== scopeKey) retired();
    }, verifyCurrent: async () => { if (!await context.isCurrent(input.signal)) retired(); } });
}

function retired(): never { throw Object.assign(new Error('Captured Provider Account retired'), { code: 'scope-retired' }); }

/** Action admission can be cold even when its signed policy is already bound. */
export async function prepareCliProviderConnectionsStore(input: Readonly<{
  credentials: StoredCredentials; operationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal; isCredentialCurrent?(): boolean | Promise<boolean>;
}>) {
  if (input.operationContext) return createCliProviderConnectionsStoreForOperation({
    operationContext: input.operationContext, signal: input.signal,
  });
  if (!getActiveAccountSettingsSnapshot()) {
    const { bootstrapAccountSettingsContext } = await import('@/settings/accountSettings/bootstrapAccountSettingsContext');
    await bootstrapAccountSettingsContext({ credentials: input.credentials, mode: 'blocking', signal: input.signal });
  }
  return createCliProviderConnectionsStore(input);
}

/** An issuer opens only the Provider row in its already-admitted requester Account. */
export function readCliProviderConnectionsCatalogForInvocation(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  authorizationHeaders: Readonly<Record<string, string>>;
  storage: Pick<Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>, 'mode' | 'material' | 'readPredecessorHistory'>;
  signal?: AbortSignal;
}>): Promise<ProviderConnectionsCatalogSnapshotV1> {
  const { readCatalogRow } = createCapturedCatalogTransport({ ...input, assertCurrent: () => input.signal?.throwIfAborted() });
  return loadProviderConnectionsCatalogV1({ ...input.storage, signal: input.signal, readRow: readCatalogRow });
}

type CapturedCatalogTransport = Readonly<{
  credentials: StoredCredentials; serverHttpBaseUrl: string; signal?: AbortSignal;
  authorizationHeaders?: Readonly<Record<string, string>>;
  assertCurrent(): void; verifyCurrent?(): Promise<void>;
}>;

function createCapturedCatalogTransport(input: CapturedCatalogTransport) {
  const base = input.serverHttpBaseUrl.replace(/\/+$/, '');
  const catalogReadId = randomUUID();
  const observePhase = <T>(phase: CatalogReadPhase, work: () => Promise<T>) => observeProviderCatalogPhase({ catalogReadId, phase }, work);
  const verifyCurrent = async () => {
    input.assertCurrent();
    if (input.verifyCurrent) await observePhase('account_currentness', input.verifyCurrent);
    input.assertCurrent();
  };
  const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...input.authorizationHeaders,
    Authorization: `Bearer ${input.credentials.token}`,
    'Content-Type': 'application/json' };
  const request = async (path: string, body?: unknown): Promise<unknown> => {
    await verifyCurrent();
    const options = { headers, validateStatus: () => true, ...(input.signal ? { signal: input.signal } : {}) };
    const response = body === undefined ? await axios.get(`${base}${path}`, options)
      : await axios.post(`${base}${path}`, body, options).catch(() => {
        // A dispatched effect can already have committed. Never replay it blindly.
        throw Object.assign(new Error('Provider mutation outcome is unknown'), { code: 'outcome_unknown' });
      });
    if (body === undefined) await verifyCurrent();
    const failure: unknown = response.data;
    if (response.status === 503 && failure && typeof failure === 'object'
      && 'error' in failure && failure.error === 'database_transaction_conflict_exhausted') {
      // Only the transaction owner's confirmed rollback permits retry recovery.
      throw createProviderErrorV1('provider_catalog_unavailable');
    }
    if (response.status === 401) {
      throw createAuthenticationHttpStatusError(response.status, 'Happier server sign-in is required', response.data);
    }
    if (response.status < 200 || response.status >= 300 && response.status !== 409) throw Object.assign(
      new Error('Provider Account transport unavailable'), { code: response.status === 403 ? 'forbidden'
        : response.status === 404 ? 'unsupported' : 'unreachable' });
    return response.data as unknown;
  };
  const readRow = () => observePhase('row', async () => ProviderConnectionsRowReadResponseV1Schema.parse(await request(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)));
  const readCatalogRow = () => readRow().catch(error => projectProviderCatalogReadFailure(error, input.signal));
  return { base, headers, observePhase, request, verifyCurrent, readRow, readCatalogRow };
}

function createCapturedStore(input: CapturedCatalogTransport & Readonly<{
  scopeKey: string; operationContext?: SavedSecretOperationContextV1;
}>) {
  const { base, headers, observePhase, request, verifyCurrent, readRow, readCatalogRow } = createCapturedCatalogTransport(input);
  const readStorageContext = async (usage: 'identity' | 'fresh-authority' = 'fresh-authority') => {
    await verifyCurrent();
    const context = await observePhase('storage_currentness', () => resolveCliAccountContentStorageContext({ credentials: input.credentials, serverBaseUrl: base, usage,
      authorizationHeaders: headers, signal: input.signal, shouldContinue: () => { input.assertCurrent(); return true; } }));
    await verifyCurrent();
    return context;
  };
  const readSourceSnapshot = (admitted?: Awaited<ReturnType<typeof readStorageContext>>) => observePhase('source', async () => {
    const context = admitted ?? await readStorageContext();
    const source = await readAccountSettingsV2Raw({ credentials: input.credentials, signal: input.signal, deps: {
      resolveAccountSettingsWriteAuthority: async () => ({ mode: context.mode, writePolicy: context.admittedWritePolicy }),
      fetchSettings: async () => AccountSettingsV2GetResponseSchema.parse(await request('/v2/account/settings')),
    } });
    await verifyCurrent();
    return { ...source, material: context.material };
  });
  const mutateCatalog = async (value: Readonly<{ catalog: ProviderConnectionsCatalogV1; expectedRevision: number | 'absent';
    sourceSettingsVersion?: number; selectedMachineSavedSecretId?: string | null }>) => (async () => {
    const context = await readStorageContext();
    const { captureSavedSecretReferencesForOperation } = await import('@/settings/secrets/hydrateSavedSecretCatalog');
    const capture = await runWithServerHttpBaseUrl(base, () => captureSavedSecretReferencesForOperation({ expectedScopeKey: input.scopeKey,
      references: listProviderConnectionsCatalogSavedSecretRefsV1(value.catalog).map(ref => ref.secretId),
      canResolveResourceId: id => id === value.selectedMachineSavedSecretId,
      operationContext: input.operationContext, signal: input.signal })).catch(error => {
        if (input.signal?.aborted) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'cancelled', error: 'cancelled', effectAttempted: false });
        }
        throw createActionExecuteFailureError(projectProviderSavedSecretReadFailure(error));
      });
    await verifyCurrent();
    const admitted = await readStorageContext();
    if (admitted.mode !== context.mode) throw Object.assign(new Error('Provider Account mode changed'), { code: 'account-mode-mismatch' });
    const { referenceRemapping, ...proof } = capture;
    let catalog = value.catalog;
    for (const [id, ref] of Object.entries(referenceRemapping ?? {})) {
      catalog = rewriteProviderConnectionsCatalogSavedSecretRefsV1(catalog, id, ref);
    }
    const result = ProviderConnectionsRowMutationResponseV1Schema.safeParse(await request(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
      ProviderConnectionsRowMutationV1Schema.parse({ expectedRevision: value.expectedRevision,
        ...(value.sourceSettingsVersion === undefined ? {} : { sourceSettingsVersion: value.sourceSettingsVersion }),
        content: sealProviderConnectionsContentV1({ ...admitted, writePolicy: admitted.admittedWritePolicy, catalog }), ...proof })));
    if (!result.success) throw Object.assign(new Error('Provider mutation acknowledgement is invalid'), { code: 'outcome_unknown' });
    return result.data;
  })();
  const replaceSource = async (value: Readonly<{ raw: Readonly<Record<string, unknown>>; expectedVersion: number }>) => {
    const context = await readStorageContext();
    let response: ReturnType<typeof AccountSettingsV2UpdateResponseSchema.parse>;
    try { response = await replaceAccountSettingsV2RawForOwnerCutover({ credentials: input.credentials, ...value,
      envelopeKind: context.mode === 'plain' ? 'plain' : 'encrypted', signal: input.signal, deps: {
        resolveAccountSettingsWriteAuthority: async () => ({
          mode: context.mode,
          writePolicy: context.admittedWritePolicy,
        }),
        updateSettings: async mutation => AccountSettingsV2UpdateResponseSchema.parse(await request('/v2/account/settings', mutation)),
      } }); }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'outcome_unknown') return { status: 'outcomeUnknown' as const, lastKnownSettingsVersion: value.expectedVersion };
      throw error;
    }
    if (!response.success) return response.error === 'version-mismatch' ? { status: 'conflict' as const, currentSettingsVersion: response.currentVersion }
      : { status: 'rejected' as const };
    await verifyCurrent();
    const previous = input.operationContext ? input.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
    if (!previous) return { status: 'rejected' as const };
    const next = { ...previous, source: 'network' as const, settings: accountSettingsParse(value.raw), rawSettings: value.raw,
      settingsVersion: response.version };
    if (input.operationContext) {
      if (!await input.operationContext.replaceAccountSettings(next)) return { status: 'rejected' as const };
    } else commitActiveAccountSettingsSnapshot(next);
    return { status: 'applied' as const, settingsVersion: response.version };
  };
  /** Mutations require existing row authority and never initialize or clean a retained source. */
  const readCatalogForMutation = async (observedRow?: Awaited<ReturnType<typeof readRow>>) => (async () => {
    const context = await readStorageContext('identity');
    const catalog = await loadProviderConnectionsCatalogV1({ ...context, signal: input.signal,
      readRow: observedRow ? async () => observedRow : readCatalogRow });
    const admitted = await readStorageContext();
    await verifyCurrent();
    return admitted.mode === context.mode ? catalog : { status: 'unavailable' as const, reason: 'account-mode-mismatch' };
  })();
  const readCatalog = async (options?: Pick<Parameters<typeof loadProviderConnectionsCatalogV1>[0], 'onReadyBeforeCleanup' | 'hasPendingCleanup'>
    & Readonly<{
      sourceCleanupPending?: boolean;
      initialSourceSnapshot?: ProviderCatalogObservedSourceSnapshot | null;
      onObservedSourceSnapshot?: (source: ProviderCatalogObservedSourceSnapshot | null) => void;
    }>) => (async () => {
    const context = await readStorageContext('identity');
    const snapshot = input.operationContext ? input.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
    const previousCatalog = snapshot?.providerConnectionsCatalog;
    const sourceCleanupPending = options?.sourceCleanupPending === true
      || (previousCatalog?.status === 'ready' && previousCatalog.cleanup?.status === 'cleanup-pending');
    let reusableSource = options?.initialSourceSnapshot ?? null;
    let sourceMutated = false;
    const canReuseInitialSource = (
      candidate: ProviderCatalogObservedSourceSnapshot | null,
    ): candidate is ProviderCatalogObservedSourceSnapshot =>
      !sourceMutated && candidate !== null
      && candidate.mode === context.mode
      && (context.mode === 'plain') === (candidate.envelopeKind === 'plain')
      && isDeepStrictEqual(candidate.material, context.material);
    const reportObservedSource = (observed: ProviderCatalogObservedSourceSnapshot | null) => {
      options?.onObservedSourceSnapshot?.(sourceMutated ? null : observed);
    };
    const {
      sourceCleanupPending: _sourceCleanupPending,
      initialSourceSnapshot: _initialSourceSnapshot,
      onObservedSourceSnapshot: _onObservedSourceSnapshot,
      ...loadOptions
    } = options ?? {};
    const catalog = await loadProviderConnectionsCatalogV1({ ...context, signal: input.signal, readRow: readCatalogRow,
      ...loadOptions, onReadyBeforeCleanup: options?.onReadyBeforeCleanup ? async ready => {
      const admitted = await readStorageContext('identity');
      if (admitted.mode !== context.mode) throw Object.assign(new Error('Provider Account mode changed'), { code: 'account-mode-mismatch' });
      await verifyCurrent();
      await options.onReadyBeforeCleanup?.(ready);
    } : undefined, transfer: {
      sourceCleanupPending,
      needsSourceCleanup: () => providerConnectionsSourceNeedsCleanupV1({
        rawSettings: canReuseInitialSource(reusableSource) ? reusableSource.raw : snapshot?.rawSettings,
        cleanupPending: sourceCleanupPending,
      }),
      readSourceSnapshot: async purpose => {
        // The row and retained source share one read admission. Activation
        // and personal promotion still admit fresh authority.
        let source: ProviderCatalogObservedSourceSnapshot = canReuseInitialSource(reusableSource)
          ? { ...reusableSource, mode: context.mode, material: context.material, writePolicy: context.admittedWritePolicy }
          : await readSourceSnapshot(context);
        reusableSource = null;
        reportObservedSource(source);
        // Only actual personal bindings in this inactive source require S2 promotion.
        if (purpose === 'initialization') {
          const hasPersonalReferences = (catalog: ProviderConnectionsCatalogV1) =>
            listProviderConnectionsCatalogSavedSecretRefsV1(catalog)
              .some(reference => parseSavedSecretRefV1(reference.secretId).kind === 'personal');
          const retained = readRetainedProviderConnectionsCatalogV1(source.raw);
          if (retained.status === 'ready' && hasPersonalReferences(retained.catalog)) {
            sourceMutated = true;
            reportObservedSource(null);
            const { importLegacySavedSecretsForOperation } = await import('@/settings/secrets/hydrateSavedSecretCatalog');
            await (() => runWithServerHttpBaseUrl(base, () => importLegacySavedSecretsForOperation({ expectedScopeKey: input.scopeKey,
              refreshCatalog: true, operationContext: input.operationContext, signal: input.signal })))();
            source = await readSourceSnapshot();
            const normalized = readRetainedProviderConnectionsCatalogV1(source.raw);
            if (normalized.status === 'ready' && hasPersonalReferences(normalized.catalog)) {
              throw Object.assign(new Error('Provider SavedSecret import is pending'), { code: 'saved-secret-import-pending' });
            }
          }
        }
        return source;
      }, initializeCatalog: mutateCatalog, replaceSource: value => {
        sourceMutated = true;
        reusableSource = null;
        reportObservedSource(null);
        return replaceSource(value);
      },
      normalizeHistory: value => observePhase('history', () => normalizeCliAccountSettingsHistoryAfterTransfer({ credentials: input.credentials, serverBaseUrl: base,
        signal: input.signal, isCurrent: async () => { try { await verifyCurrent(); return true; } catch { return false; } },
        destinationAuthority: { activeTransferredRoots: value.activeTransferredRoots } })),
    } });
    const admitted = await readStorageContext('identity');
    await verifyCurrent();
    if (admitted.mode !== context.mode) {
      reportObservedSource(null);
      return { status: 'unavailable' as const, reason: 'account-mode-mismatch' };
    }
    return catalog;
  })();
  return { assertCurrent: input.assertCurrent, verifyCurrent, readRow, readStorageContext,
    readSourceSnapshot: () => readSourceSnapshot(), readCatalog,
    readCatalogForMutation, mutateCatalog };
}

import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import axios from '@/api/client/credentialAxios';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { randomBytes } from 'node:crypto';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { loadConnectedAccountCatalogV1, type ConnectedAccountCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRowReadResponseV1Schema,
  ConnectedAccountCatalogRowMutationV1Schema, ConnectedAccountCatalogRowMutationResponseV1Schema,
  sealConnectedAccountCatalogContentV1, listConnectedConfigurationCatalogSavedSecretRefsV1,
  type ConnectedAccountCatalogKeyV1, type ConnectedAccountCatalogRecordV1,
  type ConnectedAccountCatalogRowMutationV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { type SharedSavedSecretReferenceSelectionV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
  commitActiveAccountSettingsSnapshot, readConnectedAccountCatalogFromSnapshot,
  readPublishedConnectedAccountCatalog } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { accountSettingsWriteAuthorityFromStorage, readAccountSettingsV2Raw, replaceAccountSettingsV2RawForOwnerCutover } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { normalizeCliAccountSettingsHistoryAfterTransfer } from '@/settings/accountSettings/accountSettingsHistoryNormalization';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { readHomeGatewayPageError } from '@/api/client/httpStatusError';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { readWithCommandHomeWait } from '@/api/client/silentHomeWait';
import { runConnectedAccountBindingStage } from '@/daemon/connectedServices/purposeBindings/bindingDiagnostics';

const connectedAccountCatalogRowReadResponseV1Answer = answerReader(ConnectedAccountCatalogRowReadResponseV1Schema);
const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

type CatalogWrite = Readonly<{ record: ConnectedAccountCatalogRecordV1; expectedRevision: number | 'absent';
  selectedSecrets?: Readonly<Record<string, SharedSavedSecretReferenceSelectionV1>>;
  sourceSettingsVersion?: number; settingsMutation?: ConnectedAccountCatalogRowMutationV1['settingsMutation'] }>;

export function isConnectedAccountCatalogHomeConnectionLoss(error: unknown): boolean {
  const { kind } = classifyServerEndpointError(error, { allowMessageHeuristics: false });
  return kind === 'network' || kind === 'timeout';
}

/** Captured Home transport only. Protocol owns opening, absence admission and retained-source cutover. */
export function createCliConnectedAccountCatalogStore(input: Readonly<{
  credentials: StoredCredentials; signal?: AbortSignal; operationContext?: SavedSecretOperationContextV1;
  authorizeRequest?: (request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
}>) {
  const context = input.operationContext;
  const base = (context?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
  const scopeKey = context?.readSnapshot()?.scopeKey ?? resolveAccountSettingsScopeKey(input.credentials);
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const readSnapshot = () => context ? context.readSnapshot() : getActiveAccountSettingsSnapshot();
  const assertCurrent = () => {
    input.signal?.throwIfAborted();
    if (readSnapshot()?.scopeKey !== scopeKey || !context && getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken) {
      throw Object.assign(new Error('Captured Connected Account retired'), { code: 'scope-retired' });
    }
  };
  const verifyCurrent = async () => {
    assertCurrent();
    assertCurrent();
  };
  const compatibilityHeaders = buildCurrentAccountStoredContentCompatibilityHttpHeaders();
  const headersFor = (request: Readonly<{ method: string; path: string; body?: unknown }>) => {
    const authorization = input.authorizeRequest ? input.authorizeRequest(request) : { Authorization: `Bearer ${input.credentials.token}` };
    if (!authorization) throw Object.assign(new Error('Action authorization unavailable'), { code: 'unauthorized' });
    return { ...compatibilityHeaders, ...authorization, 'Content-Type': 'application/json' };
  };
  const request = async (path: string, body?: unknown): Promise<unknown> => {
    await verifyCurrent();
    assertCurrent();
    const method = body === undefined ? 'GET' : 'POST';
    const options = { headers: headersFor({ method, path, ...(body === undefined ? {} : { body }) }),
      ...(input.signal ? { signal: input.signal } : {}), validateStatus: () => true };
    const response = body === undefined
      ? await readWithCommandHomeWait(base, input, timeout => axios.get<unknown>(`${base}${path}`, { ...options, timeout }))
      : await axios.post<unknown>(`${base}${path}`, body, options).catch((cause: unknown) => {
        throw Object.assign(new Error('Connected Account mutation outcome is unknown'), { code: 'outcome_unknown', cause });
      });
    // A durable effect-only receipt survives retirement; private reads do not.
    if (body === undefined) { await verifyCurrent(); assertCurrent(); }
    if (response.status < 200 || response.status >= 300 && response.status !== 409) {
      const rollback = readHomeDomainConfirmedRollbackV1(response.status, response.data);
      if (body === undefined && !rollback) {
        const gatewayError = readHomeGatewayPageError(response.status, response.data);
        if (gatewayError) throw gatewayError;
      }
      throw Object.assign(new Error('Connected Account transport unavailable'), { code:
        rollback?.code ?? (body !== undefined && response.status >= 500 ? 'outcome_unknown'
          : response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
          : response.status === 404 ? 'unsupported' : 'unreachable') });
    }
    return response.data;
  };
  const readStorageContext = async (usage: 'identity' | 'fresh-authority' = 'fresh-authority') => {
    await verifyCurrent();
    assertCurrent();
    const storage = await runConnectedAccountBindingStage('account_currentness', () => resolveCliAccountContentStorageContext({ credentials: input.credentials, serverBaseUrl: base, usage,
      signal: input.signal, shouldContinue: () => { assertCurrent(); return true; },
      authorizationHeaders: headersFor({ method: 'GET', path: '/v1/account/encryption/currentness' }) }));
    await verifyCurrent();
    assertCurrent();
    return storage;
  };
  const readRow = async (key: ConnectedAccountCatalogKeyV1) => {
    const response = await request(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/${key}`);
    assertCurrent();
    return connectedAccountCatalogRowReadResponseV1Answer.parse(response);
  };
  const publishSource = async (raw: Readonly<Record<string, unknown>>, version: number,
    catalog?: Extract<ConnectedAccountCatalogSnapshotV1, { status: 'ready' }>) => {
    await verifyCurrent();
    assertCurrent();
    const snapshot = readSnapshot();
    if (!snapshot) return;
    const next = { ...snapshot, source: 'network' as const, settings: accountSettingsParse(raw), rawSettings: raw,
      settingsVersion: version, loadedAtMs: Date.now(), ...(catalog ? catalog.record.key === 'configurations'
        ? { connectedConfigurationCatalog: catalog } : { connectedPurposeCatalog: catalog } : {}) };
    if (context) await context.replaceAccountSettings(next);
    else commitActiveAccountSettingsSnapshot(next);
  };
  const readSourceSnapshot = async () => {
    const storage = await readStorageContext();
    const source = await readAccountSettingsV2Raw({ credentials: input.credentials, signal: input.signal, deps: {
      resolveAccountSettingsWriteAuthority: async () => accountSettingsWriteAuthorityFromStorage(storage),
      fetchSettings: async () => accountSettingsV2Answer.parse(await request('/v2/account/settings')),
    } });
    await publishSource(source.raw, source.version);
    assertCurrent();
    return { ...source, ...storage };
  };
  const writeRecord = async (value: CatalogWrite) => {
    const storage = await readStorageContext();
    const sourceSettingsVersion = value.sourceSettingsVersion
      ?? (value.record.key === 'purposes' && value.expectedRevision === 'absent' ? storage.settingsVersion : undefined);
    const references = value.record.key === 'configurations'
      ? [...new Set(listConnectedConfigurationCatalogSavedSecretRefsV1(value.record.value).map(reference => reference.secretId))] : [];
    const captured = references.length === 0 ? { referencedSavedSecretIds: [], savedSecretRevisions: [] }
      : await runWithServerHttpBaseUrl(base, async () => {
        const { captureSavedSecretReferencesForOperation } = await import('@/settings/secrets/hydrateSavedSecretCatalog');
        return captureSavedSecretReferencesForOperation({ expectedScopeKey: scopeKey, references,
          selectedSecrets: Object.values(value.selectedSecrets ?? {}),
          signal: input.signal, ...(context ? { operationContext: context } : {}) });
      });
    await verifyCurrent();
    assertCurrent();
    const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse({ expectedRevision: value.expectedRevision,
      content: sealConnectedAccountCatalogContentV1({ ...storage, writePolicy: storage.admittedWritePolicy, record: value.record }),
      ...captured, ...(sourceSettingsVersion === undefined ? {} : { sourceSettingsVersion }),
      ...(value.settingsMutation ? { settingsMutation: value.settingsMutation } : {}) });
    const result = ConnectedAccountCatalogRowMutationResponseV1Schema.parse(await request(
      `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/${value.record.key}`, mutation));
    return result.status === 'updated' ? { ...result, record: value.record } : result;
  };
  const readAdmittedCatalog = async (key: ConnectedAccountCatalogKeyV1) => {
    const opening = readStorageContext('identity');
    // A purpose row read with the same Account sign-in can overlap admission.
    // The catalog still opens its envelope under the admitted mode, then checks currentness.
    const purposeRow = key === 'purposes' && !input.authorizeRequest
      ? readRow(key).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }))
      : undefined;
    const storage = await opening.catch(async error => {
      if (!purposeRow || !isConnectedAccountCatalogHomeConnectionLoss(error)) throw error;
      // A purpose answer can arrive before the currentness connection fails.
      const row = await purposeRow;
      if (row.ok) return null;
      if (!isConnectedAccountCatalogHomeConnectionLoss(row.error)) throw row.error;
      throw error;
    });
    if (!storage) return { status: 'unavailable' as const, reason: 'unreachable' as const };
    const catalog = await loadConnectedAccountCatalogV1({ key, ...storage, signal: input.signal, readRow: async () => {
      if (!purposeRow) return readRow(key);
      const result = await purposeRow;
      if (!result.ok) throw result.error;
      return result.value;
    } });
    const current = await readStorageContext('identity').catch(error => {
      if (!isConnectedAccountCatalogHomeConnectionLoss(error)) throw error;
      return null;
    });
    await verifyCurrent();
    if (!current) return catalog.status === 'ready'
      ? { status: 'unavailable' as const, reason: 'unreachable' as const } : catalog;
    return current.mode === storage.mode ? catalog : { status: 'unavailable' as const, reason: 'account-mode-mismatch' as const };
  };
  const readCatalog = async (key: ConnectedAccountCatalogKeyV1,
    onReadyBeforeCleanup?: (catalog: Extract<ConnectedAccountCatalogSnapshotV1, { status: 'ready' }>) => Promise<void>,
    options?: Readonly<{ maintainSource?: false }>) => {
    if (key === 'purposes') return readAdmittedCatalog(key);
    const storage = await readStorageContext('identity');
    const previous = context ? readConnectedAccountCatalogFromSnapshot(context.readSnapshot(), key)
      : readPublishedConnectedAccountCatalog({ key, scopeKey });
    const catalog = await loadConnectedAccountCatalogV1({ key, ...storage, ...options, signal: input.signal, readRow: () => readRow(key),
      onReadyBeforeCleanup: async ready => {
        const admitted = await readStorageContext();
        if (admitted.mode !== storage.mode) throw Object.assign(new Error('Account mode changed'), { code: 'account-mode-mismatch' });
        await onReadyBeforeCleanup?.(ready);
      }, transfer: {
        sourceCleanupPending: previous.status === 'ready' && previous.cleanup?.status === 'cleanup-pending',
        readSourceSnapshot, initializeRecord: writeRecord,
        replaceSource: async value => {
          const current = await readStorageContext();
          if (current.mode !== storage.mode) return { status: 'rejected' };
          const result = await replaceAccountSettingsV2RawForOwnerCutover({ credentials: input.credentials, ...value,
            signal: input.signal, envelopeKind: current.mode === 'plain' ? 'plain' : 'encrypted', deps: {
              resolveAccountSettingsWriteAuthority: async () => accountSettingsWriteAuthorityFromStorage(current),
              updateSettings: async mutation => AccountSettingsV2UpdateResponseSchema.parse(await request('/v2/account/settings', mutation)),
            } });
          if (result.success) { await publishSource(value.raw, result.version); return { status: 'applied', settingsVersion: result.version }; }
          return result.error === 'version-mismatch' ? { status: 'conflict', currentSettingsVersion: result.currentVersion } : { status: 'rejected' };
        }, normalizeHistory: value => normalizeCliAccountSettingsHistoryAfterTransfer({ credentials: input.credentials,
          serverBaseUrl: base, signal: input.signal, isCurrent: async () => { try { await verifyCurrent(); return true; } catch { return false; } },
          ...(input.authorizeRequest ? { authorizeRequest: input.authorizeRequest } : {}),
          destinationAuthority: value }),
      } });
    await verifyCurrent();
    assertCurrent();
    return catalog;
  };
  return { serverHttpBaseUrl: base, assertCurrent, readSnapshot, readStorageContext, readRow, readCatalog, readAdmittedCatalog, writeRecord };
}

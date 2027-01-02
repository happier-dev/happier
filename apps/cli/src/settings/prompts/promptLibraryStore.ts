import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { readHomeStackSkillHeadersV1 } from '@happier-dev/protocol/prompts/library/skills/convertStackSkillEntriesV1';
import axios from '@/api/client/credentialAxios';
import { recordPromptPreparationFailure } from '@/agent/prompts/library/homeReadPreparationError';
import { loadPromptLibraryCatalogV1, readPromptLibraryCatalogRecordV1, type PromptLibraryCatalogSnapshotV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { applyRoleOverrideMutationV1, type RoleOverrideMutationV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowsListResponseV1Schema, PromptLibraryRowMutationV1Schema,
  PromptLibraryRowsInitializationV1Schema, PromptLibraryRowsInitializationResponseV1Schema,
  PromptLibraryRowMutationResponseV1Schema, PromptLibraryRowReadResponseV1Schema, sealPromptLibraryContentV1,
  type PromptLibraryCatalogKeyV1, type PromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { createHttpStatusError, readServerRefusalCode } from '@/api/client/httpStatusError';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { commitActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { accountSettingsWriteAuthorityFromStorage, parseSettingsFromContent, readAccountSettingsV2Raw, replaceAccountSettingsV2RawForOwnerCutover } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { classifyHomeDomainHttpMutationFailureV1, readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { retainLegacyRoleArtifactsV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { normalizeCliAccountSettingsHistoryAfterTransfer } from '@/settings/accountSettings/accountSettingsHistoryNormalization';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { resolveCliHomeTarget } from '@/server/homeTarget';
import { captureSavedSecretReferencesForOperation } from "@/settings/secrets/savedSecretCatalogRead";
import { listSavedSecretReferenceCatalogRefsV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ArtifactFolderActionPortV1 } from '@happier-dev/protocol/prompts/library/promptFolderActionsV1';

import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';

const promptRowsListAnswer = answerReader(PromptLibraryRowsListResponseV1Schema);
const promptRowReadAnswer = answerReader(PromptLibraryRowReadResponseV1Schema);
const promptRowMutationAnswer = answerReader(PromptLibraryRowMutationResponseV1Schema);
const promptRowsInitializationAnswer = answerReader(PromptLibraryRowsInitializationResponseV1Schema);
const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

/** Captures the incumbent Home/Account/key lifetime, without a parallel Settings publication. */
export function createCliPromptLibraryStore(input: Readonly<{
  credentials: StoredCredentials; signal?: AbortSignal; operationContext?: SavedSecretOperationContextV1;
}>) {
  const operation = input.operationContext;
  const base = (operation?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
  const scopeKey = runWithServerHttpBaseUrl(base, () => resolveAccountSettingsScopeKey(input.credentials));
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  // Finite CLI operations own captured credentials even before Settings warms.
  // Only a store borrowing an incumbent publication inherits that lifetime;
  // later publication cannot retire or retarget a cold credential-bound store.
  const usesActiveSnapshot = !operation && getActiveAccountSettingsSnapshot() !== null;
  const readSnapshot = () => operation ? operation.readSnapshot() : getActiveAccountSettingsSnapshot();
  const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${input.credentials.token}`,
    'Content-Type': 'application/json' };
  const assertCurrent = () => {
    input.signal?.throwIfAborted();
    if (operation ? operation.readSnapshot()?.scopeKey !== scopeKey
      || operation.credentials.token !== input.credentials.token
      : usesActiveSnapshot && (getActiveAccountSettingsSnapshot()?.scopeKey !== scopeKey
        || getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken)) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'scope-retired', error: 'Captured Prompt library Account retired' });
    }
  };
  const assertCredentialCurrent = async () => {
    assertCurrent();
    if (operation && !await operation.isCurrent(input.signal)) {
      throw Object.assign(new Error('Captured Prompt library Account retired'), { code: 'scope-retired' });
    }
    assertCurrent();
  };
  const publishObservedSource = async (raw: Readonly<Record<string, unknown>>, version: number): Promise<void> => {
    const incumbent = readSnapshot();
    // A network read or durable cleanup receipt advances the existing Settings
    // owner, never a retired Account lifetime or an already newer winner.
    if (incumbent?.scopeKey !== scopeKey || (!operation && (!usesActiveSnapshot
      || getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken))) return;
    const next = { ...incumbent, source: 'network' as const, rawSettings: raw,
      settings: accountSettingsParse(raw), settingsVersion: version, loadedAtMs: Date.now() };
    if (operation) await operation.replaceAccountSettings(next);
    else commitActiveAccountSettingsSnapshot(next);
  };
  const requestResponse = async (path: string, body?: unknown): Promise<Readonly<{ status: number; data: unknown }>> => {
    await assertCredentialCurrent();
    const options = { headers, ...(input.signal ? { signal: input.signal } : {}), validateStatus: () => true };
    const response = body === undefined ? await axios.get(`${base}${path}`, options) : await axios.post(`${base}${path}`, body, options).catch((error: unknown) => {
      throw Object.assign(new Error('Prompt library mutation transport failed'), { code: classifyHomeDomainHttpMutationFailureV1({
        error, issued: true, aborted: input.signal?.aborted === true,
      }), cause: error });
    });
    if (body === undefined) await assertCredentialCurrent();
    if (response.status < 200 || response.status >= 300 && response.status !== 409) {
      const rollback = readHomeDomainConfirmedRollbackV1(response.status, response.data);
      throw Object.assign(new Error('Prompt library Account transport unavailable'), { code:
        rollback?.code ?? (body !== undefined && response.status >= 500 ? 'outcome_unknown'
          : response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
          : response.status === 404 ? 'unsupported' : 'unreachable'),
        cause: createHttpStatusError(response.status, 'prompt_library_read_unavailable', undefined, readServerRefusalCode(response.data)) });
    }
    return { status: response.status, data: response.data as unknown };
  };
  const request = async (path: string, body?: unknown): Promise<unknown> => (await requestResponse(path, body)).data;
  const readStorageContext = async (usage: 'identity' | 'fresh-authority' = 'fresh-authority') => {
    await assertCredentialCurrent();
    const context = await resolveCliAccountContentStorageContext({ credentials: input.credentials, serverBaseUrl: base, usage,
      signal: input.signal, shouldContinue: () => { assertCurrent(); return true; }, authorizationHeaders: headers }).catch(error => {
      recordPromptPreparationFailure('prompt-library.storage', error);
      throw error;
    });
    await assertCredentialCurrent();
    return context;
  };
  const readRows = async (): Promise<ReturnType<typeof PromptLibraryRowsListResponseV1Schema.parse>> => {
    try { return promptRowsListAnswer.parse(await request(PROMPT_LIBRARY_ROWS_ROUTE_V1)); }
    catch (error) { recordPromptPreparationFailure('prompt-library.read', error); throw error; }
  };
  const preparePromptLibraryCatalog = async (onReady?: (catalog: PromptLibraryCatalogSnapshotV1) => void | Promise<void>,
    options?: Readonly<{ maintainSource?: false }>) => {
    // Finite launch reads can receive the stored envelopes while Account
    // currentness is in flight. Opening still requires the resolved mode.
    // Retry reads after a transfer must go back to Home for the winning rows.
    const openingContext = readStorageContext('identity');
    let openingRows = options?.maintainSource === false ? readRows() : undefined;
    // The opening context can refuse before the catalog consumes the row response.
    void openingRows?.catch(() => undefined);
    const context = await openingContext;
    const catalog = await loadPromptLibraryCatalogV1({ ...context, signal: input.signal, ...options,
      ...(options?.maintainSource === false ? { deferEmptyInitialization: true } : {}),
      readRows: () => {
        const first = openingRows;
        openingRows = undefined;
        return first ?? readRows();
      },
      skillMigration: {
        writeRecord: value => (() => writeRecord(value))(),
        readArtifactHeaders: refs => runWithServerHttpBaseUrl(base, () => {
          let capturedHomeId: Promise<string | null | undefined> | undefined;
          return readHomeStackSkillHeadersV1(refs, async serverId => {
            if (serverId === base) return true;
            const id = await (capturedHomeId ??= Promise.resolve(input.credentials.requesterSessionCredentialScope?.serverId
              ?? resolveCliHomeTarget({ kind: 'saved_profile', profileRef: base }).then(target => target.profileId)));
            return !!id && await isServerProfileHomeIdentity(id, serverId);
          }, async ids => {
            await assertCredentialCurrent();
            const headers = await createCredentialedAccountArtifactStore(input.credentials).readHeaders(ids,
              { signal: input.signal, prepareRecipients: false });
            await assertCredentialCurrent();
            return headers;
          });
        }),
      },
      ...(onReady ? { onReadyBeforeCleanup: async (catalog: PromptLibraryCatalogSnapshotV1) => (async () => {
        const admitted = await readStorageContext('identity');
        assertCurrent();
        if (admitted.mode !== context.mode) throw Object.assign(new Error('Account mode changed'), { code: 'account-mode-mismatch' });
        await onReady(catalog);
      })() } : {}),
      transfer: {
        readSourceSnapshot: () => (readSourceSnapshot)(),
        initializeRecords: value => (() => initializeRecords(value))(),
        replaceSource: async value => (async () => {
          const current = await readStorageContext();
          if (current.mode !== context.mode) throw Object.assign(new Error('Account mode changed'), { code: 'account-mode-mismatch' });
          const response = await replaceAccountSettingsV2RawForOwnerCutover({ credentials: input.credentials,
            signal: input.signal, raw: value.raw, expectedVersion: value.expectedVersion,
            envelopeKind: context.mode === 'plain' ? 'plain' : 'encrypted', deps: {
              resolveAccountSettingsWriteAuthority: async () => ({
                mode: current.mode,
                writePolicy: current.admittedWritePolicy,
              }),
              updateSettings: async mutation => AccountSettingsV2UpdateResponseSchema.parse(await request('/v2/account/settings', mutation)),
            } });
          if (response.success) await publishObservedSource(value.raw, response.version);
          await assertCredentialCurrent();
          return response.success ? { status: 'applied', settingsVersion: response.version }
            : response.error === 'version-mismatch' ? { status: 'conflict', currentSettingsVersion: response.currentVersion }
              : { status: 'rejected' };
        })(),
        retainLegacyRoleArtifacts: raw => (() => runWithServerHttpBaseUrl(base, async () => {
          assertCurrent();
          const accountId = readAccountIdFromToken(input.credentials.token);
          if (!accountId) throw new Error('Account identity unavailable');
          const artifacts = createCredentialedAccountArtifactStore(input.credentials);
          const receipts = await retainLegacyRoleArtifactsV1({ rawSettings: raw, accountId, signal: input.signal, artifactStore: {
            ...artifacts,
            read: async (...args) => { await assertCredentialCurrent(); const result = await artifacts.read(...args); await assertCredentialCurrent(); return result; },
            create: async value => { await assertCredentialCurrent(); return await artifacts.create(value); },
          } });
          assertCurrent();
          return receipts;
        }))(),
        normalizeHistory: value => normalizeCliAccountSettingsHistoryAfterTransfer({
          credentials: input.credentials,
          serverBaseUrl: base,
          isCurrent: async () => { try { await assertCredentialCurrent(); return true; } catch { return false; } },
          ...(input.signal ? { signal: input.signal } : {}),
          destinationAuthority: value,
        }),
      } });
    return { context, catalog };
  };
  const publishSelectedSkillRules = async (catalog: PromptLibraryCatalogSnapshotV1,
    launchRead: (() => boolean) | undefined) => {
    if (!launchRead?.() || !operation) return;
    const snapshot = operation.readSnapshot();
    if (snapshot) await operation.commitPromptLibraryCatalog({ expectedSettingsVersion: snapshot.settingsVersion, catalog, launchReads: { skillRules: launchRead } });
  };
  const readPromptLibraryCatalog = async (onReady?: Parameters<typeof preparePromptLibraryCatalog>[0],
    options?: Readonly<{ maintainSource?: false; demandKey?: 'skill-rules' }>) => {
    const { demandKey, ...preparationOptions } = options ?? {};
    const launchRead = demandKey && operation?.captureLaunchCatalogRead?.('skillRules');
    // Only reads share requester evidence. Every transfer/migration callback
    // above that can publish or mutate leaves preparation before its fences.
    const { context, catalog } = await (() => preparePromptLibraryCatalog(onReady, preparationOptions))();
    const admitted = await readStorageContext('identity');
    assertCurrent();
    const observed = admitted.mode === context.mode ? catalog : { status: 'unavailable' as const, reason: 'account-mode-mismatch' as const };
    await publishSelectedSkillRules(observed, launchRead);
    return observed;
  };
  const readSourceSnapshot = async () => {
    const context = await readStorageContext('identity');
    const source = await readAccountSettingsV2Raw({ credentials: input.credentials, signal: input.signal, deps: {
      resolveAccountSettingsWriteAuthority: async () => accountSettingsWriteAuthorityFromStorage(context),
      fetchSettings: async () => accountSettingsV2Answer.parse(await request('/v2/account/settings')),
    } });
    assertCurrent();
    await publishObservedSource(source.raw, source.version);
    return { ...source, ...context };
  };
  const sealRecord = async (context: Awaited<ReturnType<typeof readStorageContext>>, record: PromptLibraryRecordV1) => {
      const references=record.key==='registry-sources'?listSavedSecretReferenceCatalogRefsV1({profileRecords:[],registrySources:record.value}).map(ref=>ref.secretId):[];
      const proofs=references.length?await runWithServerHttpBaseUrl(base,()=>captureSavedSecretReferencesForOperation({expectedScopeKey:scopeKey,
        references:references.filter(ref=>parseSavedSecretRefV1(ref).kind==='shared_resource'),operationContext:operation,signal:input.signal})):null;
      return { content: sealPromptLibraryContentV1({ ...context, writePolicy: context.admittedWritePolicy, record }),
        ...(proofs?{referencedSavedSecretIds:references,savedSecretRevisions:proofs.savedSecretRevisions}:{}) };
  };
  const writeRecord = async (value: Readonly<{ record: PromptLibraryRecordV1; expectedRevision: number | 'absent'; sourceSettingsVersion?: number }>) => {
      const context = await readStorageContext();
      if (value.expectedRevision === 'absent' && value.sourceSettingsVersion === undefined) throw new Error('source-currentness-unavailable');
      const sealed = await sealRecord(context, value.record);
      await assertCredentialCurrent();
      const mutation = PromptLibraryRowMutationV1Schema.parse({ expectedRevision: value.expectedRevision, ...sealed,
        ...(value.sourceSettingsVersion === undefined ? {} : { sourceSettingsVersion: value.sourceSettingsVersion }) });
      const response = promptRowMutationAnswer.safeParse(await request(
        `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/${encodeURIComponent(value.record.key)}`, mutation));
      if (!response.success) throw Object.assign(new Error('Prompt library mutation outcome is unknown'), { code: 'outcome_unknown' });
      if (response.data.status === 'updated') catalogReads.clear();
      return response.data;
  };
  /** Every absent row's first authority in one Account write. */
  const initializeRecords = async (value: Readonly<{ records: readonly PromptLibraryRecordV1[]; sourceSettingsVersion: number }>) => {
      const context = await readStorageContext();
      const rows = [];
      for (const record of value.records) rows.push({ key: record.key, ...await sealRecord(context, record) });
      await assertCredentialCurrent();
      const initialization = PromptLibraryRowsInitializationV1Schema.parse({ sourceSettingsVersion: value.sourceSettingsVersion, rows });
      const response = promptRowsInitializationAnswer.safeParse(await request(PROMPT_LIBRARY_ROWS_ROUTE_V1, initialization));
      if (!response.success) throw Object.assign(new Error('Prompt library initialization outcome is unknown'), { code: 'outcome_unknown' });
      if (response.data.status === 'updated') catalogReads.clear();
      return response.data;
  };
  // Join only concurrent reads in this captured store and cancellation lifetime. Nothing is retained
  // after settlement: the next invocation observes new rows, including remote edits/deletions.
  const catalogReads = new Map<AbortSignal | undefined, Readonly<{
    catalog: Promise<PromptLibraryCatalogSnapshotV1>;
    launchRead?: () => boolean;
  }>>();
  const readCatalog: ArtifactFolderActionPortV1['readCatalog'] = async (signal = input.signal, key = 'folders') => {
    assertCurrent(); signal?.throwIfAborted();
    const transport: Readonly<{ readPromptLibraryCatalog: typeof readPromptLibraryCatalog; readSourceSnapshot: typeof readSourceSnapshot }> =
      signal === input.signal ? { readPromptLibraryCatalog, readSourceSnapshot }
      : createCliPromptLibraryStore({ ...input, signal });
    let pending = catalogReads.get(signal);
    if (!pending) {
      const launchRead = operation?.captureLaunchCatalogRead?.('skillRules');
      const owned = {
        launchRead,
        catalog: transport.readPromptLibraryCatalog(undefined, { maintainSource: false })
          .finally(() => { if (catalogReads.get(signal) === owned) catalogReads.delete(signal); }),
      };
      catalogReads.set(signal, owned);
      pending = owned;
    }
    const catalog = await pending.catalog;
    assertCurrent(); signal?.throwIfAborted();
    if (key === 'skill-rules') await publishSelectedSkillRules(catalog, pending.launchRead);
    assertCurrent(); signal?.throwIfAborted();
    const occupied = (catalog.status === 'ready' || catalog.status === 'partial') &&
      (catalog.rows.some(row => row.record.key === key) || catalog.tombstones.some(row => row.key === key) ||
        catalog.diagnostics.some(row => row.key === key));
    if (catalog.status !== 'ready' && catalog.status !== 'partial' || occupied) return { catalog };
    const source = await transport.readSourceSnapshot();
    assertCurrent(); signal?.throwIfAborted();
    return { catalog, rawSettings: source.raw, sourceSettingsVersion: source.version };
  };
  return {
    assertCurrent, readStorageContext, readPromptLibraryCatalog, readCatalog, readSourceSnapshot, writeRecord, readRows,
    /** Raw census reads never activate destinations or run retained-source maintenance. */
    readRow: async (key: PromptLibraryCatalogKeyV1): Promise<ReturnType<typeof PromptLibraryRowReadResponseV1Schema.parse>> =>
      promptRowReadAnswer.parse(await request(`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/${encodeURIComponent(key)}`)),
    mutateRoleOverride: async (mutation: RoleOverrideMutationV1): Promise<void> => {
      // Resolve the publication owner before issuing effects, so withdrawal after the receipt is synchronous.
      const { refreshActivePromptLibraryCatalogAfterChange } = await import('./hydratePromptLibraryCatalog');
      const catalog = await readPromptLibraryCatalog();
      const absent = (catalog.status === 'ready' || catalog.status === 'partial')
        && !catalog.rows.some(row => row.record.key === 'role-overrides')
        && !catalog.tombstones.some(row => row.key === 'role-overrides')
        && !catalog.diagnostics.some(row => row.key === 'role-overrides');
      const source = absent ? await readSourceSnapshot() : null;
      const read = readPromptLibraryCatalogRecordV1({ catalog, key: 'role-overrides',
        ...(source ? { rawSettings: source.raw } : {}) });
      if (read.status !== 'ready' || read.record.key !== 'role-overrides') {
        throw Object.assign(new Error('Role override catalog is unavailable'), { code: read.status === 'unavailable' ? read.reason : 'invalid-stored-content' });
      }
      const result = await writeRecord({ record: { key: 'role-overrides', value: { v: 1,
        ...applyRoleOverrideMutationV1({ overrides: read.record.value.overrides }, mutation) } }, expectedRevision: read.revision,
        ...(source ? { sourceSettingsVersion: source.version } : {}) });
      if (result.status !== 'updated') throw Object.assign(new Error('Role override mutation was not acknowledged'), { code: result.status, result });
      // Publication has its incumbent lifetime owner; its refusal never turns an
      // already acknowledged effect into a replayable failure.
      try {
        if (operation) {
          const updated = await readPromptLibraryCatalog();
          const snapshot = operation.readSnapshot();
          if (snapshot) await operation.commitPromptLibraryCatalog({ expectedSettingsVersion: snapshot.settingsVersion, catalog: updated });
        } else await refreshActivePromptLibraryCatalogAfterChange({ credentials: input.credentials, scopeKey, lifetimeToken });
      } catch { /* A failed projection cannot undo an acknowledged effect or authorize replay. */ }
    },
  };
}
export type CliPromptLibraryStore = ReturnType<typeof createCliPromptLibraryStore>;

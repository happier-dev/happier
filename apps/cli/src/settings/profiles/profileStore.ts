import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { readHomeStackSkillHeadersV1 } from '@happier-dev/protocol/prompts/library/skills/convertStackSkillEntriesV1';
import axios from '@/api/client/credentialAxios';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import type { ExternalActionRequesterHttpProjectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PROFILE_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/profiles/profileActionIdsV1';
import { createHttpStatusError, readServerRefusalCode } from '@/api/client/httpStatusError';
import { readSignedHomeAuthorizationHttpError, SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { randomBytes } from 'node:crypto';
import { loadProfileCatalogV1, openActiveProfileCatalogRecordV1, type ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { isLegacyProfileSourcePreservingCloneV1, loadAiLaunchProfileArtifacts, removeProfilePreferenceReferencesV1, readEffectiveProfileSecretBindingsV1 } from '@happier-dev/protocol/profiles/read';
import { prepareBuiltinProfileAttachmentV1, readAdmittedProfileRecordV1 } from '@happier-dev/protocol/profiles/profileOperations';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, ProfileRowsListResponseV1Schema, ProfileReferenceGuardReadResponseV1Schema,
  ProfileRowMutationV1Schema, ProfileRowMutationResponseV1Schema, sealProfileRecordContentV1, buildProfileArtifactReferenceRecordV1,
  parseProfileRecordForMutationV1, PROFILE_RECORD_READ_ROUTE_V1, ProfileRowReadWithTransferV1Schema,
  PROFILE_PROVIDER_CONVERSION_ROUTE_V1, ProfileProviderConversionMutationV1Schema, ProfileProviderConversionResponseV1Schema,
  type ProfileProviderConversionMutationV1, type ProfileProviderConversionResponseV1, type ProfileRecordV1,
  type ProfileRowMutationResponseV1, type ProfileRowMutationV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { accountSettingsWriteAuthorityFromStorage, readAccountSettingsV2Raw, replaceAccountSettingsV2RawForOwnerCutover } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema,
  ProfileTransferMutationV1Schema, ProfileTransferMutationResponseV1Schema,
  type ProfileTransferMutationResponseV1, type ProfileTransferMutationV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import type { ArtifactSharingResourceV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { parseSavedSecretCatalogReferenceV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { readSavedSecretRevisionsFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { RetainedProfileAttachmentConversionV1 } from '@happier-dev/protocol/profiles/convertRetainedProfileAttachmentsV1';
import { resolveCliHomeTarget } from '@/server/homeTarget';

const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

export class ProfileAccountTransportError extends Error {
  constructor(readonly code: 'unauthorized' | 'forbidden' | 'unsupported' | 'unreachable' | 'outcome_unknown' | 'scope-retired', message: string,
    options?: ErrorOptions) {
    super(message, options);
    this.name = 'ProfileAccountTransportError';
  }
}

type ProfileStorageContext = Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>;
/** The admitted policy takes the place of the stored one, in each Account mode. */
type AdmittedWriteContext<Context extends ProfileStorageContext> = Context extends unknown
  ? Omit<Context, 'writePolicy'> & Readonly<{ writePolicy: Context['admittedWritePolicy'] }> : never;
type ProfileSourceSnapshot = Pick<Awaited<ReturnType<typeof readAccountSettingsV2Raw>>, 'raw' | 'version' | 'envelopeKind'>
  & AdmittedWriteContext<ProfileStorageContext>;
type OpenedProfileRecord = Awaited<ReturnType<typeof openActiveProfileCatalogRecordV1>>;

export interface CliProfileStore {
  /** Null sends the caller to the catalog, which owns shared, built-in and transferred Profiles. */
  readProfile(id: string): Promise<ReturnType<typeof readAdmittedProfileRecordV1>
    | Extract<OpenedProfileRecord, { status: 'unavailable' }> | null>;
  readProfileRecord(id: string): Promise<Exclude<OpenedProfileRecord, { status: 'catalog-required' }> | null>;
  assertCurrent(): void;
  prepareAttachmentConversion(): Promise<RetainedProfileAttachmentConversionV1 | undefined>;
  readStorageContext(usage?: 'identity' | 'fresh-authority'): Promise<ProfileStorageContext>;
  readProfileCatalog(options?: Readonly<{ migrateSkills?: true; readSourceBaseline?: true }>): Promise<ProfileCatalogSnapshotV1>;
  readSourceSnapshot(admitted?: ProfileStorageContext): Promise<ProfileSourceSnapshot>;
  replaceSource(value: Readonly<{ raw: Readonly<Record<string, unknown>>; expectedVersion: number;
    expectedProfileTransferRevision: number }>): Promise<
    | { status: 'applied'; settingsVersion: number }
    | { status: 'conflict'; currentSettingsVersion: number }
    | { status: 'rejected' }>;
  mutateTransfer(mutation: ProfileTransferMutationV1): Promise<ProfileTransferMutationResponseV1>;
  providerConversion(mutation: ProfileProviderConversionMutationV1): Promise<ProfileProviderConversionResponseV1>;
  readCatalog(admittedCatalog?: ProfileCatalogSnapshotV1): Promise<{
    catalog: ProfileCatalogSnapshotV1; artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1> }>;
  writeRecord(value: Readonly<{ record: ProfileRecordV1; expectedRevision: number | 'absent'; operation: Exclude<ProfileRowMutationV1['operation'], 'remove'>;
    expectedArtifactRevision?: ArtifactRevisionV1;
    savedSecretRevisions?: ProfileRowMutationV1['savedSecretRevisions']; legacyCloneSource?: ProfileRowMutationV1['legacyCloneSource'] }>): Promise<ProfileRowMutationResponseV1>;
  deleteRecord(value: Readonly<{ id: string; expectedRevision: number; previousDefinition: ProfileRecordV1['definition'] }>): Promise<ProfileRowMutationResponseV1>;
}

/** Captured Home/Account transport shared by Profile hydration and typed Actions. */
export function createCliProfileStore(input: Readonly<{ credentials: StoredCredentials; signal?: AbortSignal }>): CliProfileStore {
  const scopeKey = resolveAccountSettingsScopeKey(input.credentials);
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const assertCurrent = () => {
    input.signal?.throwIfAborted();
    if (getActiveAccountSettingsSnapshot()?.scopeKey !== scopeKey || getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken) {
      throw new ProfileAccountTransportError('scope-retired', 'Captured Profile Account retired');
    }
  };
  return createCapturedCliProfileStore({ ...input, serverHttpBaseUrl: resolveServerHttpBaseUrl(), assertCurrent });
}

/** The issued invocation Account owner supplies custody, never an ambient Account or a caller-created scope pair. */
export function createCliProfileStoreForOperation(input: Readonly<{
  operationContext: SavedSecretOperationContextV1; signal?: AbortSignal;
}>): CliProfileStore {
  const context = input.operationContext;
  const scopeKey = context.readSnapshot()?.scopeKey;
  const assertCurrent = () => {
    input.signal?.throwIfAborted();
    if (!scopeKey || context.readSnapshot()?.scopeKey !== scopeKey) {
      throw Object.assign(new Error('Captured Profile Account retired'), { code: 'scope-retired' });
    }
  };
  return createCapturedCliProfileStore({ credentials: context.credentials, serverHttpBaseUrl: context.serverHttpBaseUrl,
    operationContext: context,
    signal: input.signal, assertCurrent });
}

/** Read for the finite requester and Home already bound by Machine reference admission. */
export async function readCliProfileCatalogForMachineReferences(input: Readonly<{
  credentials: StoredCredentials; serverHttpBaseUrl: string; operationContext?: SavedSecretOperationContextV1; signal?: AbortSignal;
}>): Promise<ProfileCatalogSnapshotV1> {
  const { operationContext, signal } = input;
  if (operationContext && !await operationContext.isCurrent(signal)) return { status: 'unavailable', reason: 'cancelled' };
  const store = operationContext ? createCliProfileStoreForOperation({ operationContext, signal })
    : createCapturedCliProfileStore({ ...input, assertCurrent: () => signal?.throwIfAborted() });
  return store.readProfileCatalog({ readSourceBaseline: true });
}

export async function registerCliSignedStorePresetV1(input: Readonly<{
  artifactId: string; revision: ArtifactRevisionV1; credentials: StoredCredentials;
  signed: ExternalActionRequesterHttpProjectionV1; signal?: AbortSignal;
}>): Promise<ProfileRowMutationResponseV1> {
  const { artifactId, revision, signed, signal } = input;
  const { readStorageContext, mutateRecord } = createProfileRowTransport({ ...input, serverHttpBaseUrl: signed.serverHttpBaseUrl,
    assertCurrent: () => signal?.throwIfAborted() });
  // Store publication strips private secret bindings. The copy receipt already
  // captures the Artifact this row references, so no catalog load is needed.
  const context = await readStorageContext();
  return mutateRecord({ id: artifactId, operation: 'create', expectedRevision: 'absent',
    content: sealProfileRecordContentV1({ ...context, writePolicy: context.admittedWritePolicy,
      record: buildProfileArtifactReferenceRecordV1(artifactId) }),
    artifactRevision: { artifactId, ...revision }, referencedSavedSecretIds: [], savedSecretRevisions: [] });
}

function createProfileRowTransport(input: Readonly<{
  credentials: StoredCredentials; serverHttpBaseUrl: string; signal?: AbortSignal;
  signed?: ExternalActionRequesterHttpProjectionV1;
  assertCurrent(): void;
}>) {
  const base = input.serverHttpBaseUrl.replace(/\/+$/, '');
  const assertCurrent = input.assertCurrent;
  const verifyCurrent = async () => {
    assertCurrent();
  };
  const headers = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const signed = input.signed;
    const authorization = signed
      ? await signed.createRequestHeaders({ effectActionId: PROFILE_CREATE_ACTION_ID_V1, method, path, body, signal: input.signal })
      : { Authorization: `Bearer ${input.credentials.token}` };
    if (!authorization) throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_context_unavailable', error: 'requester_account_context_unavailable' });
    return { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authorization, 'Content-Type': 'application/json' };
  };
  const request = async (path: string, body?: unknown, addressedRead = false) => {
    await verifyCurrent();
    const options = { headers: await headers(body === undefined ? 'GET' : 'POST', path, body), ...(input.signal ? { signal: input.signal } : {}), validateStatus: () => true };
    const response = body === undefined ? await axios.get(`${base}${path}`, options)
      : await axios.post(`${base}${path}`, body, options).catch(cause => {
        if (addressedRead || cause instanceof SignedHomeAuthorizationHttpError) throw cause;
        // A dispatched mutation may already have committed; no automatic replay.
        throw new ProfileAccountTransportError('outcome_unknown', 'Profile mutation outcome is unknown');
      });
    // Effect-only mutation receipts remain truthful after caller retirement.
    // Reads still refuse private disclosure from a retired Account.
    if (body === undefined || addressedRead) await verifyCurrent();
    if (addressedRead && (response.status === 404 || response.status === 400)) return null;
    if (response.status < 200 || response.status >= 300 && response.status !== 409) {
      if (input.signed && (response.status === 401 || response.status === 403)) {
        const refusal = readSignedHomeAuthorizationHttpError(response.status, response.data, path);
        if (refusal) throw refusal;
      }
      throw new ProfileAccountTransportError(
        response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
          : response.status === 404 ? 'unsupported' : 'unreachable',
        'Profile Account transport unavailable',
        { cause: createHttpStatusError(response.status, 'profile_read_unavailable', undefined, readServerRefusalCode(response.data)) },
      );
    }
    return response.data as unknown;
  };
  const readStorageContext = async (usage: 'identity' | 'fresh-authority' = 'fresh-authority') => {
    await verifyCurrent();
    const context = await resolveCliAccountContentStorageContext({ credentials: input.credentials, serverBaseUrl: base, usage,
      signal: input.signal, shouldContinue: () => {
        assertCurrent();
        return true;
      }, authorizationHeaders: await headers('GET', ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1),
      ...(input.signed ? { predecessor: 'exclude' } : {}) });
    await verifyCurrent();
    return context;
  };
  const mutateRecord = async (mutation: ProfileRowMutationV1) => ProfileRowMutationResponseV1Schema.parse(await request(
    PROFILE_RECORDS_ROUTE_V1, ProfileRowMutationV1Schema.parse(mutation)));
  return { base, verifyCurrent, request, readStorageContext, mutateRecord };
}

function createCapturedCliProfileStore(input: Readonly<{
  credentials: StoredCredentials; serverHttpBaseUrl: string; signal?: AbortSignal;
  operationContext?: SavedSecretOperationContextV1;
  assertCurrent(): void;
}>): CliProfileStore {
  const assertCurrent = input.assertCurrent;
  const { base, verifyCurrent, request, readStorageContext, mutateRecord } = createProfileRowTransport(input);
  const readPage = async (cursor?: string) => ProfileRowsListResponseV1Schema.parse(await request(
    `${PROFILE_ROWS_ROUTE_V1}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`));
  const readReferenceGuard = async () => ProfileReferenceGuardReadResponseV1Schema.parse(await request(`${PROFILE_ROWS_ROUTE_V1}/reference-guard`));
  const readTransfer = async () => ProfileTransferRowReadResponseV1Schema.parse(await request(PROFILE_TRANSFER_ROUTE_V1));
  const prepareAttachmentConversion = async (): Promise<RetainedProfileAttachmentConversionV1 | undefined> => {
    const accountId = readAccountIdFromToken(input.credentials.token);
    if (!accountId) return undefined;
    const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
    const transport = createCredentialedAccountArtifactStore(input.credentials);
    const read = (artifactId: string, options?: { signal?: AbortSignal }) => runWithServerHttpBaseUrl(base, async () => {
      await verifyCurrent();
      const artifact = await transport.read(artifactId, options);
      await verifyCurrent();
      return artifact;
    });
    return { accountId, signal: input.signal, artifactStore: {
      read,
      create: options => runWithServerHttpBaseUrl(base, async () => {
        const created = await transport.create({ ...options, beforeWrite: verifyCurrent, includeAcknowledgedContent: true });
        if (!created.acknowledged) throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
        return created;
      }),
    }, readArtifactHeaders: refs => runWithServerHttpBaseUrl(base, () => readHomeStackSkillHeadersV1(refs, async serverId => {
      if (serverId === base || serverId === input.credentials.requesterSessionCredentialScope?.serverId) return true;
      const target = await resolveCliHomeTarget({ kind: 'saved_profile', profileRef: serverId });
      return target.applicationUrl.replace(/\/+$/, '') === base;
    }, async ids => {
      await verifyCurrent();
      const headers = await transport.readHeaders(ids, { signal: input.signal, prepareRecipients: false });
      await verifyCurrent();
      return headers;
    })) };
  };
  const readProfileCatalogCapture = async (migrateAttachments = false, readSourceBaseline = false) => {
    const context = await readStorageContext('identity');
    const attachmentConversion = migrateAttachments ? await prepareAttachmentConversion() : undefined;
    const catalog = await loadProfileCatalogV1({ ...context, signal: input.signal, readPage, readReferenceGuard, readTransfer,
      ...(readSourceBaseline ? { readSource: async () => (await readSourceSnapshot()).raw } : { rowsAuthoritative: true }),
      ...(attachmentConversion ? { attachmentMigration: {
        ...attachmentConversion,
        writeRecord: async (record, expectedRevision) => (async () => {
          const written = await store.writeRecord({ record, expectedRevision, operation: 'update' });
          return written.status === 'updated' ? { status: 'updated' as const, revision: written.revision }
            : { status: written.status === 'conflict' ? 'conflict' as const : 'unavailable' as const };
        })(),
      } } : {}),
    });
    const admitted = await readStorageContext('identity');
    await verifyCurrent();
    const result: ProfileCatalogSnapshotV1 = admitted.mode !== context.mode
      ? { status: 'unavailable', reason: 'account-mode-mismatch' }
      : catalog;
    return result;
  };
  const readProfileCatalog = async (options?: Readonly<{ migrateSkills?: true; readSourceBaseline?: true }>) =>
    readProfileCatalogCapture(options?.migrateSkills, options?.readSourceBaseline);
  const readSourceSnapshot = async (admitted?: Awaited<ReturnType<typeof readStorageContext>>) => {
    const context = admitted ?? await readStorageContext();
    const source = await readAccountSettingsV2Raw({ credentials: input.credentials, signal: input.signal, deps: {
      resolveAccountSettingsWriteAuthority: async () => accountSettingsWriteAuthorityFromStorage(context),
      fetchSettings: async () => accountSettingsV2Answer.parse(await request('/v2/account/settings')),
    } });
    await verifyCurrent();
    return { ...source, ...context, writePolicy: context.admittedWritePolicy };
  };
  const sealSettingsCleanup = (source: Awaited<ReturnType<typeof readSourceSnapshot>>, raw: Readonly<Record<string, unknown>>) => ({
    expectedSettingsVersion: source.version,
    nextSettings: source.mode === 'plain' ? { t: 'plain' as const, v: raw } : { t: 'encrypted' as const,
      c: sealAccountScopedBlobCiphertext({ writePolicy: source.writePolicy, kind: 'account_settings', material: source.material, payload: raw,
        randomBytes: (length) => new Uint8Array(randomBytes(length)) }) },
  });
  const readCatalog = async (admittedCatalog?: ProfileCatalogSnapshotV1) => {
    const catalog = admittedCatalog?.status === 'ready' ? admittedCatalog : await readProfileCatalogCapture(true);
    if (catalog.status !== 'ready') return { catalog, artifactsById: new Map<string, ArtifactSharingResourceV1>() };
    const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
    const references = catalog.records.map(({ record }) => record);
    const artifactsById = await runWithServerHttpBaseUrl(base, () => loadAiLaunchProfileArtifacts(references,
      createCredentialedAccountArtifactStore(input.credentials), input.signal));
    await verifyCurrent();
    return { catalog, artifactsById };
  };
  const readProfileRecord = async (id: string) => {
    const [context, capture] = await Promise.all([
      readStorageContext('identity'),
      request(PROFILE_RECORD_READ_ROUTE_V1, { id, includeTransferControl: true }, true),
    ]);
    if (capture === null) return null;
    const opened = await openActiveProfileCatalogRecordV1({ ...context, id, capture: ProfileRowReadWithTransferV1Schema.parse(capture) });
    await verifyCurrent();
    return opened.status === 'catalog-required' ? null : opened;
  };
  const readProfile = async (id: string) => {
    const opened = await readProfileRecord(id);
    if (!opened || opened.status === 'unavailable') return opened;
    const artifactsById = opened.row.record.definition.kind === 'artifact'
      ? await runWithServerHttpBaseUrl(base, async () => {
        const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
        const { read, readMany } = createCredentialedAccountArtifactStore(input.credentials);
        return loadAiLaunchProfileArtifacts([opened.row.record], { read, readMany }, input.signal);
      }) : new Map<string, ArtifactSharingResourceV1>();
    await verifyCurrent();
    return readAdmittedProfileRecordV1(opened.row, artifactsById);
  };
  const store: CliProfileStore = {
    readProfile,
    readProfileRecord,
    assertCurrent,
    prepareAttachmentConversion,
    readStorageContext,
    readProfileCatalog,
    readSourceSnapshot,
    replaceSource: async value => {
      const context = await readStorageContext();
      const response = await replaceAccountSettingsV2RawForOwnerCutover({ credentials: input.credentials, ...value,
        envelopeKind: context.mode === 'plain' ? 'plain' : 'encrypted', signal: input.signal, deps: {
          resolveAccountSettingsWriteAuthority: async () => accountSettingsWriteAuthorityFromStorage(context),
          updateSettings: async mutation => AccountSettingsV2UpdateResponseSchema.parse(await request('/v2/account/settings', mutation)),
        } });
      return response.success ? { status: 'applied' as const, settingsVersion: response.version }
        : response.error === 'version-mismatch' ? { status: 'conflict' as const, currentSettingsVersion: response.currentVersion }
        : { status: 'rejected' as const };
    },
    mutateTransfer: async mutation => ProfileTransferMutationResponseV1Schema.parse(
      await request(PROFILE_TRANSFER_ROUTE_V1, ProfileTransferMutationV1Schema.parse(mutation))),
    providerConversion: async mutation => ProfileProviderConversionResponseV1Schema.parse(
      await request(PROFILE_PROVIDER_CONVERSION_ROUTE_V1, ProfileProviderConversionMutationV1Schema.parse(mutation))),
    readCatalog,
    writeRecord: async value => {
      let record = parseProfileRecordForMutationV1({ operation: value.operation, record: value.record });
      if (value.operation === 'clone-legacy') {
        const capture = value.legacyCloneSource;
        if (!capture) throw Object.assign(new Error('Legacy clone source is unavailable'), { code: 'invalid-reference' });
        const { catalog, artifactsById } = await readCatalog();
        if (catalog.status !== 'ready' || catalog.source !== 'destination') throw Object.assign(new Error('Profile source catalog is unavailable'), { code: 'invalid-reference' });
        const source = catalog.records.find(row => row.record.id === capture.id);
        if (!source || source.revision !== capture.revision) throw Object.assign(new Error('Legacy clone source changed'), { code: 'reference-conflict' });
        const artifact = source.record.definition.kind === 'artifact' ? artifactsById.get(source.record.definition.artifactId) : undefined;
        if (source.record.definition.kind === 'artifact' ? (!capture.artifactRevision || !artifact?.revision
          || capture.artifactRevision.artifactId !== artifact.artifactId || capture.artifactRevision.headerVersion !== artifact.revision.headerVersion
          || capture.artifactRevision.bodyVersion !== artifact.revision.bodyVersion) : capture.artifactRevision !== undefined)
          throw Object.assign(new Error('Legacy clone Artifact changed'), { code: 'reference-conflict' });
        if (!isLegacyProfileSourcePreservingCloneV1({ source: source.record, record, artifactsById }))
          throw Object.assign(new Error('Legacy clone changed its source definition'), { code: 'invalid-reference' });
      }
      const source = value.operation === 'attach-builtin' ? await readSourceSnapshot() : undefined;
      const context = source ?? await readStorageContext();
      let settingsCleanup: ProfileRowMutationV1['settingsCleanup'];
      if (source) {
        const prepared = prepareBuiltinProfileAttachmentV1(record, source.raw);
        record = prepared.record;
        settingsCleanup = sealSettingsCleanup(source, prepared.nextSettings);
      }
      let artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1> = new Map();
      if (record.definition.kind === 'artifact') {
        const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
        artifactsById = await runWithServerHttpBaseUrl(base, () => {
          const store = createCredentialedAccountArtifactStore(input.credentials);
          return loadAiLaunchProfileArtifacts([record], { read: (id, options) => store.read(id, options) }, input.signal);
        });
        await verifyCurrent();
      }
      const bindings = readEffectiveProfileSecretBindingsV1(record, { artifactsById });
      if (!bindings) throw Object.assign(new Error('Profile Artifact references are unavailable'), { code: 'invalid-reference' });
      const artifactId = record.definition.kind === 'artifact' ? record.definition.artifactId : undefined;
      const artifact = artifactId ? artifactsById.get(artifactId) : undefined;
      if (artifactId && !artifact?.revision) throw Object.assign(new Error('Profile Artifact revision is unavailable'), { code: 'invalid-reference' });
      if (value.expectedArtifactRevision && (!artifact?.revision
        || value.expectedArtifactRevision.headerVersion !== artifact.revision.headerVersion
        || value.expectedArtifactRevision.bodyVersion !== artifact.revision.bodyVersion))
        throw Object.assign(new Error('Profile Artifact changed'), { code: 'reference-conflict' });
      const referencedSavedSecretIds = [...new Set(Object.values(bindings))];
      const sharedRefs = referencedSavedSecretIds.filter(ref => parseSavedSecretCatalogReferenceV1(ref)?.kind === 'shared_resource');
      let savedSecretRevisions: ProfileRowMutationV1['savedSecretRevisions'] = [];
      if (sharedRefs.length > 0) {
        const { createInvocationSavedSecretOperationContextV1, readSavedSecretCatalogForOperation } = await import('@/settings/secrets/hydrateSavedSecretCatalog');
        const operationContext = input.operationContext ?? await runWithServerHttpBaseUrl(base, async () => {
          const snapshot = getActiveAccountSettingsSnapshot();
          if (!snapshot) throw Object.assign(new Error('Profile SavedSecret Account is unavailable'), { code: 'invalid-reference' });
          return createInvocationSavedSecretOperationContextV1({ credentials: input.credentials, serverHttpBaseUrl: base, snapshot,
            isCurrent: async () => { try { await verifyCurrent(); return true; } catch { return false; } } });
        });
        const expectedScopeKey = operationContext.readSnapshot()?.scopeKey;
        if (!expectedScopeKey) throw Object.assign(new Error('Profile SavedSecret Account is unavailable'), { code: 'invalid-reference' });
        const selected = new Map(value.savedSecretRevisions?.map(proof => [proof.resourceId, proof.expectedRevision]));
        const snapshot = await runWithServerHttpBaseUrl(base, () => readSavedSecretCatalogForOperation({
          expectedScopeKey, operationContext, signal: input.signal,
          references: sharedRefs.map(ref => {
            const reference = parseSavedSecretCatalogReferenceV1(ref);
            const revision = reference ? selected.get(reference.id) : undefined;
            return { ref, ...(revision === undefined ? {} : { revision }) };
          }),
        }));
        const revisions = readSavedSecretRevisionsFromSnapshotV1(snapshot, sharedRefs,
          { operationContext });
        if (revisions.status !== 'ready') throw Object.assign(new Error('Profile SavedSecret revisions are unavailable'), { code: 'invalid-reference' });
        savedSecretRevisions = [...new Map([...revisions.resourcesByRef.values()]
          .map(({ resourceId, revision }) => [resourceId, { resourceId, expectedRevision: revision }] as const)).values()];
        await verifyCurrent();
      }
      return await mutateRecord({ id: record.id, operation: value.operation, expectedRevision: value.expectedRevision,
        content: sealProfileRecordContentV1({ ...context, writePolicy: context.admittedWritePolicy, record }),
        referencedSavedSecretIds, savedSecretRevisions,
        artifactRevision: artifactId && artifact?.revision ? { artifactId,
          headerVersion: artifact.revision.headerVersion, bodyVersion: artifact.revision.bodyVersion } : null,
        ...(value.legacyCloneSource ? { legacyCloneSource: value.legacyCloneSource } : {}),
        ...(settingsCleanup ? { settingsCleanup } : {}) });
    },
    deleteRecord: async value => {
      const source = await readSourceSnapshot();
      const raw = removeProfilePreferenceReferencesV1(source.raw, value.id, value.previousDefinition);
      return await mutateRecord({ id: value.id, operation: 'remove', expectedRevision: value.expectedRevision, content: null,
        referencedSavedSecretIds: [], settingsCleanup: sealSettingsCleanup(source, raw) });
    },
  };
  return store;
}

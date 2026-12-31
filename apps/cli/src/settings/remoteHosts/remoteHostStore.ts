import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { RemoteHostWorkspaceBindingV1 } from '@happier-dev/cli-common/ssh';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import axios from '@/api/client/credentialAxios';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { loadRemoteHostCatalogProjectionV1 } from '@happier-dev/protocol/remoteHosts/remoteHostCatalogV1';
import { REMOTE_HOST_ROWS_ROUTE_V1, RemoteHostCatalogRowReadResponseV1Schema, RemoteHostCatalogRowMutationV1Schema,
  RemoteHostCatalogRowMutationResponseV1Schema, RemoteHostRecordV1Schema, readRemoteHostSavedCredentialRefV1, readRetainedRemoteHostCatalogV1,
  sealRemoteHostCatalogContentV1, loadRemoteHostCatalogV1, type RemoteHostCatalogRowMutationV1, type RemoteHostCatalogSnapshotV1,
  type LegacyRemoteHostRecordV1, type RemoteHostRecordV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { changeRemoteHostCredentialForActionV1, duplicateRemoteHostForActionV1, type RemoteHostActionInputByIdV1 } from '@happier-dev/protocol/remoteHosts/remoteHostActionsV1';
import { SavedSecretCatalogReferenceCensusV1Schema, type SharedSavedSecretCreateInputV1,
  type SavedSecretCatalogReferenceCensusV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import type { AccountSettingsHistorySavedSecretRecoveryV1 } from '@happier-dev/protocol/account/settings/accountSettingsHistoryClientV1';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { accountSettingsWriteAuthorityFromStorage, readAccountSettingsV2Raw, replaceAccountSettingsV2RawForOwnerCutover } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { normalizeCliAccountSettingsHistoryAfterTransfer } from '@/settings/accountSettings/accountSettingsHistoryNormalization';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { acquireSavedSecretMaterializerForOperation, readSavedSecretCatalogForOperation } from "@/settings/secrets/savedSecretCatalogRead";
import { prepareSavedSecretResourceCreateForOperation } from "@/settings/secrets/hydrateSavedSecretCatalog";
import { createSavedSecretMaterializerFromSnapshotV1, readSavedSecretRevisionsFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { readAccountSettingsSecretReadCustody, readAccountSettingsSecretValue } from '@/settings/secrets/settingsSecretsKey';

const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

type SaveInput = RemoteHostActionInputByIdV1['remote_hosts.save'];
type Address = RemoteHostActionInputByIdV1['remote_hosts.delete'];
type DuplicateInput = RemoteHostActionInputByIdV1['remote_hosts.duplicate'];
type CredentialInput = RemoteHostActionInputByIdV1['remote_hosts.credential.change'];
type Source = Readonly<{ version: number; raw: Readonly<Record<string, unknown>> }>;
type MutationFailure = Readonly<{ status: 'unavailable'; reason: string }> | Readonly<{ status: 'outcome_unknown' }>;
type MutationResult = MutationFailure | Readonly<{ status: 'updated'; hostId: string; revision: number }>
  | Readonly<{ status: 'conflict'; revision: number }>;

export function createCliRemoteHostStore(input: Readonly<{ credentials: StoredCredentials; signal?: AbortSignal }>) {
  const scopeKey = resolveAccountSettingsScopeKey(input.credentials);
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  return createCapturedStore({ ...input, serverHttpBaseUrl: resolveServerHttpBaseUrl(), assertCurrent: () => {
    input.signal?.throwIfAborted();
    if (getActiveAccountSettingsSnapshot()?.scopeKey !== scopeKey || getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'scope-retired', error: 'scope-retired' });
    }
  } });
}

export function createCliRemoteHostStoreForOperation(input: Readonly<{
  operationContext: SavedSecretOperationContextV1; signal?: AbortSignal;
}>) {
  const operationContext = input.operationContext;
  const scopeKey = operationContext.readSnapshot()?.scopeKey;
  return createCapturedStore({ credentials: operationContext.credentials, serverHttpBaseUrl: operationContext.serverHttpBaseUrl,
    operationContext, signal: input.signal, assertCurrent: () => {
      input.signal?.throwIfAborted();
      if (!scopeKey || operationContext.readSnapshot()?.scopeKey !== scopeKey) throw createActionExecuteFailureError({ ok: false, errorCode: 'scope-retired', error: 'scope-retired' });
    }, verifyCurrent: async () => {
      if (!await operationContext.isCurrent(input.signal)) throw createActionExecuteFailureError({ ok: false, errorCode: 'scope-retired', error: 'scope-retired' });
    } });
}

function createCapturedStore(input: Readonly<{
  credentials: StoredCredentials; serverHttpBaseUrl: string; signal?: AbortSignal;
  operationContext?: SavedSecretOperationContextV1; assertCurrent(): void; verifyCurrent?(): Promise<void>;
}>) {
  const base = input.serverHttpBaseUrl.replace(/\/+$/, '');
  const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${input.credentials.token}`,
    'Content-Type': 'application/json' };
  const assertCurrent = input.assertCurrent;
  let admittedStorage: Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>> | undefined;
  const verifyCurrent = async () => { assertCurrent(); await input.verifyCurrent?.(); assertCurrent(); };
  const isCurrent = async () => { try { await verifyCurrent(); return true; } catch { return false; } };
  const request = async (path: string, body?: unknown): Promise<unknown> => {
    await verifyCurrent();
    const options = { headers, signal: input.signal, validateStatus: () => true };
    const response = body === undefined ? await axios.get(`${base}${path}`, options)
      : await axios.post(`${base}${path}`, body, options).catch(() => {
        throw Object.assign(new Error('outcome_unknown'), { code: 'outcome_unknown' });
      });
    if (body === undefined) await verifyCurrent();
    if ((response.status < 200 || response.status >= 300) && response.status !== 409) {
      throw Object.assign(new Error('remote_host_transport_unavailable'), { code: response.status === 404 ? 'unsupported' : 'remote_host_transport_unavailable' });
    }
    return response.data;
  };
  const readStorageContext = async (usage: 'identity' | 'fresh-authority' = 'fresh-authority') => {
    await verifyCurrent();
    const context = await resolveCliAccountContentStorageContext({ credentials: input.credentials, serverBaseUrl: base,
      authorizationHeaders: headers, usage, signal: input.signal, shouldContinue: () => { assertCurrent(); return true; } });
    await verifyCurrent();
    admittedStorage = context;
    return context;
  };
  const readRow = async () => RemoteHostCatalogRowReadResponseV1Schema.parse(await request(REMOTE_HOST_ROWS_ROUTE_V1));
  const mutateCatalog = async (packet: Readonly<{ mutation: RemoteHostCatalogRowMutationV1;
    savedSecretResources?: readonly SharedSavedSecretCreateInputV1[]; referenceCensus?: SavedSecretCatalogReferenceCensusV1 }>) => {
    const mutation = RemoteHostCatalogRowMutationV1Schema.parse(packet.mutation);
    return RemoteHostCatalogRowMutationResponseV1Schema.parse(await request(REMOTE_HOST_ROWS_ROUTE_V1, {
      mutation, ...(packet.savedSecretResources?.length ? { savedSecretResources: packet.savedSecretResources } : {}),
      ...(packet.referenceCensus ? { referenceCensus: SavedSecretCatalogReferenceCensusV1Schema.parse(packet.referenceCensus) } : {}),
    }));
  };
  const readSource = async (): Promise<Source> => {
    const context = await readStorageContext();
    const source = await readAccountSettingsV2Raw({ credentials: input.credentials, signal: input.signal, deps: {
      resolveAccountSettingsWriteAuthority: async () => accountSettingsWriteAuthorityFromStorage(context),
      fetchSettings: async () => accountSettingsV2Answer.parse(await request('/v2/account/settings')),
    } });
    await verifyCurrent();
    return source;
  };
  let operationContext: Promise<SavedSecretOperationContextV1> | undefined;
  const referenceContext = () => operationContext ??= (async () => {
    if (input.operationContext) return input.operationContext;
    const snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('remote_host_reference_unavailable');
    return runWithServerHttpBaseUrl(base, () => createInvocationSavedSecretOperationContextV1({
      credentials: input.credentials, snapshot, serverHttpBaseUrl: base, isCurrent,
    }));
  })();
  const readReferences = async (refs: readonly string[], proofs?: readonly { resourceId: string; revision: number }[]) => {
    const context = await referenceContext();
    const expectedScopeKey = context.readSnapshot()?.scopeKey;
    if (!expectedScopeKey) throw new Error('remote_host_reference_unavailable');
    const expected = new Map(proofs?.map(proof => [proof.resourceId, proof.revision]));
    const snapshot = await runWithServerHttpBaseUrl(base, () => readSavedSecretCatalogForOperation({
      expectedScopeKey, operationContext: context, signal: input.signal, references: refs.map(ref => {
        const parsed = parseSavedSecretRefV1(ref);
        const revision = parsed.kind === 'shared_resource' ? expected.get(parsed.resourceId) : undefined;
        return { ref, ...(revision === undefined ? {} : { revision }) };
      }),
    }));
    await verifyCurrent();
    return { context, snapshot };
  };
  const refsFor = (hosts: readonly RemoteHostRecordV1[]) => [...new Set(hosts.flatMap(host =>
    [host.ssh.passwordSecretRef, host.ssh.identityPrivateKeySecretRef].filter((ref): ref is string => typeof ref === 'string')))];
  const prepareSource = async (_source: Source, hosts: readonly LegacyRemoteHostRecordV1[]) => {
    assertCurrent();
    const admitted = admittedStorage;
    if (!admitted) throw new Error('remote_host_account_unavailable');
    const accountId = readAccountIdFromToken(input.credentials.token);
    if (!accountId) throw new Error('remote_host_account_unavailable');
    const custody = admitted.mode === 'plain' ? { settingsSecretsReadKeys: [] } : readAccountSettingsSecretReadCustody(input.credentials);
    try {
      const resources: SharedSavedSecretCreateInputV1[] = [];
      const preparedHosts: RemoteHostRecordV1[] = [];
      for (const host of hosts) {
        const { passwordEnc, identityPrivateKeyEnc, ...ssh } = host.ssh;
        const credential = async (slot: 'password' | 'identityPrivateKey', material: typeof passwordEnc) => {
          if (material == null) return null;
          const value = readAccountSettingsSecretValue(material, custody);
          if (value === null) throw new Error('remote_host_secret_unavailable');
          const resourceId = deriveSavedSecretImportResourceIdV1({ accountId, source: { kind: 'remote-host-ssh-credential', hostId: host.id, slot } });
          resources.push(await prepareSavedSecretResourceCreateForOperation({ credentials: input.credentials, accountId,
            serverHttpBaseUrl: base, signal: input.signal, accountMode: admitted.mode, resourceId, displayName: `${host.name}: ${slot === 'password' ? 'SSH password' : 'SSH private key'}`.slice(0, 100),
            kind: slot === 'password' ? 'password' : 'other', value }));
          return formatSharedSavedSecretRefV1(resourceId);
        };
        preparedHosts.push(RemoteHostRecordV1Schema.parse({ ...host, ssh: { ...ssh,
          passwordSecretRef: await credential('password', passwordEnc),
          identityPrivateKeySecretRef: await credential('identityPrivateKey', identityPrivateKeyEnc),
        } }));
      }
      const record = { v: 1 as const, hosts: preparedHosts };
      return { record, resources, referencedSavedSecretRevisions: resources.map(resource => ({ resourceId: resource.resourceId, revision: 1 })), dispose() {} };
    } finally { custody.settingsSecretsReadKeys.forEach(key => key.fill(0)); }
  };
  const verifySource = async (source: Source, hosts: readonly RemoteHostRecordV1[]): Promise<boolean> => {
    if (!Object.prototype.hasOwnProperty.call(source.raw, 'remoteHostsV1')) return true;
    const retained = readRetainedRemoteHostCatalogV1(source.raw.remoteHostsV1);
    if (retained.status !== 'ready') return false;
    const refs = refsFor(hosts);
    const { context, snapshot } = await readReferences(refs);
    const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot, { operationContext: context });
    for (const legacy of retained.hosts) {
      const current = hosts.find(host => host.id === legacy.id);
      if (!current) return false;
      for (const slot of ['password', 'identityPrivateKey'] as const) {
        const old = legacy.ssh[slot === 'password' ? 'passwordEnc' : 'identityPrivateKeyEnc'];
        if (old == null) continue;
        const ref = current.ssh[slot === 'password' ? 'passwordSecretRef' : 'identityPrivateKeySecretRef'];
        if (!ref) return false;
        const destination = materializer.resolve(ref);
        const sourceValue = readAccountSettingsSecretValue(old, snapshot);
        if (destination.status !== 'ready' || sourceValue === null || destination.value !== sourceValue) return false;
      }
    }
    return true;
  };
  const cleanupSource = async (source: Source, revision: number): Promise<boolean> => {
    const row = await readRow();
    if ((row.status !== 'present' && row.status !== 'deleted') || row.revision !== revision) return false;
    const currentSource = await readSource();
    if (currentSource.version !== source.version || !isDeepStrictEqual(currentSource.raw, source.raw)) return false;
    if (Object.prototype.hasOwnProperty.call(source.raw, 'remoteHostsV1')) {
      const { remoteHostsV1: _retired, ...raw } = source.raw;
      const storage = await readStorageContext();
      const result = await replaceAccountSettingsV2RawForOwnerCutover({ credentials: input.credentials, expectedVersion: source.version,
        raw, envelopeKind: storage.mode === 'plain' ? 'plain' : 'encrypted', signal: input.signal, deps: {
          resolveAccountSettingsWriteAuthority: async () => ({
            mode: storage.mode,
            writePolicy: storage.admittedWritePolicy,
          }),
          updateSettings: async mutation => AccountSettingsV2UpdateResponseSchema.parse(await request('/v2/account/settings', mutation)),
        } });
      if (!result.success) return false;
    }
    const freshSource = await readSource();
    let savedSecretRecovery: AccountSettingsHistorySavedSecretRecoveryV1 | undefined;
    const accountId = readAccountIdFromToken(input.credentials.token);
    if (accountId) {
      try {
        const context = await referenceContext();
        const expectedScopeKey = context.readSnapshot()?.scopeKey;
        if (!expectedScopeKey) throw new Error('remote_host_reference_unavailable');
        const snapshot = await runWithServerHttpBaseUrl(base, () => readSavedSecretCatalogForOperation({
          expectedScopeKey, operationContext: context, signal: input.signal, refreshCatalog: true,
        }));
        await verifyCurrent();
        const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot, { operationContext: context });
        savedSecretRecovery = { accountId, source: freshSource,
          resources: snapshot.savedSecretResources ?? [], resolveResourceValue: resourceId => {
            const value = materializer.resolve(formatSharedSavedSecretRefV1(resourceId));
            return value.status === 'ready' ? value.value : null;
          } };
      } catch { await verifyCurrent(); }
    }
    const history = await normalizeCliAccountSettingsHistoryAfterTransfer({ credentials: input.credentials, serverBaseUrl: base,
      isCurrent, signal: input.signal, savedSecretRecovery,
      destinationAuthority: { activeTransferredRoots: ['remoteHostsV1'], activePrivateCatalogRevisions: { remoteHosts: revision } } });
    return history.status === 'complete';
  };
  const readCatalog = async (): Promise<RemoteHostCatalogSnapshotV1> => {
    const storage = await readStorageContext();
    return loadRemoteHostCatalogProjectionV1({ ...storage, writePolicy: storage.admittedWritePolicy, signal: input.signal, assertCurrent,
      readRow, readSource, prepareSource, mutateCatalog, verifySource, cleanupSource });
  };
  const readCatalogForOperation = async (): Promise<RemoteHostCatalogSnapshotV1> => {
    const admitted = await readStorageContext('identity');
    const destination = await loadRemoteHostCatalogV1({ ...admitted, signal: input.signal, readRow });
    const catalog = destination.status === 'ready' && destination.revision === 'absent' ? await readCatalog() : destination;
    const current = await readStorageContext();
    return current.mode === admitted.mode ? catalog : { status: 'unavailable', reason: 'account-mode-mismatch' };
  };
  const readWorkspaceSshBinding = async (hostId: string,
    establishSshHostTrust: (connection: Pick<RemoteHostWorkspaceBindingV1, 'target' | 'port'>) => Promise<string>,
    secretSources: Parameters<typeof acquireSavedSecretMaterializerForOperation>[0]['secretSources'],
    registerRawForRedaction?: (value: string) => void,
  ): Promise<Uint8Array> => {
    const unavailable = () => Object.assign(new Error('The Remote Host SSH binding is unavailable'), { code: 'credential_unavailable' });
    const catalog = await readCatalogForOperation();
    const ssh = catalog.status === 'ready' ? catalog.hosts.find(host => host.id === hostId)?.ssh : undefined;
    if (!ssh || ssh.authMode === 'agent') throw unavailable();
    const ref = readRemoteHostSavedCredentialRefV1(ssh);
    if (!ref) throw unavailable();
    const connection = { target: ssh.target, ...(ssh.port == null ? {} : { port: ssh.port }) };
    const knownHostsPath = await establishSshHostTrust(connection);
    const { context, snapshot } = await readReferences([ref]);
    try {
      const materializer = await acquireSavedSecretMaterializerForOperation({ snapshot, operationContext: context,
        references: [{ ref }], signal: input.signal, secretSources });
      const secret = materializer.resolve(ref);
      if (secret.status !== 'ready') throw unavailable();
      registerRawForRedaction?.(secret.value);
      const binding: RemoteHostWorkspaceBindingV1 = { v: 1, ...connection, authMode: ssh.authMode, knownHostsPath, credential: secret.value };
      return new TextEncoder().encode(JSON.stringify(binding));
    } finally {
      if (!input.operationContext) context.withdrawCatalog();
    }
  };
  const mutationFailure = (error: unknown): MutationFailure => {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      if (error.code === 'outcome_unknown') return { status: 'outcome_unknown' };
      return { status: 'unavailable', reason: error.code };
    }
    return { status: 'unavailable', reason: 'remote_host_operation_failed' };
  };
  const mutateHosts = async (value: SaveInput | Address | DuplicateInput | CredentialInput): Promise<MutationResult> => {
    // A current destination mutation does not wait on retained-source/history maintenance.
    const catalog = await readCatalogForOperation();
    if (catalog.status !== 'ready') return { status: 'unavailable', reason: catalog.status === 'unavailable' ? catalog.reason : 'remote_host_catalog_incomplete' };
    if (catalog.revision !== value.expectedRevision) return { status: 'conflict', revision: catalog.revision === 'absent' ? -1 : catalog.revision };
    try {
      const sourceHostId = 'host' in value ? value.host.id : value.hostId;
      const previous = catalog.hosts.find(existing => existing.id === sourceHostId);
      let save: Omit<SaveInput, 'expectedRevision'> | undefined;
      if ('host' in value) {
        save = value;
      } else {
        if (!previous) return { status: 'unavailable', reason: 'remote_host_not_found' };
        if ('newHostId' in value) {
          if (catalog.hosts.some(host => host.id === value.newHostId)) {
            return { status: 'unavailable', reason: 'remote_host_duplicate_identity' };
          }
          save = { host: duplicateRemoteHostForActionV1(previous, { ...value, now: Date.now() }) };
        } else if ('credential' in value) {
          const { credential } = value;
          const resource = credential.kind === 'password' || credential.kind === 'private_key' ? credential : null;
          save = { host: changeRemoteHostCredentialForActionV1(previous, credential, Date.now()),
            ...(resource ? { referencedSavedSecretRevisions: [{ resourceId: resource.resourceId, revision: resource.expectedResourceRevision }] } : {}) };
        }
      }
      const host = save ? RemoteHostRecordV1Schema.parse(save.host) : undefined;
      const hostId = host?.id ?? sourceHostId;
      const hosts = !host ? catalog.hosts.filter(existing => existing.id !== hostId)
        : previous && sourceHostId === hostId ? catalog.hosts.map(existing => existing.id === hostId ? host : existing)
          : [...catalog.hosts, host];
      const savedSecretResources = save?.savedSecretResources;
      const resources = new Set(savedSecretResources?.map(resource => resource.resourceId));
      const refs = refsFor(hosts).filter(ref => { const parsed = parseSavedSecretRefV1(ref); return parsed.kind !== 'shared_resource' || !resources.has(parsed.resourceId); });
      const proofs = save?.referencedSavedSecretRevisions;
      let referencedSavedSecretRevisions: { resourceId: string; revision: number }[] = [];
      if (refs.length) {
        const { context, snapshot } = await readReferences(refs, proofs);
        const revisions = readSavedSecretRevisionsFromSnapshotV1(snapshot, refs, { operationContext: context });
        if (revisions.status !== 'ready') return { status: 'unavailable', reason: 'remote_host_reference_unavailable' };
        referencedSavedSecretRevisions = [...new Map([...revisions.resourcesByRef.values()].map(proof => [proof.resourceId, proof] as const)).values()];
      }
      referencedSavedSecretRevisions.push(...(savedSecretResources ?? []).map(resource => ({ resourceId: resource.resourceId, revision: 1 })));
      const storage = await readStorageContext();
      const source = catalog.revision === 'absent' ? await readSource() : null;
      const referenceCensus = savedSecretResources?.length ? SavedSecretCatalogReferenceCensusV1Schema.parse({
        scope: 'catalogs', accountMode: storage.mode, catalogs: {},
        remoteHosts: { revision: catalog.revision, resourceRefs: refsFor(catalog.hosts) },
      }) : undefined;
      if (referenceCensus && save?.referenceCensus && !isDeepStrictEqual(save.referenceCensus, referenceCensus))
        return { status: 'unavailable', reason: 'references-conflict' };
      const result = await mutateCatalog({ mutation: RemoteHostCatalogRowMutationV1Schema.parse({ expectedRevision: catalog.revision,
        content: sealRemoteHostCatalogContentV1({ ...storage, writePolicy: storage.admittedWritePolicy, record: { v: 1, hosts }, randomBytes: length => new Uint8Array(randomBytes(length)) }),
        referencedSavedSecretRevisions, ...(source ? { sourceSettingsVersion: source.version } : {}),
      }), ...(savedSecretResources?.length ? { savedSecretResources, referenceCensus } : {}) });
      return result.status === 'updated' ? { status: 'updated', hostId, revision: result.revision }
        : result.status === 'conflict' ? result : { status: 'unavailable', reason: result.status };
    } catch (error) {
      return mutationFailure(error);
    }
  };
  return { assertCurrent, readRow, readStorageContext, readCatalog, readCatalogForOperation, readWorkspaceSshBinding,
    saveHost: (value: SaveInput) => mutateHosts(value).catch(mutationFailure), removeHost: (value: Address) => mutateHosts(value),
    duplicateHost: (value: DuplicateInput) => mutateHosts(value), changeHostCredential: (value: CredentialInput) => mutateHosts(value) };
}

export type CliRemoteHostStore = ReturnType<typeof createCliRemoteHostStore>;

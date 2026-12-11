import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy, ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';
import { SavedSecretCatalogReferenceCensusV1Schema, type SharedSavedSecretCreateInputV1,
  type SavedSecretCatalogReferenceCensusV1 } from '../account/settings/savedSecretResourceActionsV1.js';
import type { LegacyRemoteHostRecordV1, RemoteHostRecordV1, RemoteHostCatalogRecordV1, RemoteHostCatalogSnapshotV1,
  RemoteHostCatalogRowReadResponseV1, RemoteHostCatalogRowMutationV1, RemoteHostCatalogRowMutationResponseV1 } from './remoteHostSchemasV1.js';
import { loadRemoteHostCatalogV1, readRetainedRemoteHostCatalogV1, RemoteHostCatalogRecordV1Schema,
  RemoteHostCatalogRowMutationV1Schema, sealRemoteHostCatalogContentV1 } from './remoteHostRecordV1.js';

export type RemoteHostRetainedSourceV1 = Readonly<{ version: number; raw: Readonly<Record<string, unknown>> }>;
export type RemoteHostCatalogProjectionPortsV1 = Readonly<{
  mode: 'plain' | 'e2ee'; material: AccountScopedContentCryptoMaterial | null; writePolicy: AdmittedAccountWritePolicy;
  readPredecessorHistory?: ReadAccountScopedPredecessorHistory; signal?: AbortSignal;
  assertCurrent(): void;
  readRow(): Promise<RemoteHostCatalogRowReadResponseV1>;
  readSource(): Promise<RemoteHostRetainedSourceV1>;
  prepareSource(source: RemoteHostRetainedSourceV1, hosts: readonly LegacyRemoteHostRecordV1[]): Promise<Readonly<{
    record: RemoteHostCatalogRecordV1; resources: readonly SharedSavedSecretCreateInputV1[];
    referencedSavedSecretRevisions: readonly Readonly<{ resourceId: string; revision: number }>[];
    dispose(): void;
  }>>;
  mutateCatalog(packet: Readonly<{ mutation: RemoteHostCatalogRowMutationV1;
    savedSecretResources?: readonly SharedSavedSecretCreateInputV1[];
    referenceCensus?: SavedSecretCatalogReferenceCensusV1 }>): Promise<RemoteHostCatalogRowMutationResponseV1>;
  verifySource(source: RemoteHostRetainedSourceV1, hosts: readonly RemoteHostRecordV1[]): Promise<boolean>;
  cleanupSource(source: RemoteHostRetainedSourceV1, revision: number): Promise<boolean>;
  hasPendingCleanup?(): boolean;
  /** Observing hosts can release initial rendering before doing retained-source writes. */
  beforeMaintenance?(): Promise<void>;
  onReady?(catalog: RemoteHostCatalogSnapshotV1): void | Promise<void>;
}>;
export type RemoteHostCatalogProjectionLoaderV1 = (input: RemoteHostCatalogProjectionPortsV1) => Promise<RemoteHostCatalogSnapshotV1>;

function sameHostSource(legacy: LegacyRemoteHostRecordV1, current: RemoteHostRecordV1): boolean {
  const { passwordEnc: _password, identityPrivateKeyEnc: _key, ...sourceSsh } = legacy.ssh;
  const { passwordSecretRef: _passwordRef, identityPrivateKeySecretRef: _keyRef, ...destinationSsh } = current.ssh;
  return JSON.stringify({ ...legacy, ssh: sourceSsh }) === JSON.stringify({ ...current, ssh: destinationSsh });
}

/** First ordinary reads transfer the complete retained root under the existing source/catalog CAS. */
export const loadRemoteHostCatalogProjectionV1: RemoteHostCatalogProjectionLoaderV1 = async input => {
  const assertCurrent = () => { input.signal?.throwIfAborted(); input.assertCurrent(); };
  const project = (row: RemoteHostCatalogRowReadResponseV1) => loadRemoteHostCatalogV1({
    mode: input.mode, material: input.material, readPredecessorHistory: input.readPredecessorHistory, signal: input.signal, readRow: async () => row,
  });
  // Return publication promises outside the domain catch so caller admission
  // refusals preserve their type instead of becoming generic catalog failures.
  const publish = async (catalog: RemoteHostCatalogSnapshotV1) => {
    assertCurrent();
    await input.onReady?.(catalog);
    assertCurrent();
    return catalog;
  };
  const finishCleanup = async (catalog: RemoteHostCatalogSnapshotV1, source?: RemoteHostRetainedSourceV1): Promise<RemoteHostCatalogSnapshotV1> => {
    if (catalog.status !== 'ready' || typeof catalog.revision !== 'number') return publish(catalog);
    await publish({ ...catalog, cleanup: 'pending' });
    let cleaned = false;
    try {
      if (!source && input.beforeMaintenance) {
        await input.beforeMaintenance();
        assertCurrent();
      }
      const captured = source ?? await input.readSource();
      assertCurrent();
      if (!Object.hasOwn(captured.raw, 'remoteHostsV1')) return publish(catalog);
      if (await input.verifySource(captured, catalog.hosts)) {
        assertCurrent();
        cleaned = await input.cleanupSource(captured, catalog.revision);
        assertCurrent();
      }
    } catch {
      assertCurrent();
    }
    return publish(cleaned ? catalog : { ...catalog, cleanup: 'pending' });
  };
  try {
    assertCurrent();
    const row = await input.readRow();
    assertCurrent();
    const initial = await project(row);
    assertCurrent();
    if (input.hasPendingCleanup?.()) return publish(initial.status === 'ready' ? { ...initial, cleanup: 'pending' } : initial);
    // A present row, including a partial row, and a tombstone never use source data.
    if (row.status !== 'absent') return row.status === 'present' || row.status === 'deleted' ? finishCleanup(initial) : publish(initial);
    if (initial.status !== 'ready') return publish(initial);
    const source = await input.readSource();
    assertCurrent();
    if (!Object.prototype.hasOwnProperty.call(source.raw, 'remoteHostsV1')) return publish(initial);
    const retained = readRetainedRemoteHostCatalogV1(source.raw.remoteHostsV1);
    if (retained.status !== 'ready') return publish({ status: 'unavailable', reason: 'remote_host_source_incomplete' });
    if (input.beforeMaintenance) {
      const hosts = retained.hosts.map(({ ssh: { passwordEnc: _password, identityPrivateKeyEnc: _key, ...ssh }, ...host }) => ({
        ...host, ssh,
      }));
      await publish({ status: 'partial', revision: 'absent', hosts, diagnostics: [] });
      await input.beforeMaintenance();
      assertCurrent();
    }
    const prepared = await input.prepareSource(source, retained.hosts);
    try {
      assertCurrent();
      const record = RemoteHostCatalogRecordV1Schema.parse(prepared.record);
      if (record.hosts.length !== retained.hosts.length || record.hosts.some((host, index) => !sameHostSource(retained.hosts[index]!, host))) {
        return publish({ status: 'unavailable', reason: 'remote_host_source_changed' });
      }
      const packet = { mutation: RemoteHostCatalogRowMutationV1Schema.parse({ expectedRevision: 'absent', sourceSettingsVersion: source.version,
        content: sealRemoteHostCatalogContentV1({ mode: input.mode, material: input.material, writePolicy: input.writePolicy, record }),
        referencedSavedSecretRevisions: prepared.referencedSavedSecretRevisions,
      }), ...(prepared.resources.length ? { savedSecretResources: prepared.resources,
        referenceCensus: SavedSecretCatalogReferenceCensusV1Schema.parse({ scope: 'catalogs', accountMode: input.mode, catalogs: {},
          remoteHosts: { revision: 'absent', resourceRefs: [] } }) } : {}) };
      assertCurrent();
      let mutation: RemoteHostCatalogRowMutationResponseV1;
      try { mutation = await input.mutateCatalog(packet); }
      catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'outcome_unknown') throw error;
        const observed = await project(await input.readRow());
        assertCurrent();
        if (observed.status !== 'ready' || typeof observed.revision !== 'number'
          || JSON.stringify(observed.hosts) !== JSON.stringify(record.hosts)) {
          return publish({ status: 'unavailable', reason: 'outcome_unknown' });
        }
        return finishCleanup(observed, source);
      }
      assertCurrent();
      if (mutation.status === 'updated') return finishCleanup({ status: 'ready', hosts: record.hosts,
        diagnostics: [], revision: mutation.revision }, source);
      if (mutation.status === 'conflict') {
        const observed = await project(await input.readRow());
        assertCurrent();
        return observed.status === 'ready' && typeof observed.revision === 'number'
          ? finishCleanup(observed) : publish({ status: 'unavailable', reason: 'remote_host_catalog_changed' });
      }
      return publish({ status: 'unavailable', reason: mutation.status });
    } finally { prepared.dispose(); }
  } catch {
    const unavailable: RemoteHostCatalogSnapshotV1 = {
      status: 'unavailable', reason: input.signal?.aborted ? 'cancelled' : 'remote_host_catalog_unavailable',
    };
    return input.onReady ? publish(unavailable) : unavailable;
  }
};

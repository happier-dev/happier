import { clearRecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import type {
  PromptLibraryArtifactStore,
  PromptLibraryStoredArtifact,
} from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { PromptArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';
import { deriveAccountPrivateArtifactCreateIdentityV1 } from '@happier-dev/protocol/artifacts/idScope';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { listArtifactHeadersV1, selectArtifactHeaderPageV1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import type { WorkflowDefinitionArtifactOperations } from '@happier-dev/protocol/actions';
import type { ArtifactContentRead, LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { artifactContentUnavailable, withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import { awaitPendingArtifactInventory } from '@/sync/engine/artifacts/syncArtifacts';
import { encodeArtifactListCursor } from '@/sync/api/artifacts/apiArtifacts';
import type { ArtifactFolderActionPortV1 } from '@happier-dev/protocol/prompts/library/promptFolderActionsV1';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { randomUUID } from '@/platform/randomUUID';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isArtifactInventoryLoaded } from '@/sync/domains/artifacts/artifactInventory';
import { readPromptLibraryCatalogInCapturedAccount } from '@/sync/engine/settings/promptLibraryCatalogEngine';

function readCompleteAccountArtifactInventory(scope: ServerAccountScope, kinds?: readonly string[]) {
  const state = readRegisteredStorageState();
  if (!state || !isArtifactInventoryLoaded(state, kinds)
    || !areServerAccountScopesEqual(getActiveServerAccountScope(), scope)
    || !areServerAccountScopesEqual(state.settingsScope, scope)) return null;
  const rows = Object.values(state.artifacts).filter(artifact => {
    if (!kinds) return true;
    const kind = artifact.rawHeader?.kind ?? artifact.header?.kind ?? artifact.kindHint;
    // Later arrivals retain the census fact. An unknown locked row can still
    // belong to this selection; only a known different kind excludes it.
    return typeof kind !== 'string' || kinds.includes(kind);
  });
  // Loaded membership can still contain a refused matching header observation.
  if (!rows.every(artifact => artifact.isDecrypted && artifact.rawHeader && artifact.access !== undefined)) return null;
  return kinds ? rows.filter(artifact => typeof artifact.rawHeader?.kind === 'string' && kinds.includes(artifact.rawHeader.kind)) : rows;
}

/** A Home names a person's Artifact by Account id and a Team's by its typed owner; the library reads one owner. */
function readLibraryItemOwner(row: Readonly<{ owner?: PromptLibraryStoredArtifact['owner']; ownerAccountId?: string }>) {
  return row.owner ?? (row.ownerAccountId ? { kind: 'account' as const, accountId: row.ownerAccountId } : undefined);
}

/** Keep reads and the writes they derive in one exact Home/Account lifetime. */
export async function withUiPromptLibraryArtifactStore<T>(
  run: (store: PromptLibraryArtifactStore, account: LazyActionAccountContext) => Promise<T>,
  options?: Readonly<{ serverId?: string | null; expectedAccountId?: string; signal?: AbortSignal }>,
): Promise<T> {
  throwIfAborted(options?.signal);
  const serverId =
    options?.serverId?.trim() || getActiveServerAccountScope()?.serverId;
  if (!serverId)
    throw Object.assign(new Error('Prompt library Home is unavailable'), {
      code: 'content_unavailable',
    });
  const { captureLazyActionAccountContext } =
    await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(
    serverId,
    options?.signal,
  );
  try {
    if (options?.expectedAccountId !== undefined && options.expectedAccountId !== account.accountId)
      throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
    return await run(
      createUiPromptLibraryArtifactStore(account.workflowArtifacts, account),
      account,
    );
  } finally {
    account.dispose();
  }
}

type QualifiedArtifactHeader = Readonly<{
  header: Readonly<Record<string, unknown>>;
  access: PromptLibraryStoredArtifact['access'];
  authoredBy?: PromptLibraryStoredArtifact['authoredBy'];
}> | null;

/** A preparation owns these qualified reads and discards them when it finishes. */
export async function withUiPromptLibraryArtifactReader<T>(
  run: (
    reader: Readonly<{
      readArtifact(
        ref: Omit<PromptArtifactRefV1, 'kind'> & Readonly<{ kind?: string; own?: true }>,
      ): Promise<PromptLibraryStoredArtifact | null>;
      readArtifactHeader(
        ref: PromptArtifactRefV1,
      ): Promise<QualifiedArtifactHeader>;
      readArtifactHeaders(refs: readonly PromptArtifactRefV1[]): Promise<PromiseSettledResult<QualifiedArtifactHeader>[]>;
    }>,
  ) => Promise<T>,
  options?: Readonly<{ serverId?: string | null; signal?: AbortSignal; accountContext?: LazyActionAccountContext }>,
): Promise<T> {
  const defaultServerId =
    options?.serverId?.trim() || options?.accountContext?.serverId || getActiveServerAccountScope()?.serverId;
  const accounts = new Map<string, Promise<LazyActionAccountContext>>();
  const headers = new Map<string, Map<string, Promise<QualifiedArtifactHeader>>>();
  const accountFor = (ref: Pick<PromptArtifactRefV1, 'serverId'>) => {
    throwIfAborted(options?.signal);
    const serverId = ref.serverId?.trim() || defaultServerId;
    if (!serverId)
      throw Object.assign(new Error('Prompt library Home is unavailable'), {
        code: 'content_unavailable',
      });
    const borrowed = options?.accountContext;
    if (borrowed && areServerProfileIdentifiersEquivalent(serverId, borrowed.serverId)) {
      borrowed.assertCurrent();
      return { serverId: borrowed.serverId, pending: Promise.resolve(borrowed) };
    }
    let pending = accounts.get(serverId);
    if (!pending) {
      pending = import('@/sync/ops/actions/actionAccountContext').then(
        ({ captureLazyActionAccountContext }) =>
          captureLazyActionAccountContext(serverId, options?.signal),
      );
      accounts.set(serverId, pending);
    }
    return { serverId, pending };
  };
  const readArtifactHeaders = (refs: readonly PromptArtifactRefV1[]) => {
    const groups = new Map<string, { pending: Promise<LazyActionAccountContext>; ids: Set<string> }>();
    const locations = refs.map(ref => {
      try {
        const { serverId, pending } = accountFor(ref);
        let group = groups.get(serverId);
        if (!group) {
          group = { pending, ids: new Set() };
          groups.set(serverId, group);
        }
        if (!headers.get(serverId)?.has(ref.artifactId)) group.ids.add(ref.artifactId);
        return { serverId, id: ref.artifactId } as const;
      } catch (reason) {
        return { reason } as const;
      }
    });
    for (const [serverId, group] of groups) {
      if (group.ids.size === 0) continue;
      const ids = [...group.ids];
      const batch = group.pending.then(account => account.readArtifactHeaders(ids, { signal: options?.signal }));
      const homeHeaders = headers.get(serverId) ?? new Map<string, Promise<QualifiedArtifactHeader>>();
      headers.set(serverId, homeHeaders);
      ids.forEach((id, index) => homeHeaders.set(id, batch.then(results => {
        const result = results[index];
        if (result?.status === 'rejected') throw result.reason;
        if (result?.value === null) return null;
        const artifact = result?.value;
        if (!artifact?.isDecrypted || !artifact.rawHeader || artifact.access === undefined)
          throw artifactContentUnavailable(artifact);
        return { header: artifact.rawHeader, access: artifact.access, authoredBy: artifact.authoredBy };
      })));
    }
    return Promise.allSettled(locations.map(async location => {
      if ('reason' in location) throw location.reason;
      const { serverId, id } = location;
      const pending = groups.get(serverId)!.pending;
      const artifact = await headers.get(serverId)!.get(id)!;
      (await pending).assertCurrent();
      return artifact;
    }));
  };
  try {
    return await run({
      readArtifactHeaders,
      readArtifact: async (ref) => {
        const { pending } = accountFor(ref);
        const account = await pending;
        return createUiPromptLibraryArtifactStore(
          account.workflowArtifacts, account,
        ).read(ref.artifactId, { signal: options?.signal, ...(ref.own ? { ownLibraryItemIds: new Set([ref.artifactId]) } : {}) });
      },
      readArtifactHeader: async (ref) => {
        const [result] = await readArtifactHeaders([ref]);
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      },
    });
  } finally {
    await Promise.all(
      [...accounts.values()].map(async (pending) => {
        try {
          (await pending).dispose();
        } catch {
          /* Failed captures release their own lifetime. */
        }
      }),
    );
  }
}

/** The Action host already owns an exact Account Artifact transport and CAS. */
export function createUiPromptLibraryArtifactStore(
  artifacts: WorkflowDefinitionArtifactOperations,
  account: LazyActionAccountContext,
): PromptLibraryArtifactStore & Readonly<{ organization: ArtifactFolderActionPortV1 }>;
export function createUiPromptLibraryArtifactStore(
  artifacts: WorkflowDefinitionArtifactOperations,
  account?: LazyActionAccountContext,
): PromptLibraryArtifactStore;
export function createUiPromptLibraryArtifactStore(
  artifacts: WorkflowDefinitionArtifactOperations,
  account?: LazyActionAccountContext,
): PromptLibraryArtifactStore {
  const storedArtifact = (artifact: ArtifactContentRead | Awaited<ReturnType<WorkflowDefinitionArtifactOperations['read']>>): PromptLibraryStoredArtifact | null => artifact ? {
    id: artifact.artifactId, revision: artifact.revision, header: artifact.header,
    body: typeof artifact.body === 'string' ? artifact.body : null,
    ...(artifact.provenance ? { provenance: artifact.provenance } : {}),
    ...(artifact.authoredBy ? { authoredBy: artifact.authoredBy } : {}),
    owned: artifact.access === 'owner', access: artifact.access,
    ...(artifact.owner ? { owner: artifact.owner } : {}),
    ...(artifact.ownerDisplayName === undefined ? {} : { ownerDisplayName: artifact.ownerDisplayName }),
    ...(artifact.canDelete === undefined ? {} : { canDelete: artifact.canDelete }),
    ...('artifact' in artifact ? { storageMode: artifact.storageMode,
      ...(artifact.artifact.canManageGrants === undefined ? {} : { canManageGrants: artifact.artifact.canManageGrants }) } : {}),
  } : null;
  const organization: ArtifactFolderActionPortV1 | undefined = account ? {
    serverId: account.serverId,
    matchesServerId: serverId => areServerProfileIdentifiersEquivalent(serverId, account.serverId),
    assertCurrent: account.assertCurrent,
    readLibraryItem: async (id, signal) => storedArtifact(await account.readArtifactContent(id, { signal, prepareRecipientKeys: false })),
    readCatalog: (signal, key = 'folders') => readPromptLibraryCatalogInCapturedAccount(account, signal, key),
    writeRecord: async (input, signal) => {
      const { writePromptLibraryRecordAndPublishInContext } = await import('@/sync/api/account/apiPromptLibraryCatalog');
      return await writePromptLibraryRecordAndPublishInContext(account, input, signal);
    },
    readArtifactHeaders: async (artifactIds, signal) => {
      const results = await account.readArtifactHeaders(artifactIds, { signal });
      account.assertCurrent();
      throwIfAborted(signal);
      return results.flatMap(result => {
        if (result.status === 'rejected') throw result.reason;
        const artifact = result.value;
        if (!artifact) return [];
        if (!artifact.isDecrypted || !artifact.rawHeader || artifact.access === undefined)
          throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
        return [{ artifactId: artifact.id, header: artifact.rawHeader, owned: artifact.access === 'owner' }];
      });
    },
  } : undefined;
  return {
    ...(organization ? { organization } : {}),
    ...(account ? { readMany: async (ids: readonly string[], options?: Parameters<PromptLibraryArtifactStore['read']>[1]) => {
      throwIfAborted(options?.signal);
      const results = await account.readArtifactContents(ids, options);
      account.assertCurrent(); throwIfAborted(options?.signal);
      return results.map(result => result.status === 'rejected' ? result
        : { status: 'fulfilled' as const, value: storedArtifact(result.value) });
    }, readHeadersByIds: async (ids: readonly string[], options?: Readonly<{ signal?: AbortSignal }>) => {
      throwIfAborted(options?.signal);
      if (ids.length === 0) return [];
      const batch = account.readArtifactHeaders(ids, options);
      return Promise.allSettled(ids.map(async (_id, index) => {
        const result = (await batch)[index];
        if (result?.status === 'rejected') throw result.reason;
        if (!result) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
        const artifact = result.value;
        account.assertCurrent(); throwIfAborted(options?.signal);
        if (!artifact) return null;
        if (!artifact.isDecrypted || !artifact.rawHeader || artifact.bodyVersion === undefined || artifact.access === undefined)
          throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
        return { id: artifact.id, header: artifact.rawHeader, body: null,
          revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
          ...(artifact.authoredBy ? { authoredBy: artifact.authoredBy } : {}),
          ...(artifact.provenance ? { provenance: artifact.provenance } : {}), owned: artifact.access === 'owner', access: artifact.access,
          owner: artifact.owner, ownerDisplayName: artifact.ownerDisplayName };
      }));
    } } : {}),
    read: async (id, options) => {
      throwIfAborted(options?.signal);
      const artifact = await (account ? account.readArtifactContent(id, options) : artifacts.read(id, options));
      return storedArtifact(artifact);
    },
    create: async ({ creationSource, ...input }) => {
      throwIfAborted(input.signal);
      if (creationSource !== undefined) {
        if (!account) throw artifactContentUnavailable();
        const identity = await withActionAccountRequestSignal(account, input.signal, async signal => {
          const { accountMode, encryption } = await account.resolveAccountEncryption(signal);
          if (accountMode === 'plain') return deriveAccountPrivateArtifactCreateIdentityV1(account.accountId, creationSource, null);
          if (!encryption) throw artifactContentUnavailable();
          const readHistory = encryption.createAccountContentHistoryReader(signal);
          if (!readHistory) {
            return deriveAccountPrivateArtifactCreateIdentityV1(account.accountId, creationSource, encryption.getContentPrivateKey());
          }
          // Copy IDs keep their original key across recovery-key replacement. The current Artifact codec still owns writes.
          const history = await readHistory();
          try {
            account.assertCurrent();
            throwIfAborted(signal);
            if (!history) throw artifactContentUnavailable();
            return deriveAccountPrivateArtifactCreateIdentityV1(account.accountId, creationSource, history.legacyContentKey);
          } finally {
            clearRecoverySelectedResealHistory(history);
          }
        });
        const created = await account.createArtifactDocument({ ...input, ...identity });
        return { artifactId: created.artifactId, revision: created.revision, acknowledgedBody: created.artifact.body,
          ...(created.own ? { own: created.own } : {}) };
      }
      const artifactId = randomUUID();
      if (account) {
        const created = await account.createArtifactDocument({ ...input, artifactId });
        return { artifactId: created.artifactId, revision: created.revision, ...(created.own ? { own: created.own } : {}) };
      }
      await artifacts.create({ ...input, artifactId });
      return artifactId;
    },
    update: async (input) => {
      throwIfAborted(input.signal);
      const result = await artifacts.update(input);
      if (!result.ok) throw createActionExecuteFailureError(result);
      return { revision: result.revision };
    },
    delete: async ({ artifactId, expectedRevision, signal }) => {
      throwIfAborted(signal);
      const result = await artifacts.delete(artifactId, { expectedRevision, ...(signal ? { signal } : {}) });
      if (!result.ok) throw createActionExecuteFailureError(result);
    },
    list: async (options) => {
      throwIfAborted(options?.signal);
      account?.assertCurrent();
      const scope = account?.accountLifetime.scope;
      // A selective read must not wait for an unrelated full inventory scan.
      const filtered = (options?.coarseKind !== undefined || options?.kinds !== undefined) && account !== undefined;
      // Background inventory deliberately omits private attribution. Demand the
      // existing header projection when listing Skills so absence stays honest.
      const skills = options?.coarseKind === 'skill' || options?.kinds?.includes('prompt_bundle.v2');
      let rows = scope && !skills ? readCompleteAccountArtifactInventory(scope, options?.kinds) : null;
      if (!filtered && !rows && account && scope
        && areServerAccountScopesEqual(getActiveServerAccountScope(), scope)
        && areServerAccountScopesEqual(readRegisteredStorageState()?.settingsScope, scope)) {
        await withActionAccountRequestSignal(account, options?.signal, async signal => {
          await awaitPendingArtifactInventory({ scope, credentials: account.credentials, signal });
        });
        account.assertCurrent();
        throwIfAborted(options?.signal);
        rows = readCompleteAccountArtifactInventory(scope);
      }
      if (account && rows) {
        // Membership was already admitted above. Pure canonical selection does
        // not pretend these local rows are a new HTTP classification witness.
        const page = selectArtifactHeaderPageV1({
          items: rows.map(artifact => ({ artifactId: artifact.id,
            header: artifact.isDecrypted ? artifact.rawHeader ?? {} : {},
            provenance: artifact.provenance, headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion,
            createdAt: artifact.createdAt, updatedAt: artifact.updatedAt, access: artifact.access,
            owner: readLibraryItemOwner(artifact), ownerDisplayName: artifact.ownerDisplayName })),
          options,
          encodeCursor: item => account.encodeArtifactListCursor(item),
        });
        account.assertCurrent();
        return { items: page.items.map(item => ({ id: item.artifactId, header: item.header,
          ...(item.bodyVersion === undefined ? {} : { revision: { headerVersion: item.headerVersion, bodyVersion: item.bodyVersion } }),
          ...(item.provenance ? { provenance: item.provenance } : {}),
          updatedAtMs: item.updatedAt, owned: item.access === 'owner', owner: readLibraryItemOwner(item), ownerDisplayName: item.ownerDisplayName })), coverage: 'complete',
          ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
      }
      const page = account ? await listArtifactHeadersV1({
        options: { ...options, includeBody: false },
        readPage: pageOptions => account.listArtifacts(pageOptions ?? {}),
        encodeCursor: encodeArtifactListCursor,
      }) : await artifacts.list({ ...options, includeBody: false });
      return {
        items: page.items.map((item) => ({
          id: item.artifactId,
          header: item.header,
          ...(item.bodyVersion === undefined ? {} : { revision: { headerVersion: item.headerVersion, bodyVersion: item.bodyVersion } }),
          ...(item.provenance ? { provenance: item.provenance } : {}),
          updatedAtMs: item.updatedAt,
          owned: item.access === 'owner', owner: readLibraryItemOwner(item), ownerDisplayName: item.ownerDisplayName,
        })),
        coverage: page.coverage === 'partial' || page.items.some(
          (item) => Object.keys(item.header).length === 0,
        )
          ? 'partial'
          : 'complete',
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      };
    },
  };
}

import { PromptStacksV1Schema } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import type { PromptArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';
import {
  resolvePromptStackSystemAppendBlocksV1,
  PromptStackPreparationError,
  type PromptStackScopeV1,
  type PromptStackSystemAppendInputV1,
  type PromptStackSystemAppendResultV1,
} from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';

import {
  createCredentialedAccountArtifactStore,
  ArtifactEncryptionMaterialUnavailableError,
} from '@/api/artifacts/accountArtifactStore';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import {
  readStoredCredentialsForServerId,
  sameStoredCredentials,
  type StoredCredentials,
} from '@/persistence';
import { resolveCliHomeTarget, resolveCurrentCliHomeTarget } from '@/server/homeTarget';
import { getServerProfile, isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { HomeTargetResolutionError } from '@happier-dev/cli-common/homeTarget';
import { logger } from '@/ui/logger';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { recordPromptPreparationFailure, classifyHomeReadPreparationError } from './homeReadPreparationError';

const promptReadErrorCodes = new Set([
  'artifact_read_unavailable', 'artifact_read_invalid', 'artifact_encryption_material_unavailable',
  'artifact_account_mode_mismatch', 'account_encryption_mode_unavailable', 'artifact_content_unavailable',
  'content_unavailable', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'ERR_NETWORK',
]);

export type CliPromptLibraryArtifactReader = Required<
  Pick<PromptStackSystemAppendInputV1, 'readArtifact' | 'readArtifactHeader' | 'readArtifacts'>
> & Readonly<{
  readScope: () => Promise<PromptStackScopeV1 | null>;
  readSettledArtifactHeaders: NonNullable<PromptStackSystemAppendInputV1['readArtifactHeaders']>;
  readArtifactHeaders(refs: readonly PromptArtifactRefV1[]): Promise<
    Awaited<ReturnType<NonNullable<PromptStackSystemAppendInputV1['readArtifactHeader']>>>[]
  >;
  readProjectRevision(ref: Readonly<{ artifactId: string; serverId: string }>,
    selection: Readonly<{ bodyVersion: number; projectSourceId: string }>):
    ReturnType<ReturnType<typeof createCredentialedAccountArtifactStore>['readRevisionContent']>;
}>;
export type CliPromptLibraryArtifactReaderOptions = Readonly<{
  credentials?: StoredCredentials | null;
  requireRequesterCredentialScope?: boolean;
  serverId?: string | null;
  signal?: AbortSignal;
  operationContext?: SavedSecretOperationContextV1;
}>;
export type CliPromptStackSystemAppendInput = Omit<
  PromptStackSystemAppendInputV1,
  'readArtifact' | 'readArtifactHeader' | 'readArtifactHeaders' | 'readArtifacts' | 'readScope' | 'promptStacksV1'
> &
  Pick<PromptStackSystemAppendInputV1, 'readArtifactHeader' | 'readArtifactHeaders' | 'readArtifacts'> &
  Partial<Pick<CliPromptLibraryArtifactReader, 'readArtifact'>> &
  CliPromptLibraryArtifactReaderOptions &
  Readonly<{ settings?: unknown; promptStacksV1?: unknown }>;

/** Only this finite preparation retains qualified credential/store/header reads. */
export async function withCliPromptLibraryArtifactReader<T>(
  run: (reader: CliPromptLibraryArtifactReader) => Promise<T>,
  options?: CliPromptLibraryArtifactReaderOptions,
): Promise<T> {
  const activeServerId = configuration.activeServerId;
  const activeServerHttpBaseUrl = resolveServerHttpBaseUrl();
  const defaultServerId = options?.serverId?.trim() || options?.credentials?.requesterSessionCredentialScope?.serverId || activeServerId;
  const resolveTarget = (serverId: string) => serverId === activeServerId
    ? resolveCurrentCliHomeTarget()
    : resolveCliHomeTarget({ kind: 'saved_profile', profileRef: serverId });
  const assertOperationCurrent = async () => {
    options?.signal?.throwIfAborted();
    const operation = options?.operationContext;
    if (operation && (!options?.credentials || !sameStoredCredentials(operation.credentials, options.credentials)
      || !await operation.isCurrent())) throw new ArtifactEncryptionMaterialUnavailableError();
  };
  const stores = new Map<
    string,
    Promise<
      Readonly<{
        serverId: string;
        serverUrl: string;
        accountId: string | null;
        store: ReturnType<typeof createCredentialedAccountArtifactStore> | null;
      }>
    >
  >();
  type HeaderResult = Awaited<ReturnType<ReturnType<typeof createCredentialedAccountArtifactStore>['readHeaders']>>[number];
  type ArtifactResult = Awaited<ReturnType<ReturnType<typeof createCredentialedAccountArtifactStore>['readMany']>>[number];
  const headers = new Map<string, Promise<HeaderResult>>();
  const artifacts = new Map<string, Promise<ArtifactResult>>();
  const storeForHome = (serverId: string) => {
    options?.signal?.throwIfAborted();
    let pending = stores.get(serverId);
    if (!pending) {
      pending = (async () => {
        const operation = options?.operationContext;
        if (operation) {
          await assertOperationCurrent();
          if (!await isServerProfileHomeIdentity(defaultServerId, serverId)) throw new ArtifactEncryptionMaterialUnavailableError();
          // The captured invocation owns transport and Account credentials. Saved
          // profiles only resolve same-Home aliases; they never supply private material.
          return { serverId, serverUrl: operation.serverHttpBaseUrl,
            accountId: readAccountIdFromToken(operation.credentials.token),
            store: createCredentialedAccountArtifactStore(operation.credentials) };
        }
        const requesterScope = options?.credentials?.requesterSessionCredentialScope;
        if (requesterScope) {
          if (!await isServerProfileHomeIdentity(requesterScope.serverId, serverId)) throw new ArtifactEncryptionMaterialUnavailableError();
          // Exact Home was established by the private credential owner. Do not
          // use another Account's credentials; saved bindings only prove aliases.
          return { serverId: requesterScope.serverId, serverUrl: requesterScope.serverHttpBaseUrl,
            accountId: readAccountIdFromToken(options.credentials!.token),
            store: createCredentialedAccountArtifactStore(options.credentials!) };
        }
        if (options?.requireRequesterCredentialScope) throw new PromptStackPreparationError('unavailable');
        const target = await resolveTarget(serverId);
        if (!target.profileId && serverId !== activeServerId)
          throw new Error('prompt_library_home_unavailable');
        const profileId = target.profileId ? (await getServerProfile(target.profileId)).id : activeServerId;
        const isBoundHome = await isServerProfileHomeIdentity(defaultServerId, serverId);
        const useBoundCredentials = options?.credentials !== undefined && isBoundHome;
        const credentials =
          useBoundCredentials
            ? options?.credentials
            : await readStoredCredentialsForServerId(profileId);
        options?.signal?.throwIfAborted();
        return {
          serverId: profileId,
          // Saved profiles establish Home/Account identity. The current Home's
          // admitted invocation/runtime route is owned by session transport.
          serverUrl: profileId === activeServerId && isBoundHome ? activeServerHttpBaseUrl : target.applicationUrl,
          accountId: credentials ? readAccountIdFromToken(credentials.token) : null,
          store: credentials ? createCredentialedAccountArtifactStore(credentials) : null,
        };
      })();
      stores.set(serverId, pending);
    }
    return { serverId, pending };
  };
  const read = async <T>(operation: 'scope' | 'artifact' | 'header', ref: PromptArtifactRefV1 | undefined,
    load: () => Promise<T>): Promise<T> => {
    try {
      await assertOperationCurrent();
      const result = await load();
      await assertOperationCurrent();
      return result;
    }
    catch (error) {
      recordPromptPreparationFailure(operation === 'scope' ? 'artifact.scope' : operation === 'header' ? 'artifact.header' : 'artifact', error);
      options?.signal?.throwIfAborted();
      const code: unknown = error && typeof error === 'object'
        ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
      const status: unknown = error && typeof error === 'object'
        ? Object.getOwnPropertyDescriptor(error, 'status')?.value : undefined;
      // Never carry raw error text, HTTP payload/config, credentials, refs or Account ids into diagnostics.
      logger.infoFile('Prompt library read failed', {
        operation,
        errorCode: error instanceof HomeTargetResolutionError ? error.code
          : typeof code === 'string' && promptReadErrorCodes.has(code) ? code : 'unclassified',
        httpStatus: typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
        qualifiedHome: Boolean(ref?.serverId),
        privateRequester: Boolean(options?.credentials?.requesterSessionCredentialScope),
      });
      if (error instanceof HomeTargetResolutionError) {
        // Keep the typed configuration cause across Protocol preparation without
        // publishing the private Home/reference carried in its error text.
        const reason = operation !== 'scope' && error.code === 'profile_missing' ? 'not_found' : 'unavailable';
        throw Object.assign(new PromptStackPreparationError(reason, ref), { cause: error });
      }
      throw classifyHomeReadPreparationError(error, ref);
    }
  };
  const readSettledArtifactHeaders: CliPromptLibraryArtifactReader['readSettledArtifactHeaders'] = async refs => {
    const byHome = new Map<string, Set<string>>();
    const headerKey = (serverId: string, id: string) => JSON.stringify([serverId, id]);
    const addressed = refs.map(ref => ({ ref, serverId: ref.serverId?.trim() || defaultServerId }));
    for (const { ref, serverId } of addressed) {
      if (headers.has(headerKey(serverId, ref.artifactId))) continue;
      const ids = byHome.get(serverId) ?? new Set<string>();
      ids.add(ref.artifactId);
      byHome.set(serverId, ids);
    }
    for (const [serverId, ids] of byHome) {
      const artifactIds = [...ids];
      const batch = (async () => {
        await assertOperationCurrent();
        const { serverUrl, store } = await storeForHome(serverId).pending;
        if (!store) throw new ArtifactEncryptionMaterialUnavailableError();
        return runWithServerHttpBaseUrl(serverUrl, () =>
          store.readHeaders(artifactIds, { signal: options?.signal, prepareRecipients: false }));
      })();
      for (const [index, id] of artifactIds.entries()) {
        headers.set(headerKey(serverId, id), batch.then<HeaderResult, HeaderResult>(
          rows => rows[index] ?? { status: 'rejected', reason: Object.assign(new Error('artifact_read_invalid'), { code: 'artifact_read_invalid' }) },
          reason => ({ status: 'rejected', reason }),
        ));
      }
    }
    return Promise.allSettled(addressed.map(({ ref, serverId }) => read('header', ref, async () => {
      const result = await headers.get(headerKey(serverId, ref.artifactId))!;
      if (result.status === 'rejected') throw result.reason;
      const artifact = result.value;
      return artifact ? { header: artifact.header, access: artifact.access,
        ...(artifact.authoredBy ? { authoredBy: artifact.authoredBy } : {}) } : null;
    })));
  };
  const readArtifacts: CliPromptLibraryArtifactReader['readArtifacts'] = async refs => {
    const byHome = new Map<string, { serverId: string; own?: true; ids: Set<string> }>();
    const artifactKey = (serverId: string, id: string, own?: true) => JSON.stringify([serverId, id, own === true]);
    const addressed = refs.map(ref => ({ ref, serverId: ref.serverId?.trim() || defaultServerId }));
    for (const { ref, serverId } of addressed) {
      if (artifacts.has(artifactKey(serverId, ref.artifactId, ref.own))) continue;
      const key = JSON.stringify([serverId, ref.own === true]);
      const group = byHome.get(key) ?? { serverId, own: ref.own, ids: new Set<string>() };
      group.ids.add(ref.artifactId);
      byHome.set(key, group);
    }
    for (const { serverId, own, ids } of byHome.values()) {
      const artifactIds = [...ids];
      const batch = (async () => {
        await assertOperationCurrent();
        const { serverUrl, store } = await storeForHome(serverId).pending;
        if (!store) throw new ArtifactEncryptionMaterialUnavailableError();
        return runWithServerHttpBaseUrl(serverUrl, () => store.readMany(artifactIds, {
          signal: options?.signal, ...(own ? { ownLibraryItemIds: ids } : {}),
        }));
      })();
      for (const [index, id] of artifactIds.entries()) {
        artifacts.set(artifactKey(serverId, id, own), batch.then<ArtifactResult, ArtifactResult>(
          rows => rows[index] ?? { status: 'rejected', reason: Object.assign(new Error('artifact_read_invalid'), { code: 'artifact_read_invalid' }) },
          reason => ({ status: 'rejected', reason }),
        ));
      }
    }
    return Promise.allSettled(addressed.map(({ ref, serverId }) => read('artifact', ref, async () => {
      const result = await artifacts.get(artifactKey(serverId, ref.artifactId, ref.own))!;
      if (result.status === 'rejected') throw result.reason;
      const artifact = result.value;
      return artifact
        ? {
            id: artifact.artifactId,
            revision: artifact.revision,
            header: artifact.header,
            access: artifact.access,
            ...(artifact.authoredBy ? { authoredBy: artifact.authoredBy } : {}),
            body: typeof artifact.body === 'string' ? artifact.body : null,
          }
        : null;
    })));
  };
  const readArtifactHeaders: CliPromptLibraryArtifactReader['readArtifactHeaders'] = async refs => (
    await readSettledArtifactHeaders(refs)
  ).map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
  return run({
    readProjectRevision: async (ref, selection) => read('artifact', undefined, async () => {
      if (!options?.credentials || !await isServerProfileHomeIdentity(defaultServerId, ref.serverId)) return null;
      const { pending } = storeForHome(defaultServerId);
      const { store, serverUrl } = await pending;
      if (!store) throw new ArtifactEncryptionMaterialUnavailableError();
      return runWithServerHttpBaseUrl(serverUrl, () =>
        store.readRevisionContent(ref.artifactId, { ...selection, signal: options?.signal }));
    }),
    readScope: async () => read('scope', undefined, async () => {
      const { pending } = storeForHome(defaultServerId);
      const bound = await pending;
      options?.signal?.throwIfAborted();
      // Canonical Profile aliases share the existing capture rather than load
      // another Account when Protocol qualifies the formerly omitted Home.
      stores.set(bound.serverId, pending);
      return bound.accountId ? { serverId: bound.serverId, accountId: bound.accountId } : null;
    }),
    readArtifact: async ref => {
      const result = (await readArtifacts([ref]))[0]!;
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    },
    readArtifactHeaders,
    readSettledArtifactHeaders,
    readArtifactHeader: async ref => (await readArtifactHeaders([ref]))[0] ?? null,
    readArtifacts,
  });
}

/** The Protocol owner composes and validates; this host only supplies transport. */
export async function resolveCliPromptStackSystemAppendBlocks(
  args: CliPromptStackSystemAppendInput,
  reader?: CliPromptLibraryArtifactReader,
): Promise<PromptStackSystemAppendResultV1> {
  const promptStacksV1 = PromptStacksV1Schema.parse(args.promptStacksV1);
  const resolve = async (reader: CliPromptLibraryArtifactReader) =>
    resolvePromptStackSystemAppendBlocksV1({
      ...args,
      readScope: !args.readArtifact || args.credentials ? async () => {
        const scope = await reader.readScope();
        return scope && args.profileId?.trim() ? { ...scope, profileId: args.profileId.trim() } : scope;
      } : undefined,
      promptStacksV1,
      readArtifact: args.readArtifact ?? reader.readArtifact,
      readArtifactHeader: args.readArtifact ? args.readArtifactHeader : args.readArtifactHeader ?? reader.readArtifactHeader,
      readArtifactHeaders: args.readArtifactHeaders
        ?? (args.readArtifact || args.readArtifactHeader ? undefined : reader.readSettledArtifactHeaders),
      readArtifacts: args.readArtifact ? args.readArtifacts : args.readArtifacts ?? reader.readArtifacts,
    });
  return reader ? resolve(reader) : withCliPromptLibraryArtifactReader(resolve, { ...args, serverId: args.scope?.serverId ?? args.serverId });
}

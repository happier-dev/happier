import {
  ArtifactSharedFolderCreateInputV1Schema,
  ArtifactSharedFolderFailureV1Schema,
  ArtifactSharedFolderGrantRemoveInputV1Schema,
  ArtifactSharedFolderGrantSetInputV1Schema,
  ArtifactSharedFolderGrantsMutationResponseV1Schema,
  ArtifactSharedFolderGrantsV1Schema,
  ArtifactSharedFolderListResponseV1Schema,
  ArtifactSharedFolderParentInputV1Schema,
  ArtifactSharedFolderPlaceArtifactInputV1Schema,
  ArtifactSharedFolderPlaceArtifactResponseV1Schema,
  ArtifactSharedFolderPlacementPreviewV1Schema,
  ArtifactSharedFolderPlacementV1Schema,
  ArtifactSharedFolderReparentResponseV1Schema,
  ArtifactSharedFolderV1Schema,
  type ArtifactSharedFolderCreateInputV1,
  type ArtifactSharedFolderFailureV1,
  type ArtifactSharedFolderGrantsV1,
  type ArtifactSharedFolderKeyPreparationV1,
  type ArtifactSharedFolderV1,
} from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import { runArtifactRecipientKeyPreparationV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceContributedAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { z } from 'zod/mini';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { HappyError } from '@/utils/errors/errors';
import { createArtifactAccessApi } from '@/sync/api/artifacts/apiArtifacts';
import {
  buildHttpConditionalCacheKey,
  deleteConditionalHttpCacheEntry,
  invalidateConditionalHttpCacheForServerAccount,
  readConditionalHttpCache,
  resetHttpConditionalCacheForTests,
  resolveHttpConditionalScope,
  writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
  resolveArtifactDataKey,
  resolveArtifactProvenanceDataKey,
  type ArtifactDataKeyCache,
} from '@/sync/engine/artifacts/syncArtifacts';
import {
  captureLazyActionAccountContext,
  captureActionAccountTransport,
} from '@/sync/ops/actions/actionAccountContext';

export type ArtifactSharedFolderFailureCode =
  | ArtifactSharedFolderFailureV1['error']
  | 'unavailable'
  | 'action_account_scope_changed'
  | 'failed';

export type ArtifactSharedFolderFailure = Readonly<{
  ok: false;
  code: ArtifactSharedFolderFailureCode;
}>;

export type ArtifactSharedFolderResult<T> =
  | Readonly<{ ok: true; value: T }>
  | ArtifactSharedFolderFailure;

export type SharedFolderKeyPreparationOutcome = Readonly<{
  preparedPairs: number;
  skippedPlain: number;
  failedArtifactIds: readonly string[];
  /** Reuses only the failed pairs supplied by the committed folder mutation. */
  retry?: () => Promise<SharedFolderKeyPreparationOutcome>;
}>;

export type SharedFolderKeyPreparationProgress = Readonly<{ completed: number; total: number }>;

export type SharedFolderKeyPreparationOptions = Readonly<{
  signal?: AbortSignal;
  onProgress?: (progress: SharedFolderKeyPreparationProgress) => void;
  /** Optional key opener override for tests or callers with an already-opened key cache. */
  openDataKey?: (artifactId: string, encryptedDataKey: string) => Promise<Uint8Array | null>;
  openProvenanceDataKey?: (artifactId: string, encryptedProvenanceDataKey: string) => Promise<Uint8Array | null>;
}>;

function projectFolderFailure(status: number, body: unknown): ArtifactSharedFolderFailure {
  const parsed = ArtifactSharedFolderFailureV1Schema.safeParse(body);
  if (parsed.success) return { ok: false, code: parsed.data.error };
  if (status === 404 || status === 405) return { ok: false, code: 'unavailable' };
  return { ok: false, code: 'failed' };
}

const ARTIFACT_SHARED_FOLDERS_CACHE_NAMESPACE = 'artifact-shared-folders';

export function resetArtifactSharedFolderHttpCacheForTests(): void {
  resetHttpConditionalCacheForTests();
}

async function requestSharedFolder<T>(
  scope: ServerAccountScope,
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  schema: z.ZodMiniType<T>,
  body?: unknown,
  signal?: AbortSignal,
): Promise<ArtifactSharedFolderResult<T>> {
  const isConditionalGet = method === 'GET' && body === undefined;
  if (!isConditionalGet) {
    invalidateConditionalHttpCacheForServerAccount(
      ARTIFACT_SHARED_FOLDERS_CACHE_NAMESPACE,
      scope.serverId,
      scope.accountId,
    );
  }
  let transport: Awaited<ReturnType<typeof captureActionAccountTransport>> | undefined;
  try {
    transport = await captureActionAccountTransport(scope, signal);
    const resolvedScope = isConditionalGet
      ? resolveHttpConditionalScope({
        namespace: ARTIFACT_SHARED_FOLDERS_CACHE_NAMESPACE,
        token: transport.credentials.token,
        credentials: transport.credentials,
        accountId: scope.accountId,
        serverId: scope.serverId,
        request: transport.request,
      })
      : null;
    const cacheKey = resolvedScope ? buildHttpConditionalCacheKey(resolvedScope, path) : null;
    const cached = cacheKey ? readConditionalHttpCache<T>(cacheKey) : undefined;
    const headers: Record<string, string> = body === undefined
      ? { Accept: 'application/json', ...(cached ? { 'If-None-Match': cached.etag } : {}) }
      : { Accept: 'application/json', 'Content-Type': 'application/json' };
    const response = await transport.request(path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
    if (isConditionalGet && response.status === 304 && cached) {
      return { ok: true, value: cached.value };
    }
    const raw: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      if (cacheKey && (response.status === 401 || response.status === 403 || response.status === 404)) {
        deleteConditionalHttpCacheEntry(cacheKey);
      }
      return projectFolderFailure(response.status, raw);
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return { ok: false, code: 'failed' };
    if (resolvedScope && cacheKey) {
      const etag = response.headers?.get?.('etag')?.trim();
      writeConditionalHttpCache(resolvedScope, cacheKey, etag ? { etag, value: parsed.data } : null);
    } else {
      invalidateConditionalHttpCacheForServerAccount(
        ARTIFACT_SHARED_FOLDERS_CACHE_NAMESPACE,
        scope.serverId,
        scope.accountId,
      );
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    if (error instanceof HappyError && error.code === 'action_account_scope_changed') {
      return { ok: false, code: error.code };
    }
    return { ok: false, code: 'failed' };
  } finally {
    transport?.dispose();
  }
}

/**
 * Seals and fence-commits E2EE recipient key envelopes ONLY for the changed `(artifactId, recipientAccountIds)`
 * pairs returned by the server's shared-folder mutation routes. Zero client-side grant re-evaluation.
 */
export async function prepareSharedFolderArtifactKeys(
  scope: ServerAccountScope,
  prepare: readonly ArtifactSharedFolderKeyPreparationV1[],
  options: SharedFolderKeyPreparationOptions = {},
): Promise<SharedFolderKeyPreparationOutcome> {
  const byArtifact = new Map<string, Set<string>>();
  for (const entry of prepare) {
    if (entry.recipientAccountIds.length === 0) continue;
    let set = byArtifact.get(entry.artifactId);
    if (!set) {
      set = new Set<string>();
      byArtifact.set(entry.artifactId, set);
    }
    for (const id of entry.recipientAccountIds) set.add(id);
  }
  if (byArtifact.size === 0) {
    return { preparedPairs: 0, skippedPlain: 0, failedArtifactIds: [] };
  }

  let accountContext: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;
  let transport: Awaited<ReturnType<typeof captureActionAccountTransport>> | null = null;
  const artifactDataKeys: ArtifactDataKeyCache = new Map();
  let preparedPairs = 0;
  let skippedPlain = 0;
  let failedArtifactIds: string[] = [];
  let completed = 0;
  try {
    options.onProgress?.({ completed, total: byArtifact.size });
    if (options.openDataKey) {
      transport = await captureActionAccountTransport(scope, options.signal);
    } else {
      accountContext = await captureLazyActionAccountContext(scope.serverId, options.signal, undefined, scope);
    }
    const credentials = accountContext ? accountContext.credentials : transport!.credentials;
    const request = accountContext ? accountContext.request : transport!.request;
    const accessApi = createArtifactAccessApi(credentials, {
      request,
      serverId: scope.serverId,
    });
    const resolvedEncryption = accountContext
      ? (await accountContext.resolveAccountEncryption(options.signal)).encryption
      : null;
    const entries = [...byArtifact.entries()];
    const workerCount = Math.min(6, entries.length);
    let nextIndex = 0;
    await Promise.all(Array.from({ length: workerCount }, async () => {
      for (;;) {
        if (options.signal?.aborted) return;
        const index = nextIndex;
        if (index >= entries.length) return;
        nextIndex = index + 1;
        const [artifactId, recipientSet] = entries[index]!;
        try {
          const census = await accessApi.readRecipients(artifactId, options.signal);
          if (census.encryptionMode !== 'e2ee' || !census.dataEncryptionKey) {
            skippedPlain += 1;
            continue;
          }
          const callerEnvelope = census.callerDataEncryptionKey ?? census.dataEncryptionKey;
          const dataKey = options.openDataKey
            ? await options.openDataKey(artifactId, callerEnvelope)
            : await resolveArtifactDataKey({
                artifact: { id: artifactId, dataEncryptionKey: callerEnvelope },
                encryption: resolvedEncryption,
                artifactDataKeys,
                workClass: 'interactive',
              });
          if (!dataKey) {
            failedArtifactIds.push(artifactId);
            continue;
          }
          const provenanceEnvelope = census.callerProvenanceDataEncryptionKey ?? census.provenanceDataEncryptionKey;
          const provenanceDataKey = provenanceEnvelope
            ? options.openProvenanceDataKey
              ? (await options.openProvenanceDataKey(artifactId, provenanceEnvelope)) ?? undefined
              : accountContext
                ? (await resolveArtifactProvenanceDataKey({
                    artifact: { id: artifactId, provenanceDataEncryptionKey: provenanceEnvelope },
                    encryption: resolvedEncryption,
                    artifactDataKeys,
                    workClass: 'interactive',
                  })) ?? undefined
                : undefined
            : undefined;
          const committed = await runArtifactRecipientKeyPreparationV1({
            artifactId,
            homeId: accountContext?.serverIdentityId ?? transport?.serverIdentityId,
            dataKey,
            openedDataEncryptionKey: callerEnvelope,
            recipientAccountIds: [...recipientSet],
            ...(provenanceDataKey !== undefined ? { provenanceDataKey } : {}),
            ...(provenanceEnvelope
              ? { openedProvenanceDataEncryptionKey: provenanceEnvelope }
              : {}),
            randomBytes: getRandomBytes,
            readCensus: () => Promise.resolve(census),
            commit: (input) => accessApi.commitKeyEnvelopes(input, options.signal),
            signal: options.signal,
          });
          preparedPairs += committed.appliedRecipientAccountIds.length;
        } catch {
          failedArtifactIds.push(artifactId);
        } finally {
          completed += 1;
          options.onProgress?.({ completed, total: byArtifact.size });
        }
      }
    }));
  } catch {
    failedArtifactIds = [...byArtifact.keys()];
  } finally {
    accountContext?.dispose();
    transport?.dispose();
  }
  if (failedArtifactIds.length === 0) return { preparedPairs, skippedPlain, failedArtifactIds };
  const failed = new Set(failedArtifactIds);
  const pending = prepare.filter((entry) => failed.has(entry.artifactId));
  return {
    preparedPairs,
    skippedPlain,
    failedArtifactIds,
    retry: () => prepareSharedFolderArtifactKeys(scope, pending, options),
  };
}

export async function listArtifactSharedFolders(
  scope: ServerAccountScope,
  query?: Readonly<{ projectKey?: string }>,
  signal?: AbortSignal,
): Promise<ArtifactSharedFolderResult<readonly ArtifactSharedFolderV1[]>> {
  const search = query?.projectKey ? `?projectKey=${encodeURIComponent(query.projectKey)}` : '';
  const result = await requestSharedFolder(
    scope,
    `/v1/artifact-folders${search}`,
    'GET',
    ArtifactSharedFolderListResponseV1Schema,
    undefined,
    signal,
  );
  return result.ok ? { ok: true, value: result.value.folders } : result;
}

export function createArtifactSharedFolder(
  scope: ServerAccountScope,
  input: ArtifactSharedFolderCreateInputV1,
  signal?: AbortSignal,
): Promise<ArtifactSharedFolderResult<ArtifactSharedFolderV1>> {
  const body = ArtifactSharedFolderCreateInputV1Schema.parse(input);
  return requestSharedFolder(scope, '/v1/artifact-folders', 'POST', ArtifactSharedFolderV1Schema, body, signal);
}

export async function reparentArtifactSharedFolder(
  scope: ServerAccountScope,
  folderId: string,
  parentId: string | null,
  options: SharedFolderKeyPreparationOptions = {},
): Promise<ArtifactSharedFolderResult<Readonly<{ folder: ArtifactSharedFolderV1; keyPreparation: SharedFolderKeyPreparationOutcome }>>> {
  const body = ArtifactSharedFolderParentInputV1Schema.parse({ parentId });
  const result = await requestSharedFolder(
    scope,
    `/v1/artifact-folders/${encodeURIComponent(folderId)}/parent`,
    'PUT',
    ArtifactSharedFolderReparentResponseV1Schema,
    body,
    options.signal,
  );
  if (!result.ok) return result;
  const keyPreparation = await prepareSharedFolderArtifactKeys(scope, result.value.prepare, options);
  return { ok: true, value: { folder: result.value.folder, keyPreparation } };
}

export function readArtifactSharedFolderGrants(
  scope: ServerAccountScope,
  folderId: string,
  signal?: AbortSignal,
): Promise<ArtifactSharedFolderResult<ArtifactSharedFolderGrantsV1>> {
  return requestSharedFolder(
    scope,
    `/v1/artifact-folders/${encodeURIComponent(folderId)}/access/grants`,
    'GET',
    ArtifactSharedFolderGrantsV1Schema,
    undefined,
    signal,
  );
}

export async function setArtifactSharedFolderGrant(
  scope: ServerAccountScope,
  folderId: string,
  input: Readonly<{ principal: PrincipalRefV1; accessLevel: ResourceContributedAccessLevelV1 }>,
  options: SharedFolderKeyPreparationOptions = {},
): Promise<ArtifactSharedFolderResult<ArtifactSharedFolderGrantsV1 & Readonly<{ keyPreparation: SharedFolderKeyPreparationOutcome }>>> {
  const body = ArtifactSharedFolderGrantSetInputV1Schema.parse(input);
  const result = await requestSharedFolder(
    scope,
    `/v1/artifact-folders/${encodeURIComponent(folderId)}/access/grants`,
    'PUT',
    ArtifactSharedFolderGrantsMutationResponseV1Schema,
    body,
    options.signal,
  );
  if (!result.ok) return result;
  const keyPreparation = await prepareSharedFolderArtifactKeys(scope, result.value.prepare, options);
  return {
    ok: true,
    value: { folder: result.value.folder, grants: result.value.grants, keyPreparation },
  };
}

export async function removeArtifactSharedFolderGrant(
  scope: ServerAccountScope,
  folderId: string,
  input: Readonly<{ principal: PrincipalRefV1 }>,
  options: SharedFolderKeyPreparationOptions = {},
): Promise<ArtifactSharedFolderResult<ArtifactSharedFolderGrantsV1 & Readonly<{ keyPreparation: SharedFolderKeyPreparationOutcome }>>> {
  const body = ArtifactSharedFolderGrantRemoveInputV1Schema.parse(input);
  const result = await requestSharedFolder(
    scope,
    `/v1/artifact-folders/${encodeURIComponent(folderId)}/access/grants`,
    'DELETE',
    ArtifactSharedFolderGrantsMutationResponseV1Schema,
    body,
    options.signal,
  );
  if (!result.ok) return result;
  const keyPreparation = await prepareSharedFolderArtifactKeys(scope, result.value.prepare, options);
  return {
    ok: true,
    value: { folder: result.value.folder, grants: result.value.grants, keyPreparation },
  };
}

export function readArtifactSharedFolderPlacement(
  scope: ServerAccountScope,
  artifactId: string,
  signal?: AbortSignal,
): Promise<ArtifactSharedFolderResult<Readonly<{ folder: ArtifactSharedFolderV1 | null }>>> {
  return requestSharedFolder(
    scope,
    `/v1/artifacts/${encodeURIComponent(artifactId)}/folder`,
    'GET',
    ArtifactSharedFolderPlacementV1Schema,
    undefined,
    signal,
  );
}

export function previewArtifactSharedFolderPlacement(
  scope: ServerAccountScope,
  artifactId: string,
  folderId: string | null,
  signal?: AbortSignal,
): Promise<ArtifactSharedFolderResult<z.infer<typeof ArtifactSharedFolderPlacementPreviewV1Schema>>> {
  const body = ArtifactSharedFolderPlaceArtifactInputV1Schema.parse({ folderId });
  return requestSharedFolder(
    scope,
    `/v1/artifacts/${encodeURIComponent(artifactId)}/folder/preview?includeAccessDowngrade=1`,
    'POST',
    ArtifactSharedFolderPlacementPreviewV1Schema,
    body,
    signal,
  );
}

export async function placeArtifactInSharedFolder(
  scope: ServerAccountScope,
  artifactId: string,
  folderId: string | null,
  options: SharedFolderKeyPreparationOptions = {},
): Promise<ArtifactSharedFolderResult<Readonly<{ folder: ArtifactSharedFolderV1 | null; keyPreparation: SharedFolderKeyPreparationOutcome }>>> {
  const body = ArtifactSharedFolderPlaceArtifactInputV1Schema.parse({ folderId });
  const result = await requestSharedFolder(
    scope,
    `/v1/artifacts/${encodeURIComponent(artifactId)}/folder`,
    'PUT',
    ArtifactSharedFolderPlaceArtifactResponseV1Schema,
    body,
    options.signal,
  );
  if (!result.ok) return result;
  const keyPreparation = await prepareSharedFolderArtifactKeys(scope, result.value.prepare, options);
  return { ok: true, value: { folder: result.value.folder, keyPreparation } };
}

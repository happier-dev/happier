import {
  ARTIFACT_SHARED_FOLDER_ACTION_OPERATIONS_V1,
  ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1,
  ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1,
  bindArtifactSharedFolderActionV1,
  readGainedAccessV1,
  ArtifactSharedFolderFailureV1Schema,
  ArtifactSharedFolderGrantsV1AnswerSchema,
  ArtifactSharedFolderListResponseV1AnswerSchema,
  ArtifactSharedFolderPlacementPreviewV1Schema,
  ArtifactSharedFolderReparentPreviewV1AnswerSchema,
  ArtifactSharedFolderPlacementV1AnswerSchema,
  ArtifactSharedFolderV1Schema,
  type ArtifactSharedFolderCreateInputV1,
  type ArtifactSharedFolderFailureV1,
  type ArtifactSharedFolderGrantsV1,
  type ArtifactSharedFolderKeyPreparationV1,
  type ArtifactSharedFolderPersonV1,
  type ArtifactSharedFolderPlacementV1,
  type ArtifactSharedFolderV1,
} from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import {
  admitArtifactRecipientsV1, completeSharedFolderMutationV1, prepareChangedSharedFolderArtifactKeysV1, type SharedFolderKeyPreparationProgress,
} from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import {
  SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 as action, type SharedArtifactFolderActionIdV1,
} from '@happier-dev/protocol/prompts/library/artifactFolderActionIdsV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { admitFolderPressRecipientsV1, splitFolderAudienceV1 } from '@happier-dev/protocol/actions/executor/artifactShares';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceContributedAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { z } from 'zod/mini';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import { HappyError } from '@/utils/errors/errors';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { createArtifactAccessApi, fetchArtifactReadBatch } from '@/sync/api/artifacts/apiArtifacts';
import { openArtifactForSealing } from '@/sync/domains/artifacts/artifactSealedHeader';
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
  type LazyActionAccountContext,
} from '@/sync/ops/actions/actionAccountContext';

export type ArtifactSharedFolderFailureCode =
  | ArtifactSharedFolderFailureV1['error']
  | 'unavailable'
  | 'action_account_scope_changed'
  | 'failed'
  | NonNullable<ActionExecuteFailure['errorCode']>;

export type ArtifactSharedFolderFailure = Readonly<{
  ok: false;
  code: ArtifactSharedFolderFailureCode;
}> & Pick<ActionExecuteFailure, 'details' | 'failureCause' | 'effectAttempted' | 'requestId'>;

export type ArtifactSharedFolderResult<T> =
  | Readonly<{ ok: true; value: T }>
  | ArtifactSharedFolderFailure;

export type SharedFolderKeyPreparationOutcome = Readonly<{
  preparedPairs: number;
  skippedPlain: number;
  failedArtifactIds: string[];
  /** Items that wait for their owner to choose these people. Trying again changes nothing. */
  waitingArtifactIds?: string[];
  /** Reuses only the failed pairs supplied by the committed folder mutation. */
  retry?: () => Promise<SharedFolderKeyPreparationOutcome>;
}>;

export type { SharedFolderKeyPreparationProgress };

export type SharedFolderKeyPreparationOptions = Readonly<{
  signal?: AbortSignal;
  onProgress?: (progress: SharedFolderKeyPreparationProgress) => void;
  /** The people a preview named to the person who presses. Nobody else is recorded with the placement. */
  shownAccountIds?: readonly string[];
  /** Optional key opener override for tests or callers with an already-opened key cache. */
  openDataKey?: (artifactId: string, encryptedDataKey: string) => Promise<Uint8Array | null>;
  openProvenanceDataKey?: (artifactId: string, encryptedProvenanceDataKey: string) => Promise<Uint8Array | null>;
}>;

export type SharedFolderKeyPreparationPresentation = SharedFolderKeyPreparationOptions & Readonly<{
  /** Private outcome for the mounted caller; never enters Action input or output. */
  onPrepared?: (outcome: SharedFolderKeyPreparationOutcome) => void;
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
  actionId: SharedArtifactFolderActionIdV1,
  input: unknown,
  schema: z.ZodMiniType<T>,
  signal?: AbortSignal,
  account?: LazyActionAccountContext,
): Promise<ArtifactSharedFolderResult<T>> {
  return requestSharedFolderHttp(scope, bindArtifactSharedFolderActionV1(actionId, input), schema, signal, account);
}

async function requestSharedFolderHttp<T>(
  scope: ServerAccountScope,
  { method, path, body }: ReturnType<typeof bindArtifactSharedFolderActionV1>,
  schema: z.ZodMiniType<T>,
  signal?: AbortSignal,
  account?: LazyActionAccountContext,
  preview = false,
): Promise<ArtifactSharedFolderResult<T>> {
  const isConditionalGet = method === 'GET' && body === undefined;
  if (!isConditionalGet && !preview) {
    invalidateConditionalHttpCacheForServerAccount(
      ARTIFACT_SHARED_FOLDERS_CACHE_NAMESPACE,
      scope.serverId,
      scope.accountId,
    );
  }
  let transport: Awaited<ReturnType<typeof captureActionAccountTransport>> | LazyActionAccountContext | undefined;
  try {
    transport = account ?? await captureActionAccountTransport(scope, signal);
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
    } else if (!preview) {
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
    if (!account) transport?.dispose();
  }
}

/**
 * Seals and fence-commits E2EE recipient key envelopes ONLY for the changed `(artifactId, recipientAccountIds)`
 * pairs returned by the server's shared-folder mutation routes, and only to people the press names or already recorded.
 */
export async function prepareSharedFolderArtifactKeys(
  scope: ServerAccountScope,
  changes: readonly ArtifactSharedFolderKeyPreparationV1[],
  admitRecorded: ReturnType<typeof admitFolderPressRecipientsV1>,
  options: SharedFolderKeyPreparationOptions = {},
  account?: LazyActionAccountContext,
): Promise<SharedFolderKeyPreparationOutcome> {
  if (!changes.some(change => change.recipientAccountIds.length > 0)) {
    return { preparedPairs: 0, skippedPlain: 0, failedArtifactIds: [] };
  }
  let acquired: Awaited<ReturnType<typeof captureActionAccountTransport>> | LazyActionAccountContext | undefined;
  const artifactDataKeys: ArtifactDataKeyCache = new Map();
  const openedKeys = new Map<string, Readonly<{ dataKey: Uint8Array; provenanceDataKey?: Uint8Array }>>();
  let outcome: SharedFolderKeyPreparationOutcome;
  try {
    const keyholder = account ?? (options.openDataKey ? undefined
      : await captureLazyActionAccountContext(scope.serverId, options.signal, undefined, scope));
    acquired = account ? undefined : keyholder ?? await captureActionAccountTransport(scope, options.signal);
    const transport = account ?? acquired!;
    const accessApi = createArtifactAccessApi(transport.credentials, { request: transport.request, serverId: scope.serverId });
    outcome = await prepareChangedSharedFolderArtifactKeysV1({
      changes, signal: options.signal, homeId: transport.serverIdentityId, randomBytes: getRandomBytes,
      actor: { accountId: scope.accountId, readXWingPublicKey: async () =>
        await (await keyholder?.resolveAccountEncryption(options.signal))?.encryption?.readOwnAccountXWingPublicKey() },
      onProgress: options.onProgress,
      readCensus: artifactId => accessApi.readRecipients(artifactId, options.signal),
      openKeys: async census => {
        const { artifactId } = census;
        const envelope = census.callerDataEncryptionKey ?? census.dataEncryptionKey;
        if (!envelope) return null;
        const encryption = keyholder ? (await keyholder.resolveAccountEncryption(options.signal)).encryption : null;
        const dataKey = options.openDataKey
          ? await options.openDataKey(artifactId, envelope)
          : await resolveArtifactDataKey({ artifact: { id: artifactId, dataEncryptionKey: envelope },
              encryption, artifactDataKeys, workClass: 'interactive' });
        if (!dataKey) return null;
        openedKeys.set(artifactId, { dataKey });
        const provenanceEnvelope = census.callerProvenanceDataEncryptionKey ?? census.provenanceDataEncryptionKey;
        if (!provenanceEnvelope) return { dataKey };
        const provenanceDataKey = options.openProvenanceDataKey
          ? await options.openProvenanceDataKey(artifactId, provenanceEnvelope)
          : keyholder ? await resolveArtifactProvenanceDataKey({ artifact: { id: artifactId, provenanceDataEncryptionKey: provenanceEnvelope },
              encryption, artifactDataKeys, workClass: 'interactive' }) : null;
        const keys = { dataKey, ...(provenanceDataKey ? { provenanceDataKey } : {}) };
        openedKeys.set(artifactId, keys);
        return keys;
      },
      readAdmission: census => admitArtifactRecipientsV1(census, {
        accountId: scope.accountId,
        readRecorded: async () => admitRecorded,
        readOpenedItem: async () => {
          const [read] = await fetchArtifactReadBatch(transport.credentials, [census.artifactId],
            { request: transport.request, signal: options.signal, projection: 'headers' });
          const keys = openedKeys.get(census.artifactId);
          return read?.ok && !('availability' in read.artifact) && keys
            ? await openArtifactForSealing(keys.dataKey, keys.provenanceDataKey, { ...read.artifact, id: census.artifactId }) : null;
        },
      }),
      commit: input => accessApi.commitKeyEnvelopes(input, options.signal),
    });
  } catch {
    const failedArtifactIds = [...new Set(changes.filter(change => change.recipientAccountIds.length > 0)
      .map(change => change.artifactId))];
    outcome = { preparedPairs: 0, skippedPlain: 0, failedArtifactIds };
  } finally {
    acquired?.dispose();
  }
  if (outcome.failedArtifactIds.length === 0) return outcome;
  const failed = new Set(outcome.failedArtifactIds);
  const pending = changes.filter(change => failed.has(change.artifactId));
  return { ...outcome, retry: () => prepareSharedFolderArtifactKeys(scope, pending, admitRecorded, options, account) };
}

export function createUiSharedArtifactFolderAction(account: LazyActionAccountContext, presentation?: SharedFolderKeyPreparationPresentation): NonNullable<ActionExecutorDeps['sharedArtifactFolderAction']> {
  const scope = account.accountLifetime.scope;
  return async ({ actionId, input, context, shares }) => {
    const operation = ARTIFACT_SHARED_FOLDER_ACTION_OPERATIONS_V1[actionId];
    if (!operation.prepared) {
      const result = await requestSharedFolder<unknown>(scope, actionId, input, operation.response, context.signal, account);
      return result.ok ? splitFolderAudienceV1(result.value as object, input, shares) : { ok: false, errorCode: result.code, error: result.code };
    }
    const result = await requestSharedFolder<z.infer<typeof operation.response>>(scope, actionId, input, operation.response, context.signal, account);
    if (!result.ok) return { ok: false, errorCode: result.code, error: result.code };
    const shown = presentation?.shownAccountIds;
    const split = splitFolderAudienceV1(result.value, input, shares);
    const committed = shares && 'accessGained' in split && shown
      ? { ...split, accessGained: split.accessGained?.filter(person => shown.includes(person.accountId)) } : split;
    const press = { actionId, input, gained: readGainedAccessV1(committed) };
    return completeSharedFolderMutationV1(committed, async changes => {
      const placed = actionId === action.setPlacement ? ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) : null;
      // A folder passes its people on to the item from now on, so the item gets its name with the placement.
      // If that save fails, the people who wait are shown as waiting and the next placement or share names it.
      if (shares && placed?.folderId) await account.nameArtifact(placed.artifactId, context.signal).catch(() => undefined);
      const outcome = await prepareSharedFolderArtifactKeys(scope, changes, admitFolderPressRecipientsV1(shares, press, scope.accountId), {
        ...presentation, signal: context.signal,
        onProgress: progress => {
          context.operationProgress?.update({ current: progress.completed, total: progress.total });
          presentation?.onProgress?.(progress);
        },
      }, account);
      presentation?.onPrepared?.(outcome);
      const { retry: _retry, ...wireOutcome } = outcome;
      return wireOutcome;
    });
  };
}

/** Mounted mutations, and the preview that reads the owner's record, use the same Action admission as CLI and agent invocations. */
async function executeSharedFolderMutation<T extends object>(
  scope: ServerAccountScope, actionId: SharedArtifactFolderActionIdV1, input: unknown,
  schema: z.ZodMiniType<T>, options: SharedFolderKeyPreparationOptions = {},
): Promise<ArtifactSharedFolderResult<T>> {
  const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
  const local: { outcome?: SharedFolderKeyPreparationOutcome } = {};
  const executor = createDefaultActionExecutor({ sharedFolderKeyPreparation: {
    ...options, onPrepared: outcome => { local.outcome = outcome; },
  } });
  const result = await executor.execute(actionId, input, {
    surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
    signal: options.signal, actionRequestId: randomUUID(),
  });
  try {
    requireActionSuccess(result);
    const parsed = schema.safeParse(result.result);
    if (!parsed.success) return { ok: false, code: 'invalid_action_output' };
    const value = local.outcome && 'keyPreparation' in parsed.data
      ? { ...parsed.data, keyPreparation: local.outcome } : parsed.data;
    return { ok: true, value };
  } catch (error) {
    if (!(error instanceof HappyError)) throw error;
    return { ok: false, code: error.code ?? 'action_failed', details: error.details,
      failureCause: error.failureCause, effectAttempted: error.effectAttempted, requestId: error.requestId };
  }
}

export async function listArtifactSharedFolders(
  scope: ServerAccountScope,
  query?: Readonly<{ projectKey?: string }>,
  signal?: AbortSignal,
  account?: LazyActionAccountContext,
): Promise<ArtifactSharedFolderResult<readonly ArtifactSharedFolderV1[]>> {
  const result = await requestSharedFolder(scope, action.list, query ?? {}, ArtifactSharedFolderListResponseV1AnswerSchema, signal, account);
  return result.ok ? { ok: true, value: result.value.folders } : result;
}

export function createArtifactSharedFolder(
  scope: ServerAccountScope,
  input: ArtifactSharedFolderCreateInputV1,
  signal?: AbortSignal,
): Promise<ArtifactSharedFolderResult<ArtifactSharedFolderV1>> {
  return executeSharedFolderMutation(scope, action.create, input, ArtifactSharedFolderV1Schema, { signal });
}

/** Who can open it now, and whom the Home lists although the owner hasn't shared it with them. */
type SharedFolderAudienceChange = Readonly<{ accessGained?: readonly ArtifactSharedFolderPersonV1[]; accessWaiting?: readonly ArtifactSharedFolderPersonV1[] }>;

export function previewArtifactSharedFolderReparent(
  scope: ServerAccountScope,
  folderId: string,
  parentId: string | null,
) {
  const request = bindArtifactSharedFolderActionV1(action.reparent, { folderId, parentId });
  return requestSharedFolderHttp(scope, { ...request, method: 'POST' }, ArtifactSharedFolderReparentPreviewV1AnswerSchema, undefined, undefined, true);
}

export async function reparentArtifactSharedFolder(
  scope: ServerAccountScope,
  folderId: string,
  parentId: string | null,
  options: SharedFolderKeyPreparationOptions = {},
): Promise<ArtifactSharedFolderResult<SharedFolderAudienceChange & Readonly<{ folder: ArtifactSharedFolderV1; keyPreparation: SharedFolderKeyPreparationOutcome }>>> {
  return executeSharedFolderMutation(scope, action.reparent, { folderId, parentId },
    ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[action.reparent], options);
}

export function readArtifactSharedFolderGrants(
  scope: ServerAccountScope,
  folderId: string,
  signal?: AbortSignal,
): Promise<ArtifactSharedFolderResult<ArtifactSharedFolderGrantsV1>> {
  return requestSharedFolder(scope, action.listGrants, { folderId }, ArtifactSharedFolderGrantsV1AnswerSchema, signal);
}

export async function setArtifactSharedFolderGrant(
  scope: ServerAccountScope,
  folderId: string,
  input: Readonly<{ principal: PrincipalRefV1; accessLevel: ResourceContributedAccessLevelV1 }>,
  options: SharedFolderKeyPreparationOptions = {},
): Promise<ArtifactSharedFolderResult<ArtifactSharedFolderGrantsV1 & Readonly<{ keyPreparation: SharedFolderKeyPreparationOutcome }>>> {
  return executeSharedFolderMutation(scope, action.setGrant, { folderId, ...input },
    ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[action.setGrant], options);
}

export async function removeArtifactSharedFolderGrant(
  scope: ServerAccountScope,
  folderId: string,
  input: Readonly<{ principal: PrincipalRefV1 }>,
  options: SharedFolderKeyPreparationOptions = {},
): Promise<ArtifactSharedFolderResult<ArtifactSharedFolderGrantsV1 & Readonly<{ keyPreparation: SharedFolderKeyPreparationOutcome }>>> {
  return executeSharedFolderMutation(scope, action.removeGrant, { folderId, ...input },
    ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[action.removeGrant], options);
}

export function readArtifactSharedFolderPlacement(
  scope: ServerAccountScope,
  artifactId: string,
  signal?: AbortSignal,
): Promise<ArtifactSharedFolderResult<ArtifactSharedFolderPlacementV1>> {
  return requestSharedFolder(scope, action.readPlacement, { artifactId }, ArtifactSharedFolderPlacementV1AnswerSchema, signal);
}

export function previewArtifactSharedFolderPlacement(
  scope: ServerAccountScope,
  artifactId: string,
  folderId: string | null,
  signal?: AbortSignal,
): Promise<ArtifactSharedFolderResult<z.infer<typeof ArtifactSharedFolderPlacementPreviewV1Schema>>> {
  return executeSharedFolderMutation(scope, action.previewPlacement, { artifactId, folderId }, ArtifactSharedFolderPlacementPreviewV1Schema, { signal });
}

export async function placeArtifactInSharedFolder(
  scope: ServerAccountScope,
  artifactId: string,
  folderId: string | null,
  options: SharedFolderKeyPreparationOptions = {},
): Promise<ArtifactSharedFolderResult<ArtifactSharedFolderPlacementV1 & SharedFolderAudienceChange & Readonly<{ keyPreparation: SharedFolderKeyPreparationOutcome }>>> {
  return executeSharedFolderMutation(scope, action.setPlacement, { artifactId, folderId },
    ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[action.setPlacement], options);
}

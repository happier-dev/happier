import type { ExternalSessionSourceDatesV1 } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { SESSION_METADATA_LAYOUT_VERSION_V1, StoredSessionSharedMetadataV1Schema, projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionForkV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';
import { buildLinkedExternalSessionMetadataV1, resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { ExternalSessionsAgentId, ExternalSessionsSource, PluginAgentExternalSessionLinkData, RuntimeDescriptorV1, SessionOwnerMetadataV1, SessionSharedMetadataV1, AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';

import type { StoredCredentials } from '@/persistence';
import {
  getOrCreateSessionByTag,
  lookupSessionsByTags,
  type RawSessionListRow,
  type SessionLookupByTagsHttpResult,
} from '@/session/transport/http/sessionsHttp';
import {
  openSessionForRead,
  tryDecryptSessionMetadata,
  tryDecryptSessionOwnerMetadata,
} from '@/session/transport/encryption/sessionEncryptionContext';
import { readSessionMetadataLayoutVersion } from '@/session/metadata/sessionMetadataLayout';
import {
  ExternalSessionProviderFailureError,
  type ExternalSessionExecutionSurface,
} from '@/session/external/providerOps';
import { resolveExternalSessionLinkIdentityFromSurface } from '@/session/external/resolveExternalSessionLinkIdentity';
import { loadLinkedExternalSession, loadLinkedExternalSessionFromRaw, type RetainedNativeExternalSession } from '@/api/session/external/takeover/loadLinkedExternalSession';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import {
  resolveConnectedServiceRuntimeSnapshotForExternalSession,
} from '@/daemon/connectedServices/externalSessionRuntimeSnapshotRecovery';
import {
  resolveLinkedExternalSessionQualifiedIdentity,
  type CurrentExternalSessionAgentIdentity,
} from './qualifiedLinkIdentity';
import {
  resolveExternalSessionTagLookupCandidates,
  resolveNativeConversationIdentityTags,
  resolveNativeConversationRootSource,
  type ExternalSessionTagLookupCandidate,
} from './externalSessionTagLookupCandidates';
import {
  resolveHostedExternalSessionIdentityProof,
} from './hostedExternalSessionIdentity';

import { buildExternalSessionMetadata, refreshExistingExternalSessionMetadataIfNeeded, assertExternalSessionLinkCommitPrecondition } from './linkedMetadata';
import { publishLinkedSessionProject } from './projectPublication';
import {
  createExternalSessionAccountScanStats,
  readExternalSessionAccountRows,
  type ExternalSessionAccountScanRow,
  type ExternalSessionAccountScanStats,
} from './externalSessionAccountScan';
import {
  claimExternalSessionIdentity,
  isExternalSessionIdentityBackfillComplete,
  metadataProvesConnectedServiceGroup,
  metadataProvesExternalHistoryImportIdentity,
  metadataProvesExternalSessionGroupIdentity,
  metadataProvesExternalSessionIdentity,
} from './externalSessionIdentity';
import { logger } from '@/utils/logger';
import { resolveSessionIdPrefixScanMaxPages } from '@/session/query/sessionIdPrefixScanBudget';
export { buildExternalSessionMetadata } from './linkedMetadata';

function createExistingSessionTagLookup(params: Readonly<{
  credentials: StoredCredentials;
  accountEncryptionMode: AccountEncryptionCurrentnessResponse['mode'];
  /** The link operation's lazy recovery-history lease. */
  history: ResourceDataKeyHistory;
  signal?: AbortSignal;
  /** Counts the Account pages this link operation fetched and decrypted. */
  stats?: ExternalSessionAccountScanStats;
}>) {
  // Only a Machine whose released rows are not indexed yet reaches this scan
  // (see `isExternalSessionIdentityBackfillComplete`). It examines the bounded
  // Account pages in priority order, reading each page once per link operation
  // however many released tags it tries; the selected live link is still
  // re-read and identity-checked before refresh.
  let pages: AsyncGenerator<ExternalSessionAccountScanRow> | null = null;
  const readRows: ExternalSessionAccountScanRow[] = [];
  async function* rowsInPriorityOrder(): AsyncGenerator<ExternalSessionAccountScanRow> {
    yield* readRows;
    pages ??= readExternalSessionAccountRows({
      credentials: params.credentials,
      accountEncryptionMode: params.accountEncryptionMode,
      history: params.history,
      maxPagesPerStorage: resolveSessionIdPrefixScanMaxPages(),
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.stats ? { stats: params.stats } : {}),
    });
    for (;;) {
      const next = await pages.next();
      if (next.done) return;
      readRows.push(next.value);
      yield next.value;
    }
  }
  return async (lookup: Readonly<{
    tag: string;
    metadataMatches?: (
      metadata: Readonly<Record<string, unknown>>,
      row: ExternalSessionAccountScanRow,
    ) => boolean;
    metadataIdentityMatches?: (
      metadata: Readonly<Record<string, unknown>>,
      row: ExternalSessionAccountScanRow,
    ) => boolean;
  }>): Promise<Readonly<{
    sessionId: string;
    persistedTag: string;
    metadata: Readonly<Record<string, unknown>>;
    currentStorageState: RawSessionListRow['currentStorageState'];
    currentStorageStateWasOmitted: boolean;
    serverTagMatched: false;
  }> | null> => {
    try {
      for await (const row of rowsInPriorityOrder()) {
        const meta = row.metadata;
        const rowTagRaw = meta?.['tag'];
        const rowTag = typeof rowTagRaw === 'string' ? rowTagRaw.trim() : '';
        if (meta !== null && rowTag === lookup.tag) {
          const linked = resolveLinkedExternalSessionMetadataV1(meta, 'stored');
          if (!linked.ok && linked.error !== 'linked_session_not_found') {
            throw new ExternalSessionProviderFailureError({
              code: 'conflict',
              message: linked.error,
              operation: 'externalSession.lookupByTags',
            });
          }
        }
        if (meta !== null && (
          (rowTag && rowTag === lookup.tag && (!lookup.metadataMatches || lookup.metadataMatches(meta, row)))
          || lookup.metadataIdentityMatches?.(meta, row) === true
        )) {
          return {
            sessionId: row.sessionId,
            persistedTag: rowTag || lookup.tag,
            metadata: meta,
            currentStorageState: row.currentStorageState,
            currentStorageStateWasOmitted: row.currentStorageStateWasOmitted,
            serverTagMatched: false,
          };
        }
      }
    } catch (error) {
      if (params.signal?.aborted) {
        throw new ExternalSessionProviderFailureError({
          code: 'cancelled', message: 'external_session_link_cancelled', operation: 'externalSession.lookupByTags',
        });
      }
      throw error;
    }
    return null;
  };
}

export type ExternalSessionIndexedTagLookupProof = Extract<
  SessionLookupByTagsHttpResult,
  Readonly<{ state: 'available' }>
>;

export type ExistingExternalSessionLookup = Readonly<{
  sessionId: string;
  rawSession: RawSessionListRow;
  persistedTag: string;
  metadata: Readonly<Record<string, unknown>>;
  sharedMetadata?: SessionSharedMetadataV1;
  ownerMetadata?: SessionOwnerMetadataV1;
  currentStorageState: RawSessionListRow['currentStorageState'];
  currentStorageStateWasOmitted: boolean;
  kind: 'external_link' | 'history_import' | 'hosted_resume';
  /** The row's immutable creation tag is one of the requested identity tags. */
  serverTagMatched: boolean;
  /** The identity the server records for the row, or null when none is recorded yet. */
  externalIdentityTag: string | null;
}>;

export type IndexedExternalSessionLookupResult =
  | Readonly<{
      state: 'available';
      proof: ExternalSessionIndexedTagLookupProof;
      existing: ExistingExternalSessionLookup | null;
    }>
  | Readonly<{ state: 'conflict' | 'unavailable' }>;

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length
    && left.every((value) => right.includes(value));
}

export async function resolveExternalSessionIndexedTagLookup(params: Readonly<{
  credentials: StoredCredentials;
  accountEncryptionMode: AccountEncryptionCurrentnessResponse['mode'];
  machineId: string;
  agentId: ExternalSessionsAgentId;
  remoteSessionId: string;
  source: ExternalSessionsSource;
  tagCandidates: readonly [
    ExternalSessionTagLookupCandidate,
    ...ExternalSessionTagLookupCandidate[],
  ];
  resolveSourceKey(source: ExternalSessionsSource): string | null;
  hostedRootOnly?: true;
  proof?: ExternalSessionIndexedTagLookupProof;
  admittedCurrentness?: AccountEncryptionCurrentnessResponse;
  history?: ResourceDataKeyHistory;
  signal?: AbortSignal;
  deadlineAtMs?: number;
}>): Promise<IndexedExternalSessionLookupResult> {
  const requestedTags = params.tagCandidates.map((candidate) => candidate.tag);
  const lookup = params.proof ?? await lookupSessionsByTags({
    token: params.credentials.token,
    tags: requestedTags,
    matchExternalIdentity: true,
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.deadlineAtMs !== undefined
      ? { deadlineAtMs: params.deadlineAtMs }
      : {}),
  });
  if (lookup.state === 'unavailable') return { state: 'unavailable' };
  if (!sameStringSet(lookup.tags, requestedTags)) {
    return { state: 'conflict' };
  }
  const rowIndex = params.hostedRootOnly
    ? lookup.externalIdentities?.findIndex(identity => identity.externalIdentityTag === requestedTags[0]) ?? -1
    : 0;
  if (lookup.sessions.length === 0 || rowIndex === -1) {
    return {
      state: 'available',
      proof: lookup,
      existing: null,
    };
  }
  // Every requested tag is account-unique. More than one returned row means
  // that supported tag identities disagree about the canonical Happier
  // owner, so neither an arbitrary winner nor creation is safe.
  if (!params.hostedRootOnly && lookup.sessions.length !== 1) return { state: 'conflict' };

  const row = lookup.sessions[rowIndex]!;
  // A proof from a tag-only lookup carries no identity projection: its row was
  // matched by creation tag and records nothing yet as far as it can tell.
  const rowIdentity = lookup.externalIdentities?.[rowIndex]
    ?? { sessionId: row.id, externalIdentityTag: null, tagMatched: true };
  let sharedOrLegacyMetadata = tryDecryptSessionMetadata({
    credentials: params.credentials,
    rawSession: row,
  });
  const metadataLayoutVersion = readSessionMetadataLayoutVersion(
    row.metadataLayoutVersion,
  );
  let sharedMetadata = metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
    ? StoredSessionSharedMetadataV1Schema.safeParse(sharedOrLegacyMetadata)
    : null;
  let ownerMetadata = metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
    ? tryDecryptSessionOwnerMetadata({
      credentials: params.credentials,
      rawSession: row,
      accountEncryptionMode: params.accountEncryptionMode,
    })
    : null;
  if (params.accountEncryptionMode === 'e2ee' && (sharedOrLegacyMetadata === null
    || (metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1 && !ownerMetadata))) {
    const open = (history: ResourceDataKeyHistory) => openSessionForRead({
      credentials: params.credentials, rawSession: row, accountEncryptionMode: params.accountEncryptionMode, history,
    });
    const opened = params.history ? await open(params.history) : await withCliReadRecoveryHistory({
      credentials: params.credentials,
      ...(params.admittedCurrentness ? { admittedCurrentness: params.admittedCurrentness } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    }, open);
    sharedOrLegacyMetadata = opened.metadata;
    if (metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1) {
      sharedMetadata = StoredSessionSharedMetadataV1Schema.safeParse(sharedOrLegacyMetadata);
      ownerMetadata = opened.rawOwnerMetadata;
    }
  }
  if (
    metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
    && (!sharedMetadata?.success || !ownerMetadata)
  ) {
    return { state: 'conflict' };
  }
  const metadata = sharedMetadata?.success && ownerMetadata
    ? projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: sharedMetadata.data,
      ownerMetadata,
    })
    : sharedOrLegacyMetadata;
  const linkedMetadataResolution = resolveLinkedExternalSessionMetadataV1(
    metadata,
    'stored',
  );
  if (
    !linkedMetadataResolution.ok
    && linkedMetadataResolution.error !== 'linked_session_not_found'
  ) {
    return { state: 'conflict' };
  }
  const storedTag = typeof metadata?.tag === 'string'
    ? metadata.tag.trim()
    : '';
  const identityCandidate = rowIdentity.externalIdentityTag === null
    ? undefined
    : params.tagCandidates.find((value) => value.tag === rowIdentity.externalIdentityTag);
  const candidate = identityCandidate ?? (storedTag
    ? params.tagCandidates.find((value) => value.tag === storedTag)
    : params.tagCandidates.find((value) => (
      value.kind === 'connected-service-group-predecessor'
        ? metadataProvesExternalSessionGroupIdentity(metadata ?? {}, {
            machineId: params.machineId,
            remoteSessionId: params.remoteSessionId,
            groupId: value.expectedConnectedServiceGroupId,
          })
        : metadataProvesExternalSessionIdentity(metadata ?? {}, {
            machineId: params.machineId,
            agentId: params.agentId,
            remoteSessionId: params.remoteSessionId,
            source: value.expectedSource,
            resolveSourceKey: params.resolveSourceKey,
          })
    )));
  const persistedTag = storedTag || candidate?.tag || '';
  if (!metadata || !persistedTag || !candidate) {
    return { state: 'conflict' };
  }

  const hostedIdentityProof = resolveHostedExternalSessionIdentityProof({
    metadata,
    currentStorageState: row.currentStorageState,
    currentStorageStateWasOmitted:
      !Object.prototype.hasOwnProperty.call(row, 'currentStorageState'),
    expected: {
      machineId: params.machineId,
      agentId: params.agentId,
      remoteSessionId: params.remoteSessionId,
      source: candidate.expectedSource,
    },
  });
  if (hostedIdentityProof.state === 'conflict') {
    return { state: 'conflict' };
  }
  if (params.hostedRootOnly && hostedIdentityProof.state !== 'matched') {
    return { state: 'available', proof: lookup, existing: null };
  }

  let kind: ExistingExternalSessionLookup['kind'] | null = null;
  if (metadataProvesExternalHistoryImportIdentity(metadata, {
    machineId: params.machineId,
    agentId: params.agentId,
    remoteSessionId: params.remoteSessionId,
    source: candidate.expectedSource,
    resolveSourceKey: params.resolveSourceKey,
  })) {
    kind = 'history_import';
  } else if (
    hostedIdentityProof.state === 'matched'
  ) {
    kind = 'hosted_resume';
  } else if (
    candidate.kind === 'connected-service-group-predecessor'
      ? metadataProvesExternalSessionGroupIdentity(metadata, {
          machineId: params.machineId,
          remoteSessionId: params.remoteSessionId,
          groupId: candidate.expectedConnectedServiceGroupId,
        })
      : metadataProvesExternalSessionIdentity(metadata, {
          machineId: params.machineId,
          agentId: params.agentId,
          remoteSessionId: params.remoteSessionId,
          source: candidate.expectedSource,
          resolveSourceKey: params.resolveSourceKey,
        })
  ) {
    kind = 'external_link';
  }
  if (!kind) return { state: 'conflict' };

  return {
    state: 'available',
    proof: lookup,
    existing: {
      sessionId: row.id,
      rawSession: row,
      persistedTag,
      metadata,
      ...(sharedMetadata?.success ? { sharedMetadata: sharedMetadata.data } : {}),
      ...(ownerMetadata ? { ownerMetadata } : {}),
      currentStorageState: row.currentStorageState,
      currentStorageStateWasOmitted:
        !Object.prototype.hasOwnProperty.call(row, 'currentStorageState'),
      kind,
      serverTagMatched: rowIdentity.tagMatched,
      externalIdentityTag: rowIdentity.externalIdentityTag,
    },
  };
}

type ExternalSessionLinkEnsureSpan = {
  phasesMs: Record<string, number>;
  scan: ExternalSessionAccountScanStats;
  mark(phase: string): void;
};

function createExternalSessionLinkEnsureSpan(nowMs: () => number): ExternalSessionLinkEnsureSpan {
  let last = nowMs();
  const span: ExternalSessionLinkEnsureSpan = {
    phasesMs: {},
    scan: createExternalSessionAccountScanStats(),
    mark(phase) {
      const now = nowMs();
      span.phasesMs[phase] = (span.phasesMs[phase] ?? 0) + (now - last);
      last = now;
    },
  };
  return span;
}

type ExternalSessionLinkInput = Readonly<{
  credentials: StoredCredentials;
  accountEncryptionCurrentness?: AccountEncryptionCurrentnessResponse;
  retainedSessionId?: string;
  retainedNativeSession?: RetainedNativeExternalSession;
  machineId: string;
  agentId: ExternalSessionsAgentId;
  remoteSessionId: string;
  source: ExternalSessionsSource;
  linkData?: PluginAgentExternalSessionLinkData;
  sourceDates?: ExternalSessionSourceDatesV1;
  newSessionFork?: ReturnType<typeof SessionForkV1Schema.parse>;
  runtimeDescriptor?: RuntimeDescriptorV1 | null;
  titleHint?: string | null;
  directoryHint?: string | null;
  expectedSourceKey?: string;
  shouldCommit?: () => boolean;
  indexedTagLookupProof?: ExternalSessionIndexedTagLookupProof;
  requireIndexedTagLookup?: boolean;
  signal?: AbortSignal;
  deadlineAtMs?: number;
  nowMs?: () => number;
}>;

type ExternalSessionLinkDependencies = Readonly<{
  resolveExternalSessionProviderOps: (
    agentId: ExternalSessionsAgentId,
  ) => Promise<ExternalSessionExecutionSurface | null>;
  resolveCurrentAgent: (
    agentId: ExternalSessionsAgentId,
  ) => Promise<CurrentExternalSessionAgentIdentity | null>;
  resolveSourceKeyOwner: (
    agentId: ExternalSessionsAgentId,
    source: ExternalSessionsSource,
  ) => Promise<Readonly<{
    sourceKey: string;
    resolveSourceKey(candidate: ExternalSessionsSource): string | null;
    resolvePersistedSourceKeys(candidate: ExternalSessionsSource): readonly [string, ...string[]] | null;
  }> | null>;
}>;

/**
 * One debug line per link operation names where its time went: the provider
 * surface and Account currentness, identity resolution, the indexed identity
 * lookup, the pre-backfill Account scan (pages fetched, rows decrypted; zero
 * once this Machine's backfill is complete), and the commit. Content-free:
 * phase names, durations and counts only.
 */
export async function ensureExternalSessionLink(
  params: ExternalSessionLinkInput,
  deps: ExternalSessionLinkDependencies,
): Promise<{ sessionId: string; created: boolean; tag: string }> {
  const span = createExternalSessionLinkEnsureSpan(() => performance.now());
  let outcome = 'failed';
  try {
    const result = await ensureExternalSessionLinkMeasured(params, deps, span);
    outcome = result.created ? 'created' : 'existing';
    return result;
  } finally {
    span.mark('commit');
    logger.debug('[externalSessions.link.ensure] finished', {
      agentId: params.agentId,
      outcome,
      phasesMs: Object.fromEntries(Object.entries(span.phasesMs).map(([phase, ms]) => [phase, Math.round(ms)])),
      scanPages: span.scan.pages,
      scanRows: span.scan.rows,
      ...(span.scan.pages > 0 || span.scan.rows > 0
        ? {
            scanMs: {
              list: Math.round(span.scan.listMs),
              readBatch: Math.round(span.scan.readBatchMs),
              decrypt: Math.round(span.scan.decryptMs),
            },
            scanBytes: { list: span.scan.listBytes, readBatch: span.scan.readBatchBytes },
          }
        : {}),
    });
  }
}

async function ensureExternalSessionLinkMeasured(
  params: ExternalSessionLinkInput,
  deps: ExternalSessionLinkDependencies,
  span: ExternalSessionLinkEnsureSpan,
): Promise<{ sessionId: string; created: boolean; tag: string }> {
  const nowMs = params.nowMs ?? (() => Date.now());
  if (params.retainedSessionId !== undefined) {
    // The list already supplied the retained identity. Refusal here must never
    // fall through to tag discovery or creation of another Session.
    const accountEncryptionCurrentness = params.retainedNativeSession?.accountEncryptionCurrentness
      ?? params.accountEncryptionCurrentness ?? await fetchAccountEncryptionCurrentness({
      token: params.credentials.token,
      credentials: params.credentials,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    const loadParams = {
      credentials: params.credentials,
      sessionId: params.retainedSessionId,
      accountEncryptionCurrentness,
      machineId: params.machineId,
      expectedIdentity: params,
      signal: params.signal,
      deadlineAtMs: params.deadlineAtMs,
    };
    const loadDeps = {
      resolveExternalSessionProviderOps: deps.resolveExternalSessionProviderOps,
      resolveExternalSessionSourceKeyOwner: deps.resolveSourceKeyOwner,
    };
    const loaded = params.retainedNativeSession
      ? await loadLinkedExternalSessionFromRaw({
          ...loadParams,
          rawSession: params.retainedNativeSession.rawSession,
          accountEncryptionMode: accountEncryptionCurrentness.mode,
          retainedNativeSession: params.retainedNativeSession,
        }, loadDeps)
      : await loadLinkedExternalSession(loadParams, loadDeps);
    if (!loaded.ok || loaded.session.rawSession.currentStorageState !== 'machine_only') {
      throw new ExternalSessionProviderFailureError({
        code: loaded.ok || loaded.errorCode === 'invalid_request' ? 'source_invalid' : 'source_unreachable',
        message: loaded.ok ? 'session_is_not_machine_only' : loaded.error,
        operation: 'externalSession.reopenRetained',
      });
    }
    const { session } = loaded;
    const resolved = resolveLinkedExternalSessionMetadataV1(session.metadata, 'stored');
    if (!resolved.ok) {
      throw new ExternalSessionProviderFailureError({
        code: 'source_invalid',
        message: resolved.error,
        operation: 'externalSession.reopenRetained',
      });
    }
    if (resolved.linkedSession.linkedAtMs === undefined) {
      const qualified = await resolveLinkedExternalSessionQualifiedIdentity(resolved.linkedSession, {
        resolveCurrentAgent: deps.resolveCurrentAgent,
      });
      if (!qualified.ok) {
        throw new ExternalSessionProviderFailureError({
          code: qualified.errorCode,
          message: qualified.error,
          operation: 'externalSession.reopenRetained',
        });
      }
      const link = { ...qualified.link, linkedAtMs: nowMs() };
      await updateSessionMetadataWithRetry({
        token: params.credentials.token,
        credentials: params.credentials,
        accountEncryptionCurrentness,
        rawSession: session.rawSession,
        sessionId: session.rawSession.id,
        expectedMetadataRevision: session.rawSession.metadataVersion,
        currentness: { signal: params.signal, assertCurrent: () => assertExternalSessionLinkCommitPrecondition(params.shouldCommit) },
        updater: metadata => buildLinkedExternalSessionMetadataV1(metadata, link),
      });
    }
    return {
      sessionId: session.rawSession.id,
      created: false,
      tag: typeof session.metadata.tag === 'string' ? session.metadata.tag : '',
    };
  }
  const [externalSessionProviderOps, accountEncryptionCurrentness] = await Promise.all([
    deps.resolveExternalSessionProviderOps(params.agentId),
    params.accountEncryptionCurrentness ?? fetchAccountEncryptionCurrentness({
      credentials: params.credentials, token: params.credentials.token,
      ...(params.signal ? { signal: params.signal } : {}),
    }),
  ]);
  span.mark('surfaceAndCurrentness');
  const linkIdentity = await resolveExternalSessionLinkIdentityFromSurface(
    {
      agentId: params.agentId,
      remoteSessionId: params.remoteSessionId,
      source: params.source,
      runtimeDescriptor: params.runtimeDescriptor,
      metadata: params.linkData || params.runtimeDescriptor
        ? {
            linkData: {
              ...(params.linkData ?? {}),
              ...(params.runtimeDescriptor
                ? { runtimeDescriptorV1: params.runtimeDescriptor }
                : {}),
            },
          }
        : undefined,
    },
    externalSessionProviderOps,
  );
  const remoteSessionId = linkIdentity.remoteSessionId;
  const source = linkIdentity.source;
  const runtimeDescriptor = linkIdentity.runtimeDescriptor ?? params.runtimeDescriptor ?? null;
  const qualifiedIdentityResolution = await resolveLinkedExternalSessionQualifiedIdentity({
    v: 1,
    agentId: params.agentId,
    machineId: params.machineId,
    remoteSessionId,
    source,
  }, {
    resolveCurrentAgent: deps.resolveCurrentAgent,
  });
  if (!qualifiedIdentityResolution.ok) {
    throw new ExternalSessionProviderFailureError({
      code: qualifiedIdentityResolution.errorCode,
      message: qualifiedIdentityResolution.error,
      operation: 'externalSession.resolveQualifiedIdentity',
    });
  }
  const qualifiedIdentity = qualifiedIdentityResolution.link.qualifiedIdentity!;
  const sourceKeyOwner = await deps.resolveSourceKeyOwner(params.agentId, source);
  const releasedSourceKeys = sourceKeyOwner?.resolvePersistedSourceKeys(params.source) ?? null;
  if (
    !sourceKeyOwner
    || !releasedSourceKeys
    || (
      params.expectedSourceKey !== undefined
      && sourceKeyOwner.sourceKey !== params.expectedSourceKey
    )
  ) {
    throw new ExternalSessionProviderFailureError({
      code: 'source_invalid',
      message: 'External-session source is not declared by the current Agent',
      operation: 'externalSession.resolveSourceKey',
    });
  }

  const identity = {
    machineId: params.machineId,
    agentId: params.agentId,
    remoteSessionId,
  };
  const lookupTags = resolveExternalSessionTagLookupCandidates({
    ...identity,
    source,
    releasedPersistedSource: params.source,
    sourceKey: sourceKeyOwner.sourceKey,
    releasedSourceKeys,
  });
  const tag = lookupTags[0].tag;
  const rootSource = resolveNativeConversationRootSource(source);
  const rootKey = rootSource === source ? null : sourceKeyOwner.resolveSourceKey(rootSource);
  const rootTag = rootKey === null ? null : resolveNativeConversationIdentityTags(identity, rootKey, sourceKeyOwner.sourceKey).root;
  span.mark('identity');
  const connectedServiceRuntimeSnapshot = await resolveConnectedServiceRuntimeSnapshotForExternalSession({
    agentId: params.agentId,
    remoteSessionId,
  });
  const existingSession = await withCliReadRecoveryHistory({
    credentials: params.credentials,
    admittedCurrentness: accountEncryptionCurrentness,
    ...(params.signal ? { signal: params.signal } : {}),
  }, async history => {
    const indexedLookupInput = {
      ...identity,
      credentials: params.credentials,
      history,
      accountEncryptionMode: accountEncryptionCurrentness.mode,
      source,
      resolveSourceKey: sourceKeyOwner.resolveSourceKey,
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.deadlineAtMs !== undefined
        ? { deadlineAtMs: params.deadlineAtMs }
        : {}),
    };
    // A project-scoped request can omit the root from its released aliases.
    // Probe only for a hosted claim there so older config-wide Browse links keep their scope.
    const hostedRootLookup = rootTag && !params.indexedTagLookupProof && !lookupTags.some(lookup => lookup.tag === rootTag)
      ? await resolveExternalSessionIndexedTagLookup({
          ...indexedLookupInput,
          hostedRootOnly: true,
          tagCandidates: [{ kind: 'canonical', tag: rootTag, expectedSource: source }],
        })
      : null;
    const indexedLookup = hostedRootLookup && (hostedRootLookup.state !== 'available' || hostedRootLookup.existing)
      ? hostedRootLookup
      : await resolveExternalSessionIndexedTagLookup({
          ...indexedLookupInput,
          tagCandidates: lookupTags,
          ...(params.indexedTagLookupProof ? { proof: params.indexedTagLookupProof } : {}),
        });
    span.mark('indexedTagLookup');
    if (indexedLookup.state === 'conflict') {
      throw new ExternalSessionProviderFailureError({
        code: 'conflict',
        message: 'external_session_tag_lookup_conflict',
        operation: 'externalSession.lookupByTags',
      });
    }
    if (indexedLookup.state === 'unavailable') {
      throw new ExternalSessionProviderFailureError({
        code: 'agent_unavailable',
        message: 'external_session_tag_lookup_unavailable',
        operation: 'externalSession.lookupByTags',
      });
    }
    const indexedExistingSession =
      indexedLookup.state === 'available' ? indexedLookup.existing : null;
    const indexedLookupProvedNoServerTagMatch =
      indexedLookup.state === 'available'
      && indexedExistingSession === null;
    // Once this Machine's released rows are indexed, every identity it can link
    // is recorded on the server, so an indexed absence is authoritative.
    const identityIndexComplete = indexedLookupProvedNoServerTagMatch
      && indexedLookup.proof.externalIdentities !== undefined
      && await isExternalSessionIdentityBackfillComplete({
        credentials: params.credentials,
        machineId: params.machineId,
        ...(params.signal ? { signal: params.signal } : {}),
      }).catch((error: unknown) => {
        if (params.signal?.aborted) throw error;
        logger.debug('[externalSessions.link.ensure] identity backfill state unavailable; using the Account scan', {
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      });
    span.mark('identityIndexState');
    const indexedAbsenceNeedsCodexGroupRecovery =
      indexedLookupProvedNoServerTagMatch
      && !identityIndexComplete
      && lookupTags.some(
        (lookup) => lookup.kind === 'connected-service-group-predecessor',
      );
    const indexedAbsenceNeedsLegacyMetadataRecovery =
      indexedLookupProvedNoServerTagMatch
      && !identityIndexComplete
      && params.requireIndexedTagLookup !== true
      && !indexedAbsenceNeedsCodexGroupRecovery;
    if (
      indexedAbsenceNeedsCodexGroupRecovery
      && params.requireIndexedTagLookup === true
    ) {
      throw new ExternalSessionProviderFailureError({
        code: 'conflict',
        message: 'external_session_codex_member_history_unavailable',
        operation: 'externalSession.lookupByTags',
      });
    }

    // Before this Machine's backfill finishes, an indexed absence cannot represent
    // historical metadata-only identities. Recover those retained rows, but never
    // substitute a scan for a missing operation.
    const shouldScanLegacyMetadata = indexedAbsenceNeedsLegacyMetadataRecovery;
    const findExistingSessionIdByTag = createExistingSessionTagLookup({
      credentials: params.credentials,
      accountEncryptionMode: accountEncryptionCurrentness.mode,
      history,
      ...(params.signal ? { signal: params.signal } : {}),
      stats: span.scan,
    });
    let found = shouldScanLegacyMetadata
      ? await findExistingSessionIdByTag({
          tag,
          ...(indexedAbsenceNeedsLegacyMetadataRecovery
            ? {
                metadataMatches: (metadata: Readonly<Record<string, unknown>>) =>
                  metadataProvesExternalSessionIdentity(metadata, {
                    machineId: params.machineId,
                    agentId: params.agentId,
                    remoteSessionId,
                    source,
                    resolveSourceKey: sourceKeyOwner.resolveSourceKey,
                  }),
              }
            : {}),
          metadataIdentityMatches: (metadata, row) => {
            if (metadataProvesExternalHistoryImportIdentity(metadata, {
              machineId: params.machineId,
              agentId: params.agentId,
              remoteSessionId,
              source,
              resolveSourceKey: sourceKeyOwner.resolveSourceKey,
            })) {
              return true;
            }
            const hostedIdentityProof = resolveHostedExternalSessionIdentityProof({
              metadata,
              currentStorageState: row.currentStorageState,
              currentStorageStateWasOmitted: row.currentStorageStateWasOmitted,
              expected: {
                machineId: params.machineId,
                agentId: params.agentId,
                remoteSessionId,
                source,
              },
            });
            if (hostedIdentityProof.state === 'conflict') {
              throw new ExternalSessionProviderFailureError({
                code: 'conflict',
                message: hostedIdentityProof.error,
                operation: 'externalSession.lookupByTags',
              });
            }
            return hostedIdentityProof.state === 'matched';
          },
        })
      : indexedExistingSession;
    if (shouldScanLegacyMetadata) {
      for (const legacyLookup of lookupTags.slice(1)) {
        if (legacyLookup.kind === 'connected-service-group-predecessor') continue;
        if (found) break;
        found = await findExistingSessionIdByTag({
          tag: legacyLookup.tag,
          metadataMatches: (metadata) => metadataProvesExternalSessionIdentity(metadata, {
            machineId: params.machineId,
            agentId: params.agentId,
            remoteSessionId,
            source: legacyLookup.expectedSource,
            resolveSourceKey: sourceKeyOwner.resolveSourceKey,
          }),
        });
      }
    }
    if (
      (
        shouldScanLegacyMetadata
        || indexedAbsenceNeedsCodexGroupRecovery
      )
      && !found
      && source.kind === 'codexHome'
    ) {
      const predecessor = lookupTags.find(
        (lookup) => lookup.kind === 'connected-service-group-predecessor',
      );
      if (predecessor) {
        found = await findExistingSessionIdByTag({
          tag: predecessor.tag,
          metadataMatches: (metadata) => metadataProvesConnectedServiceGroup(
            metadata,
            predecessor.expectedConnectedServiceGroupId,
          ),
          metadataIdentityMatches: (metadata) => metadataProvesExternalSessionGroupIdentity(metadata, {
            machineId: params.machineId,
            remoteSessionId,
            groupId: predecessor.expectedConnectedServiceGroupId,
          }) || metadataProvesExternalHistoryImportIdentity(metadata, {
            machineId: params.machineId,
            agentId: params.agentId,
            remoteSessionId,
            source,
            resolveSourceKey: sourceKeyOwner.resolveSourceKey,
          }),
        });
      }
    }
    return found;
  });
  span.mark('accountScan');
  // Records this conversation's identity on the row that owns it, when the
  // server does not hold it yet (a row found by the pre-backfill scan, a row
  // whose create-then-claim was interrupted, or a row this call creates).
  const recordIdentity = async (sessionId: string, needed: boolean): Promise<void> => {
    if (!needed) return;
    await claimExternalSessionIdentity({
      credentials: params.credentials,
      sessionId,
      externalIdentityTag: tag,
      writer: 'link',
      ...(params.signal ? { signal: params.signal } : {}),
    }).catch((error: unknown) => {
      logger.debug('[externalSessions.link.ensure] identity claim failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };
  const existingIdentityNeedsRecording = existingSession !== null && (
    !('externalIdentityTag' in existingSession) || existingSession.externalIdentityTag === null
  );
  if (
    existingSession
    && lookupTags.some((lookup) => metadataProvesExternalHistoryImportIdentity(
      existingSession.metadata,
      {
        machineId: params.machineId,
        agentId: params.agentId,
        remoteSessionId,
        source: lookup.expectedSource,
        resolveSourceKey: sourceKeyOwner.resolveSourceKey,
      },
    ))
  ) {
    // A persisted takeover deliberately replaces the live-link owner with this
    // tombstone. Reopening must preserve that conversion and route to the
    // existing session without refreshing link metadata or storage state.
    await recordIdentity(existingSession.sessionId, existingIdentityNeedsRecording);
    return { sessionId: existingSession.sessionId, created: false, tag };
  }

  if (existingSession) {
    const hostedIdentityProof = resolveHostedExternalSessionIdentityProof({
      metadata: existingSession.metadata,
      currentStorageState: existingSession.currentStorageState,
      currentStorageStateWasOmitted:
        existingSession.currentStorageStateWasOmitted,
      expected: {
        machineId: params.machineId,
        agentId: params.agentId,
        remoteSessionId,
        source,
      },
    });
    if (hostedIdentityProof.state === 'conflict') {
      throw new ExternalSessionProviderFailureError({
        code: 'conflict',
        message: hostedIdentityProof.error,
        operation: 'externalSession.lookupByTags',
      });
    }
    if (hostedIdentityProof.state === 'matched') {
      // Hosted sessions already own both the Happier session and native Agent
      // transcript. Linking must reuse that owner without changing storage or
      // writing a second external-session identity over it.
      await recordIdentity(existingSession.sessionId, existingIdentityNeedsRecording);
      return { sessionId: existingSession.sessionId, created: false, tag };
    }
  }

  const metadata = buildExternalSessionMetadata({
    tag,
    machineId: params.machineId,
    agentId: params.agentId,
    remoteSessionId,
    source,
    qualifiedIdentity,
    runtimeDescriptor,
    sessionStateUpdates: linkIdentity.sessionStateUpdates,
    vendorMetadata: linkIdentity.vendorMetadata,
    externalSessionMetadata: linkIdentity.externalSessionMetadata,
    connectedServiceRuntimeSnapshot,
    titleHint: params.titleHint,
    directoryHint: params.directoryHint,
    nowMs: nowMs(),
  });

  if (existingSession) {
    const expectedCurrentLinkResolution =
      resolveLinkedExternalSessionMetadataV1(existingSession.metadata, 'stored');
    if (!expectedCurrentLinkResolution.ok) {
      throw new ExternalSessionProviderFailureError({
        code: 'conflict',
        message: expectedCurrentLinkResolution.error,
        operation: 'externalSession.refreshExisting',
      });
    }
    await refreshExistingExternalSessionMetadataIfNeeded({
      credentials: params.credentials,
      signal: params.signal,
      accountEncryptionCurrentness,
      sessionId: existingSession.sessionId,
      tag,
      machineId: params.machineId,
      agentId: params.agentId,
      remoteSessionId,
      source,
      qualifiedIdentity,
      runtimeDescriptor,
      sessionStateUpdates: linkIdentity.sessionStateUpdates,
      vendorMetadata: linkIdentity.vendorMetadata,
      externalSessionMetadata: linkIdentity.externalSessionMetadata,
      connectedServiceRuntimeSnapshot,
      titleHint: params.titleHint,
      directoryHint: params.directoryHint,
      resolveSourceKey: sourceKeyOwner.resolveSourceKey,
      expectedCurrentLink: expectedCurrentLinkResolution.linkedSession,
      ...(params.shouldCommit
        ? { shouldCommit: params.shouldCommit }
        : {}),
      nowMs: nowMs(),
    });
    await recordIdentity(existingSession.sessionId, existingIdentityNeedsRecording);
    if (!existingSession.serverTagMatched) {
      // The row's creation tag is not this identity (a legacy row the scan
      // found, or a row found by its recorded identity). Calling the
      // tag-indexed create-or-load route would create a second row because the
      // server already proved that no row has this clear tag.
      assertExternalSessionLinkCommitPrecondition(params.shouldCommit);
      return { sessionId: existingSession.sessionId, created: false, tag };
    }
    await getOrCreateSessionByTag({
      credentials: params.credentials,
      accountEncryptionCurrentness,
      tag: existingSession.persistedTag,
      retainedSessionId: existingSession.sessionId,
      retainedSessionE2ee: existingSession.rawSession.encryptionMode !== 'plain',
      metadata,
      agentState: null,
      currentStorageState: 'machine_only',
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.shouldCommit
        ? { shouldCommit: params.shouldCommit }
        : {}),
    });
    return { sessionId: existingSession.sessionId, created: false, tag };
  }

  const creationMetadata = params.newSessionFork ? { ...metadata, forkV1: params.newSessionFork } : metadata;
  const { session, created, creationConfirmed } = await getOrCreateSessionByTag({
    credentials: params.credentials,
    accountEncryptionCurrentness,
    tag,
    launchMachineId: params.machineId,
    metadata: creationMetadata,
    agentState: null,
    currentStorageState: 'machine_only',
    ...(params.sourceDates ? { externalSourceDates: params.sourceDates } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.shouldCommit
      ? { shouldCommit: params.shouldCommit }
      : {}),
  });

  if (creationConfirmed) await publishLinkedSessionProject({
    credentials: params.credentials, accountEncryptionCurrentness, rawSession: session, metadata: creationMetadata,
    signal: params.signal, assertCurrent: () => assertExternalSessionLinkCommitPrecondition(params.shouldCommit),
  });
  await recordIdentity(session.id, true);
  return { sessionId: session.id, created: created !== false, tag };
}

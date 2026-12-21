import { readSessionPresetIdFromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionControlMetadataAliases';
import type { MemorySearchQueryV1 } from '@happier-dev/protocol/memory/memorySearch';
import { SESSION_LIST_PAGE_MAX_LIMIT, supportsSessionListProjectSelectionV1 } from '@happier-dev/protocol/sessions/listing/query';
import { projectSessionOwnerCompatibilityViewV1, SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { MemoryDocBodyV1StoredSchema, MEMORY_ARCHIVE_TOPIC_TITLE_V1, projectMemoryDocIndexV1 } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import { PromptDocBodyV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PromptStackPreparationError, resolvePromptStackSystemAppendBlocksV1 } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import type { PromptArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';
import { prepareSessionPromptStackInputs } from '@/agent/prompting/coding/sessionPromptStack';
import { createSessionProjectPromptStackPreparation } from '@/agent/prompting/coding/sessionProjectPromptStack';
import { withCliPromptLibraryArtifactReader } from '@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks';
import { readRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { fetchSessionById, fetchSessionsPage, fetchSessionsQueryPage, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION } from '@happier-dev/protocol/sessions/control/contract';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readServerFeaturesSnapshotForRead } from '@/features/serverFeaturesSnapshotStore';
import { readSessionOwnerLocality, readSessionRowsPredecessorHistory, readSessionOwnerMetadataWithHistory, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshotLifetimeToken, isActiveAccountSettingsSnapshotLifetimeCurrent } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { logger } from '@/ui/logger';
import type { DeepIndexDbHandle, DeepIndexDocumentEntry, DeepIndexDocumentIdentity } from './deepIndex/deepIndexDb';
import { matchSessionProjectScopeV1, resolveSessionProjectScopeV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { createSessionProjectKeyResolverV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { QualifiedProjectKeyV1, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import type { MemoryDocumentIndexUpdate } from './memoryIndexerBoundary';

export type MemoryDocumentSearchScope = Readonly<{
  state: 'ready' | 'partial';
  /** Fresh authenticated membership; required for Project transcript searches. */
  eligibleSessionIds?: readonly string[];
  eligibleDocuments: readonly DeepIndexDocumentIdentity[];
  /** Same admitted documents, restricted by their decoded memory header; instructions are excluded. */
  eligibleMemoryDocuments?: readonly DeepIndexDocumentIdentity[];
  /** Only a named Session has one preparation; global admission is a union of attachments. */
  preparation?: readonly (DeepIndexDocumentIdentity & Readonly<{ loadedFactIds: readonly string[] }>)[];
  assertCurrent: () => void;
}> | Readonly<{ state: 'pending' | 'unavailable'; eligibleDocuments: readonly DeepIndexDocumentIdentity[]; eligibleSessionIds?: never }>;

export type ReadMemoryProjectContext = (projectRef: QualifiedProjectKeyV1, signal?: AbortSignal) => Promise<Readonly<{
  entries: readonly PromptStackEntryV1[]; workspaceRefs: readonly WorkspaceRefV1[];
}>>;

/** A finite fresh admission, not an access cache or a second attachment selector. */
export async function syncMemoryDocuments(params: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  scope: MemorySearchQueryV1['scope'];
  includeArchivedSessions: boolean;
  db?: DeepIndexDbHandle;
  /** The daemon retains fresh admission; the indexer owns all FTS writes. */
  writeIndex?: (update: MemoryDocumentIndexUpdate, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  assertCurrent: () => void;
  readProjectContext?: ReadMemoryProjectContext;
  getServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined;
}>): Promise<MemoryDocumentSearchScope> {
  const startedAtMs = Date.now();
  let phaseStartedAtMs = startedAtMs;
  let phase = 'account_currentness';
  let currentSessionId = params.scope.type === 'session' ? params.scope.sessionId : undefined;
  logger.infoFile('[memoryDocuments] Admission started', {
    scopeType: params.scope.type,
    ...(params.scope.type === 'session' ? { sessionId: params.scope.sessionId } : {}),
  });
  const nextPhase = (next: string) => {
    const now = Date.now();
    logger.infoFile('[memoryDocuments] Admission phase', {
      scopeType: params.scope.type,
      ...(params.scope.type === 'session' ? { sessionId: params.scope.sessionId } : {}),
      phase, durationMs: now - phaseStartedAtMs, elapsedMs: now - startedAtMs,
    });
    phase = next;
    phaseStartedAtMs = now;
  };
  // Bind before the first HTTP read: returning to the same Account is a new lifetime.
  const accountContext = { scopeKey: resolveAccountSettingsScopeKey(params.credentials),
    lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), settings: null };
  const assertAccount = () => {
    if (!isActiveAccountSettingsSnapshotLifetimeCurrent(accountContext)) {
      throw Object.assign(new Error('context_source_unavailable'), { status: 'preparation_pending' });
    }
  };
  try {
    params.signal?.throwIfAborted();
    assertAccount();
    const currentness = await readRequesterAccountEncryptionCurrentness({ token: params.credentials.token, signal: params.signal });
    const accountMode = currentness.mode;
    nextPhase('session_inventory');
    const sessions = new Map<string, RawSessionRecord>();
    // The Project's keys come from its own Account rows; read them once, before the inventory they select.
    const requestedProject = params.scope.type === 'project' ? params.scope.projectRef : undefined;
    const project = requestedProject ? { ...requestedProject,
      serverId: await resolveServerProfileHomeIdentityId(requestedProject.serverId) ?? requestedProject.serverId } : undefined;
    const projectContext = project && params.readProjectContext ? await params.readProjectContext(project, params.signal) : undefined;
    const projectScope = project ? resolveSessionProjectScopeV1(project, projectContext?.workspaceRefs) : undefined;
    if (params.scope.type === 'session') {
      const session = await fetchSessionById({ reason: 'memory-change', projection: SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION, token: params.credentials.token, sessionId: params.scope.sessionId, signal: params.signal });
      if (session) sessions.set(session.id, session);
    }
    else {
      const features = params.scope.type === 'project'
        ? await readServerFeaturesSnapshotForRead({
          serverUrl: resolveServerHttpBaseUrl(),
          signal: params.signal,
          readOwner: params.getServerFeaturesSnapshot,
        }) : undefined;
      const projectKeys = projectScope && features?.status === 'ready'
        && supportsSessionListProjectSelectionV1(features.features) ? [...projectScope.projectKeys] : undefined;
      // Document attachments are current context, not transcript backfill/history coverage.
      for (const scope of params.includeArchivedSessions ? ['active', 'archived'] as const : ['active'] as const) {
        let cursor: string | undefined;
        const seen = new Set<string>();
        for (;;) {
          // The query owner keeps unpublished keys for legacy membership resolution.
          // Homes without the selector retain the existing authenticated inventory.
          const page = projectKeys !== undefined
            ? await fetchSessionsQueryPage({ token: params.credentials.token, signal: params.signal,
              query: { v: 1, storage: scope, scope: 'all_accessible', includeInactive: true,
                attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: false,
                projectKeys: { include: projectKeys, exclude: [] },
                limit: SESSION_LIST_PAGE_MAX_LIMIT, ...(cursor ? { cursor } : {}) } })
            : await fetchSessionsPage({ token: params.credentials.token, cursor,
              ...(scope === 'archived' ? { archivedOnly: true } : { activeOnly: false }),
              limit: SESSION_LIST_PAGE_MAX_LIMIT, signal: params.signal });
          if (page.metadataUpgradeRequiredCount) throw new Error('session_inventory_incomplete');
          // Admission needs full metadata; the shared facade batches document demand
          // for each compact page instead of fetching individual Session details.
          for (const session of page.sessions) sessions.set(session.id, session);
          if (!page.hasNext) break;
          if (!page.nextCursor || seen.has(page.nextCursor)) throw new Error('session_inventory_incomplete');
          seen.add(page.nextCursor);
          cursor = page.nextCursor;
        }
      }
    }
    nextPhase('home_scope');
    // One lazy history lease for the sync: read once, only when a Session current custody cannot open is listed.
    return await withCliReadRecoveryHistory({ credentials: params.credentials, admittedCurrentness: currentness,
      ...(params.signal ? { signal: params.signal } : {}) }, async (history) => {
      return await withCliPromptLibraryArtifactReader(async reader => {
        const home = await reader.readScope();
        if (!home) throw new Error('context_source_unavailable');
        if (project && (!await isServerProfileHomeIdentity(home.serverId, project.serverId) || !projectContext)) {
          throw new Error('context_source_unavailable');
        }
        const sessionProjectKeyResolver = project ? createSessionProjectKeyResolverV1(projectContext?.workspaceRefs) : undefined;
        const projectPreparation = createSessionProjectPromptStackPreparation({ credentials: params.credentials,
          serverId: home.serverId, signal: params.signal });
        const eligibleSessionIds: string[] = [];
        let partial = false;
        const projections = new Map<string, DeepIndexDocumentIdentity & { entries: readonly DeepIndexDocumentEntry[]; memory: boolean }>();
        const preparation = new Map<string, DeepIndexDocumentIdentity & { loadedFactIds: readonly string[] }>();
        const key = (ref: PromptArtifactRefV1) => JSON.stringify([ref.serverId ?? home.serverId, ref.artifactId]);
        let accountCatalogRefreshed = false;
        let profileCatalogRefreshed = false;
        const admit = async (session?: RawSessionRecord) => {
          const sessionId = session?.id;
          const ownsSession = !!session && readSessionAccessProjectionRoleV1(session) === 'owner'
            && (session.ownerAccountId === undefined || session.ownerAccountId === home.accountId);
          nextPhase('session_metadata');
          currentSessionId = sessionId;
          let metadata: Record<string, unknown> | null = null;
          let machineId = params.machineId;
          if (session) {
            if (!params.includeArchivedSessions && session.archivedAt != null) return;
            if (project && projectScope) {
              // The Home's accepted key is independent of owner metadata availability.
              const published = matchSessionProjectScopeV1(null, project.serverId, projectScope, undefined,
                { projectKey: session.projectKey });
              if (published !== 'unavailable') {
                if (published === 'match') eligibleSessionIds.push(session.id);
                return;
              }
            }
            const input = { credentials: params.credentials, accountEncryptionMode: accountMode, rawSession: session };
            if (session.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1) {
              // Context and locality are Account-owned. A historical Session's
              // shared-content key is independent and need not be available here.
              const ownerMetadata = await readSessionOwnerMetadataWithHistory({ ...input, history });
              metadata = ownerMetadata ? projectSessionOwnerCompatibilityViewV1({ ownerMetadata, sharedMetadata: { v: 1 } }) : null;
            } else {
              const predecessorHistory = await readSessionRowsPredecessorHistory({ ...input, rows: [session], history });
              metadata = tryDecryptSessionOwnerMetadataView({ ...input, predecessorHistory });
            }
            if (!metadata) throw Object.assign(new Error('context_source_unavailable'), {
              code: session.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
                ? 'session_owner_metadata_unavailable' : 'session_metadata_unavailable',
            });
            if (project && projectScope) {
              const match = matchSessionProjectScopeV1(metadata, project.serverId, projectScope,
                ownsSession ? projectContext?.workspaceRefs : undefined,
                { projectKey: session.projectKey, sessionProjectKeyResolver: ownsSession ? sessionProjectKeyResolver : undefined });
              if (match === 'unavailable') partial = true;
              if (match !== 'match') return;
              eligibleSessionIds.push(session.id);
              return;
            }
            const locality = readSessionOwnerLocality({ metadata, rawSession: session });
            if (locality?.machineId) machineId = locality.machineId;
            else if (metadata.workspaceId !== undefined || metadata.projectId !== undefined) {
              throw Object.assign(new Error('context_source_unavailable'), { code: 'session_locality_unavailable' });
            }
          }
          nextPhase('prompt_inputs');
          // Named Project admission uses only that Project's attachments. A matching
          // Session does not relabel its Account/Profile/Bot context as Project docs.
          const prepared = project ? null : await prepareSessionPromptStackInputs({ credentials: params.credentials, metadata, sessionId,
            machineId, directory: typeof metadata?.path === 'string' ? metadata.path : undefined,
            serverId: home.serverId, signal: params.signal, accountContext, projectPreparation,
            ...(!ownsSession ? { projectEntries: [] } : {}),
            refreshCatalogs: !accountCatalogRefreshed || (typeof readSessionPresetIdFromMetadata(metadata) === 'string' && !profileCatalogRefreshed) });
          // A finite admission shares the fresh Account/Profile catalog reads.
          accountCatalogRefreshed = true;
          if (prepared?.profileId) profileCatalogRefreshed = true;
          if (prepared && prepared.scope?.accountId !== home.accountId) throw new Error('context_source_unavailable');
          nextPhase('prompt_admission');
          const inventory = await resolvePromptStackSystemAppendBlocksV1({ ...prepared,
            ...(project ? { projectEntries: projectContext?.entries ?? [] } : {}),
            scope: { ...prepared?.scope, ...home, ...(project ? { projectKey: project.projectKey } : {}), ...(sessionId ? { sessionId } : {}) }, surface: 'coding',
            memoryEnabled: sessionId ? prepared?.memoryEnabled ?? true : true,
            readArtifact: reader.readArtifact, readArtifactHeaders: reader.readSettledArtifactHeaders,
            readArtifacts: reader.readArtifacts, signal: params.signal });
          // A missing named Project attachment is incomplete coverage, including
          // after revocation. Optional preparation may skip it for other scopes.
          const incomplete = inventory.admittedEntries.find(entry => entry.outcome === 'unavailable'
            && (project || entry.reason === 'unavailable'));
          if (incomplete?.outcome === 'unavailable') throw new PromptStackPreparationError(incomplete.reason, incomplete.ref);
          nextPhase('artifact_projection');
          // Header-only admission can leave document bodies unread. The reader
          // reuses any bodies already loaded during Prompt Stack preparation.
          const changedRefs = new Map<string, PromptArtifactRefV1>();
          for (const admitted of inventory.admittedEntries) {
            if (admitted.ref.kind !== 'doc' || admitted.outcome === 'unavailable') continue;
            const documentKey = key(admitted.ref);
            const previousProjection = projections.get(documentKey);
            if (previousProjection?.revision.headerVersion === admitted.revision.headerVersion
              && previousProjection.revision.bodyVersion === admitted.revision.bodyVersion) continue;
            changedRefs.set(documentKey, admitted.ref);
          }
          const bodyResults = changedRefs.size ? await reader.readArtifacts([...changedRefs.values()]) : [];
          const bodiesByDocument = new Map([...changedRefs.keys()].map((documentKey, index) => [documentKey, bodyResults[index]]));
          for (const admitted of inventory.admittedEntries) {
            if (admitted.ref.kind !== 'doc' || admitted.outcome === 'unavailable') continue;
            const documentKey = key(admitted.ref);
            if (params.scope.type === 'session' && admitted.memory) {
              const previous = preparation.get(documentKey);
              preparation.set(documentKey, {
                ref: { serverId: admitted.ref.serverId ?? home.serverId, artifactId: admitted.ref.artifactId },
                revision: admitted.revision,
                loadedFactIds: [...new Set([...(previous?.loadedFactIds ?? []), ...admitted.memory.loadedFactIds])],
              });
            }
            // Every attachment is freshly admitted above. Only the document's full
            // index projection is shared, within this invocation's finite lifetime.
            const previousProjection = projections.get(documentKey);
            if (previousProjection?.revision.headerVersion === admitted.revision.headerVersion
              && previousProjection.revision.bodyVersion === admitted.revision.bodyVersion) continue;
            const result = bodiesByDocument.get(documentKey);
            if (result?.status === 'rejected') throw result.reason;
            const artifact = result?.value;
            if (!artifact || !artifact.body) throw new Error('context_source_unavailable');
            const body: unknown = JSON.parse(artifact.body);
            const entries: DeepIndexDocumentEntry[] = artifact.header?.kind === 'memory_doc.v1'
              ? (() => {
                const stored = MemoryDocBodyV1StoredSchema.parse(body);
                const indexFactIds = new Set(projectMemoryDocIndexV1(stored, Date.now()).index.map(fact => fact.id));
                return [
                  ...stored.index.map(fact => ({ factId: fact.id, text: fact.text,
                    location: indexFactIds.has(fact.id) ? 'facts' as const : 'archive' as const })),
                  ...stored.topics.flatMap(topic => topic.facts.map(fact => ({ factId: fact.id, text: fact.text,
                    location: topic.title === MEMORY_ARCHIVE_TOPIC_TITLE_V1 ? 'archive' as const : { type: 'topic' as const, title: topic.title } }))),
                ];
              })()
              : [{ location: 'document', text: createStoredReadSchema(PromptDocBodyV1Schema).parse(body).markdown }];
            projections.set(documentKey, { ref: { serverId: admitted.ref.serverId ?? home.serverId, artifactId: admitted.ref.artifactId },
              revision: admitted.revision, entries, memory: artifact.header?.kind === 'memory_doc.v1' });
          }
        };
        if (params.scope.type === 'global' || project) await admit();
        for (const session of sessions.values()) {
          if (!project) { await admit(session); continue; }
          // Membership is independent of document availability. Unknown metadata
          // excludes this Session while preserving other proven Project results.
          try { await admit(session); }
          catch { params.signal?.throwIfAborted(); partial = true; }
        }
        const assertCurrent = () => {
          params.signal?.throwIfAborted();
          params.assertCurrent();
          assertAccount();
        };
        await projectPreparation.assertCurrent();
        assertCurrent();
        const eligibleDocuments = [...projections.values()].map(({ ref, revision }) => ({ ref, revision }));
        const eligibleMemoryDocuments = [...projections.values()].filter(document => document.memory)
          .map(({ ref, revision }) => ({ ref, revision }));
        if (params.writeIndex) {
          await params.writeIndex({ documents: [...projections.values()], prune: params.scope.type === 'global' }, params.signal);
          assertCurrent();
        } else {
          if (!params.db) throw new Error('memory_document_index_unavailable');
          for (const projection of projections.values()) params.db.replaceDocumentIndexData(projection);
          // A single Session cannot revoke another Session's attached document projection.
          if (params.scope.type === 'global') params.db.pruneDocumentIndexData({ eligibleDocuments });
        }
        nextPhase('complete');
        return { state: partial ? 'partial' : 'ready', eligibleDocuments, eligibleMemoryDocuments, assertCurrent,
          ...(project ? { eligibleSessionIds } : {}),
          ...(params.scope.type === 'session' ? { preparation: [...preparation.values()] } : {}) };
      }, { credentials: params.credentials, signal: params.signal });
    });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    const cause: unknown = error instanceof Error ? error.cause : undefined;
    const causeCode = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
    const abortReason: unknown = params.signal?.reason;
    const abortCode = abortReason && typeof abortReason === 'object' && 'code' in abortReason ? abortReason.code : undefined;
    const knownCodes = new Set(['RPC_REQUEST_TIMEOUT', 'ERR_CANCELED', 'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET',
      'ETIMEDOUT', 'account_encryption_currentness_unavailable', 'account_storage_currentness_unavailable', 'context_source_unavailable',
      'session_owner_metadata_unavailable', 'session_metadata_unavailable', 'session_locality_unavailable']);
    logger.infoFile('[memoryDocuments] Admission failed', {
      scopeType: params.scope.type,
      ...(currentSessionId ? { sessionId: currentSessionId } : {}),
      phase, durationMs: Date.now() - phaseStartedAtMs, elapsedMs: Date.now() - startedAtMs,
      cancelled: params.signal?.aborted === true,
      errorCode: typeof code === 'string' && knownCodes.has(code) ? code : 'unclassified',
      ...(typeof causeCode === 'string' && knownCodes.has(causeCode) ? { causeCode } : {}),
      ...(typeof abortCode === 'string' && knownCodes.has(abortCode) ? { abortCode } : {}),
    });
    params.signal?.throwIfAborted();
    // Incomplete admission must never disclose cached text or prune a partial global inventory.
    const pending = error instanceof Error && ('status' in error && error.status === 'preparation_pending');
    return { state: pending ? 'pending' : 'unavailable', eligibleDocuments: [] };
  }
}

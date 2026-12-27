import { setImmediate } from 'node:timers/promises';

import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { SessionExternalIdentityTagV1Schema } from '@happier-dev/protocol/sessions/control/contract';
import {
  readNonAuthoritativeLinkedExternalSessionV1FromMetadata,
  resolveExternalHistoryImportV1FromMetadata,
} from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { ExternalSessionsAgentId, ExternalSessionsSource } from '@happier-dev/protocol';

import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import type { StoredCredentials } from '@/persistence';
import {
  type createExternalSessionFollowInventory,
  readOptedInExternalSessionLink,
} from '@/api/session/external/backgroundFollow/externalSessionFollowInventory';
import type { ExternalSessionSourceKeyOwner } from '@/plugins/projection/registry/externalSessionSources';
import { logger } from '@/utils/logger';

import { openSessionForRead, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionRecordsBatch } from '@/session/transport/http/sessionsHttp';

import { discoverLegacyOwnedSessions } from './legacyOwnedSessionMigration';
import type { ExternalSessionAccountScanRow } from './externalSessionAccountScan';
import {
  claimExternalSessionIdentity,
  isExternalSessionIdentityBackfillComplete,
  markExternalSessionIdentityBackfillComplete,
  metadataProvesExternalHistoryImportIdentity,
  metadataProvesExternalSessionIdentity,
} from './externalSessionIdentity';
import { resolveHostedExternalSessionIdentityProof } from './hostedExternalSessionIdentity';
import { resolveExternalSessionIdentityTag } from './externalSessionTagLookupCandidates';

export type ExternalSessionIdentityBackfillDeps = Readonly<{
  resolveSourceKeyOwner(
    agentId: ExternalSessionsAgentId,
    source: ExternalSessionsSource,
  ): Promise<ExternalSessionSourceKeyOwner | null>;
  /** Identity tag of a native session a hosted Session runs, or null when no configured source holds it. */
  resolveHostedIdentityTag(
    input: Readonly<{ agentId: ExternalSessionsAgentId; remoteSessionId: string; signal?: AbortSignal }>,
  ): Promise<string | null>;
}>;

/** The native conversation of one of this Machine's Sessions, while no single configured source is proven to hold it. */
export type UnresolvedExternalConversation = Readonly<{ sessionId: string; agentId: ExternalSessionsAgentId; remoteSessionId: string }>;

export type ExternalSessionIdentityBackfillResult =
  | Readonly<{ status: 'already_complete' | 'unsupported' }>
  | Readonly<{
      status: 'completed';
      rows: number;
      claimed: number;
      alreadyClaimed: number;
      conflicts: number;
      unresolved: readonly UnresolvedExternalConversation[];
    }>;

type RowIdentity =
  | Readonly<{ kind: 'tag'; tag: string }>
  | Readonly<{ kind: 'unresolved' } & Omit<UnresolvedExternalConversation, 'sessionId'>>
  | null;

function isIdentityTag(value: unknown): value is string {
  return SessionExternalIdentityTagV1Schema.safeParse(value).success;
}

/**
 * Derives the one external conversation a released row proves, with the same
 * proofs `link.ensure`'s Account scan applied, in its classification order:
 * a history import (incl. 0.2 handoff targets), then a live link, then a
 * hosted Session that recorded its native resume id. Only rows of this Machine.
 */
async function deriveRowIdentity(
  row: ExternalSessionAccountScanRow,
  machineId: string,
  deps: ExternalSessionIdentityBackfillDeps,
  signal: AbortSignal | undefined,
): Promise<RowIdentity> {
  const metadata = row.metadata;
  if (!metadata || metadata.machineId !== machineId) return null;

  const historyImport = resolveExternalHistoryImportV1FromMetadata(metadata, 'stored');
  if (historyImport.state === 'invalid') return null;
  if (historyImport.state === 'valid') {
    const imported = historyImport.historyImport;
    const agentId = imported.agentId as ExternalSessionsAgentId;
    const owner = await deps.resolveSourceKeyOwner(agentId, imported.source);
    if (!owner) return { kind: 'unresolved', agentId, remoteSessionId: imported.remoteSessionId };
    const expected = {
      machineId,
      agentId,
      remoteSessionId: imported.remoteSessionId,
      source: imported.source,
      resolveSourceKey: owner.resolveSourceKey,
    };
    if (!metadataProvesExternalHistoryImportIdentity(metadata, expected)) return null;
    return {
      kind: 'tag',
      tag: resolveExternalSessionIdentityTag(expected, owner.sourceKey),
    };
  }

  const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
  if (linked) {
    if (linked.machineId !== machineId) return null;
    const grouped = linked.source.kind === 'codexHome'
      && linked.source.home === 'connectedService'
      && Boolean(linked.source.connectedServiceGroupId);
    if (!grouped) {
      // A legacy-layout link keeps its identity tag in metadata: that exact tag
      // is what the Account scan's tag match compared.
      const storedTag = typeof metadata.tag === 'string' ? metadata.tag.trim() : '';
      if (isIdentityTag(storedTag)) return { kind: 'tag', tag: storedTag };
    }
    // A grouped link's creation tag may name a retired member. Recompute the
    // identity from the declared source, which names the group across rotation.
    // A 0.2 direct handoff target kept its original Happier tag and names the
    // conversation only through its released link record.
    const agentId = linked.agentId as ExternalSessionsAgentId;
    const owner = await deps.resolveSourceKeyOwner(agentId, linked.source);
    if (!owner) return { kind: 'unresolved', agentId, remoteSessionId: linked.remoteSessionId };
    const expected = {
      machineId,
      agentId,
      remoteSessionId: linked.remoteSessionId,
      source: linked.source,
      resolveSourceKey: owner.resolveSourceKey,
    };
    if (!metadataProvesExternalSessionIdentity(metadata, expected)) return null;
    return { kind: 'tag', tag: resolveExternalSessionIdentityTag(expected, owner.sourceKey) };
  }

  const agentId = resolveAgentIdFromSessionMetadata(metadata) as ExternalSessionsAgentId | null;
  const remoteSessionId = agentId ? resolveVendorResumeIdFromSessionMetadata(agentId, metadata) : null;
  if (!agentId || !remoteSessionId) return null;
  const hosted = resolveHostedExternalSessionIdentityProof({
    metadata,
    currentStorageState: row.currentStorageState,
    currentStorageStateWasOmitted: row.currentStorageStateWasOmitted,
    expected: { machineId, agentId, remoteSessionId },
  });
  if (hosted.state !== 'matched') return null;
  const tag = await deps.resolveHostedIdentityTag({
    agentId,
    remoteSessionId,
    ...(signal ? { signal } : {}),
  });
  return tag ? { kind: 'tag', tag } : { kind: 'unresolved', agentId, remoteSessionId };
}

/**
 * Account discovery checkpoints once, then each Machine applies exact candidates
 * using its own current source proof. Protected candidates contain Session IDs,
 * never external resume IDs or tags.
 */
export async function runExternalSessionIdentityBackfill(params: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  signal?: AbortSignal;
  nowMs?: () => number;
  followInventory?: ReturnType<typeof createExternalSessionFollowInventory>;
}>, deps: ExternalSessionIdentityBackfillDeps): Promise<ExternalSessionIdentityBackfillResult> {
  params.signal?.throwIfAborted();
  const followInventory = params.followInventory;
  const pendingInventory = followInventory?.isBootstrapComplete() === false ? followInventory : undefined;
  if (followInventory?.isIdentityBackfillComplete() && !pendingInventory) return { status: 'already_complete' };

  const identitiesComplete = await isExternalSessionIdentityBackfillComplete({
    credentials: params.credentials, machineId: params.machineId, signal: params.signal,
  });
  if (identitiesComplete && !pendingInventory) {
    followInventory?.completeIdentityBackfill();
    return { status: 'already_complete' };
  }
  const discovery = await discoverLegacyOwnedSessions(params, ({ raw, metadata }) => {
    const follow = readOptedInExternalSessionLink(metadata);
    const machineId = typeof metadata.machineId === 'string' ? metadata.machineId : null;
    if (!machineId) return null;
    const history = resolveExternalHistoryImportV1FromMetadata(metadata, 'stored');
    const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
    const agentId = !linked && history.state === 'absent' ? resolveAgentIdFromSessionMetadata(metadata) : null;
    const remoteSessionId = agentId ? resolveVendorResumeIdFromSessionMetadata(agentId, metadata) : null;
    const hosted = agentId && remoteSessionId && resolveHostedExternalSessionIdentityProof({
      metadata, currentStorageState: raw.currentStorageState,
      currentStorageStateWasOmitted: !Object.hasOwn(raw, 'currentStorageState'),
      expected: { machineId, agentId, remoteSessionId },
    }).state === 'matched';
    const identity = history.state === 'valid' || linked !== null || Boolean(hosted);
    const optedIn = follow?.machineId === machineId;
    return identity || optedIn ? { machineId, identity, follow: optedIn } : null;
  });
  if (!discovery) return { status: 'unsupported' };

  const work = discovery.candidates;
  const counts = { rows: discovery.discoveredRows, claimed: 0, alreadyClaimed: 0, conflicts: 0 };
  const unresolved: UnresolvedExternalConversation[] = [];
  const expectedIdentities = work.filter(row => row.identity && !identitiesComplete);
  if (expectedIdentities.length) {
    const credentials = params.credentials;
    const signal = params.signal;
    const currentness = await fetchAccountEncryptionCurrentness({ credentials, token: credentials.token, signal });
    const records = await fetchSessionRecordsBatch({
      token: credentials.token, sessionIds: expectedIdentities.map(row => row.sessionId), signal,
    });
    await withCliReadRecoveryHistory({ credentials, admittedCurrentness: currentness, signal }, async history => {
      for (const [sessionId, rawSession] of records) {
        await setImmediate(undefined, { signal });
        if (!rawSession || readSessionAccessProjectionRoleV1(rawSession) !== 'owner') continue;
        const session = { credentials, rawSession, accountEncryptionMode: currentness.mode };
        const metadata = tryDecryptSessionOwnerMetadataView(session)
          ?? (await openSessionForRead({ ...session, history })).ownerMetadata;
        if (!metadata) throw new Error('Legacy external Session metadata is unavailable');
        const identity = await deriveRowIdentity({
          sessionId, metadata, currentStorageState: rawSession.currentStorageState,
          currentStorageStateWasOmitted: !Object.hasOwn(rawSession, 'currentStorageState'),
        }, params.machineId, deps, signal);
        if (!identity) continue;
        if (identity.kind === 'unresolved') {
          unresolved.push({ sessionId, agentId: identity.agentId, remoteSessionId: identity.remoteSessionId });
          continue;
        }
        const result = await claimExternalSessionIdentity({
          credentials, sessionId, externalIdentityTag: identity.tag, writer: 'backfill', signal,
        });
        if (result === 'claimed' || result === 'replaced') counts.claimed += 1;
        else if (result === 'already_claimed') counts.alreadyClaimed += 1;
        else counts.conflicts += 1;
      }
    });
  }
  params.signal?.throwIfAborted();
  pendingInventory?.completeBootstrap(work.filter(row => row.follow).map(row => row.sessionId));
  if (!identitiesComplete && unresolved.length === 0) {
    await markExternalSessionIdentityBackfillComplete({
      credentials: params.credentials, machineId: params.machineId, nowMs: (params.nowMs ?? Date.now)(), signal: params.signal,
    });
  }
  params.signal?.throwIfAborted();
  if (unresolved.length === 0) followInventory?.completeIdentityBackfill();
  logger.debug('[externalSessions.identity] compatibility migration settled', { ...counts, unresolved: unresolved.length });
  return { status: 'completed', ...counts, unresolved };
}

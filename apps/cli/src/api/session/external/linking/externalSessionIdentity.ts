import {
  readNonAuthoritativeLinkedExternalSessionV1FromMetadata,
  resolveExternalHistoryImportV1FromMetadata,
} from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { ExternalSessionsAgentId, ExternalSessionsSource } from '@happier-dev/protocol';
import { externalSessionIdentityBackfillKvKey } from '@happier-dev/protocol/account/accountJsonKv';
import { SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2 } from '@happier-dev/protocol/sessions/control/contract';

import { createCliAccountKvJsonTransport } from '@/api/client/accountKvJsonTransport';
import type { StoredCredentials } from '@/persistence';
import { ExternalSessionProviderFailureError } from '@/session/external/providerOps';
import {
  claimSessionExternalIdentity,
  lookupSessionsByTags,
  type SessionExternalIdentityClaimHttpResult,
} from '@/session/transport/http/sessionsHttp';
import { logger } from '@/utils/logger';

import type { HostExternalSessionFollowTargetResolution } from '@/session/external/privateContract';
import type { ExternalSessionSourceKeyOwner } from '@/plugins/projection/registry/externalSessionSources';

import { normalizeNullableString } from './linkedMetadata';
import { resolveExternalSessionIdentityTag } from './externalSessionTagLookupCandidates';

/**
 * One owner for "which Happier Session is this external conversation".
 *
 * The server records the answer once per Session as `externalIdentityTag`
 * (`resolveExternalSessionIdentityTag`), unique per Account, and
 * `lookup-by-tags` with `matchExternalIdentity` reads it. Every writer that
 * learns an identity (Browse link creation, a hosted Session recording its
 * native resume id, the per-Machine backfill of released rows) records it
 * through `claimExternalSessionIdentity`; every reader asks the indexed lookup.
 * Until this Machine's backfill has finished, `link.ensure` may still prove an
 * indexed absence by the bounded Account scan.
 */

type ExpectedExternalSessionIdentity = Readonly<{
  machineId: string;
  agentId: ExternalSessionsAgentId;
  remoteSessionId: string;
  source: ExternalSessionsSource;
  resolveSourceKey(source: ExternalSessionsSource): string | null;
}>;

export function metadataProvesExternalHistoryImportIdentity(
  metadata: Readonly<Record<string, unknown>>,
  expected: ExpectedExternalSessionIdentity,
): boolean {
  const resolution = resolveExternalHistoryImportV1FromMetadata(metadata, 'stored');
  if (resolution.state === 'invalid') {
    throw new ExternalSessionProviderFailureError({
      code: 'conflict',
      message: resolution.error,
      operation: 'externalSession.lookupByTags',
    });
  }
  if (resolution.state === 'absent') return false;
  const imported = resolution.historyImport;
  return metadata.machineId === expected.machineId
    && imported.agentId === expected.agentId
    && imported.remoteSessionId === expected.remoteSessionId
    && expected.resolveSourceKey(imported.source) === expected.resolveSourceKey(expected.source);
}

export function metadataProvesConnectedServiceGroup(metadata: Readonly<Record<string, unknown>>, expectedGroupId: string): boolean {
  const linkedSession = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
  return linkedSession?.source.kind === 'codexHome'
    && linkedSession.source.home === 'connectedService'
    && normalizeNullableString(linkedSession.source.connectedServiceGroupId) === expectedGroupId;
}

export function metadataProvesExternalSessionIdentity(
  metadata: Readonly<Record<string, unknown>>,
  expected: ExpectedExternalSessionIdentity,
): boolean {
  const linkedSession = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
  return linkedSession?.machineId === expected.machineId
    && linkedSession.agentId === expected.agentId
    && linkedSession.remoteSessionId === expected.remoteSessionId
    && expected.resolveSourceKey(linkedSession.source) === expected.resolveSourceKey(expected.source);
}

export function metadataProvesExternalSessionGroupIdentity(
  metadata: Readonly<Record<string, unknown>>,
  expected: Readonly<{ machineId: string; remoteSessionId: string; groupId: string }>,
): boolean {
  const linkedSession = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
  return linkedSession?.machineId === expected.machineId
    && linkedSession.remoteSessionId === expected.remoteSessionId
    && linkedSession.source.kind === 'codexHome'
    && linkedSession.source.home === 'connectedService'
    && normalizeNullableString(linkedSession.source.connectedServiceGroupId) === expected.groupId;
}

/**
 * The identity of a native session a Happier-hosted Session runs: the
 * configured Agent source that holds that native id decides the source key, so
 * the tag equals the one Browse computes when it lists the same conversation.
 * Null when no configured source resolves the id.
 */
export async function resolveHostedExternalSessionIdentityTag(params: Readonly<{
  machineId: string;
  agentId: ExternalSessionsAgentId;
  remoteSessionId: string;
  resolveSourceIdentity(input: Readonly<{
    agentId: ExternalSessionsAgentId;
    remoteSessionId: string;
    signal?: AbortSignal;
  }>): Promise<HostExternalSessionFollowTargetResolution>;
  resolveSourceKeyOwner(
    agentId: ExternalSessionsAgentId,
    source: ExternalSessionsSource,
  ): ExternalSessionSourceKeyOwner | null | Promise<ExternalSessionSourceKeyOwner | null>;
  signal?: AbortSignal;
}>): Promise<string | null> {
  const target = await params.resolveSourceIdentity({
    agentId: params.agentId,
    remoteSessionId: params.remoteSessionId,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (target.status !== 'resolved') return null;
  const owner = await params.resolveSourceKeyOwner(params.agentId, target.source);
  if (!owner) return null;
  return resolveExternalSessionIdentityTag({
    machineId: params.machineId,
    agentId: params.agentId,
    remoteSessionId: target.ref.remoteSessionId,
  }, owner.sourceKey);
}

/** Read only the indexed claim, including a proven absence. The creation tag is not a witness. */
export async function lookupClaimedExternalSessionIdentities(params: Readonly<{
  token: string;
  tags: readonly string[];
  signal: AbortSignal;
}>): Promise<{
  claims: ReadonlyMap<string, { sessionId: string; externalIdentityTag: string } | null>;
  failed: boolean;
}> {
  const tags = [...new Set(params.tags)];
  const claims = new Map<string, { sessionId: string; externalIdentityTag: string } | null>();
  for (let offset = 0; offset < tags.length; offset += SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2) {
    if (params.signal.aborted) break;
    const batch = tags.slice(offset, offset + SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2);
    const lookup = await lookupSessionsByTags({ token: params.token, tags: batch, matchExternalIdentity: true, signal: params.signal })
      .catch(() => null);
    // A missing claim proves absence only when the server returned the indexed claims field.
    if (lookup?.state !== 'available' || !lookup.externalIdentities) return { claims, failed: !params.signal.aborted };
    const byTag = new Map(lookup.externalIdentities.map(identity => [identity.externalIdentityTag, identity]));
    for (const tag of batch) {
      const identity = byTag.get(tag);
      claims.set(tag, identity ? { sessionId: identity.sessionId, externalIdentityTag: tag } : null);
    }
  }
  return { claims, failed: false };
}

export type ExternalSessionIdentityClaimResult =
  SessionExternalIdentityClaimHttpResult['status'];

/**
 * Records `externalIdentityTag` on `sessionId`. A Session may replace its own
 * identity (`replaced`: it moved to another native thread or Machine, and the
 * old identity no longer resolves to it). Another Session's identity is never
 * taken over: `taken` is a typed answer, logged, never thrown.
 */
export async function claimExternalSessionIdentity(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  externalIdentityTag: string;
  writer: 'link' | 'hosted' | 'backfill';
  signal?: AbortSignal;
}>): Promise<ExternalSessionIdentityClaimResult> {
  const result = await claimSessionExternalIdentity({
    token: params.credentials.token,
    sessionId: params.sessionId,
    externalIdentityTag: params.externalIdentityTag,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (result.status === 'conflict') {
    logger.debug('[externalSessions.identity] claim refused', {
      writer: params.writer,
      sessionId: params.sessionId,
      reason: result.reason,
    });
  }
  return result.status;
}

/**
 * The identity `sessionId` holds, recording `externalIdentityTag` when it holds none.
 * Null when another Session holds that identity.
 */
export async function ensureExternalSessionIdentity(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  externalIdentityTag: string;
  signal?: AbortSignal;
}>): Promise<string | null> {
  const result = await claimSessionExternalIdentity({
    token: params.credentials.token,
    sessionId: params.sessionId,
    externalIdentityTag: params.externalIdentityTag,
    keepExisting: true,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  return result.status === 'conflict' ? null : result.externalIdentityTag;
}

/**
 * Hosted-Session writer: called for every new native session id the runtime
 * reports, so a Session that moves to another native thread replaces its own
 * identity. Resolves the conversation's identity and records it on the hosted
 * Session; 'unresolved' when no configured Agent source holds the id.
 */
export async function recordHostedExternalSessionIdentity(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  machineId: string;
  agentId: ExternalSessionsAgentId;
  remoteSessionId: string;
  resolveSourceIdentity: Parameters<typeof resolveHostedExternalSessionIdentityTag>[0]['resolveSourceIdentity'];
  resolveSourceKeyOwner: Parameters<typeof resolveHostedExternalSessionIdentityTag>[0]['resolveSourceKeyOwner'];
  signal?: AbortSignal;
}>): Promise<ExternalSessionIdentityClaimResult | 'unresolved'> {
  const externalIdentityTag = await resolveHostedExternalSessionIdentityTag(params);
  if (!externalIdentityTag) {
    logger.debug('[externalSessions.identity] hosted native id has no configured source', {
      sessionId: params.sessionId,
      agentId: params.agentId,
    });
    return 'unresolved';
  }
  return await claimExternalSessionIdentity({
    credentials: params.credentials,
    sessionId: params.sessionId,
    externalIdentityTag,
    writer: 'hosted',
    ...(params.signal ? { signal: params.signal } : {}),
  });
}

/** Per-Account KV record naming the Machines whose released rows are indexed. */
type BackfillMarkerV1 = Readonly<{ v: 1; completedAtMs: number }>;

function isBackfillMarker(value: unknown): value is BackfillMarkerV1 {
  return typeof value === 'object' && value !== null && (value as { v?: unknown }).v === 1;
}

function createBackfillMarkerTransport(credentials: StoredCredentials, machineId: string, signal?: AbortSignal) {
  return createCliAccountKvJsonTransport({
    credentials,
    key: externalSessionIdentityBackfillKvKey(machineId),
    ...(signal ? { signal } : {}),
    resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${credentials.token}` }),
  });
}

export async function isExternalSessionIdentityBackfillComplete(params: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  signal?: AbortSignal;
}>): Promise<boolean> {
  const read = await createBackfillMarkerTransport(params.credentials, params.machineId, params.signal).read();
  return isBackfillMarker(read.value);
}

export async function markExternalSessionIdentityBackfillComplete(params: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  nowMs: number;
  signal?: AbortSignal;
}>): Promise<void> {
  const transport = createBackfillMarkerTransport(params.credentials, params.machineId, params.signal);
  const current = await transport.read();
  if (!isBackfillMarker(current.value)) {
    const marker: BackfillMarkerV1 = { v: 1, completedAtMs: params.nowMs };
    const written = await transport.compareAndSet(marker, current.version);
    // A concurrent writer completing the same Machine's backfill is the same fact.
    if (!written.success && !isBackfillMarker(written.value)) {
      throw new Error('External-session identity backfill marker write conflicted');
    }
  }
}

import { readSessionRollbackRangesV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import type { StoredCredentials } from '@/persistence';
import { SESSION_TRANSCRIPT_GET_MAX_LIMIT } from '@happier-dev/protocol/actions/specs/session/transcript';
import type { SessionTranscriptGetExternalShareableResultV1, SessionTranscriptGetResult } from '@happier-dev/protocol/actions';

import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { fetchTranscriptSemanticPage } from './transcript/fetchTranscriptSemanticPage';
import { projectExternalShareableTranscriptPage } from './transcript/projectExternalShareableTranscriptPage';
import type { TranscriptDirection, TranscriptScope } from './transcript/semanticTranscriptItem';
import { resolveSessionTransportContext } from './resolveSessionTransportContext';
import type { SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionStoredContentCodec';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';

type GetSessionTranscriptErrorResult = Extract<SessionTranscriptGetResult, Readonly<{ ok: false }>>;

export type GetSessionTranscriptResult = Exclude<
  SessionTranscriptGetResult,
  Readonly<{ projection: 'externalShareableV1' }>
>;

export type GetExternalShareableSessionTranscriptResult =
  | SessionTranscriptGetExternalShareableResultV1
  | GetSessionTranscriptErrorResult;

type GetSessionTranscriptParams = Readonly<{
  credentials: StoredCredentials;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET' | 'POST'; path: string; body?: unknown;
  }>) => Readonly<Record<string, string>> | null;
  idOrPrefix: string;
  messageId?: string;
  limit?: number;
  cursor?: string | null;
  direction?: TranscriptDirection;
  scope?: TranscriptScope;
  sidechainId?: string | null;
  roles?: readonly ('user' | 'assistant')[];
  includeTools?: boolean;
  includeReasoning?: boolean;
  includeEvents?: boolean;
  includeMeta?: boolean;
  includeRaw?: boolean;
  includeStructuredPayload?: boolean;
  maxCharsPerMessage?: number | null;
  maxRawPayloadChars?: number | null;
  /** Internal single-row mode used only by Session-list last-message previews. */
  sessionListPreview?: true;
  projection?: 'externalShareableV1';
  callerPluginId?: string | null;
  signal?: AbortSignal;
  /** This Session's record, read fresh by the same caller operation; replaces the transcript's own record read. */
  session?: RawSessionRecord;
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
}>;

function clampInt(value: unknown, params: Readonly<{ min: number; max: number; fallback: number }>): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return params.fallback;
  return Math.max(params.min, Math.min(params.max, Math.floor(parsed)));
}

function normalizeDirection(value: unknown): TranscriptDirection {
  return value === 'after' ? 'after' : 'before';
}

function normalizeScope(value: unknown, fallback: TranscriptScope): TranscriptScope {
  return value === 'main' || value === 'sidechain' || value === 'all' ? value : fallback;
}

function normalizeTranscriptRoles(value: readonly ('user' | 'assistant')[] | undefined): readonly ('user' | 'assistant')[] {
  if (!value) return ['user', 'assistant'];
  return value.filter((role) => role === 'user' || role === 'assistant');
}

function mapTranscriptRolesToStoredRoles(roles: readonly ('user' | 'assistant')[]): readonly ('user' | 'agent')[] {
  const out: Array<'user' | 'agent'> = [];
  if (roles.includes('user')) out.push('user');
  if (roles.includes('assistant')) out.push('agent');
  return out;
}

function parseExternalCursor(value: string | null | undefined): number {
  if (value === null || value === undefined || value === '') return 0;
  const normalized = value.trim();
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || String(parsed) !== normalized) {
    throw new Error('invalid_cursor');
  }
  return parsed;
}

export function getSessionTranscript(
  params: GetSessionTranscriptParams & Readonly<{ projection: 'externalShareableV1' }>,
): Promise<GetExternalShareableSessionTranscriptResult>;
export function getSessionTranscript(
  params: GetSessionTranscriptParams & Readonly<{ projection?: undefined; callerPluginId?: undefined }>,
): Promise<GetSessionTranscriptResult>;
export function getSessionTranscript(
  params: GetSessionTranscriptParams,
): Promise<GetSessionTranscriptResult | GetExternalShareableSessionTranscriptResult>;
export async function getSessionTranscript(
  params: GetSessionTranscriptParams,
): Promise<GetSessionTranscriptResult | GetExternalShareableSessionTranscriptResult> {
  if (params.messageId !== undefined && (params.cursor !== undefined || params.direction !== undefined
    || params.limit !== undefined || params.projection !== undefined)) {
    return { ok: false, errorCode: 'invalid_input', errorMessage: 'invalid_input' };
  }
  // Reading a transcript only opens content, so it borrows the held, push-updated Account
  // observation (signed requests keep their own fresh read inside the resolver).
  const sessionTarget = await resolveSessionTransportContext({
    reason: 'session-content',
    usage: 'transcript-read',
    credentials: params.credentials,
    idOrPrefix: params.idOrPrefix,
    ...(params.session ? { session: params.session } : {}),
    ...(params.resolveAuthorizationHeaders
      ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
      : {}),
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
  });
  if (!sessionTarget.ok) {
    return {
      ok: false,
      errorCode: sessionTarget.code,
      errorMessage: sessionTarget.code,
      ...(sessionTarget.candidates ? { candidates: sessionTarget.candidates } : {}),
    };
  }

  const ownerMetadata = sessionTarget.historyView?.ownerMetadata;
  if (params.projection === 'externalShareableV1') {
    try {
      // A new binding needs the committed transcript boundary, not replay of
      // already admitted history. Unsettled old turns must still hold ordinary
      // projection reads, but cannot prevent establishing a no-history cursor.
      // Session access and crypto material were admitted by the same owner above.
      if (params.cursor === 'tail') {
        return {
          ok: true,
          sessionId: sessionTarget.sessionId,
          projection: 'externalShareableV1',
          items: [],
          nextCursor: String(sessionTarget.rawSession.seq),
          scannedThroughSeq: sessionTarget.rawSession.seq,
          hasMore: false,
        };
      }
      const cursorSeq = parseExternalCursor(params.cursor);
      const limit = clampInt(params.limit, { min: 1, max: SESSION_TRANSCRIPT_GET_MAX_LIMIT, fallback: 20 });
      const rawPage = await fetchEncryptedTranscriptMessagesPage({
        token: params.credentials.token,
        ...(params.resolveAuthorizationHeaders
          ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
          : {}),
        sessionId: sessionTarget.sessionId,
        limit: 100,
        afterSeq: cursorSeq,
        scope: 'main',
        roles: ['user', 'agent'],
        projection: 'externalShareableV1',
        ...(params.signal ? { signal: params.signal } : {}),
      });
      params.signal?.throwIfAborted();
      const snapshot = rawPage.externalShareableSnapshot;
      if (!snapshot) {
        return {
          ok: false,
          errorCode: 'external_shareable_snapshot_unavailable',
          errorMessage: 'external_shareable_snapshot_unavailable',
        };
      }
      const page = await projectExternalShareableTranscriptPage({
        sessionId: sessionTarget.sessionId,
        rows: rawPage.messages,
        turns: snapshot.turns,
        ctx: sessionTarget.ctx,
        rollbackRanges: readSessionRollbackRangesV1FromMetadata(ownerMetadata)?.ranges,
        callerPluginId: params.callerPluginId,
        cursorSeq,
        limit,
        upstreamHasMore: rawPage.hasMore,
        publicationBlocked: rawPage.publicationBlocked === true,
        ...(snapshot.publicationBlockedFromSeq !== undefined
          ? { publicationBlockedFromSeq: snapshot.publicationBlockedFromSeq }
          : {}),
        ...(snapshot.turnSettlementBlockedFromSeq !== undefined
          ? { turnSettlementBlockedFromSeq: snapshot.turnSettlementBlockedFromSeq }
          : {}),
        ...(snapshot.referencedUserRows !== undefined
          ? { referencedUserRows: snapshot.referencedUserRows }
          : {}),
      });
      params.signal?.throwIfAborted();
      return {
        ok: true,
        sessionId: sessionTarget.sessionId,
        projection: 'externalShareableV1',
        ...page,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error ?? '');
      if (message === 'invalid_cursor') {
        return { ok: false, errorCode: 'invalid_cursor', errorMessage: 'invalid_cursor' };
      }
      throw error;
    }
  }

  return getSessionTranscriptWithContext(params, { ...sessionTarget, ownerMetadata });
}

/** One logical paged read retains its admitted Session and crypto context. */
export async function getSessionTranscriptWithContext(
  params: Omit<GetSessionTranscriptParams, 'idOrPrefix' | 'projection' | 'callerPluginId' | 'serverFeaturesSnapshot'>,
  sessionTarget: SessionStoredContentCryptoContext & Readonly<{ sessionId: string; ownerMetadata?: unknown }>,
): Promise<GetSessionTranscriptResult> {
  const rollbackRanges = readSessionRollbackRangesV1FromMetadata(sessionTarget.ownerMetadata)?.ranges;
  const roles = normalizeTranscriptRoles(params.roles);
  if (roles.length === 0) {
    return {
      ok: true,
      sessionId: sessionTarget.sessionId,
      items: [],
      nextCursor: null,
      hasMore: false,
      diagnostics: { rawRowsScanned: 0, pagesFetched: 0, scanLimitReached: false, payloadTruncations: 0 },
    };
  }

  const includeRaw = params.includeRaw === true || params.includeStructuredPayload === true;
  const includeEventLikeItems =
    params.includeTools === true || params.includeReasoning === true || params.includeEvents === true;
  const limit = clampInt(params.limit, { min: 1, max: SESSION_TRANSCRIPT_GET_MAX_LIMIT, fallback: 20 });
  const maxCharsPerMessage = params.maxCharsPerMessage === null
    ? null
    : params.maxCharsPerMessage === undefined
      ? null
      : clampInt(params.maxCharsPerMessage, { min: 0, max: 50_000, fallback: 50_000 });
  const maxRawPayloadChars = params.maxRawPayloadChars == null
    ? null
    : clampInt(params.maxRawPayloadChars, { min: 1, max: 32768, fallback: 8192 });

  try {
    const page = await fetchTranscriptSemanticPage({
      token: params.credentials.token,
      ...(params.resolveAuthorizationHeaders
        ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
        : {}),
      sessionId: sessionTarget.sessionId,
      contentContext: sessionTarget,
      ...(params.messageId !== undefined ? { messageId: params.messageId } : {}),
      limit,
      rawPageLimit: params.sessionListPreview
        ? 1
        : includeRaw ? Math.min(50, Math.max(limit, 20)) : Math.min(100, Math.max(limit, 20)),
      maxRawRowsToScan: params.sessionListPreview ? 1 : Math.max(40, limit * 20),
      direction: normalizeDirection(params.direction),
      cursor: params.cursor ?? null,
      scope: normalizeScope(params.scope, 'main'),
      ...(params.sidechainId ? { sidechainId: params.sidechainId } : {}),
      ...(includeEventLikeItems ? {} : { serverRoles: mapTranscriptRolesToStoredRoles(roles) }),
      mode: 'transcript',
      transcriptRoles: roles,
      includeTools: params.includeTools === true,
      includeReasoning: params.includeReasoning === true,
      includeEvents: params.includeEvents === true,
      includeRaw,
      includeStructuredPayload: params.includeStructuredPayload === true,
      maxTextChars: maxCharsPerMessage,
      maxPayloadChars: maxRawPayloadChars,
      maxTotalPayloadBytes: 256 * 1024,
      ...(rollbackRanges?.length ? { rollbackRanges } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    });
    return { ok: true, sessionId: sessionTarget.sessionId, ...page };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? '');
    if (message === 'invalid_cursor') {
      return { ok: false, errorCode: 'invalid_cursor', errorMessage: 'invalid_cursor' };
    }
    throw error;
  }
}

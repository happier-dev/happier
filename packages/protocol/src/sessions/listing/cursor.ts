import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';

export const V2_SESSION_LIST_CURSOR_V1_PREFIX = 'cursor_v1_' as const;
export const V2_SESSION_LIST_CURSOR_V2_PREFIX = 'cursor_v2_' as const;
const CURRENT_PROJECT_CURSOR_PREFIX = 'current_project_v1_';
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeV2SessionListCursorV1(sessionId: string): string {
  return `${V2_SESSION_LIST_CURSOR_V1_PREFIX}${sessionId}`;
}

export function decodeV2SessionListCursorV1(cursor: string): string | null {
  if (typeof cursor !== 'string') return null;
  if (!cursor.startsWith(V2_SESSION_LIST_CURSOR_V1_PREFIX)) return null;
  const sessionId = cursor.slice(V2_SESSION_LIST_CURSOR_V1_PREFIX.length);
  return sessionId.length > 0 ? sessionId : null;
}

export type V2SessionListCursorV2 = Readonly<{
  sessionId: string;
  meaningfulActivityAt: number;
}>;

export function encodeV2SessionListCursorV2(cursor: V2SessionListCursorV2): string {
  const payload = JSON.stringify({
    sessionId: cursor.sessionId,
    meaningfulActivityAt: cursor.meaningfulActivityAt,
  });
  return `${V2_SESSION_LIST_CURSOR_V2_PREFIX}${encodeBase64(textEncoder.encode(payload), 'base64url')}`;
}

export function decodeV2SessionListCursorV2(cursor: string): V2SessionListCursorV2 | null {
  if (typeof cursor !== 'string') return null;
  if (!cursor.startsWith(V2_SESSION_LIST_CURSOR_V2_PREFIX)) return null;
  try {
    const payload = cursor.slice(V2_SESSION_LIST_CURSOR_V2_PREFIX.length);
    const decoded = JSON.parse(textDecoder.decode(decodeBase64(payload, 'base64url')));
    if (!decoded || typeof decoded !== 'object') return null;
    const sessionId = typeof decoded.sessionId === 'string' ? decoded.sessionId : '';
    const meaningfulActivityAt = (decoded as { meaningfulActivityAt?: unknown }).meaningfulActivityAt;
    if (!sessionId || typeof meaningfulActivityAt !== 'number' || !Number.isFinite(meaningfulActivityAt) || meaningfulActivityAt < 0) {
      return null;
    }
    return { sessionId, meaningfulActivityAt: Math.trunc(meaningfulActivityAt) };
  } catch {
    return null;
  }
}

export type CurrentProjectSessionListCursorV1 = Readonly<{
  sessionId: string;
  serverId: string;
  projectKey: string;
  workspaceId?: string;
  cursor: string;
}>;

export function encodeCurrentProjectSessionListCursorV1(value: CurrentProjectSessionListCursorV1): string {
  return CURRENT_PROJECT_CURSOR_PREFIX + encodeBase64(textEncoder.encode(JSON.stringify(value)), 'base64url');
}

export function isCurrentProjectSessionListCursorV1(value: string): boolean {
  return value.startsWith(CURRENT_PROJECT_CURSOR_PREFIX);
}

export function decodeCurrentProjectSessionListCursorV1(value: string): CurrentProjectSessionListCursorV1 | null {
  if (!isCurrentProjectSessionListCursorV1(value)) return null;
  try {
    const raw: unknown = JSON.parse(textDecoder.decode(decodeBase64(value.slice(CURRENT_PROJECT_CURSOR_PREFIX.length), 'base64url')));
    if (!raw || typeof raw !== 'object') return null;
    if (!('sessionId' in raw) || typeof raw.sessionId !== 'string' || !raw.sessionId
      || !('serverId' in raw) || typeof raw.serverId !== 'string' || !raw.serverId
      || !('projectKey' in raw) || typeof raw.projectKey !== 'string' || !raw.projectKey
      || !('cursor' in raw) || typeof raw.cursor !== 'string'
      || (!decodeV2SessionListCursorV2(raw.cursor) && !decodeV2SessionListCursorV1(raw.cursor))) return null;
    return { sessionId: raw.sessionId, serverId: raw.serverId, projectKey: raw.projectKey, cursor: raw.cursor,
      ...('workspaceId' in raw && typeof raw.workspaceId === 'string' && raw.workspaceId ? { workspaceId: raw.workspaceId } : {}) };
  } catch {
    return null;
  }
}

import { randomUUID } from 'node:crypto';
import type { StoredCredentials } from '@/persistence';
import { commitSessionStoredMessage } from '@/session/transport/http/sessionsHttp';
import { sealSessionMessageContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { resolveSessionTransportContext } from './resolveSessionTransportContext';

/** Stores a note as one informational transcript line. It never enters Pending, so no Agent is started, interrupted or told. */
export async function addSessionNotice(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  exact?: true;
  message: string;
  /** Shown before the text; it proves no identity. */
  from?: string;
  localId?: string;
  signal?: AbortSignal;
}>): Promise<unknown> {
  const target = await resolveSessionTransportContext({ reason: 'session-control', credentials: input.credentials,
    idOrPrefix: input.sessionId, ...(input.exact ? { exact: input.exact } : {}),
    ...(input.signal ? { signal: input.signal } : {}) });
  if (!target.ok) return { ok: false, errorCode: target.code, error: target.code };
  if (target.rawSession.archivedAt != null) return { ok: false, errorCode: 'session_archived', error: 'session_archived' };
  const localId = input.localId ?? randomUUID();
  const payload = { role: 'agent', content: { id: localId, type: 'event',
    data: { type: 'message', message: `${input.from ?? 'Notice'}: ${input.message}` } } };
  // The same id seals to the same bytes, so a retry keeps one line.
  const idempotencyKey = `session-notice:v1:${target.sessionId}:${localId}`;
  await commitSessionStoredMessage({ token: input.credentials.token, sessionId: target.sessionId, localId, messageRole: 'event',
    content: target.mode === 'plain' ? sealSessionMessageContent({ mode: 'plain', ctx: null, payload })
      : sealSessionMessageContent({ mode: 'e2ee', ctx: target.ctx, payload, idempotencyKey }) });
  return { status: 'accepted', localId };
}

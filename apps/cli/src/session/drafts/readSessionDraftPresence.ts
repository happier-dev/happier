import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { SESSION_DRAFT_PRESENCE_ROUTE, SessionDraftOwnerPresenceResponseSchema } from '@happier-dev/protocol/drafts/sessionDraftsV2';

export type SessionDraftPresence = Readonly<
  | { status: 'present'; updatedAt: number }
  | { status: 'absent'; updatedAt?: number }
  | { status: 'unknown' }
>;

/** The caller supplies the exact admitted requester, never a custodian fallback. */
export async function readSessionDraftPresence(input: Readonly<{
  sessionId: string;
  requester: Readonly<{ token: string; serverHttpBaseUrl: string; isCurrent(): Promise<boolean> }> | null;
  signal?: AbortSignal;
}>): Promise<SessionDraftPresence> {
  const requester = input.requester;
  if (!requester || !input.sessionId) return { status: 'unknown' };
  try {
    if (input.signal?.aborted || !await requester.isCurrent()) return { status: 'unknown' };
    const path = SESSION_DRAFT_PRESENCE_ROUTE.replace(':sessionId', encodeURIComponent(input.sessionId));
    const response = await axios.get(`${requester.serverHttpBaseUrl.replace(/\/$/u, '')}${path}`, {
      headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${requester.token}` },
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const parsed = SessionDraftOwnerPresenceResponseSchema.safeParse(response.data);
    if (!parsed.success || input.signal?.aborted || !await requester.isCurrent()) return { status: 'unknown' };
    if (parsed.data.present) return { status: 'present', updatedAt: parsed.data.updatedAt };
    return parsed.data.updatedAt === null ? { status: 'absent' } : { status: 'absent', updatedAt: parsed.data.updatedAt };
  } catch { return { status: 'unknown' }; }
}

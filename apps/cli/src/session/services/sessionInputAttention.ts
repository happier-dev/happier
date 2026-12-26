import type { UpdateContainer } from '@happier-dev/protocol/updates';
import { readSessionProjectedPendingRequestCount } from '@/session/query/detectSessionTurnInFlight';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';

export type SessionInputAttention = 'permission' | 'user_action' | null;
type PendingRequestCounts = Readonly<{ pendingPermissionRequestCount?: number; pendingUserActionRequestCount?: number }>;

export function createSessionInputAttentionPublisher(onAttentionRequired: (attention: SessionInputAttention) => Promise<void>) {
  let published: SessionInputAttention | undefined;
  return async (pendingRequests: PendingRequestCounts) => {
    const count = readSessionProjectedPendingRequestCount(pendingRequests);
    if (count === null) return;
    const attention = (pendingRequests.pendingPermissionRequestCount ?? 0) > 0 ? 'permission'
      : count > 0 ? 'user_action' : null;
    if (attention !== published) {
      await onAttentionRequired(attention);
      published = attention;
    }
  };
}

/** Consume request-count pushes on the input observer's existing socket. */
export function createSessionInputAttentionObserver(params: Readonly<{
  token: string;
  sessionId: string;
  signal?: AbortSignal;
  serverFeaturesSnapshot?: Parameters<typeof fetchSessionById>[0]['serverFeaturesSnapshot'];
  resolveAuthorizationHeaders?: Parameters<typeof fetchSessionById>[0]['resolveAuthorizationHeaders'];
  onAttentionRequired: (attention: SessionInputAttention) => Promise<void>;
}>) {
  let pendingRequests: PendingRequestCounts = {};
  // The socket may have been connected for a while: a request can precede this observer.
  let refresh = true;
  const publishAttention = createSessionInputAttentionPublisher(params.onAttentionRequired);
  return {
    onSessionUpdate(body: Extract<UpdateContainer['body'], { t: 'update-session' }>) {
      if (body.pendingPermissionRequestCount === undefined && body.pendingUserActionRequestCount === undefined) return;
      pendingRequests = {
        pendingPermissionRequestCount: body.pendingPermissionRequestCount ?? pendingRequests.pendingPermissionRequestCount,
        pendingUserActionRequestCount: body.pendingUserActionRequestCount ?? pendingRequests.pendingUserActionRequestCount,
      };
    },
    onConnected() { refresh = true; },
    async publish() {
      if (refresh) {
        refresh = false;
        const beforeRead = pendingRequests;
        try {
          const session = await fetchSessionById({ reason: 'session-control', token: params.token,
            sessionId: params.sessionId, serverFeaturesSnapshot: params.serverFeaturesSnapshot,
            ...(params.signal ? { signal: params.signal } : {}),
            ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}) });
          // A push received during the snapshot read owns the newer counts.
          if (session && pendingRequests === beforeRead) pendingRequests = {
            pendingPermissionRequestCount: session.pendingPermissionRequestCount,
            pendingUserActionRequestCount: session.pendingUserActionRequestCount,
          };
        } catch { refresh = true; }
      }
      await publishAttention(pendingRequests);
    },
  };
}

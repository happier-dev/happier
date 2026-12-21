import type { Socket } from 'socket.io-client';
import { applyCliActionAutomationUpdateV1, reconnectCliActionAutomationsV1 } from '@/api/actionAutomations';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { sessionSignInToken } from '@/api/client/sessionSignInToken';

import { createSessionScopedSocket, createSessionScopedSocketConnection, createUserScopedSocketConnection } from '@/api/session/sockets';
import { acquireSharedUserScopedSocket } from '@/session/transport/rpc/withUserScopedRpcSocket';
import { createManagedConnectionSupervisor, DEFAULT_MANAGED_CONNECTION_POLICY, readManagedConnectionFailureError } from '@happier-dev/connection-supervisor';
import { classifyTransportErrorToProbeResult } from '@/api/connection/classifyTransportErrorToProbeResult';
import { parseAccountApiTokenBearerV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { createAuthenticationHttpStatusError } from '@/api/client/httpStatusError';
import { SessionMessageContentSchema } from '@/api/types';
import { UpdateContainerSchema, EphemeralUpdateSchema } from '@happier-dev/protocol/updates';
import type { ChangeKind } from '@happier-dev/protocol/changes';
import type { EphemeralUpdate, UpdateContainer } from '@happier-dev/protocol/updates';
import { decodeBase64, decrypt } from '@/api/encryption';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { summarizeAgentState, waitForIdleObservation, type AgentStateSummary, type IdleSocketObserver } from '@happier-dev/session-core/transcript/waitForSessionIdle';
import type { SessionTurnActivity } from '@happier-dev/session-core/transcript';
export { isIdle, summarizeAgentState, type AgentStateSummary } from '@happier-dev/session-core/transcript/waitForSessionIdle';
import type { SessionEncryptionContext, SessionStoredContentEncryptionMode } from '@/session/transport/encryption/sessionEncryptionContext';
import { resolveSessionControlWaitIdleConfirmMs } from '@/session/transport/shared/sessionTimeouts';

/** The shared session event transport; consumers re-read their own canonical facts. */
export function observeSessionSocketEvents(
  requested: { token: string; sessionId?: string; serverUrl?: string; scope?: 'user'; accountChangeRows?: readonly ChangeKind[] },
  handlers: {
    onUpdate?: (value: unknown) => void;
    onEphemeral?: (value: unknown) => void;
    onConnected?: () => void;
    onDisconnected?: () => void;
    bindSocket?: (socket: ReturnType<typeof createUserScopedSocketConnection>['socket']) => () => void;
    onError: (error: unknown) => void;
  },
): Readonly<{ dispose: () => Promise<void> }> {
  // Home admits an API token only on its exact Session's socket, never an Account-wide one.
  // That socket still receives the Session's updates and the reply wake routed to its Account.
  const { scope: requestedScope, ...unscoped } = requested;
  const opts: typeof requested = requestedScope === 'user' && unscoped.sessionId !== undefined && parseAccountApiTokenBearerV1(unscoped.token) !== null
    ? unscoped : requested;
  const startSupervisedObservation = (triggerReconnectHooksOnInitialConnect: boolean): Readonly<{ dispose: () => Promise<void> }> => {
    let triggeredInitialReconnectHooks = false;
    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const connection = (() => {
          if (opts.scope === 'user') return createUserScopedSocketConnection(opts);
          if (!opts.sessionId) throw new Error('session_observation_id_required');
          return createSessionScopedSocketConnection({ ...opts, sessionId: opts.sessionId });
        })();
        const update = (value: unknown) => {
          const parsed = UpdateContainerSchema.safeParse(value);
          if (parsed.success) applyCliActionAutomationUpdateV1({ token: opts.token,
            serverHttpBaseUrl: opts.serverUrl ?? resolveServerHttpBaseUrl(), body: parsed.data.body });
          handlers.onUpdate?.(value);
        };
        const ephemeral = (value: unknown) => handlers.onEphemeral?.(value);
        const detachObserver = handlers.bindSocket?.(connection.socket);
        connection.socket.on('update', update);
        connection.socket.on('ephemeral', ephemeral);
        // Also consume connect directly so every reconnection invalidates a reader's baseline.
        const connected = () => handlers.onConnected?.();
        connection.socket.on('connect', connected);
        return { ...connection.transport, destroy: async () => {
          connection.socket.off('update', update);
          connection.socket.off('ephemeral', ephemeral);
          connection.socket.off('connect', connected);
          try { detachObserver?.(); }
          finally { await connection.transport.destroy(); }
        } };
      },
      probeReadiness: async () => ({ status: 'ready' }),
      onConnected: ({ state }) => {
        if (state.lastDisconnectedAt !== null || (triggerReconnectHooksOnInitialConnect && !triggeredInitialReconnectHooks)) {
          triggeredInitialReconnectHooks = true;
          reconnectCliActionAutomationsV1({ token: opts.token,
            serverHttpBaseUrl: opts.serverUrl ?? resolveServerHttpBaseUrl() });
        }
      },
      classifyTransportErrorToProbeResult,
      onStateChange: state => {
        const failure = readManagedConnectionFailureError(state);
        if (failure) handlers.onError(failure);
      },
      onDisconnected: ({ state, event }) => {
        if (!event.intentional && state.lastConnectedAt !== null) handlers.onDisconnected?.();
      },
      onAuthFailed: ({ probe }) => handlers.onError(createAuthenticationHttpStatusError(
        probe.statusCode === 403 ? 403 : 401, 'Session observation authentication failed',
      )),
    });
    void supervisor.start().catch(error => {
      const state = supervisor.getState();
      // The state listener or the auth callback has delivered terminal failures.
      if (!state.failure && state.phase !== 'auth_failed' && state.phase !== 'shutting_down') handlers.onError(error);
    });
    return { dispose: () => supervisor.stop() };
  };

  if (opts.scope === 'user' && !opts.accountChangeRows?.length) {
    const shared = acquireSharedUserScopedSocket({
      token: opts.token,
      ...(opts.serverUrl ? { serverUrl: opts.serverUrl } : {}),
    });
    if (shared) {
      const { socket } = shared.entry.connection;
      const detachObserver = handlers.bindSocket?.(socket);
      let disposed = false;
      let fallback: Readonly<{ dispose: () => Promise<void> }> | null = null;
      const serverHttpBaseUrl = opts.serverUrl ?? resolveServerHttpBaseUrl();
      const update = (value: unknown) => {
        if (disposed || fallback) return;
        const parsed = UpdateContainerSchema.safeParse(value);
        if (parsed.success) applyCliActionAutomationUpdateV1({ token: opts.token, serverHttpBaseUrl, body: parsed.data.body });
        handlers.onUpdate?.(value);
      };
      const ephemeral = (value: unknown) => {
        if (disposed || fallback) return;
        handlers.onEphemeral?.(value);
      };
      const connected = () => {
        if (disposed || fallback) return;
        handlers.onConnected?.();
      };
      const detachSharedListeners = () => {
        socket.off('update', update);
        socket.off('ephemeral', ephemeral);
        socket.off('connect', connected);
        socket.off('disconnect', disconnected);
        detachObserver?.();
      };
      const handoffToSupervisor = (wasPreviouslyConnected: boolean) => {
        if (disposed || fallback) return;
        detachSharedListeners();
        shared.evictIfCurrent();
        fallback = startSupervisedObservation(wasPreviouslyConnected);
      };
      const disconnected = () => {
        handlers.onDisconnected?.();
        handoffToSupervisor(true);
      };
      socket.on('update', update);
      socket.on('ephemeral', ephemeral);
      socket.on('connect', connected);
      socket.on('disconnect', disconnected);
      if (socket.connected) {
        queueMicrotask(() => { if (!disposed && !fallback) handlers.onConnected?.(); });
      }
      void shared.entry.connected.catch((error: unknown) => {
        if (disposed || fallback) return;
        const probe = classifyTransportErrorToProbeResult(error);
        if (probe?.status === 'auth_failed') {
          detachSharedListeners();
          handlers.onError(createAuthenticationHttpStatusError(
            probe.statusCode === 403 ? 403 : 401, 'Session observation authentication failed',
          ));
          return;
        }
        // Transient initial connect error on the shared socket: seamlessly hand
        // off to the managed connection supervisor rather than failing an active wait.
        handoffToSupervisor(false);
      });
      return {
        dispose: async () => {
          disposed = true;
          detachSharedListeners();
          if (fallback) await fallback.dispose();
        },
      };
    }
  }
  return startSupervisedObservation(false);
}

export type SessionEventSourceWatch = Readonly<{
    sessionUpdates?: boolean | ((body: Extract<UpdateContainer['body'], { t: 'update-session' }>) => boolean);
    pendingChanges?: boolean;
    messages?: boolean | ((body: Extract<UpdateContainer['body'], { t: 'new-message' | 'message-updated' }>) => boolean);
    ephemerals?: boolean | ((event: EphemeralUpdate) => boolean);
}>;

export type SessionEventSource = Readonly<{
    currentRevision: () => number;
    waitForChange: (observedRevision: number, params: { deadlineMs: number | null; signal?: AbortSignal }) => Promise<boolean>;
    setWatch: (watch: SessionEventSourceWatch | undefined) => void;
    setHandlers: (handlers: Readonly<{
        onSessionUpdate?: (body: Extract<UpdateContainer['body'], { t: 'update-session' }>) => void;
        onConnected?: () => void;
    }>) => void;
    close: () => Promise<void>;
}>;

/** Transport invalidation only. Readers retain authority over every wait predicate. */
export function openSessionEventSource(opts: {
    token: string; sessionId: string; scope?: 'user';
    executionRun?: Readonly<{ runId: string; sidechainId: string | null }>;
    watch?: SessionEventSourceWatch;
    onSessionDeleted?: () => void;
    onSessionUpdate?: (body: Extract<UpdateContainer['body'], { t: 'update-session' }>) => void;
    onConnected?: () => void;
}): SessionEventSource {
    let revision = 0;
    let closed = false;
    let failure: unknown;
    let currentWatch: SessionEventSourceWatch | undefined = opts.watch;
    let currentOnSessionUpdate = opts.onSessionUpdate;
    let currentOnConnected = opts.onConnected;
    const listeners = new Set<() => void>();
    const changed = () => {
        revision += 1;
        for (const listener of [...listeners]) listener();
    };
    const matchesSessionUpdate = (body: Extract<UpdateContainer['body'], { t: 'update-session' }>) => {
        const rule = currentWatch?.sessionUpdates;
        if (rule === undefined || rule === true) return true;
        if (rule === false) return false;
        return rule(body);
    };
    const matchesEphemeral = (event: EphemeralUpdate) => {
        const rule = currentWatch?.ephemerals;
        if (rule === undefined || rule === true) {
            return ('sessionId' in event && event.sessionId === opts.sessionId
                && event.type !== 'transcript-stream-segment' && event.type !== 'transcript-stream-segment-delta')
                || (event.type === 'activity' && event.id === opts.sessionId);
        }
        if (rule === false) return false;
        return rule(event);
    };
    const onUpdate = (raw: unknown) => {
        const parsed = UpdateContainerSchema.safeParse(raw);
        if (!parsed.success) return;
        const body = parsed.data.body;
        if (body.t === 'delete-session' && body.sid === opts.sessionId) {
            opts.onSessionDeleted?.();
            changed();
            return;
        }
        if (opts.executionRun) {
            // Finite collaborators can receive durable sidechain messages even
            // when the live Run projection is outside their delivery ceiling.
            if ((body.t === 'new-message' || body.t === 'message-updated') && body.sid === opts.sessionId
                && opts.executionRun.sidechainId !== null && body.message.sidechainId === opts.executionRun.sidechainId) changed();
            return;
        }
        if (body.t === 'update-session' && body.id === opts.sessionId) {
            currentOnSessionUpdate?.(body);
            if (matchesSessionUpdate(body)) changed();
            return;
        }
        if (body.t === 'new-session' && body.id === opts.sessionId) {
            if (currentWatch?.sessionUpdates !== false) changed();
            return;
        }
        if (body.t === 'pending-changed'
            && (body.sid === opts.sessionId || ('sessionId' in body && body.sessionId === opts.sessionId))) {
            if (currentWatch?.pendingChanges !== false) changed();
            return;
        }
        if ((body.t === 'new-message' || body.t === 'message-updated')
            && (body.sid === opts.sessionId || ('sessionId' in body && body.sessionId === opts.sessionId))) {
            const rule = currentWatch?.messages;
            if (typeof rule === 'function' ? rule(body) : rule !== false) changed();
        }
    };
    const onEphemeral = (raw: unknown) => {
        const parsed = EphemeralUpdateSchema.safeParse(raw);
        if (!parsed.success) return;
        const event = parsed.data;
        if (opts.executionRun) {
            if (event.type === 'execution-run-updated' && 'sessionId' in event
                && event.sessionId === opts.sessionId && event.run.runId === opts.executionRun.runId) changed();
            return;
        }
        if (matchesEphemeral(event)) changed();
    };
    const observation = observeSessionSocketEvents(opts, {
      onUpdate, onEphemeral, onConnected: () => { currentOnConnected?.(); changed(); },
      onError: (error) => { failure = error; changed(); },
    });
    return {
        currentRevision: () => revision,
        setWatch: (watch) => { currentWatch = watch; },
        setHandlers: (handlers) => {
            currentOnSessionUpdate = handlers.onSessionUpdate;
            currentOnConnected = handlers.onConnected;
        },
        waitForChange: (observedRevision: number, params: { deadlineMs: number | null; signal?: AbortSignal }): Promise<boolean> => {
            if (failure !== undefined) return Promise.reject(failure);
            if (closed || params.signal?.aborted) return Promise.resolve(false);
            if (params.deadlineMs !== null && Date.now() >= params.deadlineMs) return Promise.resolve(false);
            if (revision !== observedRevision) return Promise.resolve(true);
            return new Promise((resolve, reject) => {
                let timer: ReturnType<typeof setTimeout> | undefined;
                const finish = () => {
                    if (timer !== undefined) clearTimeout(timer);
                    listeners.delete(finish);
                    params.signal?.removeEventListener('abort', finish);
                    if (failure !== undefined) reject(failure);
                    else resolve(!closed && !params.signal?.aborted && revision !== observedRevision
                        && (params.deadlineMs === null || Date.now() < params.deadlineMs));
                };
                listeners.add(finish);
                params.signal?.addEventListener('abort', finish, { once: true });
                const armDeadline = () => {
                    if (params.deadlineMs === null) return;
                    const remainingMs = params.deadlineMs - Date.now();
                    if (remainingMs <= 0) { finish(); return; }
                    // Node coerces delays above its signed 32-bit timer limit to 1ms.
                    // Re-arm the same absolute deadline rather than shortening the observation.
                    timer = setTimeout(armDeadline, Math.min(2_147_483_647, Math.max(1, remainingMs)));
                };
                armDeadline();
                if (closed || params.signal?.aborted || revision !== observedRevision) finish();
            });
        },
        close: async () => {
            if (closed) return;
            closed = true;
            for (const listener of [...listeners]) listener();
            await observation.dispose();
        },
    };
}

function openAgentState(params: Readonly<{
  ciphertextBase64: string | null;
  sessionEncryptionMode: SessionStoredContentEncryptionMode;
  ctx: SessionEncryptionContext | null;
}>): unknown {
  if (!params.ciphertextBase64) return null;
  try {
    const decrypted = params.sessionEncryptionMode === 'plain'
      ? JSON.parse(params.ciphertextBase64)
      : params.ctx
        ? decrypt(
            params.ctx.encryptionKey,
            params.ctx.encryptionVariant,
            decodeBase64(params.ciphertextBase64, 'base64'),
          )
        : null;
    return decrypted;
  } catch {
    return null;
  }
}

function tryDecryptMessageEnvelope(params: Readonly<{
  content: unknown;
  sessionEncryptionMode: SessionStoredContentEncryptionMode;
  ctx: SessionEncryptionContext | null;
}>): unknown | null {
  const parsed = SessionMessageContentSchema.safeParse(params.content);
  if (!parsed.success) return null;
  if (parsed.data.t === 'plain') return parsed.data.v;
  if (!params.ctx) return null;
  try {
    return decrypt(
      params.ctx.encryptionKey,
      params.ctx.encryptionVariant,
      decodeBase64(parsed.data.c, 'base64'),
    );
  } catch {
    return null;
  }
}

export async function waitForIdleViaSocket(params: Readonly<{
  token: string;
  sessionId: string;
  scope?: 'user';
  ctx: SessionEncryptionContext | null;
  sessionEncryptionMode: SessionStoredContentEncryptionMode;
  timeoutMs: number;
  signal?: AbortSignal;
  initialTurnActivity: SessionTurnActivity;
  initialTurnActivityRequiresTranscriptIdleEvidence?: boolean;
  recheckTurnActivity?: () => Promise<SessionTurnActivity>;
  initialAgentStateSummary?: AgentStateSummary | null;
  preferProjectionUpdates?: boolean;
  readyCompletesPendingUserTurns?: boolean;
  // Seed with the latest agentState ciphertext from snapshot, if available.
  initialAgentStateCiphertextBase64: string | null;
  resolveAuthorizationHeaders?: Parameters<typeof fetchSessionById>[0]['resolveAuthorizationHeaders'];
}>): Promise<{ idle: true; observedAt: number }> {
  const observer = createCliIdleSocketObserver(params);
  return await waitForIdleObservation({
    ...params, ...observer,
    initialAgentState: observer.openAgentState(params.initialAgentStateCiphertextBase64),
  });
}

function createCliIdleSocketObserver(params: Readonly<{
  token: string;
  sessionId: string;
  scope?: 'user';
  ctx: SessionEncryptionContext | null;
  sessionEncryptionMode: SessionStoredContentEncryptionMode;
  resolveAuthorizationHeaders?: Parameters<typeof fetchSessionById>[0]['resolveAuthorizationHeaders'];
}>) {
  const open = (ciphertextBase64: string | null) => openAgentState({
    ciphertextBase64, ctx: params.ctx, sessionEncryptionMode: params.sessionEncryptionMode,
  });
  const observe: IdleSocketObserver = handlers => observeSessionSocketEvents(params, {
    ...handlers,
    onUpdate: value => { void handlers.onUpdate(value).catch(handlers.onError); },
  });
  return {
    openAgentState: open,
    openMessage: (content: unknown) => tryDecryptMessageEnvelope({
      content, ctx: params.ctx, sessionEncryptionMode: params.sessionEncryptionMode,
    }),
    confirmMs: resolveSessionControlWaitIdleConfirmMs(),
    observe,
    readSnapshot: async () => {
      const projection = await fetchSessionById({
        reason: 'reconnect', token: params.token, sessionId: params.sessionId,
        ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
      });
      return projection ? { projection, agentState: open(typeof projection.agentState === 'string' ? projection.agentState : null) } : null;
    },
  };
}

export async function readLatestAgentStateSummaryViaSocket(params: Readonly<{
  token: string;
  sessionId: string;
  ctx: SessionEncryptionContext | null;
  sessionEncryptionMode: SessionStoredContentEncryptionMode;
  timeoutMs: number;
  onAgentStateObserved?: (value: unknown, observedAtMs: number) => void;
}>): Promise<AgentStateSummary | null> {
  const token = await sessionSignInToken(params.token, resolveServerHttpBaseUrl);
  const socket = createSessionScopedSocket({ token, sessionId: params.sessionId }) as unknown as Socket;
  const timeoutMs = Math.max(1, Math.trunc(params.timeoutMs));

  const result = await new Promise<AgentStateSummary | null>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      try {
        socket.off('update', onUpdate as any);
        socket.off('connect_error', onConnectError as any);
      } catch {
        // ignore
      }
      try {
        socket.disconnect();
        socket.close();
      } catch {
        // ignore
      }
    };

    const timer = setTimeout(() => {
      cleanup();
      resolve(null);
    }, timeoutMs);

    const onConnectError = (err: any) => {
      clearTimeout(timer);
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const onUpdate = (raw: unknown) => {
      const parsed = UpdateContainerSchema.safeParse(raw);
      if (!parsed.success) return;
      const update: UpdateContainer = parsed.data;

      if (update.body?.t !== 'update-session') return;
      const body = update.body;
      if (String(body.id ?? '') !== params.sessionId) return;

      const agentStateCiphertext = body.agentState?.value;
      if (typeof agentStateCiphertext !== 'string' || agentStateCiphertext.trim().length === 0) return;

      try {
        const decrypted = params.sessionEncryptionMode === 'plain'
          ? JSON.parse(agentStateCiphertext)
          : params.ctx
            ? decrypt(
                params.ctx.encryptionKey,
                params.ctx.encryptionVariant,
                decodeBase64(agentStateCiphertext, 'base64'),
              )
            : null;
        if (decrypted === null) return;
        const summary = summarizeAgentState(decrypted);
        params.onAgentStateObserved?.(decrypted, update.createdAt);
        clearTimeout(timer);
        cleanup();
        resolve(summary);
      } catch {
        return;
      }
    };

    socket.on('connect_error', onConnectError as any);
    socket.on('update', onUpdate as any);
    socket.connect();
  });

  return result;
}

import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { readMuseRecord } from './events.js';
import { readMuseHistoryItems, replayMusePagedHistory } from './externalSessions.js';
import type { MuseMsp } from './msp.js';

type NativeMessage = Readonly<{ method: string; params?: JsonValue }>;

/** MSP v1 permits re-anchoring after dropped live frames through session/read.
 * Reuse the active item projection: replay cannot become new usage or a turn. */
export async function reconcileMuseHistoryNotification(message: NativeMessage, options: Readonly<{
  msp: MuseMsp;
  nativeSessionId: string;
  projection: Readonly<{
    observeSession(session: JsonValue | undefined): void;
    readOwningTurn(): string | undefined;
    observe(message: NativeMessage): void | Promise<void>;
    replayItems(items: readonly JsonValue[]): Promise<void>;
    replayHistoryEvent(message: NativeMessage): Promise<void>;
  }>;
  context: AgentRuntimeContext;
}>): Promise<void> {
  if (message.method !== 'view/gap' && message.method !== 'session/viewHealthChanged') return;
  const params = readMuseRecord(message.params);
  if (params.sessionId !== options.nativeSessionId
    || message.method === 'session/viewHealthChanged' && params.health !== 'unavailable') return;
  const turnId = options.projection.readOwningTurn();
  let idle = false;
  let reason: string | undefined;
  try {
    const result = readMuseRecord(await options.msp.client.request('session/read', {
      sessionId: options.nativeSessionId, excludeItems: false,
    }, { signal: options.context.signal }));
    const session = readMuseRecord(result.session);
    if (session.sessionId !== options.nativeSessionId) reason = 'PLUGIN_EXEC_PROTOCOL_ERROR';
    else {
      idle = session.status === 'idle';
      const history = readMuseRecord(result.history);
      // These native pull reasons mean the projection itself is unavailable;
      // paging it cannot establish a complete repaired history.
      if (history.mode === 'none' && (history.noneReason === 'projectionUnavailable'
        || history.noneReason === 'projectionReadLimit')) reason = history.noneReason;
      else {
        const items = readMuseHistoryItems(result.history);
        if (items) await options.projection.replayItems(items);
        if (!items || idle && turnId) {
          await replayMusePagedHistory(options.msp.client, {
            sessionId: options.nativeSessionId,
            signal: options.context.signal,
            ...(items && typeof params.after === 'string' ? { cursor: params.after } : {}),
            async replay(event) {
              const restored = readMuseRecord(event.params);
              if (turnId && event.method === 'turn/completed'
                && restored.turnId === turnId && restored.sessionId === options.nativeSessionId) {
                await options.projection.observe(event);
              } else if (!items) await options.projection.replayHistoryEvent(event);
            },
          });
        }
      }
    }
  } catch (error) {
    // Keep the transport's numeric native code, never raw RPC messages/content.
    reason = error instanceof Error && 'code' in error && typeof error.code === 'number'
      ? `JSON-RPC ${error.code}` : 'PLUGIN_EXEC_FAILED';
  }
  if (options.context.signal.aborted) return;
  if (idle && turnId && options.projection.readOwningTurn() === turnId) {
    // The session is idle, but no authoritative terminal outcome was readable.
    await options.projection.observe({ method: 'turn/completed', params: {
      sessionId: options.nativeSessionId, turnId, terminal: 'failed',
      error: { message: 'Muse stopped working on this turn, but its outcome could not be recovered.' },
    } });
  }
  if (idle) options.projection.observeSession({ sessionId: options.nativeSessionId, status: 'idle' });
  const text = reason ? `Muse history is incomplete (${reason}). Reopen the Session to retry history recovery.` : null;
  if (text && reason) options.context.services.logger.diagnostic({ code: 'PLUGIN_EXEC_FAILED', severity: 'warning',
    message: text, details: { method: message.method, reason } });
  try {
    await options.context.ui?.status.set('muse.history', text, { signal: options.context.signal });
  } catch {
    options.context.services.logger.debug('Muse history status publication unavailable');
  }
}

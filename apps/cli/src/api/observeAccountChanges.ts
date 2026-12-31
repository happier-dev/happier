import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { UpdateContainerSchema, type UpdateContainer } from '@happier-dev/protocol/updates';
import { ChangeKindSchema, type ChangeEntry, type ChangeKind } from '@happier-dev/protocol/changes';
import { observeSessionSocketEvents } from '@/session/transport/socket/sessionSocketAgentState';
import { resolveServerHttpBaseUrl } from './client/serverHttpBaseUrl';

const updateReader = answerReader(UpdateContainerSchema);

export type AccountChangeNotification = Extract<UpdateContainer['body'], {
  t: 'account-change' | 'new-artifact' | 'update-artifact' | 'delete-artifact';
}>;

/**
 * Consume only the authorized rows of the Home feed, without coarse invalidations. `onReconnected` runs once
 * when a lost connection is back, for readers that must catch up on rows missed meanwhile.
 */
export function observeAccountChangeRows(
  opts: Readonly<{ token: string; serverUrl: string; kinds: readonly ChangeKind[] }>,
  handlers: Readonly<{
    onRows: (rows: readonly ChangeEntry[]) => void;
    onReconnected?: () => void;
    onError: (error: unknown) => void;
  }>,
): Readonly<{ dispose(): Promise<void> }> {
  let disconnected = false;
  return observeAccountChanges({ ...opts, accountChangeRows: opts.kinds }, {
    onError: handlers.onError,
    onDisconnected: () => { disconnected = true; },
    onChange(change) {
      if (change === undefined && disconnected) {
        disconnected = false;
        handlers.onReconnected?.();
      }
      if (change?.t === 'account-change' && change.rows?.page.changes.length) {
        handlers.onRows(change.rows.page.changes);
      }
    },
  });
}

/**
 * Demand-scoped observation over the incumbent Home socket. The wake is content-free;
 * readers fetch their exact durable facts. Reconnect invalidates those facts as well,
 * catching up missed writes without a second cursor or domain event stream.
 */
export function observeAccountChanges(
  opts: Readonly<{ token: string; serverUrl?: string; entityId?: string | (() => string); accountChangeRows?: readonly ChangeKind[] }>,
  handlers: Readonly<{
    onChange: (change?: AccountChangeNotification) => void;
    onDisconnected?: () => void;
    onError: (error: unknown) => void;
  }>,
): Readonly<{ dispose(): Promise<void> }> {
  return observeSessionSocketEvents({
    token: opts.token,
    serverUrl: opts.serverUrl ?? resolveServerHttpBaseUrl(),
    scope: 'user',
    ...(opts.accountChangeRows ? { accountChangeRows: opts.accountChangeRows } : {}),
  }, {
    onConnected: () => handlers.onChange(),
    ...(handlers.onDisconnected ? { onDisconnected: handlers.onDisconnected } : {}),
    onError: handlers.onError,
    onUpdate: (value) => {
      const parsed = updateReader.safeParse(value);
      if (!parsed.success) return;
      const body = parsed.data.body;
      const entityId = typeof opts.entityId === 'function' ? opts.entityId() : opts.entityId;
      if (body.t === 'account-change') {
        // Known commit hints select the reader's entity; absent or future hints
        // remain coarse so older/newer servers and reconnects still catch up.
        if (entityId !== undefined && body.entityIds && body.changeKinds
          && body.changeKinds.every(kind => ChangeKindSchema.safeParse(kind).success)
          && !body.entityIds.includes(entityId)) return;
        handlers.onChange(body);
      }
      else if ((body.t === 'new-artifact' || body.t === 'update-artifact' || body.t === 'delete-artifact')
        && (entityId === undefined || body.artifactId === entityId)) handlers.onChange(body);
    },
  });
}

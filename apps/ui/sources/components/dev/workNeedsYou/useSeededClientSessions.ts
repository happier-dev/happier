import * as React from 'react';

import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';

/**
 * Dev specimens only: puts fixture Sessions in the store client-locally, where the real readers look for
 * them (the Session record and its server's list row, which holds the access a prompt card reads), and
 * removes them on unmount. Returns true once they are readable. Never replaces an existing entry.
 */
export function useSeededClientSessions(
  serverId: string,
  sessions: readonly Session[],
): boolean {
  const [seeded, setSeeded] = React.useState(false);
  React.useEffect(() => {
    const state = storage.getState();
    const rows = state.sessionListRowsByServerId[serverId] ?? {};
    if (
      sessions.some((session) => state.sessions[session.id] || rows[session.id])
    )
      return;
    const byId = Object.fromEntries(
      sessions.map((session) => [session.id, session]),
    );
    storage.setState({
      sessions: { ...state.sessions, ...byId },
      sessionListRowsByServerId: {
        ...state.sessionListRowsByServerId,
        [serverId]: { ...rows, ...byId },
      },
    });
    setSeeded(true);
    return () => {
      storage.setState((current) => {
        const nextSessions = { ...current.sessions };
        const nextRows = {
          ...(current.sessionListRowsByServerId[serverId] ?? {}),
        };
        for (const session of sessions) {
          if (nextSessions[session.id] === session)
            delete nextSessions[session.id];
          if (nextRows[session.id] === session) delete nextRows[session.id];
        }
        return {
          sessions: nextSessions,
          sessionListRowsByServerId: {
            ...current.sessionListRowsByServerId,
            [serverId]: nextRows,
          },
        };
      });
    };
  }, [serverId, sessions]);
  return seeded;
}

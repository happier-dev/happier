import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { canonicalAbsolutePathsEqual } from '@/utils/path/expandHomeDirPath';
import type { SessionAwarenessProjectionV1 } from '@happier-dev/protocol';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';

export function projectSessionAroundRows(
  rows: readonly Readonly<{ awareness: SessionAwarenessProjectionV1; raw: RawSessionRecord }>[],
  callerSessionId: string,
) {
  const caller = rows.find(row => row.awareness.sessionId === callerSessionId)?.awareness.workspace;
  return { aroundRows: rows.map(({ awareness, raw }) => {
    const managerSessionId = readSessionManagerSessionIdV1(raw);
    const workspace = awareness.workspace;
    return {
      awareness,
      manager: managerSessionId ? { sessionId: managerSessionId } : null,
      writable: raw.effectiveAccess?.capabilities.submitAgentInput === true,
      sameFolder: Boolean(caller?.machineId && caller.path && workspace?.machineId === caller.machineId
        && workspace.path && canonicalAbsolutePathsEqual(caller.path, workspace.path)),
    };
  }) };
}

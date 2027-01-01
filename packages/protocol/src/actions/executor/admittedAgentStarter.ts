import { SessionInputSourceSessionV1Schema } from '../../sessions/messages/sessionInputAdmission.js';
import { StartedByV1Schema, type StartedByV1 } from '../../sessions/relations/startedByV1.js';
import { readInitiatingActionCallerV1 } from '../invocationAuthority.js';
import type { ActionExecutorContext } from './types.js';

/** The host-authenticated caller and the input its active turn is working on. */
export function readAdmittedAgentStarterV1(
  ctx: Pick<ActionExecutorContext, 'actionCaller' | 'runtimeRunId' | 'sessionInputSource' | 'surface'>,
): StartedByV1 | undefined {
  const caller = readInitiatingActionCallerV1(ctx.actionCaller);
  const sessionId = caller?.kind === 'session' ? caller.sessionId : undefined;
  const source = SessionInputSourceSessionV1Schema.safeParse(ctx.sessionInputSource).data;
  const requestLocalId = source && source.sourceSessionId === sessionId ? source.requestLocalId ?? source.sourceInputId : undefined;
  // The host gives a detached Run's Plugin invocation its own process identity.
  // A named Workflow caller still owns its own steps.
  if (ctx.runtimeRunId && (sessionId || ctx.surface === 'agent' && (!caller || caller.kind === 'plugin'))) {
    return StartedByV1Schema.safeParse({
      kind: 'execution_run', runId: ctx.runtimeRunId, sessionId, requestLocalId,
    }).data;
  }
  if (sessionId) return StartedByV1Schema.safeParse({ kind: 'session', sessionId, requestLocalId }).data;
  return undefined;
}

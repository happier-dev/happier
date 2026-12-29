import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionAgentStartSelectionRequestV1Schema, SessionAgentStartSelectionV1Schema, type SessionAgentStartSelectionV1 } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
import type { RpcHandlerRegistrar } from '../../api/rpc/types';
import type { ExecutionRunAppliedParentSelection } from '../../agent/runtime/bridges/executionRun/runtime/openInputs';
import type { ExecutionRunHostBridge } from '../../agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { NativeAgentSessionInteractionHostBinding } from '../../agent/runtime/registry/engineRegistryTypes';

/** Projects the native Session or Run owner's selection onto the Agent-start wire contract. */
export function projectSessionAgentStartSelection(
  selection: ExecutionRunAppliedParentSelection | null | undefined,
): SessionAgentStartSelectionV1 | undefined {
  if (!selection) return undefined;
  if (selection.status === 'unavailable') {
    const { backendTarget: _backendTarget, ...unavailable } = selection;
    return SessionAgentStartSelectionV1Schema.safeParse(unavailable).data;
  }
  const { permissionMode: _permissionMode, ...applied } = selection;
  return SessionAgentStartSelectionV1Schema.safeParse(applied).data;
}

/** Reads the existing native owner; registration never manufactures a baseline. */
export function registerSessionAgentStartSelectionRpc(
  rpc: RpcHandlerRegistrar,
  sessionId: string | null,
  host: NativeAgentSessionInteractionHostBinding | undefined,
  readRun?: ExecutionRunHostBridge['readAgentStartParent'],
): () => void {
  let active = true;
  if (sessionId) rpc.registerHandler(SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1,
    async (request: unknown, context) => {
      const parsed = SessionAgentStartSelectionRequestV1Schema.safeParse(request);
      if (!parsed.success) return { errorCode: 'RPC_INVALID_PARAMS', error: 'Invalid params' };
      const { turnId, runId } = parsed.data;
      const unavailable = () => ({ sessionId, turnId, selection: { status: 'unavailable' as const } });
      const isCurrent = () => {
        // Approval can follow the proposal turn's completion. This owner-only
        // read returns the live Session selection; turnId correlates the reply.
        try { return active && host?.session.sessionId === sessionId; }
        catch { return false; }
      };
      context?.signal.throwIfAborted();
      if (runId !== undefined) {
        const run = isCurrent() ? readRun?.(runId) : null;
        const selected = projectSessionAgentStartSelection(run?.selection);
        return run ? { sessionId, turnId, selection: selected ?? unavailable().selection, runLimits: run.limits }
          : unavailable();
      }
      if (!isCurrent() || !host?.readAppliedChildSelection) return unavailable();
      let selection: ExecutionRunAppliedParentSelection;
      // A Session that was only just opened still has to confirm its model; its owner decides when that is settled.
      try { selection = await host.readAppliedChildSelection({ waitForReady: true, ...(context?.signal ? { signal: context.signal } : {}) }); }
      catch { context?.signal.throwIfAborted(); return unavailable(); }
      context?.signal.throwIfAborted();
      const result = projectSessionAgentStartSelection(selection);
      return isCurrent() && result ? { sessionId, turnId, selection: result } : unavailable();
    });
  return () => { active = false; };
}

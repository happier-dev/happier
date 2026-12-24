import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionAgentStartSelectionRequestV1Schema, SessionAgentStartSelectionV1Schema } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
import type { RpcHandlerRegistrar } from '../../api/rpc/types';
import type { ExecutionRunHostBridge } from '../../agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { NativeAgentSessionInteractionHostBinding } from '../../agent/runtime/registry/engineRegistryTypes';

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
        const selected = SessionAgentStartSelectionV1Schema.safeParse(run?.selection);
        return run ? { sessionId, turnId, selection: selected.success ? selected.data : unavailable().selection, runLimits: run.limits }
          : unavailable();
      }
      if (!isCurrent() || !host?.readAppliedChildSelection) return unavailable();
      let selection: unknown;
      // A Session that was only just opened still has to confirm its model; its owner decides when that is settled.
      try { selection = await host.readAppliedChildSelection({ waitForReady: true, ...(context?.signal ? { signal: context.signal } : {}) }); }
      catch { context?.signal.throwIfAborted(); return unavailable(); }
      context?.signal.throwIfAborted();
      const result = SessionAgentStartSelectionV1Schema.safeParse(selection);
      return isCurrent() && result.success ? { sessionId, turnId, selection: result.data } : unavailable();
    });
  return () => { active = false; };
}

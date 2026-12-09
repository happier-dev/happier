import { RequestError } from '@agentclientprotocol/sdk';
import type { AgentAcpRuntimeDefinition, AgentSessionConversationRollbackControl } from '@happier-dev/plugin-sdk/agents/runtime';

type History = NonNullable<AgentAcpRuntimeDefinition['history']>;
type HistorySession = Parameters<NonNullable<History['createConversationRollback']>>[0];

function diagnostic(code: string, message: string) {
  return { code, severity: 'error' as const, message };
}

const outcomeUnknown = () => ({
  status: 'outcomeUnknown' as const,
  diagnostic: diagnostic('acp_rollback_outcome_unknown', 'The ACP Agent did not confirm the rewind outcome.'),
});

export function createAcpRewindControl(
  definition: NonNullable<History['rewind']>,
  session: HistorySession,
): AgentSessionConversationRollbackControl {
  return {
    supportedModes: definition.modes,
    async rollback(request, options) {
      const { providerSessionId } = request;
      const mode = request.mode ?? 'conversation_only';
      const signal = options?.signal;
      const readDispatchRefusal = () => {
        if (signal?.aborted) return {
          status: 'unavailable' as const, retryable: false,
          diagnostic: diagnostic('acp_rollback_aborted', 'Rewind was canceled before dispatch.'),
        };
        if (!providerSessionId.trim() || session.getProviderSessionId() !== providerSessionId) return {
          status: 'rejected' as const, retryable: false,
          diagnostic: diagnostic('acp_rollback_provider_session_invalid', 'Rewind requires the exact live provider session.'),
        };
        return null;
      };
      const refused = readDispatchRefusal();
      if (refused) return refused;
      const target = request.affectedTurns.find(turn => turn.turnId === request.target.turnId);
      const checkpoint = target?.providerCheckpoint;
      const noCheckpoint = {
        status: 'rejected' as const, retryable: false,
        diagnostic: diagnostic('acp_rollback_checkpoint_unavailable', 'The exact provider rewind point is unavailable.'),
      };
      if (checkpoint === undefined) return noCheckpoint;
      const affectedCheckpoints = request.affectedTurns.map(turn => turn.providerCheckpoint);
      let prepared: Awaited<ReturnType<typeof definition.prepare>>;
      try {
        prepared = await definition.prepare({
          sessionId: providerSessionId, mode, checkpoint, affectedCheckpoints,
          requestExtension: async (methods, params, readOptions) => {
            if (readDispatchRefusal()) throw new Error('ACP rewind admission ended');
            return await session.requestExtension(methods, params, { ...readOptions, signal });
          },
        });
      } catch (error) {
        prepared = error instanceof RequestError && error.code === -32601 ? 'unsupported' : null;
      }
      const dispatchRefused = readDispatchRefusal();
      if (dispatchRefused) return dispatchRefused;
      const unavailable = {
        status: 'unavailable' as const, retryable: false,
        diagnostic: diagnostic('acp_rollback_unavailable', 'The live ACP Agent does not expose a compatible rewind method.'),
      };
      if (prepared === 'unsupported') return unavailable;
      if (!prepared) return noCheckpoint;
      try {
        const receipt = definition.readReceipt(await session.requestExtension(prepared.methods, prepared.params, { signal }));
        if (!receipt) return outcomeUnknown();
        if (!receipt.applied) return {
          status: 'rejected', retryable: false,
          diagnostic: diagnostic('acp_rollback_rejected', 'The ACP Agent rejected the requested rewind.'),
        };
        if (mode === 'conversation_only') return { status: 'applied' };
        if (mode === 'workspace_only') {
          if (receipt.workspaceRestored === undefined) return outcomeUnknown();
          return receipt.workspaceRestored
            ? { status: 'applied', effects: { restoredScopes: ['workspace'] } }
            : {
                status: 'rejected', retryable: false,
                diagnostic: diagnostic('provider_workspace_restore_failed', 'The ACP Agent could not restore the workspace.'),
              };
        }
        return {
          status: 'applied',
          effects: receipt.workspaceRestored === true
            ? { restoredScopes: ['conversation', 'workspace'] }
            : {
                restoredScopes: ['conversation'],
                failedScopes: [{ scope: 'workspace', code: 'provider_workspace_restore_failed' }],
              },
        };
      } catch (error) {
        if (error instanceof RequestError) {
          if (error.code === -32601) return unavailable;
          const rejection = definition.readRejection?.(error);
          if (rejection === 'target_unavailable') return noCheckpoint;
          if (rejection === 'busy') return {
            status: 'unavailable', retryable: true,
            diagnostic: diagnostic('acp_rollback_session_busy', 'The ACP Agent is still working in this session.'),
          };
        }
        return outcomeUnknown();
      }
    },
    async reconcile() {
      return outcomeUnknown();
    },
  };
}

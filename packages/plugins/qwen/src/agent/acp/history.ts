import { isRecord, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

type History = NonNullable<AgentAcpRuntimeDefinition['history']>;

// Qwen Code 0.29.7 reports an assistant record UUID on ACP prompt completion.
// Only the native turn index maps that record's user group to a rewind ID.
function readTurnIndex(value: JsonValue, sessionId: string) {
  if (!isRecord(value) || value.v !== 1 || value.sessionId !== sessionId) return null;
  const { snapshot, start, totalTurns, turns } = value;
  if (
    typeof snapshot !== 'string' || !snapshot
    || typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0
    || typeof totalTurns !== 'number' || !Number.isSafeInteger(totalTurns)
    || !Array.isArray(turns) || start + turns.length > totalTurns
  ) return null;
  return { snapshot, start, totalTurns, turns };
}

function readQwenBranchPoint(point: unknown) {
  if (!isRecord(point)) return null;
  const { assistantRecordUuid, checkpointUuid } = point;
  return typeof assistantRecordUuid === 'string' && assistantRecordUuid
    && typeof checkpointUuid === 'string' && checkpointUuid
    ? { assistantRecordUuid, checkpointUuid }
    : null;
}

export const QWEN_ACP_HISTORY: History = {
  projectPromptResponseProviderCheckpoint(meta) {
    return readQwenBranchPoint(isRecord(meta) ? meta['qwen.branchPoint'] : null);
  },
  fork: {
    methods: ['qwen/control/session/branch'],
    resumeSource: true,
    // 0.21.0 accepts atRecordId but creates a tip branch. 0.22.0 honors the cut.
    minimumTargetAgentVersion: '0.22.0',
    buildParams({ sourceProviderSessionId, providerCheckpoint }): JsonValue {
      if (providerCheckpoint === undefined) return { sessionId: sourceProviderSessionId };
      const point = readQwenBranchPoint(providerCheckpoint);
      if (!point) {
        throw new PluginError({
          code: 'agent_session_fork_unavailable',
          message: 'The selected turn has no usable Qwen branch checkpoint.',
          retryable: false,
          effectAttempted: false,
        });
      }
      return { sessionId: sourceProviderSessionId, atRecordId: point.checkpointUuid };
    },
    readProviderSessionId: response => isRecord(response) && typeof response.newSessionId === 'string'
      ? response.newSessionId
      : null,
    // On the branch method this code identifies an invalid point. The ACP peer drops error data.
    readRejection: ({ code }) => code === -32009 ? 'target_unavailable' : null,
  },
  rewind: {
    modes: ['conversation_only', 'conversation_and_workspace'],
    // The ACP turn index started returning historyPromptId in 0.27.4.
    minimumAgentVersion: '0.27.4',
    async prepare({ sessionId, mode, checkpoint, requestExtension }) {
      if (!isRecord(checkpoint) || typeof checkpoint.assistantRecordUuid !== 'string') return null;
      const { assistantRecordUuid } = checkpoint;
      const response = await requestExtension(['qwen/status/session/message_groups'], { sessionId });
      if (!isRecord(response) || typeof response.snapshot !== 'string' || !Array.isArray(response.groups)) return null;
      const groups = response.groups.filter(group => (
        isRecord(group) && Array.isArray(group.recordIds) && group.recordIds.includes(assistantRecordUuid)
      ));
      if (groups.length !== 1 || !isRecord(groups[0]) || typeof groups[0].id !== 'string') return null;
      const turnId = groups[0].id;

      const indexMethod = ['qwen/status/session/turn_index'] as const;
      const tail = readTurnIndex(await requestExtension(indexMethod, { sessionId }), sessionId);
      if (!tail) return null;
      let page = tail;
      let next = 0;
      while (true) {
        const turns = page.turns.filter(turn => isRecord(turn) && turn.turnId === turnId);
        if (turns.length) {
          const turn: unknown = turns[0];
          if (turns.length !== 1 || !isRecord(turn) || turn.kind !== 'prompt'
            || typeof turn.historyPromptId !== 'string' || !turn.historyPromptId) return null;
          return {
            methods: ['qwen/control/session/rewind'],
            params: { sessionId, promptId: turn.historyPromptId, rewindFiles: mode === 'conversation_and_workspace' },
          };
        }
        if (next >= tail.start) return null;
        const prefix = readTurnIndex(
          await requestExtension(indexMethod, { sessionId, snapshot: tail.snapshot, start: next }),
          sessionId,
        );
        if (!prefix || prefix.snapshot !== tail.snapshot || prefix.totalTurns !== tail.totalTurns
          || prefix.start !== next || prefix.turns.length === 0) return null;
        page = prefix;
        next += page.turns.length;
      }
    },
    readReceipt(response) {
      if (!isRecord(response) || typeof response.success !== 'boolean') return null;
      if (!response.success) return { applied: false };
      return {
        applied: true,
        ...(Array.isArray(response.filesFailed) ? { workspaceRestored: response.filesFailed.length === 0 } : {}),
      };
    },
    readRejection({ code, data }) {
      if (code !== -32602 || !isRecord(data)) return null;
      if (data.errorKind === 'invalid_rewind_target') return 'target_unavailable';
      return data.errorKind === 'session_busy' ? 'busy' : null;
    },
  },
};

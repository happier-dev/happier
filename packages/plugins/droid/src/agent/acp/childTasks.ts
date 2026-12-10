import { isRecord } from '@happier-dev/plugin-sdk';
import { readNonBlankOpaqueIdentifier, type AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

const TASK_TOOL_NAME = 'Task';
type SessionUpdates = NonNullable<AgentAcpRuntimeDefinition['sessionUpdates']>;

function readTaskChildId(update: Readonly<Record<string, unknown>>): string | null {
  const info = isRecord(update._meta) ? update._meta.subagent_session_info : undefined;
  return isRecord(info) ? readNonBlankOpaqueIdentifier(info.session_id) : null;
}

/** Factory sends the child's identity and its final answer separately on the same Task call. */
export function createDroidChildTaskUpdates(): SessionUpdates {
  const childIds = new Map<string, string>();
  return {
    project(update) {
      if (!isRecord(update) || update.sessionUpdate !== 'tool_call_update' || update.name !== TASK_TOOL_NAME
        || !readTaskChildId(update)) return null;
      // Make the identity-only patch visible to the ACP tool accumulator.
      return { toolMetadata: { nativeSubagent: { kind: 'launch' } } };
    },
    projectToolChildObservations(update, tool) {
      if (tool.name !== TASK_TOOL_NAME || !isRecord(tool.input) || typeof tool.input.subagent_type !== 'string'
        || !isRecord(update) || typeof update.toolCallId !== 'string') return null;
      const callId = update.toolCallId;
      if (update.sessionUpdate === 'tool_call') {
        childIds.delete(callId);
        return [];
      }
      if (update.sessionUpdate !== 'tool_call_update') return null;
      const childId = readTaskChildId(update);
      if (childId) {
        childIds.set(callId, childId);
        return [{ child: { id: childId, providerSessionId: childId }, label: tool.input.subagent_type, status: 'running' }];
      }
      const id = childIds.get(callId);
      if (!id) return null;
      const text = isRecord(update.rawOutput) && typeof update.rawOutput.text === 'string' ? update.rawOutput.text : null;
      // The first completed update can precede the answer-bearing update.
      const status = update.status === 'completed' && text !== null ? 'completed'
        : update.status === 'failed' ? 'failed' : update.status === 'cancelled' ? 'aborted' : null;
      if (!status) return null;
      childIds.delete(callId);
      return [{ child: { id, providerSessionId: id }, label: tool.input.subagent_type, status,
        ...(status === 'completed' && text ? { output: { id, text } } : {}),
      }];
    },
  };
}

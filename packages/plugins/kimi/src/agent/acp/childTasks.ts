import { isRecord } from '@happier-dev/plugin-sdk';
import {
  readNonBlankOpaqueIdentifier,
  type AgentAcpRuntimeDefinition,
  type AgentAcpToolNameResolver,
} from '@happier-dev/plugin-sdk/agents/runtime';

const AGENT_TOOL_NAME = 'Agent';
const FOREGROUND_HEADER = /^agent_id: ([^\r\n]+)\nactual_subagent_type: ([^\r\n]+)\nstatus: (completed|failed)\nstop_reason: ([^\r\n]+)\n/u;
const SUMMARY_START = '\n\n[summary]\n';
const RESUME_HINT_START = '\n\nresume_hint: Continue with Agent(';

export const resolveKimiAgentToolName: AgentAcpToolNameResolver = ({ toolName, input }) =>
  toolName === 'other' && isRecord(input._acp) && input._acp.title === AGENT_TOOL_NAME && input._acp.kind === 'other'
    ? AGENT_TOOL_NAME
    : null;

export function isKimiDetachedAgentCall(tool: Readonly<{ name: string; input: unknown }> | undefined): boolean {
  return tool?.name === AGENT_TOOL_NAME && isRecord(tool.input) && tool.input.run_in_background === true;
}

type ProjectKimiChildren = NonNullable<NonNullable<AgentAcpRuntimeDefinition['sessionUpdates']>['projectToolChildObservations']>;

/** Kimi 2.9.1 publishes the foreground result on the original Agent call. */
export const projectKimiChildTasks: ProjectKimiChildren = (update, tool) => {
  if (tool.name !== AGENT_TOOL_NAME || !isRecord(update)) return null;
  if ((update.sessionUpdate === 'tool_call' || (update.sessionUpdate === 'tool_call_update' && update.status === 'in_progress'))
    && isRecord(tool.input)) return isKimiDetachedAgentCall(tool) ? null : [];
  if (update.sessionUpdate === 'tool_call') return null;
  if (update.sessionUpdate !== 'tool_call_update' || (update.status !== 'completed' && update.status !== 'failed')
    || typeof update.rawOutput !== 'string') return null;

  const header = FOREGROUND_HEADER.exec(update.rawOutput);
  if (!header) return null;
  const id = readNonBlankOpaqueIdentifier(header[1]);
  if (!id) return null;
  const status = header[3] === 'completed' ? 'completed' : header[4] === 'cancelled' ? 'aborted' : 'failed';
  const summaryStart = update.rawOutput.indexOf(SUMMARY_START, header[0].length - 1);
  const summaryEnd = update.rawOutput.lastIndexOf(RESUME_HINT_START);
  const summary = status === 'completed' && summaryStart >= 0 && summaryEnd > summaryStart
    ? update.rawOutput.slice(summaryStart + SUMMARY_START.length, summaryEnd)
    : '';
  return [{
    child: { id, providerSessionId: id }, label: header[2], status,
    ...(summary ? { output: { id, text: summary } } : {}),
  }];
};

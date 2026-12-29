import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { ProjectCommandActionOutputV1Schema } from '@happier-dev/protocol/actions/actionCompletion';
import { WaitActionInputV1Schema } from '@happier-dev/protocol/actions/specs/wait';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { t } from '@/text';

import {
  createHappierActionToolNameIndex,
  isRecord,
  readHappierActionCallInput,
  readHappierActionExecuteActionId,
  readHappierActionId,
  readHappierActionToolResultCandidates,
} from './happierActionToolResult';

/**
 * The one projection from a transcript tool call to the finite Project command it started or waits on
 * (plan 21 §8: "Tool calls · N", an Accepted result with its actual target, then the existing `wait`
 * observation). It reads nothing heuristically: the tool is matched against the Action spec's canonical
 * binding and the result is parsed by the Protocol's own finite-output schema, so the row and every other
 * surface (Work tab, Scripts, Activity) address the same qualified operation.
 */

const PROJECT_COMMAND_ACTION_IDS = [
  'projects.script.run',
  'projects.compute.exec',
  'projects.prepare',
] as const;
type ProjectCommandActionId = (typeof PROJECT_COMMAND_ACTION_IDS)[number];
const PROJECT_COMMAND_TOOLS =
  createHappierActionToolNameIndex<ProjectCommandActionId>(
    PROJECT_COMMAND_ACTION_IDS,
  );
const WAIT_TOOLS = createHappierActionToolNameIndex<'wait'>(['wait']);

function isProjectCommandActionId(
  actionId: string,
): actionId is ProjectCommandActionId {
  return (PROJECT_COMMAND_ACTION_IDS as readonly string[]).includes(actionId);
}
function isWaitActionId(actionId: string): actionId is 'wait' {
  return actionId === 'wait';
}

export type TranscriptProjectCommandCall =
  | Readonly<{
      kind: 'start';
      actionId: ProjectCommandActionId;
      input: unknown;
    }>
  | Readonly<{ kind: 'wait'; operationId: string }>;

export function formatTranscriptProjectCommandStartTitle(
  call: Extract<TranscriptProjectCommandCall, { kind: 'start' }>,
): string {
  return t('projects.scripts.agentRan', { command: describeProjectCommandInvocation(call) });
}

/** The call as its CLI projection reads (`happier project script run test`), from the spec's canonical path. */
function describeProjectCommandInvocation(
  call: Extract<TranscriptProjectCommandCall, { kind: 'start' }>,
): string {
  const path = getActionSpec(call.actionId).cli?.commands?.[0]?.path ?? [];
  const head = ['happier', ...path].join(' ');
  const input =
    call.input && typeof call.input === 'object'
      ? (call.input as Record<string, unknown>)
      : {};
  if (call.actionId === 'projects.script.run') {
    const selection =
      input.selection && typeof input.selection === 'object'
        ? (input.selection as Record<string, unknown>)
        : null;
    const source =
      selection?.source && typeof selection.source === 'object'
        ? (selection.source as Record<string, unknown>)
        : null;
    const target =
      typeof selection?.name === 'string'
        ? selection.name
        : source &&
            typeof source.file === 'string' &&
            typeof source.target === 'string'
          ? `${source.file}#${source.target}`
          : null;
    return target ? `${head} ${target}` : head;
  }
  if (call.actionId === 'projects.compute.exec') {
    const argv = [
      input.executable,
      ...(Array.isArray(input.argv) ? input.argv : []),
    ].filter((part): part is string => typeof part === 'string');
    return argv.length > 0 ? `${head} -- ${argv.join(' ')}` : head;
  }
  return head;
}

/** What a first-party tool call is in Project-command terms, from its name and input alone. */
export function readTranscriptProjectCommandCall(
  tool: Pick<ToolCall, 'name' | 'input'>,
): TranscriptProjectCommandCall | null {
  const actionId =
    readHappierActionId(tool.name, PROJECT_COMMAND_TOOLS) ??
    readHappierActionExecuteActionId(
      tool.name,
      tool.input,
      isProjectCommandActionId,
    );
  if (actionId)
    return {
      kind: 'start',
      actionId,
      input: readHappierActionCallInput(tool.name, tool.input),
    };
  const waitId =
    readHappierActionId(tool.name, WAIT_TOOLS) ??
    readHappierActionExecuteActionId(tool.name, tool.input, isWaitActionId);
  if (!waitId) return null;
  const wait = WaitActionInputV1Schema.safeParse(
    readHappierActionCallInput(tool.name, tool.input),
  );
  return wait.success && wait.data.target.kind === 'action_operation'
    ? { kind: 'wait', operationId: wait.data.target.operationId }
    : null;
}

/** The accepted operation a completed start call acknowledged; a refusal, approval or prose names none. */
export function readTranscriptProjectCommandAcceptance(
  tool: Pick<ToolCall, 'name' | 'input' | 'state' | 'result'>,
): ActionOperationSnapshotV1 | null {
  if (
    tool.state !== 'completed' ||
    readTranscriptProjectCommandCall(tool)?.kind !== 'start'
  )
    return null;
  for (const candidate of readHappierActionToolResultCandidates(tool.result)) {
    for (const value of [
      candidate,
      isRecord(candidate) && candidate.ok === true
        ? candidate.result
        : undefined,
    ]) {
      const parsed = ProjectCommandActionOutputV1Schema.safeParse(value);
      if (
        parsed.success &&
        parsed.data.operation.domainRef?.kind === 'projectCommand'
      )
        return parsed.data.operation;
    }
  }
  return null;
}

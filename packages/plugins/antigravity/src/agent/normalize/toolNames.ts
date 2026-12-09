import type { AgentAcpToolNameResolver } from '@happier-dev/plugin-sdk/agents/runtime';

import { resolveAntigravitySubagentLaunchToolName } from '../runtime/subagentActivity.js';

/** agy titles its generic tool calls `Run <tool name>`; this is its step checklist. */
const UPDATE_STEPS_TITLE = 'Run update_steps';

function readActionAlias(input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const action = (input as Readonly<Record<string, unknown>>).action;
  return typeof action === 'string' && action.trim() ? action.trim().toLowerCase() : null;
}

export function normalizeAntigravityToolName(params: Readonly<{
  sourceName: string;
  input?: unknown;
}>): string {
  const sourceName = params.sourceName.trim();
  const action = readActionAlias(params.input);
  if (sourceName === 'list_directory') return 'list_dir';
  if (sourceName === 'update_steps' && hasSteps(params.input)) return 'TodoWrite';
  if (sourceName === 'file_action') {
    if (action?.includes('view') || action?.includes('read')) return 'view_file';
    if (action?.includes('write') || action?.includes('create')) return 'write_to_file';
    if (action?.includes('grep') || action?.includes('search')) return 'grep_search';
    return 'edit_file';
  }
  if (sourceName === 'code_action') {
    if (action?.includes('write') || action?.includes('create')) return 'write_to_file';
    if (action?.includes('view') || action?.includes('read')) return 'view_file';
    if (action?.includes('grep') || action?.includes('search')) return 'grep_search';
    return 'edit_file';
  }
  return sourceName;
}

/** agy's `update_steps` checklist arguments: `{ steps: [{ title, status }] }`. */
function hasSteps(input: unknown): boolean {
  return !!input && typeof input === 'object' && Array.isArray((input as Readonly<Record<string, unknown>>).steps);
}

/** Over ACP agy reports `update_steps` only as a generic call carrying `steps`, never as an ACP plan. */
function isUpdateStepsInput(input: Readonly<Record<string, unknown>>): boolean {
  const acp = input._acp;
  return hasSteps(input)
    && typeof acp === 'object' && acp !== null && (acp as Readonly<Record<string, unknown>>).title === UPDATE_STEPS_TITLE;
}

/** Names the ACP tool calls agy reports as generic `other` calls. */
export const resolveAntigravityAcpToolName: AgentAcpToolNameResolver = (request) => (
  resolveAntigravitySubagentLaunchToolName(request) ?? (isUpdateStepsInput(request.input) ? 'TodoWrite' : null)
);

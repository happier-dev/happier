import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { matchSessionPermissionToolIdentifier } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { formatMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { getEquivalentActionIdForBuiltInTool, listToolNamesForAction } from '@/agent/tools/happierTools/actionToolCatalog';
import { normalizeActionExecuteInput } from '@/agent/tools/happierTools/actionToolContext';

type ToolPolicy = Readonly<{ allowedTools?: readonly string[]; unlistedTools?: 'ask' | 'deny' }>;

const DOTTED_ACTION_ID = /^[a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/;
const happierTool = (name: string) => formatMcpToolWireNameV1('happier', name);

/** An entry that is an Action's own id (`workflow.run.start`), rather than an Agent's name for a tool. */
function isActionEntry(entry: string): boolean {
  return DOTTED_ACTION_ID.test(entry) ? findActionSpec(entry) !== undefined : parseQualifiedPluginActionId(entry) !== null;
}

/** Entries written like an Action id that no Action has. Agents' own tool names never look like this. */
export function describeUnknownToolListActions(policy: ToolPolicy): string | null {
  const unknown = (policy.allowedTools ?? []).filter(entry =>
    DOTTED_ACTION_ID.test(entry) && !entry.startsWith('mcp__') && !findActionSpec(entry));
  return unknown.length ? `The tool list names Actions Happier doesn't have: ${unknown.join(', ')}.` : null;
}

/**
 * Agents only know tool names, so a listed Action reaches them as the tools that can run it.
 * `action_execute` runs any Action; {@link isActionOpenInToolList} holds it to the listed ones.
 */
export function projectToolListForAgent<Policy extends ToolPolicy>(policy: Policy): Policy {
  // Without a closed list an Agent reads an entry as "don't ask", which must not cover every Action.
  if (policy.unlistedTools !== 'deny' || !policy.allowedTools?.some(isActionEntry)) return policy;
  return { ...policy, allowedTools: [...new Set(policy.allowedTools.flatMap(entry => isActionEntry(entry)
    ? ['action_execute', ...listToolNamesForAction(entry)].map(happierTool) : [entry]))] };
}

/** The Action a Happier tool call runs, when the list names that Action by id. */
export function isListedActionCall(list: Iterable<string>, toolName: string, input: unknown): boolean {
  const name = /^(?:mcp__happier__|happier__?)(.+)$/.exec(toolName)?.[1];
  if (!name) return false;
  const actionId = name === 'action_execute' ? readRecord(input).actionId : getEquivalentActionIdForBuiltInTool(name);
  if (typeof actionId !== 'string') return false;
  const describedActionId = readDescribedActionId(actionId, name === 'action_execute'
    ? normalizeActionExecuteInput(readRecord(input).input) : input);
  for (const entry of list) if (entry === actionId || entry === describedActionId) return true;
  return false;
}

/** Whether a closed list lets this Action run, however the Agent called it. */
export function isActionOpenInToolList(list: readonly string[], actionId: string, input: unknown): boolean {
  // Only a listed Action id opens `action_execute` beyond what the list says; other lists decide by tool name.
  if (!list.some(isActionEntry) || list.includes(actionId)) return true;
  if (['action_execute', ...listToolNamesForAction(actionId)].some(name =>
    list.some(entry => matchSessionPermissionToolIdentifier(entry, happierTool(name))?.kind === 'tool'))) return true;
  // A contributed Action's description is read before it runs.
  const describedActionId = readDescribedActionId(actionId, input);
  return describedActionId !== undefined && list.includes(describedActionId);
}

function readDescribedActionId(actionId: string, input: unknown): string | undefined {
  if (actionId !== 'action.spec.get') return undefined;
  const { id } = readRecord(input);
  return typeof id === 'string' ? id : undefined;
}

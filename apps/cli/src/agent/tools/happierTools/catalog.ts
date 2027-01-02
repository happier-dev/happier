import type { ActionId, ActionsSettingsV1 } from '@happier-dev/protocol';
import { getActionSpec, listActionSpecMcpToolBindings, listDefaultDirectMcpToolActionIds } from '@happier-dev/protocol/actions/actionSpecs';
import { lazyActionSpecArray } from '@happier-dev/protocol/actions/lazyActionSpecValue';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';

import type { HappierBuiltInToolDefinition } from './types';
import type { HappierBuiltInToolSurface } from './actionToolCatalog';
import {
  actionExecuteToolInputSchema,
  changeTitleToolInputSchema,
} from './manualToolContracts';

function buildActionBackedTools(
  surface: 'agent' | 'mcp' = 'mcp',
  include?: (id: ActionId) => boolean,
): readonly HappierBuiltInToolDefinition[] {
  const tools: HappierBuiltInToolDefinition[] = [];

  // Select by declared tool name first: only bound Actions are normalized.
  for (const [name, id] of listActionSpecMcpToolBindings()) {
    if (include && !include(id)) continue;
    const spec = getActionSpec(id);
    const binding = spec.surfaceBindings?.[surface] ?? spec.surfaceBindings?.mcp;

    const tool: HappierBuiltInToolDefinition = {
      name,
      title: spec.title,
      description: binding?.toolDescription ?? spec.description ?? spec.title,
      actionId: spec.id,
      inputSchema: binding?.toolInputSchema ?? binding?.inputSchema ?? spec.inputSchema,
      ...(spec.examples ? { examples: spec.examples } : {}),
      ...(spec.outputSchema === undefined ? {} : { outputSchema: spec.outputSchema }),
      annotations: {
        ...(spec.sideEffectClass === 'read' ? { readOnlyHint: true } : {}),
        destructiveHint: spec.safety === 'danger',
      },
    };
    // The spec derives Machine defaults from its input schema on first read. Every CLI
    // process evaluates this catalog, so reading it here would construct all Action
    // input schemas; consumers read it when they bind or project that one tool.
    Object.defineProperty(tool, 'contextualDefaults', { enumerable: true, get: () => spec.contextualDefaults });
    tools.push(tool);
  }

  return Object.freeze(tools);
}

const MANUAL_TOOLS: readonly HappierBuiltInToolDefinition[] = Object.freeze([
  {
    name: 'change_title',
    title: 'Change Chat Title',
    description: 'Change the title of the current chat session',
    inputSchema: changeTitleToolInputSchema,
  },
  {
    name: ACTION_EXECUTE_TOOL_NAME,
    title: 'Execute Action',
    description: 'Execute a Happier Action. Pass one envelope: {"actionId":"<id>","input":{<Action input fields>}}. Get the Action inputSchema with action_spec_get; its fields go directly inside input. For example: {"actionId":"discussion.post","input":{"discussionId":"<id>","content":{"v":1,"parts":[{"t":"text","text":"My reply"}]}}}. Do not put another {actionId,input} envelope inside input. For a named Action tool, pass only its Action input fields, without the envelope.',
    inputSchema: actionExecuteToolInputSchema,
  },
]);

function dedupeToolsByName(
  tools: readonly HappierBuiltInToolDefinition[],
): readonly HappierBuiltInToolDefinition[] {
  const deduped = new Map<string, HappierBuiltInToolDefinition>();
  for (const tool of tools) {
    deduped.set(tool.name, tool);
  }
  return Object.freeze([...deduped.values()]);
}

// Built on first read with the Action catalog's own lazy owner: building it at
// module evaluation built the whole Action catalog in every importing process.
export const HAPPIER_BUILT_IN_TOOLS: readonly HappierBuiltInToolDefinition[] = lazyActionSpecArray(() => dedupeToolsByName([
  ...MANUAL_TOOLS,
  ...buildActionBackedTools(),
] as const));

export const HAPPIER_BUILT_IN_TOOL_NAMES: readonly string[] = lazyActionSpecArray(() => Object.freeze(HAPPIER_BUILT_IN_TOOLS.map((tool) => tool.name)));

/** Keep catalog order, including configured and Run-required candidates. The surface filter owns admission. */
export function listBuiltInToolCandidates(
  surface: HappierBuiltInToolSurface,
  settings?: ActionsSettingsV1 | null,
  requiredDirectActionIds?: readonly ActionId[],
): readonly HappierBuiltInToolDefinition[] {
  if (surface !== 'agent' && surface !== 'mcp') return HAPPIER_BUILT_IN_TOOLS;
  const defaults = listDefaultDirectMcpToolActionIds(surface);
  const candidates = buildActionBackedTools(surface, id => defaults.includes(id)
    || settings?.actions?.[id]?.toolExposureModes?.[surface] === 'direct'
    || (surface === 'agent' && requiredDirectActionIds?.includes(id) === true));
  return dedupeToolsByName([...MANUAL_TOOLS, ...candidates]);
}

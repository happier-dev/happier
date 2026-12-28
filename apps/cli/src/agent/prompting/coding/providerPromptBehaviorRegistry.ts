import { AGENT_IDS, getAgentToolsCapability, normalizeClaudeRemoteAdvancedOptionsJson } from '@happier-dev/agents';
import type { PromptBlockV1 } from '@happier-dev/protocol';

import { trimIdent } from '@/utils/trimIdent';

const CLAUDE_ASK_USER_QUESTION_ISOLATION = trimIdent(`
  RELIABILITY RULES (IMPORTANT):
  - Tool-use sequencing is strict. If you use "AskUserQuestion", do NOT include any other tool_use in the same assistant turn. Wait for the user's answer before calling other tools.
`);

const CLAUDE_DISABLE_TODOS = trimIdent(`
  Do not create TODO items, TODO lists, or task lists in your output. If you would normally create TODOs, instead proceed with the work directly or ask the user for clarification.
`);

/** Account-level Claude advanced options can restrict the tool set, which may drop the question tool. */
function isToolInClaudeAdvancedToolSet(tool: string, advancedOptionsJson: unknown): boolean {
  let tools: unknown;
  try {
    const parsed = JSON.parse(normalizeClaudeRemoteAdvancedOptionsJson(advancedOptionsJson) || '{}') as { tools?: unknown };
    tools = parsed.tools;
  } catch {
    return true;
  }
  const names = typeof tools === 'string' && tools.trim() ? tools.split(',') : tools;
  if (!Array.isArray(names)) return true;
  return names.some((name) => typeof name === 'string' && (name.trim() === tool || name.trim() === 'default'));
}

export function isAskUserQuestionToolAvailable(args: Readonly<{
  providerId: string | null | undefined;
  settings: Record<string, unknown> | null | undefined;
}>): boolean {
  const agentId = AGENT_IDS.find((id) => id === args.providerId?.trim());
  const tool = agentId ? getAgentToolsCapability(agentId).nativeQuestionTool : undefined;
  if (!tool) return false;
  return agentId !== 'claude' || isToolInClaudeAdvancedToolSet(tool, args.settings?.claudeRemoteAdvancedOptionsJson);
}

export function resolveCodingProviderBehaviorBlocks(args: Readonly<{
  providerId: string | null | undefined;
  disableTodos?: boolean;
}>): PromptBlockV1[] {
  const providerId = typeof args.providerId === 'string' ? args.providerId.trim() : '';
  if (!providerId) return [];

  const blocks: PromptBlockV1[] = [];

  if (providerId === 'claude') {
    blocks.push({
      id: 'provider.claude.ask_user_question_isolation',
      scope: 'provider_behavior',
      text: CLAUDE_ASK_USER_QUESTION_ISOLATION,
    });
    if (args.disableTodos === true) {
      blocks.push({
        id: 'provider.claude.disable_todos',
        scope: 'provider_behavior',
        text: CLAUDE_DISABLE_TODOS,
      });
    }
  }

  return blocks;
}

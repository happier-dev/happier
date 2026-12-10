import { resolveAgentIdFromFlavor } from '@happier-dev/agents/resolveAgentIdFromFlavor';
import { resolveAgentPromptSlashCommandsRunAnywhere } from '@happier-dev/agents/runtimeInput';
import { makeHappierReplaySlashCommandsInert } from '@happier-dev/agents/sessions/replay/happierReplayPrompt';
import type { AgentId } from '@happier-dev/agents/types';

/**
 * The one transform for text Happier itself puts into a provider prompt (replay history, relayed
 * agent messages, Session references and context, system prompts, run prompts). An Agent that runs a
 * known slash command found anywhere in a prompt (agy) would otherwise run commands quoted in that
 * text; a word joiner after the slash keeps them readable but inert. The user's own typed message
 * never goes through here, so a command they type keeps its meaning.
 */
export function makeHappierAuthoredPromptTextInert(
  text: string,
  agentId: AgentId | null,
  liveCommandNames?: ReadonlyArray<unknown> | null,
): string {
  if (!text || !agentId) return text;
  return makeHappierReplaySlashCommandsInert(text, resolveAgentPromptSlashCommandsRunAnywhere(agentId, liveCommandNames));
}

/** Session-scoped form: the Session's current Agent (metadata flavor) receives the prompt, with the commands it advertised. */
export function makeHappierAuthoredPromptTextInertForSession(text: string, metadata: unknown): string {
  const record = metadata && typeof metadata === 'object' ? metadata as { flavor?: unknown; slashCommands?: unknown } : null;
  const agentId = resolveAgentIdFromFlavor(record?.flavor) ?? null;
  return makeHappierAuthoredPromptTextInert(text, agentId, Array.isArray(record?.slashCommands) ? record.slashCommands : null);
}

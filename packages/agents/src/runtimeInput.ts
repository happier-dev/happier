import { AGENTS_CORE } from './manifest.js';
import type { AgentCore, AgentId, AgentRuntimeInputConfig } from './types.js';

const UNSUPPORTED_AGENT_RUNTIME_INPUT: AgentRuntimeInputConfig = Object.freeze({
  inFlightSteerSupported: false,
  terminalPromptInjectionSupported: false,
});

export function getAgentRuntimeInputCapability(agentId: AgentId): AgentRuntimeInputConfig {
  const agent = AGENTS_CORE[agentId] as AgentCore;
  return agent.runtimeInput ?? UNSUPPORTED_AGENT_RUNTIME_INPUT;
}

export function supportsAgentInFlightSteer(agentId: AgentId): boolean {
  return getAgentRuntimeInputCapability(agentId).inFlightSteerSupported === true;
}

export function supportsAgentTerminalPromptInjection(agentId: AgentId): boolean {
  return getAgentRuntimeInputCapability(agentId).terminalPromptInjectionSupported === true;
}

/**
 * Slash commands to keep inert in Happier-authored prompt text sent to an agent that runs a known
 * command found anywhere in a prompt: its declared built-ins plus the commands the live session
 * advertised (agy also runs every installed skill by name). Empty for an agent that only runs a
 * command opening the prompt, so its text keeps its exact bytes.
 */
export function resolveAgentPromptSlashCommandsRunAnywhere(
  agentId: AgentId,
  liveCommandNames?: ReadonlyArray<unknown> | null,
): ReadonlyArray<string> {
  const declared = (AGENTS_CORE[agentId] as AgentCore).promptSlashCommandsRunAnywhere;
  if (!declared) return [];
  const live = (liveCommandNames ?? []).filter(
    (name): name is string => typeof name === 'string' && /^[\w:.-]+$/u.test(name),
  );
  return live.length > 0 ? [...new Set([...declared, ...live])] : declared;
}

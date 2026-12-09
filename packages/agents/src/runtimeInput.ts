import { getAgentCore } from './manifest.js';
import type { AgentId, AgentRuntimeInputConfig, BundledAgentId } from './types.js';

const UNSUPPORTED_AGENT_RUNTIME_INPUT: AgentRuntimeInputConfig = Object.freeze({
    inFlightSteerSupported: false,
    terminalPromptInjectionSupported: false,
});

export function getAgentRuntimeInputCapability(agentId: BundledAgentId): AgentRuntimeInputConfig;
export function getAgentRuntimeInputCapability(agentId: AgentId): AgentRuntimeInputConfig | null;
export function getAgentRuntimeInputCapability(agentId: AgentId): AgentRuntimeInputConfig | null {
    const agent = getAgentCore(agentId);
    if (agent == null) {
        return null;
    }
    return agent.runtimeInput ?? UNSUPPORTED_AGENT_RUNTIME_INPUT;
}

export function supportsAgentInFlightSteer(agentId: AgentId): boolean {
    return getAgentRuntimeInputCapability(agentId)?.inFlightSteerSupported === true;
}

export function supportsAgentTerminalPromptInjection(agentId: AgentId): boolean {
    return getAgentRuntimeInputCapability(agentId)?.terminalPromptInjectionSupported === true;
}

/**
 * Slash commands to keep inert in Happier-authored prompt text sent to an Agent that runs a known
 * command found anywhere in a prompt: its declared built-ins plus the commands the live session
 * advertised (agy also runs every installed skill by name). Empty for an Agent that only runs a
 * command opening the prompt, so its text keeps its exact bytes.
 */
export function resolveAgentPromptSlashCommandsRunAnywhere(
    agentId: AgentId,
    liveCommandNames?: ReadonlyArray<unknown> | null,
): ReadonlyArray<string> {
    const declared = getAgentCore(agentId)?.promptSlashCommandsRunAnywhere;
    if (!declared) return [];
    const live = (liveCommandNames ?? [])
        .map((name) => (typeof name === 'string' ? name.replace(/^\//u, '') : ''))
        .filter((name) => /^[\w:.-]+$/u.test(name));
    return live.length > 0 ? [...new Set([...declared, ...live])] : declared;
}

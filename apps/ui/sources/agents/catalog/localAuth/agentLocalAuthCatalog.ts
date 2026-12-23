import { areSameAgentRoutingIdentity, type BundledAgentId } from '@happier-dev/agents';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import type { AgentLocalAuthPlugin } from '@/agents/catalog/localAuth/agentLocalAuthPlugin';
import { createCatalogAgentLocalAuthPlugin } from '@/agents/catalog/localAuth/createCatalogAgentLocalAuthPlugin';
import { CANONICAL_AGENT_IDS } from '@/agents/registry/registryCore';

export const AGENT_LOCAL_AUTH_PLUGINS: readonly AgentLocalAuthPlugin[] = CANONICAL_AGENT_IDS
    .flatMap((agentId) => {
        const plugin = createCatalogAgentLocalAuthPlugin(agentId);
        return plugin ? [plugin] : [];
    });

export function getAgentLocalAuthPlugin(agentId: string | null | undefined): AgentLocalAuthPlugin | null {
    const normalized = String(agentId ?? '').trim().toLowerCase();
    if (!normalized) return null;
    return AGENT_LOCAL_AUTH_PLUGINS.find((plugin) => String(plugin.agentId ?? '').trim().toLowerCase() === normalized) ?? null;
}

const githubCliToolId = buildQualifiedPluginContributionKey({ pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: 'gh' });
const githubDeviceCodePrompt = /^! (?:First copy your one-time code: ([A-Z0-9]+-[A-Z0-9]+)|One-time code \(([A-Z0-9]+-[A-Z0-9]+)\) copied to clipboard)\r?\n/m;

// These are terminal prompts from the bundled Agents' native sign-in commands.
const deviceCodePrompts = [
    ['codex', [/^(?:2\. )?Enter this one-time code \(expires in [0-9]+ minutes\)\r?\n[ \t]*([A-Z0-9]+-[A-Z0-9]+)\r?\n/m]],
    ['copilot', [/^Enter one-time code: ([A-Z0-9]+-[A-Z0-9]+) at https:\/\/github\.com\/login\/device\r?\n/m, githubDeviceCodePrompt]],
] as const satisfies readonly (readonly [BundledAgentId, readonly RegExp[]])[];

/** Whether Happier knows how this agent's CLI prints its one-time code. */
export function canReadAgentSignInDeviceCode(agentId: string): boolean {
    return deviceCodePrompts.some(([id]) => areSameAgentRoutingIdentity(id, agentId));
}

export function readAgentSignInDeviceCode(agentId: string, preview: string): string | null {
    const prompts = agentId === githubCliToolId
        ? [githubDeviceCodePrompt]
        : deviceCodePrompts.find(([id]) => areSameAgentRoutingIdentity(id, agentId))?.[1];
    if (!prompts) return null;
    const text = preview.replace(/\u001b\[[0-9;]*m/g, '');
    for (const prompt of prompts) {
        const match = prompt.exec(text);
        if (match) return match[1] ?? match[2] ?? null;
    }
    return null;
}

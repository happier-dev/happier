import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { readCurrentProjectedAgentCapabilities } from '@/agents/backendCatalog/currentAgentCapabilities';
import {
    buildResumeCapabilityOptionsFromUiState,
    type AgentPluginSettingsSnapshot,
} from '@/agents/registry/registryUiBehavior';
import type { ResumeCapabilityOptions } from '@/agents/runtime/resumeCapabilities';
import type { Settings } from '@/sync/domains/settings/settings';
import type { AcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';

export const RESUME_AGENT_PROJECTION_SECTIONS = ['agentsById'] as const;

export function buildResumeCapabilityOptions(input: Readonly<{
    agentId?: string | null;
    settings?: Pick<Settings, 'backendEnabledByTargetKey'> | null;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    acpCatalog?: AcpCatalogSnapshot | null;
    projection?: PluginProjectionV2 | null;
}>): ResumeCapabilityOptions {
    const { agentId, settings, pluginSettings, acpCatalog, projection } = input;
    const externalSessions = agentId ? projection?.agentsById[agentId]?.externalSessions : undefined;
    return {
        ...(settings ? buildResumeCapabilityOptionsFromUiState({ settings, pluginSettings, results: undefined }) : {}),
        acpCatalogSnapshot: acpCatalog?.stale === false ? acpCatalog.catalog : undefined,
        linkedSessionCurrentAgent: externalSessions ? {
            identity: externalSessions.agent,
            sourceKinds: externalSessions.sources.map((source) => source.sourceKind),
        } : null,
        // A ready projection can answer that this Agent is absent.
        currentAgentCapabilities: projection ? readCurrentProjectedAgentCapabilities({ projection, agentId }) : undefined,
    };
}

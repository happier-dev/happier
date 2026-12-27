import type { AgentCoreConfig } from '@/agents/registry/registryCore';
import { buildCatalogProviderCliUiConfig } from '@/agents/providers/shared/buildCatalogProviderCliUiConfig';
import { buildAgentConnectedServicesUiConfig } from '@/agents/registry/buildAgentConnectedServicesUiConfig';
import { buildAgentLocalControlUiConfig } from '@/agents/registry/buildAgentLocalControlUiConfig';
import { buildAgentResumeUiConfig } from '@/agents/registry/buildAgentResumeUiConfig';
import { buildAgentSessionStorageUiConfig } from '@/agents/registry/buildAgentSessionStorageUiConfig';
import { buildAgentToolsUiConfig } from '@/agents/registry/buildAgentToolsUiConfig';
import { getAgentModelConfig, getAgentSessionModesKind } from '@happier-dev/agents';

export const GOOSE_CORE: AgentCoreConfig = {
    id: 'goose',
    displayNameKey: 'agentInput.agent.goose',
    subtitleKey: 'profiles.aiBackend.gooseSubtitleExperimental',
    permissionModeI18nPrefix: 'agentInput.codexPermissionMode',
    availability: { experimental: true },
    connectedServices: buildAgentConnectedServicesUiConfig({ agentId: 'goose' }),
    uiConnectedService: { serviceId: null, label: 'goose', connectRoute: null },
    flavorAliases: [],
    cli: buildCatalogProviderCliUiConfig('goose'),
    permissions: { modeGroup: 'codexLike', promptProtocol: 'codexDecision' },
    sessionModes: { kind: getAgentSessionModesKind('goose') },
    model: getAgentModelConfig('goose'),
    resume: buildAgentResumeUiConfig({
        agentId: 'goose',
        uiVendorResumeIdLabelKey: 'sessionInfo.gooseSessionId',
        uiVendorResumeIdCopiedKey: 'sessionInfo.gooseSessionIdCopied',
    }),
    localControl: buildAgentLocalControlUiConfig({ agentId: 'goose' }),
    toolRendering: { hideUnknownToolsByDefault: false },
    tools: buildAgentToolsUiConfig({ agentId: 'goose' }),
    sessionStorage: buildAgentSessionStorageUiConfig({ agentId: 'goose' }),
    ui: { agentPickerIconName: 'code-slash-outline', cliGlyphScale: 1, profileCompatibilityGlyphScale: 1 },
};

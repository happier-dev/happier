import { AcpBackendDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { describe, expect, it } from 'vitest';
import { readVoiceProviderSettingsConfig } from '@/sync/domains/settings/voiceSettings';
import { settingsParse } from '@/sync/domains/settings/settings';
import { EMPTY_MACHINE_AGENTS } from '@/agents/machineAgents/machineAgentInventoryStore';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { resolveLocalVoiceAdapterSettingsFromVoice } from '@/voice/local/localVoiceSettings';
import { selectVoiceProviderOption } from '@/voice/registry/providerSelection';
import { resolveVoiceProviderAvailability } from './resolveVoiceProviderAvailability';
import {
    projectVoiceConversationAgentSelection, projectVoiceConversationReadiness,
    projectVoiceProviderConnectionSettings, readVoiceProviderConnectionSelection,
} from './projectVoiceConversationReadiness';

import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';

function inputs(settings: ReturnType<typeof settingsParse>) {
    return { registry: createDefaultVoiceProviderRegistry(), settings, connectedPurposes: null, platform: 'web' as const,
        availability: resolveVoiceProviderAvailability({ happierVoiceSupported: true, platformOs: 'web' }),
        happierVoiceSupported: true, executionMachineId: 'machine-1', executionMachineSelectedId: 'machine-1',
        executionMachineOnline: true, executionMachineSelectionKind: 'resolved' as const,
        voiceAgentAvailability: 'available' as const,
        agentSelection: projectVoiceConversationAgentSelection({ voice: settings.voice, presentation: 'gallery', localAdapter: resolveLocalVoiceAdapterSettingsFromVoice(settings.voice),
            backendEnabledByTargetKey: settings.backendEnabledByTargetKey, rememberedAgent: { lastUsedAgent: 'claude' } }),
        observedAgents: EMPTY_MACHINE_AGENTS, agentContext: { serverId: 'server-1', machineId: 'machine-1' },
        connectedServices: { accountProfileConnectedServicesV2: [], labelsByKey: {}, accountGroupsEnabled: false } };
}

describe('shared conversation readiness composition', () => {
    it('uses the initialized selected Run over unobserved Agent inventory, and rejects a different Home', () => {
        const settings = settingsParse({ voice: { providerId: 'local_conversation', providers: {
            local_conversation: { schemaVersion: 1, config: { conversationMode: 'agent',
                agent: { agentSource: 'agent', agentId: 'claude' } } },
        } } });
        const input = inputs(settings);
        expect(input.agentSelection.selectedAgent).not.toBeNull();
        expect(projectVoiceConversationReadiness({ ...input, presentation: 'gallery' }).localFacts.thinkReadiness.code).toBe('runtime_unknown');
        const activeRuntime = { serverId: 'server-1', machineId: 'machine-1', ready: true,
            backendTarget: { kind: 'builtInAgent' as const, agentId: 'claude' } };
        const ready = projectVoiceConversationReadiness({ ...input, presentation: 'gallery',
            agentContext: { ...input.agentContext, activeRuntime } });
        expect(ready.localFacts.thinkReadiness.status).toBe('ready');
        expect(ready.localFacts.thinkReadiness.selectedAgent?.title).toBeTruthy();
        expect(projectVoiceConversationReadiness({ ...input, presentation: 'inspection',
            agentContext: { ...input.agentContext, activeRuntime: { ...activeRuntime, serverId: 'different-home' } },
        }).localFacts.thinkReadiness.code).toBe('runtime_unknown');
    });

    it('reports the missing exact Voice Agent even when another Custom ACP command is available', () => {
        const settings = settingsParse({ voice: { providerId: 'local_conversation', providers: {
            local_conversation: { schemaVersion: 1, config: { conversationMode: 'agent',
                agent: { agentSource: 'agent', agentId: 'deleted-command',
                    agentTargetKey: 'backend:deleted-command:configured:deleted-command' } } },
        } } });
        const sibling = AcpBackendDefinitionV1Schema.parse({
            id: 'other-command', name: 'other-command', title: 'Other command',
            launch: { kind: 'command', command: 'review', args: [] }, createdAt: 1, updatedAt: 1,
        });
        const input = {
            ...inputs(settings),
            agentSelection: projectVoiceConversationAgentSelection({
                voice: settings.voice, presentation: 'gallery',
                localAdapter: resolveLocalVoiceAdapterSettingsFromVoice(settings.voice),
                backendEnabledByTargetKey: settings.backendEnabledByTargetKey, rememberedAgent: { lastUsedAgent: null },
                acpCatalogSnapshot: { status: 'ready', revision: 3, record: { v: 1, definitions: [sibling] } },
            }),
        };
        const gallery = projectVoiceConversationReadiness({ ...input, presentation: 'gallery' });
        const expected = { code: 'voice_agent_selection_unavailable',
            reasonKey: 'settingsVoice.local.machineErrors.agent_selection_unavailable' };
        expect(gallery.localFacts.thinkReadiness).toMatchObject(expected);
        expect(gallery.selectedProviderReadiness).toMatchObject(expected);
        expect(projectVoiceConversationReadiness({ ...input, presentation: 'inspection' }).readiness).toMatchObject(expected);
    });

    it.each(['available', 'server_disabled'] as const)('reports a signed-out Codex Live probe despite a connected profile (%s)', (voiceAgentAvailability) => {
        const settings = settingsParse({ voice: {
            providerId: 'happier.agent.codex/realtime-codex',
            providers: { 'happier.agent.codex/realtime-codex': { schemaVersion: 2, config: {
                globalConnectedServices: { v: 1, bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'codex-profile' },
                } },
            } } },
        } });
        const base = inputs(settings);
        const input = {
            ...base, voiceAgentAvailability,
            connectedServices: { ...base.connectedServices, accountProfileConnectedServicesV2: [
                { serviceId: 'openai-codex', profiles: [{ profileId: 'codex-profile', status: 'connected', kind: 'oauth' }] },
            ] },
            passiveRealtimeSetupResult: { v: 1, status: 'authentication_required' },
        } satisfies Omit<Parameters<typeof projectVoiceConversationReadiness>[0], 'presentation'>;
        expect(projectVoiceConversationReadiness({ ...input, presentation: 'gallery' }).checkedProviderReadiness?.code).toBe('credential_missing');
        expect(projectVoiceConversationReadiness({ ...input, presentation: 'inspection' }).readiness.code).toBe('credential_missing');
    });

    it('reports the deleted custom OpenAI connection in gallery and inspection', () => {
        const base = inputs(settingsParse({}));
        const entry = base.registry.list().find(candidate => candidate.selectionOptions?.some(option => option.modeId === 'custom'
            && candidate.selectionOptions?.some(peer => peer.modeId === 'byo')))!;
        const option = entry.selectionOptions!.find(candidate => candidate.modeId === 'custom')!;
        const selected = selectVoiceProviderOption(base.settings.voice, base.registry, entry.providerId, option.id)!;
        const provider = selected.providers[entry.providerId]!;
        const voice = { ...selected, providers: { ...selected.providers, [entry.providerId]: {
            ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, providerConnectionId: 'deleted-connection' },
        } } };
        const providerConnection = readVoiceProviderConnectionSelection(entry, readVoiceProviderSettingsConfig(voice, entry.providerId));
        const input = { ...inputs({ ...base.settings, voice }),
            providerConnectionSettings: projectVoiceProviderConnectionSettings(providerConnection, DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1) };
        const expected = { status: 'needs_setup', code: 'settings_missing_required_setting', recoveryAction: 'open_provider_settings' };
        const gallery = projectVoiceConversationReadiness({ ...input, presentation: 'gallery' });
        expect.soft(gallery.selectedProviderReadiness).toMatchObject(expected);
        expect.soft(gallery.checkedProviderReadiness).toMatchObject(expected);
        expect(projectVoiceConversationReadiness({ ...input, presentation: 'inspection' }).readiness).toMatchObject(expected);
    });

    it('preserves the hosted-disabled outcome in gallery and semantic inspection', () => {
        const base = inputs(settingsParse({}));
        const entry = base.registry.list().find(candidate => candidate.selectionOptions?.some(option => option.modeId === 'happier'))!;
        const option = entry.selectionOptions!.find(candidate => candidate.modeId === 'happier')!;
        const voice = selectVoiceProviderOption(base.settings.voice, base.registry, entry.providerId, option.id)!;
        const settings = { ...base.settings, voice };
        const input = { ...inputs(settings), happierVoiceSupported: false,
            hostedVoiceUnavailableCause: 'hosted_voice_unconfigured' as const,
            availability: resolveVoiceProviderAvailability({ happierVoiceSupported: false, platformOs: 'web' }) };
        const gallery = projectVoiceConversationReadiness({ ...input, presentation: 'gallery' });
        const semantic = projectVoiceConversationReadiness({ ...input, presentation: 'inspection' });
        expect(gallery.selectedProviderReadiness).toMatchObject({ status: 'unavailable', code: 'hosted_voice_unconfigured' });
        expect(gallery.checkedProviderReadiness).toEqual(gallery.selectedProviderReadiness);
        expect(semantic.readiness).toEqual(gallery.selectedProviderReadiness);
        const enabled = projectVoiceConversationReadiness({ ...inputs(settings), presentation: 'gallery' });
        expect(enabled.checkedProviderReadiness?.code).not.toBe('hosted_voice_unconfigured');
    });
});

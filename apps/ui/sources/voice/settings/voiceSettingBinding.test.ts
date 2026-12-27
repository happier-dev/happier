import { describe, expect, it } from 'vitest';
import { settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { readLocalConversationVoiceSettings, readLocalDirectVoiceSettings, voiceSettingsParse, writeLocalDirectVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { SETTING_VALUE_UNAVAILABLE } from '@/components/settings/catalog/settingDeclarations';
import { voiceAgentSelectionBinding, voiceCustomAgentBinding, voiceLocalConversationBinding, voiceSettingBinding } from './voiceSettingBinding';
import { voiceMemoryRestoreBinding } from './memoryRestore';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { projectVoiceAgentRunnerSelection } from './voiceAgentRunnerSelection';
import { updateVoiceRoleModelChoice } from './roleModelChoice';
import { rebaseVoiceSettingsEdit } from './voiceSettingsEdit';

describe('Voice nested declaration mutations', () => {
    it.each(['chat', 'commit'] as const)('keeps the other imported role when changing only %s', role => {
        const agentTargetKey = 'agent:happier.agent.opencode/opencode';
        const chat = { agentTargetKey, providerConnectionId: 'voice-openai-compatible-chat', modelId: 'imported-chat' };
        const commit = { ...chat, modelId: 'imported-commit' };
        const voice = voiceSettingsParse({ providerId: 'local_conversation', providers: {
            local_conversation: { schemaVersion: 1, config: { agent: {
                agentSource: 'agent', agentId: 'opencode', agentTargetKey,
                providerChat: { status: 'configured', chat, commit },
            } } },
        } });
        const choice = { ...chat, modelId: 'replacement' };
        const edited = updateVoiceRoleModelChoice(voice, role, { source: 'custom', model: choice });
        if (!edited) throw new Error('Expected the model edit to be admitted');
        const current = voiceSettingsParse(JSON.parse(JSON.stringify({ ...voice, assistantLanguage: 'fr' })));
        const saved = rebaseVoiceSettingsEdit(current, voice, edited);
        const reopened = voiceSettingsParse(JSON.parse(JSON.stringify(saved)));
        const agent = readLocalConversationVoiceSettings(reopened).agent;
        const expectedChat = role === 'chat' ? choice : chat;
        const expectedCommit = role === 'commit' ? choice : commit;
        expect(reopened.assistantLanguage).toBe('fr');
        expect(projectVoiceAgentRunnerSelection(agent).modelSelection).toMatchObject({ ref: expectedChat });
        expect(agent).toMatchObject({
            commitModelSource: 'custom', commitModelId: expectedCommit.modelId, commitModelSelection: expectedCommit,
        });
    });

    it.each(['catalog', 'custom'] as const)('launches with a fixed Voice Agent after a %s declaration edit', async kind => {
        const voice = voiceSettingsParse({ providerId: 'local_conversation', providers: {
            local_conversation: { schemaVersion: 1, config: { agent: {
                agentSource: 'session', agentId: 'codex', chatModelSource: 'custom', chatModelId: 'saved-model',
            } } },
        } });
        const settings = { ...settingsDefaults, voice };
        const claude = {
            agentId: 'claude', backendTargetKey: 'agent:happier.agent.claude/claude',
            identity: null, projectionGeneration: null, isBuiltIn: true,
        };
        const next = kind === 'custom' ? voiceCustomAgentBinding.mutate(settings, 'codex')
            : (await voiceAgentSelectionBinding.prepare?.(settings, claude.backendTargetKey, {
                readAgentCatalog: async () => ({ entries: [claude], isCurrent: () => true }),
            }))?.(settings);
        if (!next) throw new Error('Expected the Agent edit to be admitted');
        const agent = readLocalConversationVoiceSettings(voiceSettingsParse(JSON.parse(JSON.stringify(next.voice)))).agent;
        const chosen = kind === 'custom' ? 'codex' : 'claude';
        expect(agent).toMatchObject({ agentSource: 'agent', agentId: chosen,
            chatModelId: kind === 'custom' ? 'saved-model' : 'default' });
        expect(projectVoiceAgentRunnerSelection(agent, 'agent:happier.agent.codex/codex').agentTarget).toMatchObject({
            kind: 'agent', identity: { pluginId: `happier.agent.${chosen}`, localId: chosen },
        });
    });
    it.each(['custom', 'chat', 'commit'] as const)('preserves the retained Chat source when a %s edit cannot admit its imported models', field => {
        const settings = settingsParse({ voice: { providerId: 'local_conversation', adapters: { local_conversation: {
            conversationMode: 'agent', agent: { backend: 'openai_compat', agentSource: 'agent', agentId: 'opencode',
                openaiCompat: { chatBaseUrl: 'https://legacy-chat.test/v1', chatApiKey: null,
                    chatModel: 'legacy-chat', commitModel: 'legacy-commit' } },
        } } } });
        const binding = field === 'custom' ? voiceCustomAgentBinding : voiceLocalConversationBinding(`agent.${field}ModelId`);
        if (!('kind' in binding) || binding.kind !== 'owner') throw new Error('Expected the Voice field owner');
        expect(binding.mutate(settings, 'claude')).toBeNull();
    });
    it('rejects compound JSON at scalar declaration mutation boundaries', () => {
        for (const binding of [voiceSettingBinding('privacy.shareRecentMessages'), voiceLocalConversationBinding('tts.localNeural.speed')]) {
            if (!('kind' in binding) || binding.kind !== 'owner') throw new Error('Expected a scalar preference owner');
            expect(binding.parse({ enabled: false })).toEqual({ success: false });
            expect(binding.mutate(settingsDefaults, { enabled: false })).toBeNull();
        }
        expect(settingsDefaults.voice.privacy.shareRecentMessages).toBe(true);
    });
    it('changes reply language independently from recognition, output voice and Dictation', () => {
        const binding = voiceSettingBinding('assistantLanguage');
        if (!('kind' in binding) || binding.kind !== 'owner') throw new Error('Expected the reply-language owner');
        const parsed = binding.parse('fr');
        expect(parsed.success).toBe(true);
        if (!parsed.success) return;
        const settings = { ...settingsDefaults, voice: { ...settingsDefaults.voice, providerId: 'local_direct' } };
        const next = binding.mutate(settings, parsed.value);
        expect(next?.voice?.assistantLanguage).toBe('fr');
        expect(next?.voice?.dictation).toEqual(settingsDefaults.voice.dictation);
        expect(next?.voice?.providers).toEqual(settingsDefaults.voice.providers);
        expect(binding.parse(null)).toEqual({ success: true, value: null });
    });
    it('edits the selected direct-session speech settings rather than another adapter', () => {
        const directVoice = { ...settingsDefaults.voice, providerId: 'local_direct' as const };
        const voice = voiceSettingsParse(writeLocalDirectVoiceSettings(directVoice, { ...readLocalDirectVoiceSettings(directVoice),
            tts: { ...readLocalDirectVoiceSettings(directVoice).tts, localNeural: {
                ...readLocalDirectVoiceSettings(directVoice).tts.localNeural, speed: 1,
            } },
        }));
        const binding = voiceLocalConversationBinding('tts.localNeural.speed');
        if (!('kind' in binding) || binding.kind !== 'owner') throw new Error('Expected the domain owner binding');
        const settings = { ...settingsDefaults, voice };
        expect(binding.read(settings)).toBe(1);
        const parsed = binding.parse(0.8);
        expect(parsed.success).toBe(true);
        if (!parsed.success) return;
        const next = binding.mutate(settings, parsed.value);
        expect(next?.voice && readLocalConversationVoiceSettings(next.voice).tts.localNeural.speed).toBe(0.8);
        expect(next?.voice?.providers.local_direct).toEqual(voice.providers.local_direct);
        expect(binding.parse(3).success).toBe(false);
    });
    it('applies the Dictation engine and binding mode together without changing Conversations', () => {
        const binding = voiceSettingBinding('dictation.stt.provider');
        if (!('kind' in binding) || binding.kind !== 'owner') throw new Error('Expected the domain owner binding');
        const initial = { ...settingsDefaults, voice: { ...settingsDefaults.voice, dictation: {
            ...settingsDefaults.voice.dictation, sttBinding: 'same_as_local' as const,
        } } };
        const explicit = binding.mutate(initial, 'device');
        expect(explicit).toMatchObject({ voice: { providerId: initial.voice.providerId, dictation: { sttBinding: 'explicit', stt: { provider: 'device' } } } });
        const linked = binding.parse('same_as_local');
        expect(linked.success).toBe(true);
        if (linked.success) expect(binding.mutate(initial, linked.value)).toMatchObject({ voice: { dictation: { sttBinding: 'same_as_local' } } });
        // Speech processed outside the person's devices is chosen only once they accepted that.
        expect(binding.mutate(initial, 'hosted')).toBeNull();
        const accepted = { ...initial, voice: acceptHostedVoiceProcessing(initial.voice) };
        expect(binding.mutate(accepted, 'hosted')).toMatchObject({ voice: { dictation: { sttBinding: 'hosted' } } });
        const model = voiceSettingBinding('dictation.stt.localNeural.execution');
        expect(model.mutate(initial, 'daemon')).toBeNull();
        const source = voiceSettingBinding('dictation.sttBinding');
        expect(source.mutate(initial, 'hosted')).toBeNull();
        expect(source.mutate(accepted, 'hosted')?.voice.dictation).toMatchObject({ sttBinding: 'hosted' });
        expect(source.mutate(initial, 'explicit')?.voice.providers).toEqual(initial.voice.providers);
    });
    it('selects the published service and billing option as one explicit choice', () => {
        const binding = voiceSettingBinding('providerId');
        if (!('kind' in binding) || binding.kind !== 'owner') throw new Error('Expected the domain owner binding');
        const choice = JSON.stringify({ providerId: 'happier.voice.elevenlabs/realtime-elevenlabs', optionId: 'byo' });
        const parsed = binding.parse(choice);
        expect(parsed.success).toBe(true);
        if (!parsed.success) return;
        expect(binding.mutate(settingsDefaults, parsed.value)).toBeNull();
        const accepted = { ...settingsDefaults, voice: acceptHostedVoiceProcessing(settingsDefaults.voice) };
        expect(binding.mutate(accepted, parsed.value)).toMatchObject({ voice: {
            providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
            providers: { 'happier.voice.elevenlabs/realtime-elevenlabs': { config: { billingMode: 'byo' } } },
        } });
    });
    it('refuses to replace opaque newer local-conversation settings with readable defaults', () => {
        const settings = { ...settingsDefaults, voice: { ...settingsDefaults.voice, providers: {
            ...settingsDefaults.voice.providers,
            local_conversation: { schemaVersion: 99, config: { retained: true } },
        } } };
        const field = voiceLocalConversationBinding('handsFree.enabled');
        if (!('kind' in field) || field.kind !== 'owner') throw new Error('Expected the domain owner binding');
        expect(field.read(settings)).toBe(SETTING_VALUE_UNAVAILABLE);
        expect(field.mutate(settings, true)).toBeNull();
        if (!('kind' in voiceMemoryRestoreBinding) || voiceMemoryRestoreBinding.kind !== 'owner') throw new Error('Expected the memory owner binding');
        expect(voiceMemoryRestoreBinding.read(settings)).toBe(SETTING_VALUE_UNAVAILABLE);
        expect(voiceMemoryRestoreBinding.mutate(settings, 'recent_messages')).toBeNull();
        expect(settings.voice.providers.local_conversation).toEqual({ schemaVersion: 99, config: { retained: true } });
    });
    it('refuses Agent preparation against the same opaque local-conversation envelope', async () => {
        const settings = { ...settingsDefaults, voice: { ...settingsDefaults.voice, providers: {
            ...settingsDefaults.voice.providers,
            local_conversation: { schemaVersion: 99, config: { retained: true } },
        } } };
        if (!('kind' in voiceAgentSelectionBinding) || voiceAgentSelectionBinding.kind !== 'owner') throw new Error('Expected the domain owner binding');
        expect(voiceAgentSelectionBinding.read(settings)).toBe(SETTING_VALUE_UNAVAILABLE);
        expect(await voiceAgentSelectionBinding.prepare?.(settings, 'codex', {})).toBeNull();
    });
});

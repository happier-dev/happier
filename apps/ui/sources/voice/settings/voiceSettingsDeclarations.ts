import { builtInSettingUiDeclaration, defineSettingsPage, settingsHosts, type SettingRef, type SettingsPageDeclaration } from '@/components/settings/catalog/settingDeclarations';
import { voiceConversationsModeBinding, voiceAgentEffortBinding, voiceSettingBinding, voiceGreetingBinding, voiceLocalConversationBinding, voiceAgentSelectionBinding, voiceAgentConnectedServicesBinding, voiceCustomAgentBinding, voiceConversationLanguageBinding, voiceShareDefaultBinding, voiceExecutionMachineBinding } from './voiceSettingBinding';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import type { VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { projectConversationLanguagePreference } from './language/conversationLanguage';
import { voiceMemoryRestoreBinding } from './memoryRestore';
import { voiceDiagnosticsCaptureBinding } from '@/voice/diagnostics/diagnosticsSettings';
import { voiceSettingsOperation } from './voiceSettingsOperation';

/** Search, public Actions and the rendered root control use the same selected consumer fact. */
export function resolveVoiceConversationLanguageSetting(voice: VoiceSettings, registry: VoiceProviderRegistry): SettingRef {
    const preference = projectConversationLanguagePreference(voice, registry);
    const base = VOICE_CONVERSATIONS_SETTINGS.settings.assistantLanguage;
    const labels = builtInSettingUiDeclaration(base.anchor, preference.kind);
    const entry = voice.providerId ? registry.get(voice.providerId) : null;
    return {
        ...base,
        titleKey: labels.titleKey,
        descriptionKey: labels.descriptionKey,
        keywordKeys: labels.keywordKeys,
        ...(entry && entry.source.kind !== 'built_in' && entry.kind === 'voice.conversation-provider.v1' && entry.declaration
            ? { contribution: { pluginId: entry.pluginId, localId: entry.declaration.id } } : {}),
        storage: preference.kind === 'unavailable' ? undefined : voiceConversationLanguageBinding(registry, voice),
    };
}

export function projectVoiceSettingsPageDeclarations(declarations: readonly SettingsPageDeclaration[], voice: VoiceSettings, registry: VoiceProviderRegistry): readonly SettingsPageDeclaration[] {
    const setting = resolveVoiceConversationLanguageSetting(voice, registry);
    return declarations.map((page) => page.pageId === 'voiceConversations'
        ? { ...page, settings: { ...page.settings, assistantLanguage: setting,
            spokenReplies: { ...page.settings.spokenReplies!, storage: voiceSettingBinding('spokenReplies', voice) } } } : page);
}

/**
 * The searchable settings of the Voice intent pages. Rows render their labels from these
 * declarations, including conditional rows. Search reveals their section without changing the
 * selected service; the section explains any missing prerequisite.
 */
export const VOICE_DICTATION_SETTINGS = defineSettingsPage({
    pageId: 'voiceDictation',
    sections: {
        dictation: {
            titleKey: 'settingsVoice.dictation.title',
            settings: {
                provider: { storage: voiceSettingBinding('dictation.stt.provider') },
                sttBinding: { storage: voiceSettingBinding('dictation.sttBinding') },
                language: { storage: voiceSettingBinding('dictation.language') },
                sttAssetId: { storage: voiceSettingBinding('dictation.stt.localNeural.assetId') },
                sttExecution: { storage: voiceSettingBinding('dictation.stt.localNeural.execution') },
                executionMachine: { storage: voiceExecutionMachineBinding },
                sttPrepareModel: {  operation: voiceSettingsOperation('stt_prepare', 'dictation') },
                sttCancelPrepare: { operation: voiceSettingsOperation('stt_cancel', 'dictation') },
                sttRemoveModel: {  operation: voiceSettingsOperation('stt_remove', 'dictation') },
                sttUpdateModel: { operation: voiceSettingsOperation('stt_update', 'dictation') },
                readiness: {  operation: voiceSettingsOperation('readiness_inspect', 'dictation') },
            },
        },
    },
});

export const VOICE_CONVERSATIONS_SETTINGS = defineSettingsPage({
    pageId: 'voiceConversations',
    sections: {
        provider: {
            titleKey: 'settingsVoice.providerSectionTitle',
            settings: {
                provider: { storage: voiceSettingBinding('providerId') },
                mode: { storage: voiceConversationsModeBinding },
                personaId: { storage: voiceSettingBinding('personaId') },
                greeting: { storage: voiceGreetingBinding },
            },
        },
        start: {
            settings: {
                rootSessionPolicy: { storage: voiceLocalConversationBinding('agent.rootSessionPolicy') },
            },
        },
        duringConversation: {
            titleKey: 'settingsVoice.pages.conversations.duringConversationTitle',
            settings: {
                waitingSound: { storage: voiceSettingBinding('audibleWaitingCue') },
                spokenReplies: { storage: voiceSettingBinding('spokenReplies') },
                canApproveRequests: { storage: voiceSettingBinding('canApproveRequests') },
            },
        },
        sharing: {
            titleKey: 'settingsVoice.visual.sharingTitle',
            settings: {
                summonShare: { storage: voiceShareDefaultBinding('summonShare') },
                defaultAccess: { storage: voiceShareDefaultBinding('defaultAccess') },
                pointOnScreen: { storage: voiceShareDefaultBinding('pointOnScreenEnabled'), host: settingsHosts.macTauriDesktop },
            },
        },
        observation: {
            titleKey: 'settingsVoice.visual.observationTitle',
            settings: {
                observationMode: { storage: voiceSettingBinding('visual.observationMode') },
            },
        },
        language: {
            titleKey: 'settingsVoice.languageTitle',
            settings: {
                assistantLanguage: { storage: voiceSettingBinding('assistantLanguage') },
            },
        },
        local: {
            titleKey: 'settingsVoice.pages.conversations.thinkTitle',
            settings: {
                conversationMode: { storage: voiceLocalConversationBinding('conversationMode') },
                transcriptDelivery: { storage: voiceLocalConversationBinding('transcriptDelivery') },
                executionMachine: { storage: voiceExecutionMachineBinding },
                handsFree: { storage: voiceLocalConversationBinding('handsFree.enabled') },
                silenceMs: { storage: voiceLocalConversationBinding('handsFree.endpointing.silenceMs') },
                minSpeechMs: { storage: voiceLocalConversationBinding('handsFree.endpointing.minSpeechMs') },
                sttProvider: { storage: voiceLocalConversationBinding('stt.provider') },
                sttAssetId: { storage: voiceLocalConversationBinding('stt.localNeural.assetId') },
                sttLanguage: { storage: voiceLocalConversationBinding('stt.localNeural.language') },
                sttExecution: { storage: voiceLocalConversationBinding('stt.localNeural.execution') },
                sttPrepareModel: {  operation: voiceSettingsOperation('stt_prepare') },
                sttCancelPrepare: { operation: voiceSettingsOperation('stt_cancel') },
                sttRemoveModel: {  operation: voiceSettingsOperation('stt_remove') },
                sttUpdateModel: { operation: voiceSettingsOperation('stt_update') },
                ttsProvider: { storage: voiceLocalConversationBinding('tts.provider') },
                bargeInEnabled: { storage: voiceLocalConversationBinding('tts.bargeInEnabled') },
                ttsAssetId: { storage: voiceLocalConversationBinding('tts.localNeural.assetId') },
                ttsVoiceId: { storage: voiceLocalConversationBinding('tts.localNeural.voiceId') },
                ttsSpeed: { storage: voiceLocalConversationBinding('tts.localNeural.speed') },
                ttsExecution: { storage: voiceLocalConversationBinding('tts.localNeural.execution') },
                ttsPrepareModel: {  operation: voiceSettingsOperation('tts_prepare') },
                ttsCancelPrepare: { operation: voiceSettingsOperation('tts_cancel') },
                ttsRemoveModel: {  operation: voiceSettingsOperation('tts_remove') },
                ttsUpdateModel: { operation: voiceSettingsOperation('tts_update') },
                ttsPreview: { operation: voiceSettingsOperation('tts_preview') },
                ttsPreviewStop: { operation: voiceSettingsOperation('tts_preview_stop') },
                ttsCatalog: { operation: voiceSettingsOperation('tts_catalog') },
                ttsCatalogRetry: { operation: voiceSettingsOperation('tts_catalog_retry') },
                testTts: {   operation: voiceSettingsOperation('tts_test') },
                readiness: {  operation: voiceSettingsOperation('readiness_inspect') },
                agentSource: { storage: voiceLocalConversationBinding('agent.agentSource') },
                agent: { storage: voiceAgentSelectionBinding },
                connectedServices: { storage: voiceAgentConnectedServicesBinding },
                effort: { storage: voiceAgentEffortBinding },
                customAgent: { storage: voiceCustomAgentBinding },
                permissionIntent: { storage: voiceLocalConversationBinding('agent.permissionIntent') },
                chatModelSource: { storage: voiceLocalConversationBinding('agent.chatModelSource') },
                chatModelId: { storage: voiceLocalConversationBinding('agent.chatModelId') },
                commitModelSource: { storage: voiceLocalConversationBinding('agent.commitModelSource') },
                commitModelId: { storage: voiceLocalConversationBinding('agent.commitModelId') },
                verbosity: { storage: voiceLocalConversationBinding('agent.verbosity') },
            },
        },
        agentLifecycle: {
            titleKey: 'settingsVoice.pages.conversations.advancedAgentTitle',
            settings: {
                stayInVoiceHome: { storage: voiceLocalConversationBinding('agent.stayInVoiceHome') },
                teleportEnabled: { storage: voiceLocalConversationBinding('agent.teleportEnabled') },
                idleTtlSeconds: { storage: voiceLocalConversationBinding('agent.idleTtlSeconds') },
                prewarmOnConnect: { storage: voiceLocalConversationBinding('agent.prewarmOnConnect') },
                commitIsolation: { storage: voiceLocalConversationBinding('agent.commitIsolation') },
            },
        },
        streaming: {
            titleKey: 'settingsVoice.local.conversation.streaming.enableTitle',
            settings: {
                streamingEnabled: { storage: voiceLocalConversationBinding('streaming.enabled') },
                streamingTtsEnabled: { storage: voiceLocalConversationBinding('streaming.ttsEnabled') },
                ttsChunkChars: { storage: voiceLocalConversationBinding('streaming.ttsChunkChars') },
            },
        },
    },
});

export const VOICE_PRIVACY_SETTINGS = defineSettingsPage({
    pageId: 'voicePrivacy',
    sections: {
        contextSharing: {
            titleKey: 'settingsVoice.pages.privacy.startTitle',
            settings: {
                currentUiContextMode: { storage: voiceSettingBinding('privacy.currentUiContextMode') },
                shareSessionSummary: { storage: voiceSettingBinding('privacy.shareSessionSummary') },
                shareRecentMessages: { storage: voiceSettingBinding('privacy.shareRecentMessages') },
                recentMessagesCount: { storage: voiceSettingBinding('privacy.recentMessagesCount') },
                shareToolNames: { storage: voiceSettingBinding('privacy.shareToolNames') },
                shareToolArgs: { storage: voiceSettingBinding('privacy.shareToolArgs') },
                shareFilePaths: { storage: voiceSettingBinding('privacy.shareFilePaths') },
                sharePermissionRequests: { storage: voiceSettingBinding('privacy.sharePermissionRequests') },
                shareDeviceInventory: { storage: voiceSettingBinding('privacy.shareDeviceInventory') },
            },
        },
        // Moved from Advanced (plan §4.5): ongoing snippets are what the service reads while you talk.
        updates: {
            titleKey: 'settingsVoice.pages.privacy.liveTitle',
            settings: {
                activeSession: { storage: voiceSettingBinding('ui.updates.activeSession') },
                otherSessions: { storage: voiceSettingBinding('ui.updates.otherSessions') },
                snippetsMaxMessages: { storage: voiceSettingBinding('ui.updates.snippetsMaxMessages') },
                includeUserMessagesInSnippets: { storage: voiceSettingBinding('ui.updates.includeUserMessagesInSnippets') },
                otherSessionsSnippetsMode: { storage: voiceSettingBinding('ui.updates.otherSessionsSnippetsMode') },
            },
        },
        // Voice agent memory (plan §4.5): remembering, how it is restored, and the Forget operation.
        memory: {
            titleKey: 'settingsVoice.pages.privacy.memoryTitle',
            settings: {
                rememberPastConversations: { storage: voiceLocalConversationBinding('agent.transcript.persistenceMode') },
                restoreMemoryBy: { storage: voiceMemoryRestoreBinding },
                fallbackToReplay: { storage: voiceLocalConversationBinding('agent.providerResume.fallbackToReplay') },
                restoreMessagesCount: { storage: voiceLocalConversationBinding('agent.replay.recentMessagesCount') },
                forgetVoiceAgentMemory: {   operation: voiceSettingsOperation('memory_forget') },
            },
        },
        history: {
            titleKey: 'settingsVoice.history.sectionTitle',
            settings: {
                voiceHistory: { operation: voiceSettingsOperation('history_inspect') },
                privacyPolicy: { operation: voiceSettingsOperation('privacy_policy_open') },
            },
        },
        diagnostics: {
            titleKey: 'settingsVoice.diagnostics.title',
            settings: {
                diagnosticsEnabled: { storage: voiceSettingBinding('diagnostics.enabled'), operation: voiceSettingsOperation('diagnostics_enabled') },
                diagnosticsSttInput: { storage: voiceDiagnosticsCaptureBinding('captureSttInput') },
                diagnosticsTtsOutput: { storage: voiceDiagnosticsCaptureBinding('captureTtsOutput') },
                diagnosticsLocation: {  operation: voiceSettingsOperation('diagnostics_inspect') },
                diagnosticsRetention: {},
                diagnosticsBackupPolicy: {},
                diagnosticsExport: {  operation: voiceSettingsOperation('diagnostics_export') },
                diagnosticsCleanup: {   operation: voiceSettingsOperation('diagnostics_cleanup') },
                diagnosticsDelete: {   operation: voiceSettingsOperation('diagnostics_delete') },
                diagnosticsSessionOptOut: {  operation: voiceSettingsOperation('diagnostics_session_opt_out') },
                diagnosticsRetryShutdown: {  operation: voiceSettingsOperation('diagnostics_retry_shutdown') },
            },
        },
    },
});

export const VOICE_ADVANCED_SETTINGS = defineSettingsPage({
    pageId: 'voiceAdvanced',
    sections: {
        input: {
            titleKey: 'voicePresence.howYouTalk',
            settings: {
                holdToTalk: {},
                shortcutEnabled: { host: settingsHosts.ios },
            },
        },
        surface: {
            titleKey: 'settingsVoice.pages.advanced.onScreenTitle',
            settings: {
                activityFeedEnabled: { storage: voiceSettingBinding('ui.activityFeedEnabled') },
                activityFeedAutoExpandOnStart: { storage: voiceSettingBinding('ui.activityFeedAutoExpandOnStart') },
                presenceContainer: {},
                scopeDefault: { storage: voiceSettingBinding('ui.scopeDefault') },
            },
        },
        // Moved from the local conversation sections (plan §4.5): one plain request timeout.
        connection: {
            titleKey: 'settingsVoice.pages.advanced.connectionTitle',
            settings: {
                executionMachine: { storage: voiceExecutionMachineBinding },
                networkTimeoutMs: { storage: voiceLocalConversationBinding('networkTimeoutMs') },
            },
        },
        models: {
            titleKey: 'settingsVoice.pages.advanced.speechModelsTitle',
            settings: {
                speechModels: {  operation: voiceSettingsOperation('models_inspect') },
                installSpeechModel: {  operation: voiceSettingsOperation('model_install') },
                cancelSpeechModel: { operation: voiceSettingsOperation('model_cancel') },
                removeSpeechModel: {  operation: voiceSettingsOperation('model_remove') },
                defaultSpeechModel: {  operation: voiceSettingsOperation('model_default') },
            },
        },
    },
});

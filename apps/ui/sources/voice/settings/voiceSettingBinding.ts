import type { Settings } from '@/sync/domains/settings/settings';
import { SETTING_VALUE_UNAVAILABLE } from '@/components/settings/catalog/settingDeclarations';
import { resolveVoiceVisualPreferences, voiceSettingsOwner, VOICE_DEFAULT_ACCESS_CHOICES, VOICE_SUMMON_SHARE_CHOICES, VOICE_VISUAL_DEFAULTS, writeVoiceVisualDeviceChoice } from '@/sync/domains/settings/voiceSettings';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { captureConversationLanguagePreferenceOwner } from './language/conversationLanguage';
import { createVoiceSettingBindingsV1 } from '@happier-dev/protocol/voice/settings/voiceSettingBindings';
import type { VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import type { SettingStorageBinding } from '@/components/settings/catalog/settingDeclarations';
import { rebaseVoiceSettingsEdit } from './voiceSettingsEdit';
import { resolveLocalNeuralExecutionPolicy } from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import { acceptHostedVoiceProcessing, needsHostedVoiceProcessingAcceptance } from '@happier-dev/protocol/voice/settings/providerSelection';
import { resolveVoiceAdapterSurfaceCapabilities } from '@/voice/session/voiceAdapterRegistry';
import { confirmHostedVoiceSettingWrite } from './confirmHostedVoiceDisclosure';

const registry = createDefaultVoiceProviderRegistry();

/** The mounted editor's one compound edit uses the same admitted Account CAS as field Actions. */
export const voiceSettingsEditBinding = {
    scope: 'account', kind: 'owner', access: 'read_write',
    read: () => null,
    parse: value => value === null ? { success: true, value: null } : { success: false },
    mutate: () => null,
    prepare: async (settings, _value, services, context) => {
        const edit = services.voiceSettingsEdit;
        if (!edit) return null;
        const proposed = rebaseVoiceSettingsEdit(settings.voice, edit.before, edit.next);
        const required = needsHostedVoiceProcessingAcceptance(settings.voice, proposed, registry);
        const accepted = required && await confirmHostedVoiceSettingWrite(context);
        if (required && !accepted) return null;
        return settings => {
            if (context?.signal?.aborted || context?.isCurrent() === false) return null;
            if (edit.before.assistantLanguage !== edit.next.assistantLanguage && !edit.isLanguageOwnerCurrent(settings.voice)) {
                throw new Error('voice_settings_provider_changed');
            }
            const voice = rebaseVoiceSettingsEdit(settings.voice, edit.before, edit.next);
            if (!needsHostedVoiceProcessingAcceptance(settings.voice, voice, registry)) return { voice };
            return accepted ? { voice: acceptHostedVoiceProcessing(voice) } : null;
        };
    },
} satisfies SettingStorageBinding;

export const { voiceConversationsModeBinding, voiceAgentEffortBinding, voiceServiceChoiceBinding, voiceConversationLanguageBinding, voiceSettingBinding, readSpokenRepliesSetting, voiceLocalConversationBinding, voiceGreetingBinding, voiceAgentSelectionBinding, voiceAgentConnectedServicesBinding, voiceCustomAgentBinding, updateVoiceConversationLanguagePreference, updateVoiceLocalConversationSetting,
 voiceMemoryRestoreBinding, resolveVoiceMemoryRestoreChoice, applyVoiceMemoryRestoreChoice, voiceExecutionMachineBinding, voiceDiagnosticsCaptureBinding } = createVoiceSettingBindingsV1<Settings>({
 owner: voiceSettingsOwner, registry, unavailableValue: SETTING_VALUE_UNAVAILABLE,
 confirmHostedProcessing: confirmHostedVoiceSettingWrite,
 readSpokenRepliesTextSupport: voice => {
     const capabilities = voice.providerId ? resolveVoiceAdapterSurfaceCapabilities(voice.providerId, voice) : null;
     return capabilities === null ? undefined : capabilities.textReplies === true;
 },
 resolveDictationNeuralExecution: requestedExecution => resolveLocalNeuralExecutionPolicy({ requestedExecution }).preferredExecution,
 captureLanguageOwner: (providerId, capturedRegistry) => captureConversationLanguagePreferenceOwner(providerId, capturedRegistry as VoiceProviderRegistry),
});
const VOICE_VISUAL_DEVICE_CHOICES = {
    summonShare: VOICE_SUMMON_SHARE_CHOICES,
    defaultAccess: VOICE_DEFAULT_ACCESS_CHOICES,
    pointOnScreenEnabled: [false, true],
} as const;

/** A sharing choice applies on this device for the admitted Home and Account. */
export function voiceShareDefaultBinding(field: keyof typeof VOICE_VISUAL_DEVICE_CHOICES) {
    const allowedValues = VOICE_VISUAL_DEVICE_CHOICES[field];
    return {
        scope: 'local', kind: 'localOwner', access: 'read_write', requiresAccountScope: true,
        allowedValues,
        resetValue: field === 'pointOnScreenEnabled' ? false : VOICE_VISUAL_DEFAULTS[field],
        read: async (_local, context) => {
            if (!context?.accountScope) return SETTING_VALUE_UNAVAILABLE;
            const account = await context.readSettings?.();
            return resolveVoiceVisualPreferences(context.accountScope, account?.voice.visual ?? VOICE_VISUAL_DEFAULTS)[field];
        },
        parse: value => {
            const parsed = allowedValues.find(option => option === value);
            return parsed === undefined ? { success: false } : { success: true, value: parsed };
        },
        commit: (_local, value, _writeLocal, context) => {
            if (!context?.accountScope || context.signal?.aborted || !context.isCurrent()) return SETTING_VALUE_UNAVAILABLE;
            if (!writeVoiceVisualDeviceChoice(context.accountScope, field, value)) return SETTING_VALUE_UNAVAILABLE;
        },
    } satisfies SettingStorageBinding;
}
export type { LocalConversationPreferencePath } from '@happier-dev/protocol/voice/settings/voiceSettingBindings';

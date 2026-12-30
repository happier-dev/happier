import { projectNativeJsonValueForTransport } from '../../json/strictJsonValue.js';
import { ProviderBoundModelRefSchema } from '../../providers/selection/v1.js';
import { TeamCredentialProviderModelSelectionV1Schema } from '../../teams/credentials/resourceV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { resolveVoiceProviderLanguagePreference } from '../../plugins/contributions/voiceProviders.js';
import { SettingsDeclarationValueV1Schema } from '../../actions/settingsDeclarationActionFamily.js';
import type { SettingDomainValueV1 } from '../../actions/settings/settingsOwnerActions.js';
import { readVoiceObservationMode, readVoiceSpokenRepliesPreference, VOICE_EFFECTIVE_OBSERVATION_MODE_CHOICES,
    VOICE_SPOKEN_REPLIES_CHOICES, type VoiceSettings, type VoiceSettingsOwner, type VoiceLocalConversationSettings } from './voiceSettings.js';
import { voiceDictationSttBindings } from './dictation.js';
import { VoiceAgentConnectedServicesSchema, VoiceAgentEffortSchema, VoiceLocalConversationSchema } from './localConversation.js';
import { applyVoiceWelcomeSelection, resolveVoiceWelcomeSelection } from './welcome.js';
import { applyVoiceAgentSelectionV1, resolveVoiceAgentCatalogSelectionV1, type VoiceAgentCatalogEntryV1 } from './voiceAgentSelection.js';
import { applyVoiceConversationsMode, applyVoiceDictationEngineChoice, projectVoiceProviderSelectionRows, resolveVoiceConversationsMode, selectVoiceProviderOption, voiceConversationsModes } from './providerSelection.js';
import { acceptHostedVoiceProcessing, needsHostedVoiceProcessingAcceptance } from './providerSelection.js';
import { projectVoiceProviderSettings, type VoiceSettingsRegistry as VoiceProviderRegistry } from './providerRegistry.js';
import { projectConversationLanguagePreference, updateConversationLanguagePreference } from './conversationLanguage.js';
import type { VoiceSpeechDiagnosticsSettingsV1 } from '../diagnostics.js';
import { happierVoicePersonas } from '../hostedVoice.js';
import type { ActionExecutorContext } from '../../actions/executor/types.js';

export const VoiceMemoryRestoreChoiceSchema = z.enum(['recent_messages', 'summary_plus_recent', 'provider_resume']);
export type VoiceMemoryRestoreChoice = z.infer<typeof VoiceMemoryRestoreChoiceSchema>;
type CaptureDirection = 'captureSttInput' | 'captureTtsOutput';
const executionMachineChoiceSchema = z.string().check(z.trim(), z.minLength(1));
export function applyVoiceExecutionMachineChoice(voice: VoiceSettings, choice: string): VoiceSettings {
    const machineId = executionMachineChoiceSchema.parse(choice);
    return { ...voice, executionMachine: machineId === 'auto' ? { mode: 'auto', machineId: null }
        : { ...voice.executionMachine, mode: 'fixed', machineId } };
}
export function applyVoiceDiagnosticsCaptureDirection(diagnostics: VoiceSpeechDiagnosticsSettingsV1,
    direction: CaptureDirection, enabled: boolean): VoiceSpeechDiagnosticsSettingsV1 {
    const next = { ...diagnostics, [direction]: enabled };
    return next.captureSttInput || next.captureTtsOutput ? next : { ...next, enabled: false, consentVersion: null };
}

export type VoiceScalarValueV1 = Extract<SettingDomainValueV1, string | number | boolean | null>;
export type VoiceSettingsPreparationContextV1 = Readonly<{ signal?: AbortSignal; isCurrent(): boolean; actionContext?: ActionExecutorContext }>;
export type VoiceSettingsMutationServicesV1<T> = Readonly<{
 readAgentCatalog?: (settings: T, selectedValue?: string) => Promise<Readonly<{ entries: readonly VoiceAgentCatalogEntryV1[]; isCurrent(settings: T): boolean }> | null>;
 /** Released Chat imports need the host's Provider/Saved Secret owners before selecting an Agent. */
 prepareLegacyAgentSelection?: (settings: T, selectedValue: string, context?: VoiceSettingsPreparationContextV1) => Promise<((settings: T) => Readonly<{ voice: VoiceSettings }> | null) | null>;
}>;
export type VoiceSettingBindingV1<T extends { voice: VoiceSettings }> = Readonly<{
 scope: 'account'; kind: 'owner'; access: 'read_write' | 'read_only' | 'sensitive'; allowedValues?: readonly VoiceScalarValueV1[];
 read(settings: T): unknown;
 parse(value: unknown): Readonly<{success: true; value: SettingDomainValueV1}> | Readonly<{success: false}>;
 mutate(settings: T, value: SettingDomainValueV1): Readonly<{voice: VoiceSettings}> | null;
 prepare?: (settings: T, value: SettingDomainValueV1, services: VoiceSettingsMutationServicesV1<T>, context?: VoiceSettingsPreparationContextV1) => Promise<((settings: T) => Readonly<{voice: VoiceSettings}> | null) | null>;
}>;
function parseSettingScalarValue(value: unknown) {
 const parsed=SettingsDeclarationValueV1Schema.safeParse(value);
 return parsed.success && (parsed.data === null || typeof parsed.data !== 'object') ? { success: true as const, value: parsed.data } : { success: false as const };
}

type ScalarPaths<T> = {
    [K in keyof T & string]: T[K] extends string | number | boolean | null | undefined ? K
        : T[K] extends Readonly<Record<string, unknown>> ? `${K}.${ScalarPaths<T[K]>}` : never;
}[keyof T & string];
// Each device keeps its own sharing defaults; the Account fields only give it a first value.
type VoicePreferencePath = Exclude<ScalarPaths<Omit<VoiceSettings, 'providers' | 'credentialBindings'>>, 'visual.summonShare' | 'visual.defaultAccess'>;
export type LocalConversationPreferencePath = Exclude<ScalarPaths<VoiceLocalConversationSettings>,
    | 'agent.agentId' | 'agent.agentTargetKey'
    | 'agent.agentIdentity.pluginId' | 'agent.agentIdentity.localId' | `agent.connectedServices.${string}`>;

export function createVoiceSettingBindingsV1<T extends {voice: VoiceSettings}>(input: Readonly<{
 owner: VoiceSettingsOwner; registry: VoiceProviderRegistry; unavailableValue: unknown;
 captureLanguageOwner?: (providerId: string | null, registry: VoiceProviderRegistry) => ((voice: VoiceSettings) => boolean);
 readSpokenRepliesTextSupport?: (voice: VoiceSettings) => boolean | undefined;
 resolveDictationNeuralExecution?: (requested: VoiceSettings['dictation']['stt']['localNeural']['execution']) => 'device' | 'daemon';
 confirmHostedProcessing?: (context: VoiceSettingsPreparationContextV1 | undefined) => Promise<boolean>;
}>) {
 const { owner, registry: choiceRegistry, unavailableValue: SETTING_VALUE_UNAVAILABLE } = input;
 const { CanonicalVoiceSettingsSchema, readVoiceProviderSettingsConfig, readLocalConversationVoiceSettings, writeLocalConversationVoiceSettings } = owner;
 const captureLanguageOwner = input.captureLanguageOwner ?? ((providerId, registry) => {
   const entry = providerId ? registry.get(providerId) : null;
   return (voice: VoiceSettings) => providerId !== null && voice.providerId === providerId && registry.get(providerId) === entry;
 });
const serviceChoiceSchema = z.strictObject({ providerId: z.string().check(z.minLength(1)), optionId: z.string().check(z.minLength(1)) });
const voiceGreetingChoiceSchema = z.enum(['off', 'immediate', 'on_first_turn']);

function withHostedProcessingDisclosure(binding: VoiceSettingBindingV1<T>): VoiceSettingBindingV1<T> {
    const apply = (settings: T, value: SettingDomainValueV1, accepted: boolean) => {
        const next = binding.mutate(settings, value);
        if (!next || !needsHostedVoiceProcessingAcceptance(settings.voice, next.voice, choiceRegistry)) return next;
        return accepted ? { voice: acceptHostedVoiceProcessing(next.voice) } : null;
    };
    return {
        ...binding,
        mutate: (settings, value) => apply(settings, value, false),
        prepare: async (settings, value, _services, context) => {
            const next = binding.mutate(settings, value);
            if (!next) return null;
            const required = needsHostedVoiceProcessingAcceptance(settings.voice, next.voice, choiceRegistry);
            const accepted = required && await input.confirmHostedProcessing?.(context) === true;
            if (required && !accepted) return null;
            return latest => context?.signal?.aborted || context?.isCurrent() === false ? null : apply(latest, value, accepted);
        },
    };
}

function decodeServiceChoice(value: unknown) {
    if (typeof value !== 'string') return null;
    try {
        const parsed = serviceChoiceSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : null;
    } catch { return null; }
}

/** The selected service and its published billing/mode option are one choice. */
const voiceServiceChoiceBinding = withHostedProcessingDisclosure({
    scope: 'account', kind: 'owner', access: 'read_write',
    read: (settings) => {
        if (settings.voice.providerId === null) return null;
        const selected = projectVoiceProviderSelectionRows(settings.voice, choiceRegistry).find((row) => row.selected);
        return selected ? JSON.stringify({ providerId: selected.providerId, optionId: selected.optionId }) : SETTING_VALUE_UNAVAILABLE;
    },
    parse: (value) => {
        if (value === null) return { success: true, value: null };
        const choice = decodeServiceChoice(value);
        const entry = choice && choiceRegistry.get(choice.providerId);
        return choice && entry?.kind === 'voice.conversation-provider.v1'
            && entry.selectionOptions?.some((option) => option.id === choice.optionId)
            ? { success: true, value: JSON.stringify(choice) } : { success: false };
    },
    mutate: (settings, value) => {
        if (value === null) return { voice: { ...settings.voice, providerId: null } };
        const choice = decodeServiceChoice(value);
        const voice = choice && selectVoiceProviderOption(settings.voice, choiceRegistry, choice.providerId, choice.optionId);
        return voice ? { voice } : null;
    },
});



function object(value: unknown): Readonly<Record<string, unknown>> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}

function readPath(value: unknown, path: readonly string[]): unknown {
    return path.reduce((current, segment) => object(current)[segment], value);
}

function replacePath(value: unknown, path: readonly string[], next: unknown): unknown {
    const [key, ...rest] = path;
    if (!key) return next;
    const current = object(value);
    return { ...current, [key]: replacePath(current[key], rest, next) };
}

function unwrap(schema: z.core.$ZodType): z.core.$ZodType {
    if (schema instanceof z.ZodMiniDefault || schema instanceof z.ZodMiniPrefault) return unwrap(schema._zod.def.innerType);
    if (schema instanceof z.ZodMiniCatch) return unwrap(schema._zod.def.innerType);
    if (schema instanceof z.ZodMiniPipe) return unwrap(schema._zod.def.out);
    return schema;
}

function schemaAtPath(root: z.core.$ZodType, segments: readonly string[]): z.core.$ZodType {
    let schema = root;
    for (const segment of segments) {
        const parent = unwrap(schema);
        if (!(parent instanceof z.ZodMiniObject) || !parent.shape[segment]) throw new Error(`Unknown Voice preference: ${segments.join('.')}`);
        schema = parent.shape[segment];
    }
    return unwrap(schema);
}

function parseScalar(schema: z.core.$ZodType, value: unknown) {
    const parsed = z.safeParse(schema, value);
    return parsed.success ? parseSettingScalarValue(parsed.data) : { success: false as const };
}

/** The shared root preference is writable only by a consumer that declares its meaning. */
function updateVoiceConversationLanguagePreference(voice: VoiceSettings, value: VoiceScalarValueV1, registry: VoiceProviderRegistry): VoiceSettings | null {
    const parsed = parseScalar(schemaAtPath(CanonicalVoiceSettingsSchema, ['assistantLanguage']), value);
    return parsed.success && (parsed.value === null || typeof parsed.value === 'string')
        ? updateConversationLanguagePreference(voice, parsed.value, registry) : null;
}

function voiceConversationLanguageBinding(registry: VoiceProviderRegistry = choiceRegistry, capturedVoice?: VoiceSettings): VoiceSettingBindingV1<T> {
    const capturedPreference = capturedVoice && projectConversationLanguagePreference(capturedVoice, registry);
    const mutate = (settings: T, value: SettingDomainValueV1) => {
        const parsed = parseScalar(schemaAtPath(CanonicalVoiceSettingsSchema, ['assistantLanguage']), value);
        const voice = parsed.success && updateVoiceConversationLanguagePreference(settings.voice, parsed.value, registry);
        return voice ? { voice } : null;
    };
    return {
        scope: 'account', kind: 'owner', access: 'read_write',
        read: (settings) => {
            const preference = projectConversationLanguagePreference(settings.voice, registry);
            if (preference.kind === 'unavailable') return SETTING_VALUE_UNAVAILABLE;
            if (preference.kind !== 'single_language') return settings.voice.assistantLanguage;
            const language = resolveVoiceProviderLanguagePreference(settings.voice.assistantLanguage, preference.supportedLanguageCodes);
            return settings.voice.assistantLanguage !== null && language === null ? SETTING_VALUE_UNAVAILABLE : language;
        },
        parse: (value) => {
            const parsed = parseScalar(schemaAtPath(CanonicalVoiceSettingsSchema, ['assistantLanguage']), value);
            if (!parsed.success || capturedPreference?.kind === 'unavailable') return { success: false };
            if (capturedPreference?.kind !== 'single_language') return parsed;
            if (parsed.value !== null && typeof parsed.value !== 'string') return { success: false };
            const language = resolveVoiceProviderLanguagePreference(parsed.value, capturedPreference.supportedLanguageCodes);
            return parsed.value !== null && language === null ? { success: false } : { success: true, value: language };
        },
        mutate,
        prepare: async (settings, value, _services, context) => {
            if (capturedVoice && capturedVoice.providerId !== settings.voice.providerId) return null;
            if (!mutate(settings, value)) return null;
            const ownerIsCurrent = captureLanguageOwner(settings.voice.providerId, registry);
            return (latest) => !context?.signal?.aborted && context?.isCurrent() !== false
                && ownerIsCurrent(latest.voice)
                ? mutate(latest, value) : null;
        },
    };
}

/** Paths are admitted by typed declarations, never accepted from an Action input. */
const conversationsModeSchema = z.nullable(z.enum(voiceConversationsModes));
const voiceConversationsModeBinding = withHostedProcessingDisclosure({
    scope: 'account', kind: 'owner', access: 'read_write', allowedValues: [...voiceConversationsModes, null],
    read: settings => resolveVoiceConversationsMode(settings.voice, choiceRegistry),
    parse: value => parseScalar(conversationsModeSchema, value),
    mutate: (settings, value) => {
        const mode = conversationsModeSchema.safeParse(value);
        if (!mode.success) return null;
        if (mode.data === null) return voiceServiceChoiceBinding.mutate(settings, null);
        const voice = applyVoiceConversationsMode(settings.voice, choiceRegistry, mode.data);
        return voice ? { voice } : null;
    },
});
const voiceAgentEffortBinding: VoiceSettingBindingV1<T> = {
    scope: 'account', kind: 'owner', access: 'read_write',
    read: settings => readLocalConversationVoiceSettings(settings.voice).agent.sessionConfigOptionOverrides ?? null,
    parse: value => {
        const parsed = VoiceAgentEffortSchema.safeParse(value);
        return parsed.success ? { success: true, value: projectNativeJsonValueForTransport(parsed.data ?? null) } : { success: false };
    },
    mutate: (settings, value) => {
        const parsed = VoiceAgentEffortSchema.safeParse(value);
        if (!parsed.success || !canReplaceLocalConversationAgent(settings.voice)) return null;
        const config = readLocalConversationVoiceSettings(settings.voice);
        return { voice: writeLocalConversationVoiceSettings(settings.voice, {
            ...config, agent: { ...config.agent, sessionConfigOptionOverrides: parsed.data ?? null },
        }) };
    },
};

function readSpokenRepliesSetting(voice: VoiceSettings) {
    const readTextSupport = input.readSpokenRepliesTextSupport ?? ((voice: VoiceSettings) => {
        const entry = voice.providerId ? choiceRegistry.get(voice.providerId) : null;
        return entry?.declaration?.kind === 'conversation'
            && projectVoiceProviderSettings(entry, voice.providers[entry.providerId] ?? null)?.status === 'ready'
            ? entry.declaration.capabilities.turn.textReplies === true : undefined;
    });
    const readOnly = readTextSupport(voice) === false;
    return {
        readOnly,
        value: readOnly ? 'always' as const : readVoiceSpokenRepliesPreference(voice, owner),
        choices: readOnly ? ['always'] as const : VOICE_SPOKEN_REPLIES_CHOICES,
    };
}

function voiceSettingBinding(path: VoicePreferencePath, selection?: VoiceSettings): VoiceSettingBindingV1<T> {
    if (path === 'spokenReplies') {
        const schema = z.enum(VOICE_SPOKEN_REPLIES_CHOICES);
        const selected = selection ? readSpokenRepliesSetting(selection) : null;
        return {
            scope: 'account', kind: 'owner', access: selected?.readOnly ? 'read_only' : 'read_write',
            allowedValues: selected?.choices ?? VOICE_SPOKEN_REPLIES_CHOICES,
            read: settings => readSpokenRepliesSetting(settings.voice).value,
            parse: value => parseScalar(schema, value),
            mutate: (settings, value) => {
                const parsed = schema.safeParse(value);
                if (!parsed.success || readSpokenRepliesSetting(settings.voice).readOnly) return null;
                return { voice: { ...settings.voice, spokenReplies: parsed.data } };
            },
        };
    }
    if (path === 'visual.observationMode') {
        const schema = z.enum(VOICE_EFFECTIVE_OBSERVATION_MODE_CHOICES);
        return {
            scope: 'account', kind: 'owner', access: 'read_write', allowedValues: VOICE_EFFECTIVE_OBSERVATION_MODE_CHOICES,
            read: settings => readVoiceObservationMode(settings.voice.visual.observationMode),
            parse: value => parseScalar(schema, value),
            mutate: (settings, value) => {
                const parsed = schema.safeParse(value);
                return parsed.success ? { voice: { ...settings.voice, visual: { ...settings.voice.visual, observationMode: parsed.data } } } : null;
            },
        };
    }
    if (path === 'providerId') return voiceServiceChoiceBinding;
    if (path === 'assistantLanguage') return voiceConversationLanguageBinding();
    if (path === 'dictation.sttBinding') {
        const schema = z.enum(voiceDictationSttBindings);
        return withHostedProcessingDisclosure({
            scope: 'account', kind: 'owner', access: 'read_write', allowedValues: voiceDictationSttBindings,
            read: settings => settings.voice.dictation.sttBinding,
            parse: value => parseScalar(schema, value),
            mutate: (settings, value) => {
                const parsed = schema.safeParse(value);
                if (!parsed.success) return null;
                const choice = parsed.data === 'explicit' ? settings.voice.dictation.stt.provider : parsed.data;
                const voice = applyVoiceDictationEngineChoice(settings.voice, choiceRegistry, choice,
                    input.resolveDictationNeuralExecution?.(settings.voice.dictation.stt.localNeural.execution));
                return voice ? { voice } : null;
            },
        });
    }
    if (path === 'dictation.stt.provider') return withHostedProcessingDisclosure({
        scope: 'account', kind: 'owner', access: 'read_write',
        read: (settings) => settings.voice.dictation.sttBinding === 'explicit' ? settings.voice.dictation.stt.provider : settings.voice.dictation.sttBinding,
        parse: (value) => {
            if (typeof value !== 'string') return { success: false };
            const entry = choiceRegistry.get(value);
            return value === 'same_as_local' || value === 'hosted' || entry?.kind === 'voice.speech-engine.v1' && entry.roles.includes('dictation_stt')
                ? { success: true, value } : { success: false };
        },
        mutate: (settings, value) => {
            const voice = typeof value === 'string' && applyVoiceDictationEngineChoice(settings.voice, choiceRegistry, value,
                input.resolveDictationNeuralExecution?.(settings.voice.dictation.stt.localNeural.execution));
            return voice ? { voice } : null;
        },
    });
    if (path.startsWith('dictation.stt.')) {
        const local = voiceLocalConversationBinding(path.slice('dictation.'.length) as LocalConversationPreferencePath);
        if (!('kind' in local) || local.kind !== 'owner') throw new Error('Expected the local speech owner');
        const segments = path.split('.');
        const valueSchema = schemaAtPath(CanonicalVoiceSettingsSchema, segments);
        return {
            scope: 'account', kind: 'owner', access: 'read_write',
            read: (settings) => settings.voice.dictation.sttBinding === 'same_as_local' ? local.read(settings) : readPath(settings.voice, segments),
            parse: (value) => parseScalar(valueSchema, value),
            mutate: (settings, value) => {
                const parsed = parseScalar(valueSchema, value);
                return parsed.success && settings.voice.dictation.sttBinding === 'explicit'
                    ? { voice: replacePath(settings.voice, segments, parsed.value) as VoiceSettings } : null;
            },
        };
    }
    const segments = path.split('.');
    const valueSchema = schemaAtPath(CanonicalVoiceSettingsSchema, segments);
    return {
        scope: 'account', kind: 'owner', access: 'read_write',
        ...(path === 'personaId' ? { allowedValues: Object.keys(happierVoicePersonas) } : {}),
        read: (settings) => readPath(settings.voice, segments),
        parse: (value) => parseScalar(valueSchema, value),
        mutate: (settings, value) => {
            const parsed = parseScalar(valueSchema, value);
            return parsed.success ? { voice: replacePath(settings.voice, segments, parsed.value) as VoiceSettings } : null;
        },
    };
}



function canEditLocalConversation(voice: VoiceSettings): boolean {
    return !voice.providers.local_conversation || readVoiceProviderSettingsConfig(voice, 'local_conversation') !== null;
}

function canReplaceLocalConversationAgent(voice: VoiceSettings): boolean {
    const chat = readLocalConversationVoiceSettings(voice).agent.providerChat;
    return canEditLocalConversation(voice) && chat?.status !== 'migration_required' && chat?.status !== 'needs_selection';
}

/** Rendered controls and declaration Actions apply the same admitted field to the same adapter. */
function updateVoiceLocalConversationSetting(
    voice: VoiceSettings, path: LocalConversationPreferencePath, value: VoiceScalarValueV1,
): VoiceSettings | null {
    const segments = path.split('.');
    const parsed = parseScalar(schemaAtPath(VoiceLocalConversationSchema, segments), value);
    if (!canEditLocalConversation(voice) || !parsed.success) return null;
    const next = replacePath(readLocalConversationVoiceSettings(voice), segments, parsed.value) as VoiceLocalConversationSettings;
    if (path === 'conversationMode' && next.conversationMode === 'agent' && next.agent.agentSource !== 'agent') {
        return writeLocalConversationVoiceSettings(voice, { ...next, agent: { ...next.agent, agentSource: 'agent' } });
    }
    if (path === 'agent.chatModelId' || path === 'agent.commitModelId') {
        const role = path === 'agent.chatModelId' ? 'chat' : 'commit';
        return updateVoiceRoleModelChoice(voice, role, { source: next.agent[`${role}ModelSource`], model: parsed.value });
    }
    return writeLocalConversationVoiceSettings(voice, next);
}

/** One role choice includes its source and exact model/credential identity. */
function voiceRoleModelChoiceSchema(role: 'chat' | 'commit') {
    const sourceSchema = schemaAtPath(VoiceLocalConversationSchema, ['agent', `${role}ModelSource`]);
    return z.strictObject({
        source: z.string(),
        model: z.union([z.string(), z.null(), ProviderBoundModelRefSchema, TeamCredentialProviderModelSelectionV1Schema]),
    }).check(z.refine(choice => z.safeParse(sourceSchema, choice.source).success));
}
function updateVoiceRoleModelChoice(voice: VoiceSettings, role: 'chat' | 'commit', value: unknown): VoiceSettings | null {
    const parsed = voiceRoleModelChoiceSchema(role).safeParse(value);
    if (!parsed.success || !canReplaceLocalConversationAgent(voice)) return null;
    const cfg = readLocalConversationVoiceSettings(voice);
    const { source, model } = parsed.data;
    const otherRole = role === 'chat' ? 'commit' : 'chat';
    // A choice the other role already has of its own stays; only an imported one moves over.
    const imported = cfg.agent.providerChat?.status === 'configured' && !cfg.agent[`${otherRole}ModelSelection`]
        ? cfg.agent.providerChat[otherRole] : null;
    return writeLocalConversationVoiceSettings(voice, { ...cfg, agent: { ...cfg.agent,
        ...(imported ? {
            [`${otherRole}ModelSource`]: 'custom',
            [`${otherRole}ModelId`]: imported.modelId,
            [`${otherRole}ModelSelection`]: imported,
        } : {}),
        [`${role}ModelSource`]: source,
        [`${role}ModelId`]: typeof model === 'string' ? model : model?.modelId ?? 'default',
        [`${role}ModelSelection`]: typeof model === 'string' ? null : model,
        providerChat: null,
    } });
}
function voiceRoleModelBinding(role: 'chat' | 'commit'): VoiceSettingBindingV1<T> {
    return {
        scope: 'account', kind: 'owner', access: 'read_write',
        read: settings => {
            if (!canEditLocalConversation(settings.voice)) return SETTING_VALUE_UNAVAILABLE;
            const agent = readLocalConversationVoiceSettings(settings.voice).agent;
            return { source: agent[`${role}ModelSource`],
                model: agent[`${role}ModelSelection`] ?? (agent[`${role}ModelId`] === 'default' ? null : agent[`${role}ModelId`]) };
        },
        // Retain scalar model-id callers; compound inputs are the full picker operation.
        parse: value => {
            if (typeof value === 'string') return { success: true, value };
            const parsed = voiceRoleModelChoiceSchema(role).safeParse(value);
            return parsed.success ? { success: true, value: projectNativeJsonValueForTransport(parsed.data) } : { success: false };
        },
        mutate: (settings, value) => {
            const voice = typeof value === 'string'
                ? updateVoiceLocalConversationSetting(settings.voice, `agent.${role}ModelId`, value)
                : updateVoiceRoleModelChoice(settings.voice, role, value);
            return voice ? { voice } : null;
        },
    };
}

function voiceLocalConversationBinding(path: LocalConversationPreferencePath): VoiceSettingBindingV1<T> {
    if (path === 'agent.chatModelId') return voiceRoleModelBinding('chat');
    if (path === 'agent.commitModelId') return voiceRoleModelBinding('commit');
    const segments = path.split('.');
    const valueSchema = schemaAtPath(VoiceLocalConversationSchema, segments);
    return {
        scope: 'account', kind: 'owner', access: 'read_write',
        read: (settings) => canEditLocalConversation(settings.voice)
            ? readPath(readLocalConversationVoiceSettings(settings.voice), segments) : SETTING_VALUE_UNAVAILABLE,
        parse: (value) => parseScalar(valueSchema, value),
        mutate: (settings, value) => {
            const parsed = parseScalar(valueSchema, value);
            const voice = parsed.success && updateVoiceLocalConversationSetting(settings.voice, path, parsed.value);
            return voice ? { voice } : null;
        },
    };
}

const voiceAgentConnectedServicesBinding: VoiceSettingBindingV1<T> = {
    scope: 'account', kind: 'owner', access: 'read_write',
    read: settings => canEditLocalConversation(settings.voice)
        ? readLocalConversationVoiceSettings(settings.voice).agent.connectedServices : SETTING_VALUE_UNAVAILABLE,
    parse: value => {
        const parsed = VoiceAgentConnectedServicesSchema.safeParse(value);
        return parsed.success ? { success: true, value: parsed.data } : { success: false };
    },
    mutate: (settings, value) => {
        const parsed = VoiceAgentConnectedServicesSchema.safeParse(value);
        if (!parsed.success || !canEditLocalConversation(settings.voice)) return null;
        const config = readLocalConversationVoiceSettings(settings.voice);
        return { voice: writeLocalConversationVoiceSettings(settings.voice, { ...config,
            agent: { ...config.agent, connectedServices: parsed.data } }) };
    },
};

const voiceGreetingBinding: VoiceSettingBindingV1<T> = {
    scope: 'account', kind: 'owner', access: 'read_write', allowedValues: ['off', 'immediate', 'on_first_turn'],
    read: (settings) => resolveVoiceWelcomeSelection(settings.voice.welcome),
    parse: (value) => {
        const parsed = voiceGreetingChoiceSchema.safeParse(value);
        return parsed.success ? { success: true, value: parsed.data } : { success: false };
    },
    mutate: (settings, value) => {
        const parsed = voiceGreetingChoiceSchema.safeParse(value);
        return parsed.success ? { voice: applyVoiceWelcomeSelection(settings.voice, parsed.data) } : null;
    },
};

const voiceAgentSelectionBinding: VoiceSettingBindingV1<T> = {
    scope: 'account', kind: 'owner', access: 'read_write',
    read: (settings) => canEditLocalConversation(settings.voice)
        ? readLocalConversationVoiceSettings(settings.voice).agent.agentTargetKey
            ?? readLocalConversationVoiceSettings(settings.voice).agent.agentId : SETTING_VALUE_UNAVAILABLE,
    parse: (value) => {
        const parsed = z.string().check(z.trim(), z.minLength(1)).safeParse(value);
        return parsed.success ? { success: true, value: parsed.data } : { success: false };
    },
    // Catalog choices are prepared through the exact Account/machine owner below, never inferred.
    mutate: () => null,
    prepare: async (settings, value, services, context) => {
        if (typeof value !== 'string' || !canEditLocalConversation(settings.voice)) return null;
        const pending = readLocalConversationVoiceSettings(settings.voice).agent.providerChat;
        if (pending?.status === 'migration_required' || pending?.status === 'needs_selection') {
            const prepared = await services.prepareLegacyAgentSelection?.(settings, value, context);
            return prepared ? current => canEditLocalConversation(current.voice) ? prepared(current) : null : null;
        }
        const catalog = await services.readAgentCatalog?.(settings, value);
        if (!catalog) return null;
        const entry = resolveVoiceAgentCatalogSelectionV1(catalog.entries, value);
        if (!entry || entry.enabled === false) return null;
        return (current) => catalog.isCurrent(current) && canEditLocalConversation(current.voice)
            ? { voice: applyVoiceAgentSelectionV1(current.voice, { kind: 'catalog', entry }, owner) }
            : null;
    },
};

/** The inline custom-id editor is a distinct intent, not a failed catalog lookup. */
const voiceCustomAgentBinding: VoiceSettingBindingV1<T> = {
    scope: 'account', kind: 'owner', access: 'read_write',
    read: (settings) => canEditLocalConversation(settings.voice)
        ? readLocalConversationVoiceSettings(settings.voice).agent.agentId : SETTING_VALUE_UNAVAILABLE,
    parse: (value) => {
        const parsed = parseScalar(schemaAtPath(VoiceLocalConversationSchema, ['agent', 'agentId']), value);
        return parsed.success && typeof parsed.value === 'string' && parsed.value.trim()
            ? { success: true, value: parsed.value.trim() } : { success: false };
    },
    mutate: (settings, value) => canReplaceLocalConversationAgent(settings.voice) && typeof value === 'string'
        ? { voice: applyVoiceAgentSelectionV1(settings.voice, { kind: 'custom', agentId: value }, owner) } : null,
};

function resolveVoiceMemoryRestoreChoice(voice: VoiceSettings): VoiceMemoryRestoreChoice {
    const agent = readLocalConversationVoiceSettings(voice).agent;
    return agent.resumabilityMode === 'provider_resume' ? 'provider_resume' : agent.replay.strategy;
}
function applyVoiceMemoryRestoreChoice(voice: VoiceSettings, choice: VoiceMemoryRestoreChoice): VoiceSettings {
    const config = readLocalConversationVoiceSettings(voice);
    const agent = choice === 'provider_resume' ? { ...config.agent, resumabilityMode: 'provider_resume' as const }
        : { ...config.agent, resumabilityMode: 'replay' as const, replay: { ...config.agent.replay, strategy: choice } };
    return writeLocalConversationVoiceSettings(voice, { ...config, agent });
}
const voiceMemoryRestoreBinding: VoiceSettingBindingV1<T> = {
    scope: 'account', kind: 'owner', access: 'read_write', allowedValues: VoiceMemoryRestoreChoiceSchema.options,
    read: settings => canEditLocalConversation(settings.voice) ? resolveVoiceMemoryRestoreChoice(settings.voice) : SETTING_VALUE_UNAVAILABLE,
    parse: value => {
        const parsed = VoiceMemoryRestoreChoiceSchema.safeParse(value);
        return parsed.success ? { success: true, value: parsed.data } : { success: false };
    },
    mutate: (settings, value) => !canEditLocalConversation(settings.voice) ? null
        : { voice: applyVoiceMemoryRestoreChoice(settings.voice, VoiceMemoryRestoreChoiceSchema.parse(value)) },
};
const voiceExecutionMachineBinding: VoiceSettingBindingV1<T> = {
    scope: 'account', kind: 'owner', access: 'read_write',
    read: settings => settings.voice.executionMachine.mode === 'fixed' ? settings.voice.executionMachine.machineId : 'auto',
    parse: value => {
        const parsed = executionMachineChoiceSchema.safeParse(value);
        return parsed.success ? { success: true, value: parsed.data } : { success: false };
    },
    mutate: (settings, value) => ({ voice: applyVoiceExecutionMachineChoice(settings.voice, executionMachineChoiceSchema.parse(value)) }),
};
function voiceDiagnosticsCaptureBinding(direction: CaptureDirection): VoiceSettingBindingV1<T> {
    return { scope: 'account', kind: 'owner', access: 'read_write',
        read: settings => owner.readVoiceDiagnosticsSettings(settings.voice)[direction],
        parse: value => typeof value === 'boolean' ? { success: true, value } : { success: false },
        mutate: (settings, value) => typeof value !== 'boolean' ? null : { voice: owner.writeVoiceDiagnosticsSettings(settings.voice,
            applyVoiceDiagnosticsCaptureDirection(owner.readVoiceDiagnosticsSettings(settings.voice), direction, value)) },
    };
}
return { voiceAgentEffortBinding, voiceConversationsModeBinding, updateVoiceRoleModelChoice, voiceServiceChoiceBinding, voiceConversationLanguageBinding, voiceSettingBinding, readSpokenRepliesSetting, voiceLocalConversationBinding, voiceGreetingBinding, voiceAgentSelectionBinding, voiceAgentConnectedServicesBinding, voiceCustomAgentBinding, updateVoiceConversationLanguagePreference, updateVoiceLocalConversationSetting,
    voiceMemoryRestoreBinding, resolveVoiceMemoryRestoreChoice, applyVoiceMemoryRestoreChoice, voiceExecutionMachineBinding, voiceDiagnosticsCaptureBinding };
}

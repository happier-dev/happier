import type { LocalNeuralExecution } from '@happier-dev/protocol/daemon/voiceInference';
import type { VoiceServiceMark } from '@happier-dev/plugin-sdk/voice';

import { isBundledAgentId } from '@/agents/catalog/catalog';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { t } from '@/text';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { parseLocalVoiceSttSettings, parseLocalVoiceTtsSettings, resolveLocalVoiceAdapterSettingsFromVoice } from '@/voice/local/localVoiceSettings';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { projectVoiceProviderSettings, type VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { projectVoiceProviderRequirements, type VoiceProviderCredentialSourceKind, type VoiceRoleReadiness } from '@/voice/registry/readiness';
import { getBundledDirectSpeech } from '@/voice/registry/internalContributions';
import type { LocalSttProviderSpec } from '@/voice/settings/panels/localStt/providers/_types';
import { getLocalSttProviderSpec } from '@/voice/settings/panels/localStt/providers/registry';
import { getLocalTtsProviderSpec } from '@/voice/settings/panels/localTts/providers/registry';
import {
    projectVoiceSettingsPipeline,
    type VoiceSettingsPipeline,
    type VoiceSettingsPipelineStep,
} from '@/voice/settings/projectVoiceSettingsPipeline';
import { resolveStoredVoiceProviderId, resolveVoiceProviderId } from '@/voice/settings/resolveVoiceProviderId';
import type { LocalVoiceSpeechReadiness } from '@/voice/settings/projectLocalConversationReadinessFacts';
import { projectVoiceSpeechProcessingDisclosure } from '@/voice/settings/projectVoiceProcessingDisclosures';

const defaultRegistry = createDefaultVoiceProviderRegistry();

type Placement = VoiceSettingsPipelineStep['placement'];

export type VoicePipelineMachine = Readonly<{
    machineId: string | null;
    machineLabel: string | null;
    reachableMachineId?: string | null;
}>;

function onMachine(machine: VoicePipelineMachine): Placement {
    return {
        kind: 'machine',
        ...(machine.machineId ? { machineId: machine.machineId } : {}),
        ...(machine.machineLabel ? { machineName: machine.machineLabel } : {}),
    };
}

/**
 * Where a speech engine runs, from its own declaration: the device's speech is this device; a
 * Happier speech model follows its execution policy; an engine whose contribution requires the
 * Voice computer runs there; anything else is called from this device.
 */
function speechPlacement(
    registry: VoiceProviderRegistry,
    providerId: string,
    localNeuralExecution: LocalNeuralExecution | null,
    machine: VoicePipelineMachine,
    spec: Pick<LocalSttProviderSpec, 'resolvePreferredExecution'> | null,
): Placement {
    if (providerId === 'hosted') return { kind: 'cloud' };
    const execution = spec?.resolvePreferredExecution?.(localNeuralExecution);
    if (execution) {
        return execution === 'daemon'
            ? onMachine(machine)
            : { kind: 'this_device' };
    }
    const entry = registry.get(providerId);
    if (entry && (projectVoiceProviderRequirements(entry, null)?.includes('execution_machine')
        || (machine.reachableMachineId && getBundledDirectSpeech(entry)))) return onMachine(machine);
    return { kind: 'this_device' };
}

/** Who gets what a speech step is given: this hardware, the device's own speech service, or the service the engine declares. */
function speechProcessing(registry: VoiceProviderRegistry, providerId: string, role: 'stt' | 'tts'): Pick<VoiceSettingsPipelineStep, 'processing' | 'destination'> {
    const disclosure = projectVoiceSpeechProcessingDisclosure(registry, providerId, role);
    if (disclosure?.localProcessing) return { processing: 'local' };
    if (providerId === 'device') return { processing: 'device_speech' };
    return disclosure?.facts
        ? { processing: 'cloud', destination: role === 'stt' ? disclosure.facts.audioDestination : disclosure.facts.processor } : {};
}

function agentTitle(agentId: string): string {
    return isBundledAgentId(agentId) ? resolveAgentCatalogTitle(agentId) : agentId;
}

/**
 * Local voice's Hear → Think → Speak steps from the selected adapter. The
 * caller supplies any established speech-role readiness from its existing owner.
 */
export function buildLocalVoiceConversationSteps(
    voice: VoiceSettings,
    machine: VoicePipelineMachine,
    registry: VoiceProviderRegistry = defaultRegistry,
    speechReadiness?: LocalVoiceSpeechReadiness | null,
    thinkReadiness?: VoiceRoleReadiness | null,
): VoiceSettingsPipelineStep[] {
    const adapter = resolveLocalVoiceAdapterSettingsFromVoice(voice);
    const cfg = adapter.config;
    const stt = parseLocalVoiceSttSettings(cfg.stt);
    const tts = parseLocalVoiceTtsSettings(cfg.tts);
    const sttSpec = getLocalSttProviderSpec(stt.provider);
    const ttsSpec = getLocalTtsProviderSpec(tts.provider);
    const think: VoiceSettingsPipelineStep = adapter.adapterId === 'local_conversation' && adapter.config.conversationMode === 'agent'
        ? {
            roles: ['think'],
            engine: thinkReadiness?.selectedAgent
                ? { kind: 'agent', agentId: thinkReadiness.selectedAgent.runtimeTarget?.agentId, title: thinkReadiness.selectedAgent.title }
                : adapter.config.agent.agentSource === 'agent'
                ? { kind: 'agent', agentId: adapter.config.agent.agentId, title: agentTitle(adapter.config.agent.agentId) }
                : { kind: 'agent', title: t('settingsVoice.pages.pipeline.voiceAgentFollowsSession') },
            placement: onMachine(machine),
            readiness: thinkReadiness ?? null,
        }
        : {
            roles: ['think'],
            engine: { kind: 'session', title: t('settingsVoice.pages.pipeline.theSessionYoureIn') },
            placement: { kind: 'session' },
            readiness: thinkReadiness ?? null,
        };
    return [
        {
            roles: ['hear'],
            engine: { kind: 'speech', providerId: stt.provider, title: sttSpec?.title ?? stt.provider },
            placement: speechPlacement(registry, stt.provider, stt.localNeural?.execution ?? null, machine, sttSpec),
            ...speechProcessing(registry, stt.provider, 'stt'),
            readiness: speechReadiness?.hear ?? null,
        },
        think,
        {
            roles: ['speak'],
            engine: { kind: 'speech', providerId: tts.provider, title: ttsSpec?.title ?? tts.provider },
            placement: speechPlacement(registry, tts.provider, tts.localNeural?.execution ?? null, machine, ttsSpec),
            ...speechProcessing(registry, tts.provider, 'tts'),
            readiness: speechReadiness?.speak ?? null,
        },
    ];
}

/** A service that hears, thinks and speaks itself is one step; its readiness is exactly that service's. */
export function buildRealtimeServiceStep(input: Readonly<{
    providerId: string;
    title: string;
    mark?: VoiceServiceMark;
    requiresMachine: boolean;
    machine: VoicePipelineMachine;
    readiness: VoiceRoleReadiness | null;
}>): VoiceSettingsPipelineStep {
    return {
        roles: ['hear', 'think', 'speak'],
        engine: { kind: 'service', providerId: input.providerId, title: input.title, ...(input.mark ? { mark: input.mark } : {}) },
        placement: input.requiresMachine ? onMachine(input.machine) : { kind: 'cloud' },
        readiness: input.readiness,
    };
}

/**
 * Voice conversations' pipeline for the selected service, or null when conversations are off.
 * Local voice keeps the provider readiness at card level (`cardReadiness`); a realtime service's
 * single step carries it.
 */
export function buildVoiceConversationsPipeline(input: Readonly<{
    credentialResolving?: boolean;
    credentialSourceKind?: VoiceProviderCredentialSourceKind | null;
    voice: VoiceSettings;
    serviceTitle: string | null;
    readiness: VoiceRoleReadiness | null;
    machine: VoicePipelineMachine;
    registry?: VoiceProviderRegistry;
    localSpeechReadiness?: LocalVoiceSpeechReadiness | null;
    localThinkReadiness?: VoiceRoleReadiness | null;
}>): Readonly<{ pipeline: VoiceSettingsPipeline; cardReadiness: VoiceRoleReadiness | null }> | null {
    const registry = input.registry ?? defaultRegistry;
    const savedProviderId = resolveStoredVoiceProviderId(input.voice.providerId);
    const providerId = resolveVoiceProviderId(savedProviderId, registry)
        ?? (input.readiness?.providerId === savedProviderId ? savedProviderId : null);
    if (!providerId) return null;
    if (providerId === 'local_conversation' || providerId === 'local_direct') {
        const steps = buildLocalVoiceConversationSteps(input.voice, input.machine, registry, input.localSpeechReadiness, input.localThinkReadiness);
        const ready = input.readiness?.status === 'ready';
        return {
            pipeline: projectVoiceSettingsPipeline({
                credentialResolving: input.credentialResolving,
                mode: 'conversations',
                providerId,
                steps: ready ? steps.map((step) => ({
                    ...step,
                    readiness: (input.localSpeechReadiness !== undefined && step.roles.some((role) => role === 'hear' || role === 'speak'))
                        || (input.localThinkReadiness !== undefined && step.roles.includes('think'))
                        ? step.readiness
                        : step.readiness ?? input.readiness,
                })) : steps,
            }),
            cardReadiness: ready ? null : input.readiness,
        };
    }
    const entry = registry.get(providerId);
    const settingsProjection = entry ? projectVoiceProviderSettings(entry, input.voice.providers[providerId] ?? null) : null;
    const requiresMachine = entry
        ? projectVoiceProviderRequirements(entry, settingsProjection?.modeId, input.credentialSourceKind, settingsProjection?.requirements)?.includes('execution_machine') === true
        : false;
    return {
        pipeline: projectVoiceSettingsPipeline({
            credentialResolving: input.credentialResolving,
            mode: 'conversations',
            providerId,
            steps: [buildRealtimeServiceStep({
                providerId,
                title: input.serviceTitle ?? providerId,
                mark: entry?.mark,
                requiresMachine,
                machine: input.machine,
                readiness: input.readiness,
            })],
        }),
        cardReadiness: null,
    };
}

/** Dictation's Hear → Write pipeline: the recognizer's exact readiness, then your message. */
export function buildVoiceDictationPipeline(input: Readonly<{
    sttProviderId: string;
    sttTitle: string;
    localNeuralExecution: LocalNeuralExecution | null;
    readiness: VoiceRoleReadiness | null;
    machine: VoicePipelineMachine;
    /** Dictation's own language ("I dictate in"), null for automatic; omitted where the page sets it itself. */
    language?: string | null;
    registry?: VoiceProviderRegistry;
}>): VoiceSettingsPipeline {
    const registry = input.registry ?? defaultRegistry;
    return projectVoiceSettingsPipeline({
        mode: 'dictation',
        providerId: input.sttProviderId,
        steps: [
            {
                roles: ['hear'],
                engine: { kind: 'speech', providerId: input.sttProviderId, title: input.sttTitle },
                placement: speechPlacement(registry, input.sttProviderId, input.localNeuralExecution, input.machine,
                    getLocalSttProviderSpec(input.sttProviderId, 'dictation_stt')),
                ...speechProcessing(registry, input.sttProviderId, 'stt'),
                readiness: input.readiness,
            },
            {
                roles: ['write'],
                engine: { kind: 'message', title: t('settingsVoice.pages.pipeline.intoYourMessageTitle') },
                placement: { kind: 'message', language: input.language },
                readiness: null,
            },
        ],
    });
}

import { describe, expect, it } from 'vitest';

import type { VoiceRoleReadiness } from '@/voice/registry/readiness';
import { projectVoiceSettingsPipeline } from '@/voice/settings/projectVoiceSettingsPipeline';

import { t } from '@/text';

import { presentVoicePipeline, resolveVoiceReadinessTone } from './presentVoicePipeline';
import { translateVoiceReadiness } from '../panels/voiceProviderReadinessPresentation';

const translate = (key: string) => key;

function readiness(status: VoiceRoleReadiness['status'], code: string, recoveryAction: VoiceRoleReadiness['recoveryAction'] = 'none'): VoiceRoleReadiness {
    return { role: 'conversation_tts', providerId: 'p', status, code, reasonKey: `voice.readiness.${code}`, recoveryAction };
}

const hear = { roles: ['hear'] as const, engine: { kind: 'speech' as const, title: 'Whisper' }, placement: { kind: 'machine' as const, machineName: 'devbox' } };
const think = { roles: ['think'] as const, engine: { kind: 'agent' as const, title: 'Claude Code' }, placement: { kind: 'machine' as const, machineName: 'devbox' } };
const speak = { roles: ['speak'] as const, engine: { kind: 'speech' as const, title: 'Kokoro' }, placement: { kind: 'machine' as const, machineName: 'devbox' } };

describe('resolveVoiceReadinessTone', () => {
    it('reads a capability that is not set up quietly, chosen or not; only a step that cannot work speaks', () => {
        expect(resolveVoiceReadinessTone(readiness('needs_setup', 'settings_missing_required_setting', 'open_provider_settings'))).toBe('needs_setup');
        expect(resolveVoiceReadinessTone(readiness('unavailable', 'feature_policy_disabled', 'open_features'))).toBe('needs_setup');
        // No machine chosen yet is setup; a chosen machine that is offline is waiting outside.
        expect(resolveVoiceReadinessTone(readiness('needs_setup', 'execution_machine_missing', 'select_execution_machine'))).toBe('needs_setup');
        expect(resolveVoiceReadinessTone(readiness('unavailable', 'execution_machine_unavailable'))).toBe('waiting');
        expect(resolveVoiceReadinessTone(readiness('unavailable', 'server_feature_disabled'))).toBe('waiting');
        expect(resolveVoiceReadinessTone(readiness('incompatible', 'model_incompatible', 'install_model'))).toBe('blocked');
        expect(resolveVoiceReadinessTone(readiness('ready', 'ready'))).toBe('ready');
    });
});

describe('presentVoicePipeline', () => {
    it('names the provider and known execution machine in a failed runtime check without repeating the cause', () => {
        const fact = readiness('unavailable', 'runtime_unknown', 'retry');
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...think, readiness: fact },
        ] });
        const presented = presentVoicePipeline(pipeline, translateVoiceReadiness, fact, 'Local voice');
        expect(presented.steps[0]?.readiness?.message).toContain('Claude Code');
        expect(presented.steps[0]?.readiness?.message).toContain('devbox');
        expect(presented.card).toBeNull();
        const differentRemedy = presentVoicePipeline(pipeline, translateVoiceReadiness,
            { ...fact, status: 'needs_setup', recoveryAction: 'switch_provider' }, 'Local voice');
        expect(differentRemedy.card?.recoveryAction).toBe('switch_provider');
    });

    it('uses the blocked tone for an incompatible or failed pack, including the aggregate', () => {
        const fact = readiness('incompatible', 'model_incompatible', 'install_model');
        const pipeline = projectVoiceSettingsPipeline({ mode: 'dictation', providerId: 'p', steps: [{ ...hear, readiness: fact }] });
        const presented = presentVoicePipeline(pipeline, translate);
        expect(presented.steps[0]?.readiness?.tone).toBe('blocked');
        expect(presented.tone).toBe('blocked');
    });

    it('names the one step still to set up and the action that does it, quietly; healthy steps say nothing', () => {
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...hear, readiness: readiness('ready', 'ready') },
            { ...think, readiness: readiness('ready', 'ready') },
            { ...speak, readiness: readiness('needs_setup', 'model_missing', 'install_model') },
        ] });
        const presented = presentVoicePipeline(pipeline, translate);
        expect(presented.tone).toBe('needs_setup');
        expect(presented.statusWord).toBe(t('voice.readiness.short.needsSetup'));
        expect(presented.steps.map((step) => step.readiness?.tone ?? null)).toEqual([null, null, 'needs_setup']);
        expect(presented.steps[2]?.readiness).toMatchObject({ recoveryAction: 'install_model', actionLabel: 'voice.readiness.actions.install_model' });
    });

    it('reads an offline computer or a server-held feature as waiting outside, not as the person’s problem', () => {
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...hear, readiness: readiness('unavailable', 'execution_machine_unavailable', 'select_execution_machine') },
            { ...think, readiness: readiness('unavailable', 'server_feature_disabled', 'switch_provider') },
        ] });
        const presented = presentVoicePipeline(pipeline, translate);
        expect(presented.steps.map((step) => step.readiness?.tone)).toEqual(['waiting', 'waiting']);
        expect(presented.tone).toBe('waiting');
    });

    it('shows a real install as working with its progress', () => {
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...speak, readiness: readiness('installing', 'model_installing', 'install_model'), progress: { done: 28, total: 82 } },
        ] });
        const step = presentVoicePipeline(pipeline, translate).steps[0];
        expect(step?.readiness?.tone).toBe('working');
        expect(step?.readiness?.progress).toBeCloseTo(28 / 82);
    });

    it('says a fact once when the service-level readiness is the same fact a step already shows', () => {
        const fact = readiness('needs_setup', 'runtime_missing', 'switch_provider');
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...hear, readiness: null },
            { ...think, readiness: fact },
        ] });
        const presented = presentVoicePipeline(pipeline, translate, fact, 'Local voice');
        expect(presented.steps[1]?.readiness).toMatchObject({ recoveryAction: 'switch_provider' });
        expect(presented.card).toBeNull();
        expect(presented.statusWord).toBe(t('voice.readiness.short.needsSetup'));
    });

    it('reads a runtime check that came back unavailable as the same could-not-check fact, not as setup', () => {
        const unavailable: VoiceRoleReadiness = { ...readiness('unavailable', 'runtime_unavailable', 'retry'), reasonKey: 'voice.readiness.runtime_unknown' };
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...hear, readiness: null }, { ...think, readiness: unavailable }, { ...speak, readiness: null },
        ] });
        const presented = presentVoicePipeline(pipeline, translate, unavailable, 'Local voice');
        expect(presented.statusWord).toBe(t('voice.readiness.short.cantCheck'));
        expect(presented.steps[1]?.readiness).toMatchObject({ actionLabel: 'voice.readiness.actions.check_again' });
    });

    it('says one cause shared by every step once, on the card, not under each step', () => {
        const offline = readiness('unavailable', 'execution_machine_incompatible', 'select_execution_machine');
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...hear, readiness: offline }, { ...think, readiness: offline }, { ...speak, readiness: offline },
        ] });
        const presented = presentVoicePipeline(pipeline, translate, offline, 'Local voice');
        expect(presented.steps.every((step) => step.readiness === null)).toBe(true);
        expect(presented.card).toMatchObject({ message: 'voice.readiness.execution_machine_incompatible', recoveryAction: 'select_execution_machine' });
        expect(presented.tone).toBe('waiting');
    });

    it('says a missing Voice machine once when only some steps need it, and keeps their other facts', () => {
        const missing = readiness('needs_setup', 'execution_machine_missing', 'select_execution_machine');
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...hear, readiness: missing }, { ...think, readiness: missing },
            { ...speak, readiness: readiness('needs_setup', 'credential_missing', 'open_provider_settings') },
        ] });
        const presented = presentVoicePipeline(pipeline, translate, missing, 'Local voice');
        expect(presented.card).toMatchObject({ code: 'execution_machine_missing', recoveryAction: 'select_execution_machine' });
        expect(presented.steps.map((step) => step.readiness?.code ?? null)).toEqual([null, null, 'credential_missing']);
        expect(presented.tone).toBe('needs_setup');
    });

    it('keeps two steps apart that each miss their own speech model', () => {
        const model = readiness('needs_setup', 'model_missing', 'install_model');
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...hear, readiness: { ...model, role: 'conversation_stt' } }, { ...think, readiness: null }, { ...speak, readiness: model },
        ] });
        const presented = presentVoicePipeline(pipeline, translate, model, 'Local voice');
        expect(presented.steps.map((step) => step.readiness?.role ?? null)).toEqual(['conversation_stt', null, 'conversation_tts']);
        expect(presented.card).toBeNull();
    });

    it('keeps a service-level fact no step carries', () => {
        const fact = readiness('needs_setup', 'runtime_missing', 'switch_provider');
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...hear, readiness: null },
            { ...think, readiness: readiness('needs_setup', 'model_missing', 'install_model') },
        ] });
        expect(presentVoicePipeline(pipeline, translate, fact, 'Local voice').card).toMatchObject({ recoveryAction: 'switch_provider' });
    });

    it.each(['runtime_unknown', 'model_unknown'])(
        'says a %s check could not complete, with Check again, once on the card', (code) => {
            const fact = readiness('unavailable', code, 'retry');
            const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
                { ...hear, readiness: null },
                { ...think, readiness: fact },
                { ...speak, readiness: null },
            ] });
            const presented = presentVoicePipeline(pipeline, translate, fact, 'Local voice');
            expect(presented.statusWord).toBe(t('voice.readiness.short.cantCheck'));
            expect(presented.statusWord).not.toBe(t('settingsVoice.pages.pipeline.notChecked'));
            // One message per state: the step carries the fact and its remedy, the card does not repeat it.
            expect(presented.steps[1]?.readiness).toMatchObject({
                recoveryAction: 'retry', actionLabel: 'voice.readiness.actions.check_again',
            });
            expect(presented.card).toBeNull();
        },
    );

    it('retains Retry for withdrawn Machine presence while unobserved service checks stay quiet', () => {
        const fact = readiness('unavailable', 'execution_machine_unknown', 'retry');
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...hear, readiness: fact },
        ] });
        const presented = presentVoicePipeline(pipeline, translate, fact, 'Local voice');
        expect(presented.tone).toBe('waiting');
        expect(presented.steps[0]?.readiness).toMatchObject({
            tone: 'waiting', recoveryAction: 'retry', actionLabel: 'voice.readiness.actions.check_again',
        });
        expect(presented.card).toBeNull();
    });

    it('says a service prerequisite it could not check even when all observed steps are ready', () => {
        const pipeline = projectVoiceSettingsPipeline({ mode: 'conversations', providerId: 'p', steps: [
            { ...hear, readiness: readiness('ready', 'ready') },
            { ...think, readiness: readiness('ready', 'ready') },
            { ...speak, readiness: readiness('ready', 'ready') },
        ] });
        const presented = presentVoicePipeline(pipeline, translate,
            readiness('unavailable', 'runtime_unknown', 'retry'), 'Local voice');
        expect(presented.tone).not.toBe('ready');
        expect(presented.statusWord).toBe(t('voice.readiness.short.cantCheck'));
        expect(presented.card).toMatchObject({ recoveryAction: 'retry', actionLabel: 'voice.readiness.actions.check_again' });
    });

    it('never calls an unchecked pipeline ready', () => {
        const pipeline = projectVoiceSettingsPipeline({ mode: 'dictation', providerId: 'p', steps: [{ ...hear, readiness: null }] });
        const presented = presentVoicePipeline(pipeline, translate);
        expect(presented.tone).toBe('unknown');
        expect(presented.statusWord).toBe(t('settingsVoice.pages.pipeline.notChecked'));
    });
});

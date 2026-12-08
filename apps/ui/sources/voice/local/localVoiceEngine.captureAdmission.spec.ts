import { afterAll } from 'vitest';
import { warmLocalVoiceEngineHarnessGraph } from './localVoiceEngine.testHarness';
import { describe, expect, it, vi } from 'vitest';

import {
    loadLocalVoiceEngineWithCompatState,
    registerLocalVoiceEngineHarnessHooks,
    setNextRecorderPrepareError,
} from './localVoiceEngine.testHarness';

registerLocalVoiceEngineHarnessHooks();

const restoreHarnessModuleLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => restoreHarnessModuleLoader());

describe('localVoiceEngine capture admission', () => {
    it('uses admitted store settings without parsing the full settings schema again', async () => {
        const engine = await loadLocalVoiceEngineWithCompatState();
        const settings = await import('@/sync/domains/settings/settings');
        const parse = vi.spyOn(settings, 'settingsParse');
        try {
            await engine.toggleLocalVoiceTurn('s1');
            expect(parse).toHaveBeenCalledTimes(0);
        } finally {
            parse.mockRestore();
            await engine.stopLocalVoiceSession();
        }
    });

    it('fails closed before mic acquisition while Dictation owns capture, then recovers after release', async () => {
        const { voiceCaptureAdmissionController } = await import(
            '@/voice/runtime/input/VoiceCaptureAdmissionController'
        );
        const dictation = voiceCaptureAdmissionController.acquire('dictation');
        if (dictation.status !== 'acquired') throw new Error('expected Dictation admission');

        const {
            getLocalVoiceState,
            stopLocalVoiceSession,
            toggleLocalVoiceTurn,
        } = await loadLocalVoiceEngineWithCompatState();

        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState()).toMatchObject({
            error: 'voice_capture_busy_dictation',
        });

        dictation.lease.release();
        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState()).toMatchObject({
            sessionId: 's1',
            status: 'recording',
        });

        await stopLocalVoiceSession();
        const recoveredDictation = voiceCaptureAdmissionController.acquire('dictation');
        expect(recoveredDictation.status).toBe('acquired');
        if (recoveredDictation.status === 'acquired') recoveredDictation.lease.release();
    });

    it.each([
        ['permission failure', new Error('mic_permission_denied')],
        ['acquisition failure', new Error('recorder_start_failed')],
    ])('releases admission after %s', async (_label, failure) => {
        setNextRecorderPrepareError(failure);
        const { toggleLocalVoiceTurn } = await loadLocalVoiceEngineWithCompatState();
        const { voiceCaptureAdmissionController } = await import(
            '@/voice/runtime/input/VoiceCaptureAdmissionController'
        );

        await toggleLocalVoiceTurn('s1').catch(() => {});

        const recoveredDictation = voiceCaptureAdmissionController.acquire('dictation');
        expect(recoveredDictation.status).toBe('acquired');
        if (recoveredDictation.status === 'acquired') recoveredDictation.lease.release();
    });
});

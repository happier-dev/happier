import { describe, expect, it } from 'vitest';

import { resolveDirectedVoicePlaybackControl } from './resolveBackchannelDecision';

describe('directed playback stop transcripts', () => {
    it.each([
        ['Stop.', 'stop'],
        ['Pause.', 'pause'],
        ['Let me take over.', 'take_over'],
        ['Take control.', 'take_over'],
        ['Let me take control.', 'take_over'],
        ['Hang up!', 'hang_up'],
        ['End the call.', 'hang_up'],
        ['Continue.', 'continue'],
        ['Stop watching.', 'stop_watching'],
        ['Stop sharing.', 'stop_sharing'],
        ['Übernimm.', 'take_over'],
        ['Arrête le partage.', 'stop_sharing'],
        ['Deja de mirar.', 'stop_watching'],
        ['Pauzeer.', 'pause'],
        ['通話を終了して。', 'hang_up'],
        ['停止共享。', 'stop_sharing'],
        ['Stop speaking.', 'stop_speaking'],
        ['Arrête de parler.', 'stop_speaking'],
        ['别说了。', 'stop_speaking'],
    ])(
        'classifies %s as the %s playback control',
        (transcript, control) => expect(resolveDirectedVoicePlaybackControl(transcript)).toBe(control),
    );

    // Every App language, as the person says it on its own.
    it.each([
        ['en', 'Stop.', 'Continue.'], ['de', 'Stopp!', 'Weiter.'], ['nl', 'Stop.', 'Ga door.'],
        ['fr', 'Arrête !', 'Continue.'], ['es', 'Para.', 'Continúa.'], ['it', 'Fermati.', 'Continua.'],
        ['pt', 'Pare.', 'Continue.'], ['ru', 'Стоп.', 'Продолжай.'], ['pl', 'Zatrzymaj się.', 'Kontynuuj.'],
        ['ca', 'Atura.', 'Continua.'], ['ja', '止めて。', '続けて。'], ['zh-Hans', '停。', '继续。'], ['zh-Hant', '停止。', '繼續。'],
    ])('stops and continues on the plain words of %s', (_language, stop, go) => {
        expect(resolveDirectedVoicePlaybackControl(stop)).toBe('stop');
        expect(resolveDirectedVoicePlaybackControl(go)).toBe('continue');
    });

    it.each(['Arrête le serveur', 'Para el servidor', 'Weiter mit dem Test', 'Continua a scrivere', '停止服务器', '続けて書いて',
        "Don't stop", '"Stop."', '“pause”', 'write stop', 'okay', 'Let me speak',
        'stop the server on nl2', 'pause the video', 'End.'])(
        'treats %s as ordinary speech',
        transcript => expect(resolveDirectedVoicePlaybackControl(transcript)).toBeNull(),
    );
});

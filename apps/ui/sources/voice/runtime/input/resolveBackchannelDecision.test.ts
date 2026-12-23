import { describe, expect, it } from 'vitest';

import { resolveDirectedVoicePlaybackControl } from './resolveBackchannelDecision';

describe('directed playback stop transcripts', () => {
    it.each([
        ['Stop.', 'stop'],
        ['Pause.', 'pause'],
        ['Let me take over.', 'take_over'],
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

    it.each(["Don't stop", '"Stop."', '“pause”', 'write stop', 'okay', 'Let me speak',
        'stop the server on nl2', 'pause the video', 'End.'])(
        'treats %s as ordinary speech',
        transcript => expect(resolveDirectedVoicePlaybackControl(transcript)).toBeNull(),
    );
});

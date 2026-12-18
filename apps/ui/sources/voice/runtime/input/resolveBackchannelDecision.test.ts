import { describe, expect, it } from 'vitest';

import { resolveDirectedVoicePlaybackControl } from './resolveBackchannelDecision';

describe('directed playback stop transcripts', () => {
    it.each([
        ['Stop.', 'stop'],
        ['Pause.', 'pause'],
        ['Let me take over.', 'take_over'],
        ['Hang up!', 'hang_up'],
        ['Arrête de parler.', 'stop'],
        ['别说了。', 'stop'],
    ])(
        'classifies %s as the %s playback control',
        (transcript, control) => expect(resolveDirectedVoicePlaybackControl(transcript)).toBe(control),
    );

    it.each(["Don't stop", '"Stop."', '“pause”', 'write stop', 'okay'])(
        'treats %s as ordinary speech',
        transcript => expect(resolveDirectedVoicePlaybackControl(transcript)).toBeNull(),
    );
});

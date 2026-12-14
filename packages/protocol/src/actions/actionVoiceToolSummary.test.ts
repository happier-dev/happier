import { describe, expect, it } from 'vitest';

import { describeActionForVoiceTool } from './actionVoiceToolSummary.js';

describe('describeActionForVoiceTool', () => {
    const description = 'Send the request to the coding session and return the resulting status.';
    const hint = 'Send to session';
    const spec = {
        title: 'Send a request',
        description,
        inputHints: { description: hint },
    } satisfies Parameters<typeof describeActionForVoiceTool>[0];

    it('uses the Action instructions when the form supplies separate help text', () => {
        expect(describeActionForVoiceTool(spec)).toBe(description);
    });

    it('uses the form help text when the Action instructions are blank', () => {
        expect(describeActionForVoiceTool({ ...spec, description: '   ' })).toBe(hint);
    });
});

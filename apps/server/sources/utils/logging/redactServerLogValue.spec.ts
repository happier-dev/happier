import { describe, expect, it } from 'vitest';
import { redactServerLogText } from './redactServerLogValue';

describe('redactServerLogText', () => {
    it('redacts an unlabelled issued refresh credential', () => {
        const credential = `hpr1.sign-in-a.${'A'.repeat(43)}`;
        expect(redactServerLogText(`refresh failed for ${credential}`))
            .toBe('refresh failed for [REDACTED]');
    });
});

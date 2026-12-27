import { describe, expect, it } from 'vitest';
import { redactServerLogText, redactServerLogValue } from './redactServerLogValue';

describe('redactServerLogText', () => {
    it('redacts an unlabelled issued refresh credential', () => {
        const credential = `hpr1.sign-in-a.${'A'.repeat(43)}`;
        expect(redactServerLogText(`refresh failed for ${credential}`))
            .toBe('refresh failed for [REDACTED]');
    });

    it('redacts the derived password sign-in key of a request body', () => {
        const logged = JSON.stringify(redactServerLogValue({
            currentAuthKey: 'derived-key-a', newPasswordKey: { authKey: 'derived-key-b' },
        }));
        expect(logged).not.toContain('derived-key-');
    });
});

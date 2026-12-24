import { describe, expect, it } from 'vitest';

import { redactVoicePathLikeString } from './redactVoicePathLikeData';

describe('redactVoicePathLikeString', () => {
    it('redacts an absolute Windows drive path', () => {
        expect(redactVoicePathLikeString('Open C:\\Users\\alice\\SECRET')).toBe('Open <path_redacted>');
    });

    it('redacts an absolute Windows UNC path', () => {
        expect(redactVoicePathLikeString('Open \\\\server\\share\\SECRET')).toBe('Open <path_redacted>');
    });

    it('redacts Windows drive paths with mixed separators', () => {
        expect(redactVoicePathLikeString('Open C:/Users\\alice/SECRET')).toBe('Open <path_redacted>');
    });

    it('redacts home-relative Windows paths', () => {
        expect(redactVoicePathLikeString('Open ~\\workspace\\SECRET')).toBe('Open <path_redacted>');
    });

    it('preserves existing POSIX path redaction', () => {
        expect(redactVoicePathLikeString('Open /Users/alice/SECRET')).toBe('Open <path_redacted>');
    });

    it('leaves a web address readable, and still takes a home folder out of one', () => {
        for (const address of ['https://shop.example/pay', 'https://shop.example/orders/2026/42', 'http://localhost:3000/']) {
            expect(redactVoicePathLikeString(`Send to ${address} now`)).toBe(`Send to ${address} now`);
        }
        expect(redactVoicePathLikeString('https://files.example/home/alice/SECRET')).toBe('https://files.example<path_redacted>');
    });

    it('does not treat an arbitrary colon-delimited value as a path', () => {
        expect(redactVoicePathLikeString('Status C: pending')).toBe('Status C: pending');
    });
});

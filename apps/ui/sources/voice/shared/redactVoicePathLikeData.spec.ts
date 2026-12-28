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

    it('redacts a short rooted folder while keeping single-part tokens and web addresses', () => {
        expect(redactVoicePathLikeString('Open /srv/payroll, then try /compact, /repo or https://shop.example/orders/42.'))
            .toBe('Open <path_redacted>, then try /compact, /repo or https://shop.example/orders/42.');
    });

    it.each(['Use // comments', 'Mark //TODO', 'Open /foo/', 'qualité/prix/délai', 'sí/no/quizá'])(
        'keeps this slash text readable: %s',
        text => expect(redactVoicePathLikeString(text)).toBe(text),
    );

    it('redacts a rooted path immediately after Chinese text', () => {
        expect(redactVoicePathLikeString('打开/srv/payroll')).toBe('打开<path_redacted>');
    });

    it('leaves a web address readable, and still takes a home folder out of one', () => {
        for (const address of ['https://shop.example/pay', 'https://shop.example/orders/42', 'http://localhost:3000/']) {
            expect(redactVoicePathLikeString(`Send to ${address} now`)).toBe(`Send to ${address} now`);
        }
        expect(redactVoicePathLikeString('https://files.example/home/alice/SECRET')).toBe('https://files.example<path_redacted>');
    });

    it.each([
        ['a folder in the query', 'https://code.example/?folder=/srv/work/client', 'https://code.example/'],
        ['an encoded home folder', 'https://code.example/open?file=%2FUsers%2Falice%2Fclient', 'https://code.example/open'],
        ['a folder in the page path', 'http://localhost:3000/@fs/srv/work/client', 'http://localhost:3000<path_redacted>'],
        ['a file in a repository', 'https://code.example/team/repo/blob/main/src/client.ts', 'https://code.example<path_redacted>'],
        ['a path after a comma', 'https://shop.example/pay,/srv/work/client', 'https://shop.example<path_redacted>'],
        ['a sign-in code', 'https://shop.example/callback?code=abc123#key=def456', 'https://shop.example/callback'],
        ['what follows an apostrophe', "https://shop.example/pay?name=O'Brien&code=abc123", 'https://shop.example/pay'],
        ['a user name and password', 'https://alice:hunter2@shop.example/pay', 'https://shop.example/pay'],
        ['another kind of address', 'postgres://alice:hunter2@db.example/orders', 'postgres:'],
    ])('takes %s out of an address', (_what, address, said) => {
        expect(redactVoicePathLikeString(`Open ${address} now`)).toBe(`Open ${said} now`);
    });

    it('does not treat an arbitrary colon-delimited value as a path', () => {
        expect(redactVoicePathLikeString('Status C: pending')).toBe('Status C: pending');
    });
});

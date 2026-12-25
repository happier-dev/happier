import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderConversationPairingDeepLink } from './pairingLink.js';
import { parseSessionPullRequestUrl, type SessionPullRequestProvider } from './sessionPullRequestProvider.js';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('W65-PLUGINS-P6 Channels performance cost contracts', () => {
    it('parseSessionPullRequestUrl caches compiled template RegExp per urlTemplate', () => {
        const provider: SessionPullRequestProvider = {
            repositoryKind: 'github', deployment: 'https://github.com',
            urlTemplate: 'https://github.com/{repository}/pull/{number}', repositoryConnectionKeyPrefix: 'github:repository:',
            publicationInstructions: 'Native reply.',
        };

        const OrigRegExp = globalThis.RegExp;
        let compiled = 0;
        const RegExpSpy = vi.fn(function (this: unknown, pattern: string | RegExp, flags?: string) {
            compiled += 1;
            return new OrigRegExp(pattern, flags);
        }) as unknown as RegExpConstructor;
        vi.stubGlobal('RegExp', RegExpSpy);

        for (let i = 1; i <= 100; i += 1) {
            expect(parseSessionPullRequestUrl(provider, `https://github.com/acme/repo/pull/${i}`)).toEqual({
                repository: 'acme/repo',
                number: i,
            });
        }
        expect(parseSessionPullRequestUrl(provider, 'https://github.com/acme/repo/issues/1')).toBeNull();
        // On HEAD: compiles 101 RegExp instances; after: <= 1.
        expect(compiled).toBeLessThanOrEqual(1);
    });

    it('renderConversationPairingDeepLink reuses module-level TextEncoder', () => {
        const OrigEncoder = globalThis.TextEncoder;
        let encoderCount = 0;
        vi.stubGlobal('TextEncoder', vi.fn(function (this: unknown) {
            encoderCount += 1;
            return new OrigEncoder();
        }));

        for (let i = 0; i < 50; i += 1) {
            const url = renderConversationPairingDeepLink({
                template: 'https://t.me/ExampleBot?start={{token}}',
                normalizedToken: 'ABCD2345',
            });
            expect(url).toBe('https://t.me/ExampleBot?start=ABCD2345');
        }
        // On HEAD: constructs 50 TextEncoder instances; after: 0.
        expect(encoderCount).toBe(0);
    });
});

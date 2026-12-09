import { afterEach, describe, expect, it, vi } from 'vitest';

import { readTriageResourceIntent } from './ui/contributions.js';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('W65-PLUGINS-P6 Triage performance cost contracts', () => {
    it('readTriageResourceIntent matches GitHub URLs with zero per-call RegExp compilations', () => {
        const OrigRegExp = globalThis.RegExp;
        let compiled = 0;
        const RegExpSpy = vi.fn(function (this: unknown, pattern: string | RegExp, flags?: string) {
            compiled += 1;
            return new OrigRegExp(pattern, flags);
        }) as unknown as RegExpConstructor;
        vi.stubGlobal('RegExp', RegExpSpy);

        for (let i = 0; i < 100; i += 1) {
            expect(readTriageResourceIntent(`https://github.com/acme/repo/pull/${i + 1}`)?.kind).toBe('pullRequest');
            expect(readTriageResourceIntent(`https://github.com/acme/repo/issues/${i + 1}`)?.kind).toBe('issue');
            expect(readTriageResourceIntent(`https://github.com/acme/repo/security/dependabot/${i + 1}`)?.kind).toBe('securityAlert');
            expect(readTriageResourceIntent(`https://example.com/other/${i}`)).toBeUndefined();
        }
        // On HEAD: compiles up to 900 RegExp instances; after: 0.
        expect(compiled).toBe(0);
    });
});

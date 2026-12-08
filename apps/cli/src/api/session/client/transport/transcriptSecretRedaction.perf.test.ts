import { describe, expect, it, vi } from 'vitest';

import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import {
    redactTranscriptSecrets,
    registerTranscriptSecret,
    TRANSCRIPT_SECRET_REDACTED,
} from './transcriptSecretRedaction';

describe('transcriptSecretRedaction steady-state hot-path cost contract', () => {
    it('caches compiled secret matcher and avoids per-message sort and clean-object entry allocations', async () => {
        const releases: Array<() => void> = [];
        try {
            await runAddedHostedSession(
                { environment: { HAPPIER_TEST_ACCOUNT: 'perf' }, workingDirectory: '/tmp/perf', end: () => {} },
                async () => {
                    for (let i = 0; i < 25; i += 1) {
                        releases.push(registerTranscriptSecret(`secret-token-${i}-a+b(c)[d]{e}$`));
                    }

                    const payload = {
                        type: 'tool-result',
                        output: {
                            stdout: 'ordinary compiler output without any secret values\n'.repeat(20),
                            stderr: '',
                            meta: { exitCode: 0, lines: ['line-1', 'line-2', 'line-3'] },
                        },
                    };

                    // Warm once to compile the cached matcher for this secret set.
                    expect(redactTranscriptSecrets(payload)).toBe(payload);

                    const sortSpy = vi.spyOn(Array.prototype, 'sort');
                    const entriesSpy = vi.spyOn(Object, 'entries');
                    try {
                        for (let i = 0; i < 200; i += 1) {
                            expect(redactTranscriptSecrets(payload)).toBe(payload);
                        }
                        expect(sortSpy).toHaveBeenCalledTimes(0);
                        expect(entriesSpy).toHaveBeenCalledTimes(0);
                    } finally {
                        sortSpy.mockRestore();
                        entriesSpy.mockRestore();
                    }

                    // Verify actual redaction still masks regex-metacharacter secrets and longest-first overlaps.
                    const shortRelease = registerTranscriptSecret('overlap');
                    const longRelease = registerTranscriptSecret('overlap-longer');
                    try {
                        expect(redactTranscriptSecrets({
                            text: 'a secret-token-7-a+b(c)[d]{e}$ and overlap-longer and overlap',
                        })).toEqual({
                            text: `a ${TRANSCRIPT_SECRET_REDACTED} and ${TRANSCRIPT_SECRET_REDACTED} and ${TRANSCRIPT_SECRET_REDACTED}`,
                        });
                    } finally {
                        shortRelease();
                        longRelease();
                    }
                },
            );
        } finally {
            for (const release of releases) release();
        }
    });
});

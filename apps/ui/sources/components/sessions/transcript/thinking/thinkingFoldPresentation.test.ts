import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) => key === 'session.transcriptNavigation.durationSeconds'
        ? `${String(params?.seconds)}s`
        : params?.duration ? `${key}:${String(params.duration)}` : key,
}));

const { resolveThinkingFoldPresentation } = await import('./thinkingFoldPresentation');

const SETTLED = { createdAt: 10_000, sourceCreatedAt: 10_000, sourceUpdatedAt: 19_000 } as const;

describe('resolveThinkingFoldPresentation (#996)', () => {
    it('Compact leads a settled thought with how long it took, from the row\'s own timestamps; its summary still follows', () => {
        expect(resolveThinkingFoldPresentation({ density: 'compact', streaming: false, message: SETTLED }))
            .toEqual({ label: 'session.transcriptThinking.thoughtFor:9s' });
    });

    it('reads as shipped when the duration is unknown, while it still streams, and in Full', () => {
        const shipped = { label: 'sessionInfo.thinking' };
        expect(resolveThinkingFoldPresentation({ density: 'compact', streaming: false, message: { createdAt: 10_000 } })).toEqual(shipped);
        expect(resolveThinkingFoldPresentation({ density: 'compact', streaming: true, message: SETTLED })).toEqual(shipped);
        expect(resolveThinkingFoldPresentation({ density: 'full', streaming: false, message: SETTLED })).toEqual(shipped);
    });
});

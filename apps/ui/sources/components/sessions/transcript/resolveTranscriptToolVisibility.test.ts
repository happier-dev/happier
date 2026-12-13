import { describe, expect, it } from 'vitest';
import { resolveTranscriptToolVisibility } from './resolveTranscriptToolVisibility';

describe('transcript tool visibility', () => {
    it('defaults Bots to Hidden while preserving an explicit Grouped Session choice', () => {
        expect(resolveTranscriptToolVisibility({ isBot: true }).toolCalls).toBe('hidden');
        expect(resolveTranscriptToolVisibility({ isBot: true, sessionOverride: 'grouped' }).toolCalls).toBe('grouped');
        expect(resolveTranscriptToolVisibility({ isBot: false, accountToolCalls: 'hidden' }).toolCalls).toBe('hidden');
    });

    it('prefers the authorized Session choice, then Bot inheritance, then the Account default', () => {
        expect(resolveTranscriptToolVisibility({ sessionOverride: 'shown', isBot: true, accountToolCalls: 'grouped' }).showToolCalls).toBe(true);
        expect(resolveTranscriptToolVisibility({ sessionOverride: 'grouped', isBot: false, accountToolCalls: 'shown' }).showToolCalls).toBe(false);
        expect(resolveTranscriptToolVisibility({ isBot: true, accountToolCalls: 'shown' }).showToolCalls).toBe(false);
        expect(resolveTranscriptToolVisibility({ isBot: false }).showToolCalls).toBe(true);
    });

    it('forces grouping and zero previews over contrary saved knobs while grouped', () => {
        expect(resolveTranscriptToolVisibility({ isBot: false, accountToolCalls: 'grouped',
            groupToolCalls: false, collapsedPreviewCount: 3 })).toEqual({
            toolCalls: 'grouped', showToolCalls: false, groupingMode: 'linear', groupToolCalls: true, collapsedPreviewCount: 0, autoExpand: false,
        });
        expect(resolveTranscriptToolVisibility({ sessionOverride: 'shown', isBot: true, accountToolCalls: 'grouped',
            groupToolCalls: false, collapsedPreviewCount: 3 })).toEqual({
            toolCalls: 'shown', showToolCalls: true, groupingMode: 'linear', groupToolCalls: false, collapsedPreviewCount: 3, autoExpand: true,
        });
    });
});

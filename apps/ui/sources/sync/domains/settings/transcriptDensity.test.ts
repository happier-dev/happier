import { describe, expect, it } from 'vitest';

import {
    applyTranscriptDensityOverlay,
    resolveTranscriptDensity,
} from './transcriptDensity';

describe('transcript density (#996)', () => {
    it('Auto is Compact on a phone-class window and Full otherwise; an explicit choice wins on every device', () => {
        expect(resolveTranscriptDensity('auto', 'phone')).toBe('compact');
        expect(resolveTranscriptDensity('auto', 'tablet')).toBe('full');
        expect(resolveTranscriptDensity('compact', 'tablet')).toBe('compact');
        expect(resolveTranscriptDensity('full', 'phone')).toBe('full');
    });

    it('reads a stored value it does not know as Auto', () => {
        expect(resolveTranscriptDensity('bogus' as never, 'phone')).toBe('compact');
        expect(resolveTranscriptDensity(undefined as never, 'tablet')).toBe('full');
    });

    it('Compact folds thinking, previews no tool rows and titles each call; it never shows what the person hid', () => {
        expect(applyTranscriptDensityOverlay('sessionThinkingInlinePresentation', 'full', 'compact')).toBe('summary');
        expect(applyTranscriptDensityOverlay('transcriptToolCallsCollapsedPreviewCount', 3, 'compact')).toBe(0);
        expect(applyTranscriptDensityOverlay('toolViewDetailLevelDefault', 'full', 'compact')).toBe('title');
        expect(applyTranscriptDensityOverlay('sessionThinkingDisplayMode', 'hidden', 'compact')).toBe('hidden');
        expect(applyTranscriptDensityOverlay('sessionThinkingDisplayMode', 'tool', 'compact')).toBe('tool');
    });

    it('Full reads the saved settings unchanged', () => {
        expect(applyTranscriptDensityOverlay('sessionThinkingInlinePresentation', 'full', 'full')).toBe('full');
        expect(applyTranscriptDensityOverlay('transcriptToolCallsCollapsedPreviewCount', 5, 'full')).toBe(5);
        expect(applyTranscriptDensityOverlay('toolViewDetailLevelDefault', 'summary', 'full')).toBe('summary');
    });
});

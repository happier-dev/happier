import { describe, expect, it } from 'vitest';

import { t } from '@/text';
import { formatTranscriptNavigationClockTime, formatTranscriptNavigationDay } from './transcriptNavigationTimeFormat';

describe('formatTranscriptNavigationDay', () => {
    it.each([
        ['spring', 2, 8],
        ['autumn', 10, 1],
    ])('calls the preceding local day Yesterday across the %s clock change', (_season, month, day) => {
        const yesterday = new Date(2026, month, day).getTime();
        const today = new Date(2026, month, day + 1, 12).getTime();
        expect(formatTranscriptNavigationDay(yesterday, today).name).toBe(t('sessionHistory.yesterday'));
    });
});

describe('formatTranscriptNavigationClockTime', () => {
    it('uses a compact 24-hour clock without an AM/PM suffix even in a 12-hour locale', () => {
        expect(formatTranscriptNavigationClockTime(new Date(2026, 9, 3, 15, 30).getTime())).toBe('15:30');
    });
});

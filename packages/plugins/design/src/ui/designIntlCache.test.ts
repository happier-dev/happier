import { afterEach, expect, it, vi } from 'vitest';
import { formatDesignDateTime } from './designIntlCache.js';

afterEach(() => { vi.useRealTimers(); });

it('names the day of a recent save and dates an older one, by calendar day', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 30, 0, 30) });
    const said = (...at: [number, number, number, number, number]) => formatDesignDateTime(new Date(...at).getTime()).replace(/\u202f/gu, ' ');
    expect(said(2026, 11, 30, 0, 10)).toBe('Today 12:10 AM');
    expect(said(2026, 11, 29, 23, 50)).toBe('Yesterday 11:50 PM');
    expect(said(2026, 11, 28, 9, 15)).toBe('Mon 9:15 AM');
    expect(said(2026, 10, 14, 9, 15)).toBe('Nov 14, 9:15 AM');
    expect(said(2025, 11, 30, 9, 15)).toBe('Dec 30, 2025, 9:15 AM');
});

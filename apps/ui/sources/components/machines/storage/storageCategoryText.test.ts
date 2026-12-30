import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const { formatStorageDay } = await import('./storageCategoryText');

afterEach(() => vi.useRealTimers());

describe('formatStorageDay', () => {
    it('names the year of a day outside the current year and leaves it out inside it', () => {
        vi.useFakeTimers({ now: new Date(2026, 11, 30, 12), toFake: ['Date'] });

        expect(formatStorageDay(new Date(2026, 11, 31, 12).getTime())).not.toContain('2026');
        expect(formatStorageDay(new Date(2027, 11, 30, 12).getTime())).toContain('2027');
        expect(formatStorageDay(new Date(2025, 11, 30, 12).getTime())).toContain('2025');
    });
});

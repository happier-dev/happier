import { describe, expect, it } from 'vitest';
import { localSettingsParse } from './localSettings';

describe('sidebar navigation defaults', () => {
    it('places navigation at the top without changing explicit placement choices', () => {
        expect(localSettingsParse({}).navigationPresentation).toBe('sidebarTop');
        expect(localSettingsParse({ navigationPresentation: 'future' }).navigationPresentation).toBe('sidebarTop');
        expect(localSettingsParse({ navigationPresentation: 'rail' }).navigationPresentation).toBe('rail');
        expect(localSettingsParse({ navigationPresentation: 'sidebarBottom' }).navigationPresentation).toBe('sidebarBottom');
    });
});

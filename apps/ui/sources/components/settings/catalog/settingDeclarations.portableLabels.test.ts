import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

import { readBuiltInSettingDeclarationV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { SETTINGS_PAGE_DECLARATIONS } from './settingsPageDeclarations';

describe('built-in setting labels', () => {
    it('leave the row title to its translated key instead of the portable row’s English text', () => {
        const english: string[] = [];
        for (const page of SETTINGS_PAGE_DECLARATIONS) {
            for (const setting of Object.values(page.settings)) {
                const portable = setting.anchor ? readBuiltInSettingDeclarationV1(setting.anchor) : null;
                if (!portable || setting.contribution) continue;
                if (setting.title !== undefined && setting.title === portable.title) english.push(setting.anchor!);
                if (setting.description !== undefined && setting.description === portable.description) english.push(`${setting.anchor}:description`);
            }
        }
        expect(english).toEqual([]);
    });
});

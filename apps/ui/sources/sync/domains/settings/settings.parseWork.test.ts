import { AccountSettingsSchema, ACCOUNT_SETTING_ARTIFACTS } from '@happier-dev/protocol/account/settings/accountSettings';
import { expect, it, vi } from 'vitest';

import { settingsDefaults, settingsParse } from './settings';

it('parses each stored value once before applying compatibility projections', () => {
    const avatar = vi.spyOn(ACCOUNT_SETTING_ARTIFACTS.shape.avatarStyle._zod, 'run');
    const document = vi.spyOn(AccountSettingsSchema._zod, 'run');
    try {
        const input = {
            avatarStyle: 'gradient',
            providerDefaultModelSelectionsByAgentTargetKeyV1: {},
            multiProviderPoolsV1: [],
        };
        expect(settingsParse(input)).toMatchObject(input);
        expect(avatar).toHaveBeenCalledTimes(1);
        expect(document).toHaveBeenCalledTimes(1);

        document.mockClear();
        avatar.mockClear();
        expect(settingsParse({ ...input, preferredLanguage: 'zh' })).toMatchObject({
            ...input,
            preferredLanguage: 'zh-Hans',
        });
        expect(avatar).toHaveBeenCalledTimes(1);
        expect(document).toHaveBeenCalledTimes(1);
    } finally {
        avatar.mockRestore();
        document.mockRestore();
    }
});

it('still defaults invalid stored values on the same compatibility load', () => {
    const settings = settingsParse({
        avatarStyle: 'invalid',
        multiProviderPoolsV1: 'invalid',
        preferredLanguage: 'zh',
    });
    expect(settings.avatarStyle).toBe(settingsDefaults.avatarStyle);
    expect(settings.multiProviderPoolsV1).toEqual(settingsDefaults.multiProviderPoolsV1);
    expect(settings.preferredLanguage).toBe('zh-Hans');
});

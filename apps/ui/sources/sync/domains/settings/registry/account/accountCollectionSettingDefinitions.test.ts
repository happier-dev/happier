import { describe, expect, it } from 'vitest';
import { settingsParse, applySettings } from '../../settings';
import { ACCOUNT_COLLECTION_SETTING_DEFINITIONS } from './accountCollectionSettingDefinitions';

describe('backend ordering account setting', () => {
    it('defaults old settings and normalizes stable keys without discarding other preferences', () => {
        const old = settingsParse({ favoriteBackendTargetKeysV1: ['agent:claude'] });
        expect(old.backendOrderTargetKeysV1).toEqual([]);
        const parsed = settingsParse({ ...old, backendOrderTargetKeysV1: [' agent:codex ', 'invalid', 'agent:codex', null, 'acpBackend:review', 'agent:future-provider'] });
        expect(parsed.backendOrderTargetKeysV1).toEqual(['agent:codex', 'acpBackend:review', 'agent:future-provider']);
        const reread = settingsParse(JSON.parse(JSON.stringify(applySettings(parsed, { backendOrderTargetKeysV1: ['agent:claude', 'agent:codex'] }))));
        expect(reread.backendOrderTargetKeysV1).toEqual(['agent:claude', 'agent:codex']);
        expect(reread.favoriteBackendTargetKeysV1).toEqual(['agent:claude']);
        expect(ACCOUNT_COLLECTION_SETTING_DEFINITIONS.backendOrderTargetKeysV1.storageScope).toBe('account');
        expect(ACCOUNT_COLLECTION_SETTING_DEFINITIONS.backendOrderTargetKeysV1.analytics?.privacy).toBe('count_only');
    });
});

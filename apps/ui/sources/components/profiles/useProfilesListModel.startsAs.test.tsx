import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { installProfilesCommonModuleMocks } from './profilesTestHelpers';

installProfilesCommonModuleMocks({
    storage: async () => {
        const { createStorageModuleStub, createUseSettingMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({ useSetting: createUseSettingMock() });
    },
});

// The Home's Role read, which the list asks for only when a Preset starts as one.
vi.mock('@/components/roles/catalog/useRoleCatalog', () => ({
    useRoleCatalog: (_serverId: unknown, _addressed: unknown, enabled: boolean) => ({
        entries: enabled ? [{ roleId: 'assistant', role: { roleId: 'assistant', name: 'Assistant' } }] : [],
    }),
}));

const { t } = await import('@/text');
const { useProfilesListModel } = await import('./useProfilesListModel');

describe('useProfilesListModel', () => {
    it('names the Role of the ready-made Work preset, which has no Agent of its own', async () => {
        const { getCurrent } = await renderHook(() => useProfilesListModel({
            customProfiles: [], favoriteProfileIds: [], includeDisabledProfiles: true, machineId: null }));
        const model = getCurrent();
        const work = model.groups.builtInProfiles.find(profile => profile.id === 'builtin:work');
        if (!work) throw new Error('the Work preset is not listed');
        // What it also sets tells it apart; the facts that name its Agent stay without it.
        expect(model.describeProfile(work)).toBe(joinHappierFacts(roleDisplayName({ roleId: 'assistant', name: 'Assistant' }),
            t('profilesPage.factNoFolder'), t('profilesPage.factToolCallsHidden')));
        expect(model.describeProfileFacts(work)).toBe(roleDisplayName({ roleId: 'assistant', name: 'Assistant' }));
    });
});

import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { AIBackendProfileSchema } from '@/sync/domains/profiles/profileCompatibility';
import { installProfilesCommonModuleMocks } from './profilesTestHelpers';

const startTargetMocks = vi.hoisted(() => ({
    crews: { items: [{ crewId: 'crew-1', name: 'Release crew' }], pending: false },
    machines: { 'machine-1': 'Build box' } as Record<string, string>,
}));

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

vi.mock('@/components/settings/crews/useCrewCollection', () => ({
    useScopedCrewActions: () => ({ api: {}, ready: true }),
    useCrewCollection: () => startTargetMocks.crews,
}));
vi.mock('@/sync/store/hooks', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/store/hooks')>(),
    useMachineDisplayNamesById: () => startTargetMocks.machines,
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

    it('names the Crew and fixed Machine a Preset starts with', async () => {
        const preset = {
            ...AIBackendProfileSchema.parse({
                id: 'release-preset', name: 'Release preset', compatibility: {}, compatibilityByTargetKey: {},
                placement: { fixed: { serverId: 'server-1', machineId: 'machine-1' } },
                environmentVariables: [], isBuiltIn: false, createdAt: 1, updatedAt: 1, version: '1.0.0',
            }),
            startsAs: { kind: 'crew' as const, crewId: 'crew-1' },
        };
        const { getCurrent } = await renderHook(() => useProfilesListModel({
            customProfiles: [preset], favoriteProfileIds: [], includeDisabledProfiles: true, machineId: null, serverId: 'server-1',
        }));
        const model = getCurrent();
        expect(model.describeProfile(preset)).toBe(joinHappierFacts('Release crew', 'Build box'));
        // A fixed Machine never takes the place of who does the work.
        expect(model.describeProfile({ ...preset, startsAs: { kind: 'role', roleId: 'assistant' } }))
            .toBe(joinHappierFacts(roleDisplayName({ roleId: 'assistant', name: 'Assistant' }), 'Build box'));
    });
});

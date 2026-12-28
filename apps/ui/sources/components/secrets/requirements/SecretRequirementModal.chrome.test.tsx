import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';

import { createPassThroughModule } from '@/dev/testkit/mocks/components';
import {
    findTestInstanceByTypeContainingText,
    renderScreen,
    pressTestInstanceAsync,
} from '@/dev/testkit';
import { createStorageModuleStub } from '@/dev/testkit/mocks/storage';
import { resolveStrictV2ProfileSecretReadiness } from '@/components/sessions/new/modules/resolveStrictV2ProfileSecretReadiness';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { resolveSavedSecretReference } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { applySecretRequirementResult } from '@/utils/secrets/secretRequirementApply';
import type { MachinePreviewEnvResult } from '@/sync/ops/machines';
import { SecretRequirementModal } from './SecretRequirementModal';
import { SecretRequirementScreen } from './SecretRequirementScreen';

const sharedEntries = [{
    ref: 'happier:shared-secret:v1:shared-a', source: 'shared_resource', relationship: 'recipient',
    name: 'Team key', kind: 'apiKey', ownerAccountId: 'owner-a', revision: 1, materialStatus: 'ready',
    capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
}] as const;
let observedSharedEntries: unknown;
let observedListProps: Record<string, unknown> = {};

// Parameterized copy keeps its params, so the machine a message names is observable.
// These factories are hoisted before the static testkit's imports reach text.
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

vi.mock('@expo/vector-icons', () => ({
    Ionicons: () => null,
}));

vi.mock('react-native-safe-area-context', async () =>
    (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock());

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/serverProfiles')).createPartialServerProfilesModuleMock(importOriginal, {
        overrides: { getActiveServerId: () => 'focused-home' },
    }));

vi.mock('@/sync/ops', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops')>(),
    machinePreviewEnv: async (_machineId: string, _request: unknown, options?: { serverId?: string }): Promise<MachinePreviewEnvResult> => {
        if (!machineEnv.ready) return { supported: false };
        const isSet = machineEnv.onlyOn === null || machineEnv.onlyOn === options?.serverId;
        return { supported: true, response: {
            policy: 'redacted',
            values: { OPENAI_API_KEY: {
                isSet, value: null, display: isSet ? 'redacted' : 'unset',
                isSensitive: true, isForcedSensitive: true, sensitivitySource: 'forced',
            } },
        } };
    },
}));

const machineEnv = vi.hoisted(() => ({ ready: false, onlyOn: null as string | null }));
const machineState = vi.hoisted(() => ({ value: null as null | { id: string; metadata: Record<string, unknown> } }));
const renderedItemTitles = vi.hoisted(() => [] as string[]);

vi.mock('@/sync/domains/state/storage', () => ({
    ...createStorageModuleStub({
        useServerScopedMachine: () => machineState.value,
    }),
}));

vi.mock('@/utils/sessions/machineUtils', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/sessions/machineUtils')>(),
    isMachineOnline: () => false,
}));

vi.mock('@/components/secrets/SecretsList', () => ({
    SecretsList: (props: { sharedEntries?: unknown }) => {
        observedSharedEntries = props.sharedEntries;
        observedListProps = props;
        return null;
    },
}));

const catalogPersonalSecrets = [{ id: 'personal-record', name: 'My key', kind: 'apiKey' as const,
    encryptedValue: { _isSecretValue: true as const, value: 'sk-personal' }, createdAt: 1, updatedAt: 1 }];
vi.mock('@/components/secrets/useSavedSecretCatalog', () => ({
    useSavedSecretCatalog: () => ({
        sharedEntries,
        personalSecrets: catalogPersonalSecrets,
        personalMutationsAvailable: true,
        personalMutations: {
            create: vi.fn(),
            rename: vi.fn(),
            rotate: vi.fn(),
            delete: vi.fn(),
        },
    }),
}));

vi.mock('@/components/ui/lists/ItemList', () => ({
    ItemListStatic: ({ children }: { children?: React.ReactNode }) => React.createElement('ItemListStatic', null, children ?? null),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: ({ children }: { children?: React.ReactNode }) => React.createElement('ItemGroup', null, children ?? null),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: { title?: unknown }) => {
        if (typeof props.title === 'string') renderedItemTitles.push(props.title);
        return null;
    },
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: { items?: ReadonlyArray<{ title?: unknown }> }) => {
        for (const item of props.items ?? []) {
            if (typeof item.title === 'string') renderedItemTitles.push(item.title);
        }
        return React.createElement('DropdownMenu', props);
    },
}));

vi.mock('@/components/ui/scroll/useScrollEdgeFades', () => ({
    useScrollEdgeFades: () => ({
        onViewportLayout: () => {},
        onContentSizeChange: () => {},
        onScroll: () => {},
    }),
}));

vi.mock('@/components/ui/scroll/ScrollEdgeFades', () => ({
    ScrollEdgeFades: () => null,
}));

vi.mock('@/components/ui/scroll/ScrollEdgeIndicators', () => ({
    ScrollEdgeIndicators: () => null,
}));

vi.mock('@/components/ui/text/Text', () => ({
    ...createPassThroughModule(['Text', 'TextInput']),
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('SecretRequirementModal', () => {
    it.each([
        { entry: 'native screen', Picker: SecretRequirementScreen },
        { entry: 'web dialog', Picker: SecretRequirementModal },
    ])('offers the launch Home Machine environment in the $entry', async ({ entry, Picker }) => {
        const profile = AIBackendProfileSchema.parse({
            id: 'p-cross-home', name: 'Profile', envVarRequirements: [{ name: 'OPENAI_API_KEY', required: true, kind: 'secret' }],
        });
        machineEnv.ready = true;
        machineEnv.onlyOn = 'launch-home';
        const onResolve = vi.fn();
        try {
            const screen = await renderScreen(<Picker machineServerId="launch-home"
                profile={profile}
                secretEnvVarName="OPENAI_API_KEY"
                machineId={`cross-home-machine-${entry}`}
                accountScope={{ serverId: 'focused-home', accountId: 'saved-secrets-account' }}
                defaultSecretId={null}
                strictLaunch
                onResolve={onResolve}
                onClose={() => {}}
            />);
            const menu = () => screen.tree.find(node => String(node.type) === 'DropdownMenu');
            await vi.waitFor(() => {
                const choices = menu().props.items as ReadonlyArray<{ id: string; disabled?: boolean }>;
                expect(choices.find(choice => choice.id === 'machine')?.disabled).toBe(false);
            });
            await React.act(async () => menu().props.onSelect('machine'));
            expect(onResolve).toHaveBeenCalledWith({ action: 'useMachine', envVarName: 'OPENAI_API_KEY' });
            await screen.unmount();
        } finally {
            machineEnv.ready = false;
            machineEnv.onlyOn = null;
        }
    });

    it.each([
        { name: 'chooses a saved reference', defaultSecretId: null, machineReady: false, machineChoice: false },
        { name: 'uses the Machine fallback', defaultSecretId: null, machineReady: true, machineChoice: true },
        { name: 'shows the saved binding when the Machine also has a value', defaultSecretId: 'personal-record', machineReady: true, machineChoice: false },
    ])('$name for a Machine start', async ({ defaultSecretId, machineReady, machineChoice }) => {
        machineEnv.ready = machineReady;
        const profile = AIBackendProfileSchema.parse({
            id: 'p1', name: 'Profile', envVarRequirements: [{ name: 'OPENAI_API_KEY', required: true, kind: 'secret' }],
        });
        const defaultBindings: Record<string, string> = defaultSecretId ? { OPENAI_API_KEY: defaultSecretId } : {};
        const selectedSecretIds: Record<string, string> = defaultSecretId ? { OPENAI_API_KEY: '' } : {};
        const onResolve = vi.fn<React.ComponentProps<typeof SecretRequirementModal>['onResolve']>();
        try {
            const screen = await renderScreen(<SecretRequirementModal
                profile={profile}
                secretEnvVarName="OPENAI_API_KEY"
                machineId={`machine-1-${machineReady}`}
                machineServerId="focused-home"
                defaultSecretId={defaultSecretId}
                selectedSecretIdByEnvVarName={selectedSecretIds}
                strictLaunch
                onResolve={onResolve}
                onClose={() => {}}
            />);
            const menu = await vi.waitFor(() => {
                const dropdown = screen.tree.find(node => String(node.type) === 'DropdownMenu');
                expect(dropdown.props.selectedId).toBe(machineChoice ? 'machine' : 'saved');
                return dropdown;
            });
            const choices = menu.props.items as ReadonlyArray<{ id: string; disabled?: boolean }>;
            expect(choices.map(choice => choice.id)).not.toContain('once');
            if (defaultSecretId) expect(choices.map(choice => choice.id)).not.toContain('machine');
            expect(menu.props.selectedId).toBe(machineChoice ? 'machine' : 'saved');

            if (machineChoice) {
                expect(choices.find(choice => choice.id === 'machine')?.disabled).toBe(false);
                await React.act(async () => menu.props.onSelect('machine'));
                expect(onResolve).toHaveBeenCalledWith({ action: 'useMachine', envVarName: 'OPENAI_API_KEY' });
            } else {
                expect(observedListProps.selectedId).toBe(defaultSecretId ?? '');
                await React.act(async () => {
                    (observedListProps.onSelectId as (id: string) => void)('personal-record');
                });
                expect(onResolve).toHaveBeenCalledWith({
                    action: 'selectSaved', envVarName: 'OPENAI_API_KEY', secretId: 'personal-record', setDefault: false,
                });
            }
            const applied = applySecretRequirementResult({
                profileId: profile.id,
                result: onResolve.mock.calls[0]![0],
                selectedSecretIdByProfileIdByEnvVarName: { [profile.id]: selectedSecretIds },
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                secretBindingsByProfileId: { [profile.id]: defaultBindings },
            });
            expect(resolveStrictV2ProfileSecretReadiness({
                profile,
                defaultBindings: applied.nextSecretBindingsByProfileId[profile.id],
                selectedSecretIds: applied.nextSelectedSecretIdByProfileIdByEnvVarName[profile.id],
                sessionOnlyValues: applied.nextSessionOnlySecretValueByProfileIdByEnvVarName[profile.id],
                machineEnvReadyByName: { OPENAI_API_KEY: machineReady },
                resolveSavedSecretReference: ref => resolveSavedSecretReference(null, catalogPersonalSecrets, ref),
            })).toEqual(defaultSecretId || machineChoice ? { ok: true } : {
                ok: true, secretReferenceOverlay: { v: 1, bindings: { OPENAI_API_KEY: { ref: 'personal-record' } } },
            });
        } finally {
            machineEnv.ready = false;
        }
    });

    it('shows unavailable rather than absence or a raw Machine id when the environment cannot be checked', async () => {
        machineState.value = { id: 'f98b860d-63e0-436e', metadata: {} };
        renderedItemTitles.length = 0;
        try {
            await renderScreen(
                React.createElement(SecretRequirementModal, {
                    profile: ({ id: 'p1', name: 'Profile' } satisfies Pick<AIBackendProfile, 'id' | 'name'>) as unknown as AIBackendProfile,
                    secretEnvVarName: 'OPENAI_API_KEY',
                    machineId: 'f98b860d-63e0-436e',
                    defaultSecretId: null,
                    onResolve: () => {},
                    onClose: () => {},
                }),
            );
            expect(renderedItemTitles).toContain('common.unavailable');
            expect(renderedItemTitles.join('\n')).not.toContain('f98b860d');
        } finally {
            machineState.value = null;
        }
    });

    it('drives modal card chrome when setChrome is provided', async () => {

        const setChrome = vi.fn();

        await renderScreen(
            React.createElement(SecretRequirementModal, {
                profile: ({ id: 'p1', name: 'Profile' } satisfies Pick<AIBackendProfile, 'id' | 'name'>) as unknown as AIBackendProfile,
                secretEnvVarName: 'OPENAI_API_KEY',
                machineId: null,
                defaultSecretId: null,
                onResolve: () => {},
                onClose: () => {},
                setChrome,
            }),
        );

        expect(setChrome).toHaveBeenCalledWith(
            expect.objectContaining({
                kind: 'card',
            }),
        );
    });

    it('lists personal keys from the Saved Secret catalog, and manages them only where the surface allows', async () => {
        const profile = ({ id: 'p5', name: 'Profile' } satisfies Pick<AIBackendProfile, 'id' | 'name'>) as unknown as AIBackendProfile;
        await renderScreen(React.createElement(SecretRequirementModal, {
            profile, secretEnvVarName: 'OPENAI_API_KEY', machineId: null, defaultSecretId: null,
            variant: 'defaultForProfile', allowManage: true, onResolve: () => {}, onClose: () => {},
        }));
        // A key created through the catalog's personal Actions is the record the list shows.
        expect(observedListProps.secrets).toBe(catalogPersonalSecrets);
        expect(observedListProps.allowAdd).toBe(true);
        expect(observedListProps.onCreatePersonal).toBeTypeOf('function');
        await renderScreen(React.createElement(SecretRequirementModal, {
            profile, secretEnvVarName: 'OPENAI_API_KEY', machineId: null, defaultSecretId: null,
            variant: 'defaultForProfile', onResolve: () => {}, onClose: () => {},
        }));
        expect(observedListProps.secrets).toBe(catalogPersonalSecrets);
        expect(observedListProps.allowAdd).toBe(false);
        expect(observedListProps.onCreatePersonal).toBeUndefined();
    });

    it('picks a secret without managing it, and leads to Secrets settings for that', async () => {
        const profile = ({ id: 'p6', name: 'Profile' } satisfies Pick<AIBackendProfile, 'id' | 'name'>) as unknown as AIBackendProfile;
        renderedItemTitles.length = 0;
        await renderScreen(React.createElement(SecretRequirementModal, {
            profile, secretEnvVarName: 'OPENAI_API_KEY', machineId: null, defaultSecretId: null,
            allowManage: true, onResolve: () => {}, onClose: () => {},
        }));
        expect(observedListProps.onSelectId).toBeTypeOf('function');
        expect(renderedItemTitles).toContain('profiles.requirements.manageSavedSecrets');
    });

    it('feeds Profile requirements from the same shared catalog as other pickers', async () => {

        await renderScreen(React.createElement(SecretRequirementModal, {
            profile: ({ id: 'p2', name: 'Profile' } satisfies Pick<AIBackendProfile, 'id' | 'name'>) as unknown as AIBackendProfile,
            secretEnvVarName: 'OPENAI_API_KEY', machineId: null, defaultSecretId: null,
            variant: 'defaultForProfile', onResolve: () => {}, onClose: () => {},
        }));

        expect(observedSharedEntries).toBe(sharedEntries);
    });

    it('lets a ready shared secret become a Profile default', async () => {
        const onResolve = vi.fn();
        const onSetDefaultSecretId = vi.fn();

        await renderScreen(React.createElement(SecretRequirementModal, {
            profile: ({ id: 'p4', name: 'Profile' } satisfies Pick<AIBackendProfile, 'id' | 'name'>) as unknown as AIBackendProfile,
            secretEnvVarName: 'OPENAI_API_KEY', machineId: null, defaultSecretId: null,
            variant: 'defaultForProfile', onResolve, onSetDefaultSecretId, onClose: () => {},
        }));

        // The list must not disable shared rows for a Profile default: that was
        // the retired 0.2-coexistence hold on persisted Profile references.
        expect(observedListProps.allowSharedSelection).not.toBe(false);
        await React.act(async () => {
            (observedListProps.onSelectId as (id: string) => void)('happier:shared-secret:v1:shared-a');
        });
        expect(onSetDefaultSecretId).toHaveBeenCalledWith('happier:shared-secret:v1:shared-a');
        expect(onResolve).toHaveBeenCalledWith({
            action: 'selectSaved', envVarName: 'OPENAI_API_KEY',
            secretId: 'happier:shared-secret:v1:shared-a', setDefault: true,
        });
    });

    it('announces Use once as a button and titles the route screen as a page', async () => {
        const { PageHeader } = await import('@/components/ui/layout/PageHeader');
        const screen = await renderScreen(React.createElement(SecretRequirementModal, {
            profile: ({ id: 'p4', name: 'Profile' } satisfies Pick<AIBackendProfile, 'id' | 'name'>) as unknown as AIBackendProfile,
            secretEnvVarName: 'OPENAI_API_KEY', machineId: null, defaultSecretId: null,
            sessionOnlySecretValueByEnvVarName: { OPENAI_API_KEY: 'value' },
            layoutVariant: 'screen',
            onResolve: vi.fn(),
            onClose: vi.fn(),
        }));
        const submit = findTestInstanceByTypeContainingText(
            screen,
            'Pressable',
            'profiles.requirements.actions.useOnceButton',
        );
        expect(submit?.props.role ?? submit?.props.accessibilityRole).toBe('button');
        // The page header titles the screen with the profile it is for; leaving is the navigation's Back, not a close of its own.
        expect(screen.tree.findByType(PageHeader).props).toMatchObject({
            title: 'profiles.requirements.modalTitle',
            meta: [{ key: 'profile', text: 'Profile' }],
        });
        expect(screen.tree.findAll((node) => node.props.accessibilityLabel === 'common.close')).toHaveLength(0);
    });

    it('returns an Enter Once value without normalizing opaque whitespace', async () => {
        const onResolve = vi.fn();
        const screen = await renderScreen(React.createElement(SecretRequirementModal, {
            profile: ({ id: 'p3', name: 'Profile' } satisfies Pick<AIBackendProfile, 'id' | 'name'>) as unknown as AIBackendProfile,
            secretEnvVarName: 'OPENAI_API_KEY', machineId: null, defaultSecretId: null,
            sessionOnlySecretValueByEnvVarName: { OPENAI_API_KEY: '   ' },
            onResolve,
            onClose: vi.fn(),
        }));
        const submit = findTestInstanceByTypeContainingText(
            screen,
            'Pressable',
            'profiles.requirements.actions.useOnceButton',
        );
        expect(submit?.props.disabled).toBe(false);

        await pressTestInstanceAsync(submit, 'use once button');

        expect(onResolve).toHaveBeenCalledWith({
            action: 'enterOnce',
            envVarName: 'OPENAI_API_KEY',
            value: '   ',
        });
    });
});

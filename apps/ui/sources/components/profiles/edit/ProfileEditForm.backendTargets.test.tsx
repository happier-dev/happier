import React from 'react';
import { t } from '@/text';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { AIBackendProfileSchema, type AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { buildBackendTargetKey} from '@happier-dev/protocol/backends/targets/backendTargetRef';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { ProfileEditForm } from './ProfileEditForm';
import { ProfileNameSection } from './ProfileNameSection';
import {
    installProfileEditFormModuleMocks,
    resetProfileEditFormTestState,
    publishProfileEditFormAcpCatalogFixture,
    loadProfileEditFormCatalogFixtureOwners,
    publishProfileEditFormPrivateRowFixture,
} from './profileEditFormTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

resetProfileEditFormTestState();

const capture = vi.hoisted(() => ({
    customBackendPress: null as null | (() => void),
    reset() {
        this.customBackendPress = null;
    },
}));

const settingsState = {
    opencodeBackendMode: 'server',
};
const catalogRecord = AcpCatalogRecordV1Schema.parse({
        v: 1,
        definitions: [
            {
                id: 'custom-backend',
                name: 'custom-backend',
                title: 'Custom Backend',
                launch: { kind: 'command' as const, command: 'custom-acp', args: ['serve'] },
                env: {},
                createdAt: 1,
                updatedAt: 1,
            },
        ],
});
let disposeCatalog: (() => void) | undefined;
let disposePrivateRow: (() => void) | undefined;
beforeEach(async () => {
    disposeCatalog = await publishProfileEditFormAcpCatalogFixture(catalogRecord);
    disposePrivateRow = await publishProfileEditFormPrivateRowFixture(buildProfile());
});
afterEach(() => { standardCleanup(); disposePrivateRow?.(); disposeCatalog?.(); disposeCatalog = undefined; });

installProfileEditFormModuleMocks({
    storageModule: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useSetting: (key: string) => {
                if (key === 'newSessionDefaultPersistenceModeV1') return 'persisted';
                if (key === 'newSessionDefaultPersistenceModeByTargetKeyV1') return {};
                if (key === 'sessionDefaultPermissionModeByTargetKey') return {};
                return (settingsState as any)[key] ?? {};
            },
            useActiveMachineFacts: () => [],
            useMachine: () => null,
            useSettings: () => settingsState,
            useCurrentSecretBindingsByProfileIdMutable: () => [{}, vi.fn()] as const,
            useSettingMutable: (key: string) => {
                if (key === 'favoriteMachines') return [[], vi.fn()] as const;
                if (key === 'secrets') return [[], vi.fn()] as const;
                return [[], vi.fn()] as const;
            },
        });
    },
});

async function loadProfileEditForm() {
    return { ProfileEditForm };
}

await loadProfileEditFormCatalogFixtureOwners();

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureId === 'sessions.direct',
}));


vi.mock('@/agents/hooks/useEnabledAgentIds', () => ({
    useEnabledAgentIds: () => ['codex'],
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: ({ title, selected, onPress }: any) => {
        // The default permission row carries the same title; as a menu trigger it passes `selected`.
        if (title === 'Custom Backend' && selected === undefined && typeof onPress === 'function') {
            capture.customBackendPress = onPress;
        }
        return React.createElement('Item', { title, onPress });
    },
}));

function buildProfile(): AIBackendProfile & { profileRecordRevision: number } {
    return { ...AIBackendProfileSchema.parse({
        id: 'p1',
        name: 'P',
        environmentVariables: [],
        defaultPermissionModeByAgent: {},
        defaultPermissionModeByTargetKey: {},
        defaultPersistenceModeByAgent: {},
        defaultPersistenceModeByTargetKey: {},
        compatibility: { codex: true },
        compatibilityByTargetKey: {
            [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: true,
            [buildBackendTargetKeyV2({ kind: 'backend', backendId: 'custom-backend', configuredBackendId: 'custom-backend', sourceKind: 'configured' })]: false,
        },
        envVarRequirements: [],
        isBuiltIn: false,
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
    }), profileRecordRevision: 1 };
}

describe('ProfileEditForm backend targets', () => {
    it('offers a clearable preferred Agent for an imported single-target legacy profile', async () => {
        const saveRef = { current: null as null | (() => boolean) };
        const onSave = vi.fn((_: AIBackendProfile) => true);
        const profile = { ...buildProfile(), defaultBackendTargetKey: 'agent:happier.agent.codex/codex' };
        const screen = await renderScreen(React.createElement(ProfileEditForm, {
            profile, machineId: null, onSave, onCancel: vi.fn(), saveRef,
        }));
        const picker = screen.findAll(node => node.props.selectedId === profile.defaultBackendTargetKey
            && Array.isArray(node.props.items) && node.props.items.some((item: { id: string }) => item.id === '__none__'))
            .find(node => typeof node.props.onSelect === 'function');
        expect(picker).toBeTruthy();
        await act(async () => { picker?.props.onSelect('__none__'); });
        expect(saveRef.current?.()).toBe(true);
        expect(onSave.mock.calls[0]?.[0].defaultBackendTargetKey).toBeUndefined();
    });

    it('shows an unavailable saved default without clearing it on an unrelated save', async () => {
        const saveRef = { current: null as null | (() => boolean) };
        const onSave = vi.fn((_: AIBackendProfile) => true);
        const profile = { ...buildProfile(), defaultBackendTargetKey: 'agent:acme.review/reviewer' };
        const screen = await renderScreen(React.createElement(ProfileEditForm, {
            profile, machineId: null, onSave, onCancel: vi.fn(), saveRef,
        }));
        const picker = screen.findAll(node => node.props.selectedId === profile.defaultBackendTargetKey
            && Array.isArray(node.props.items) && node.props.items.some((item: { id: string }) => item.id === '__none__'))
            .find(node => typeof node.props.onSelect === 'function');
        expect(picker?.props.itemTrigger.subtitle).toBe(t('common.unavailable'));
        expect(saveRef.current?.()).toBe(true);
        expect(onSave.mock.calls[0]?.[0].defaultBackendTargetKey).toBe(profile.defaultBackendTargetKey);
    });

    it('preserves the unsaved editor through catalog refresh', async () => {
        const [{ getStorage }, , catalog] = await loadProfileEditFormCatalogFixtureOwners();
        const scope = getStorage().getState().settingsScope;
        if (!scope) throw new Error('Expected the profile editor fixture scope');
        const screen = await renderScreen(React.createElement(ProfileEditForm, {
            profile: buildProfile(), machineId: null, onSave: vi.fn(() => true), onCancel: vi.fn(),
        }));
        await act(async () => screen.findByType(ProfileNameSection).props.onChangeName('Unsaved edit'));
        await act(async () => catalog.beginAcpCatalogLoad(scope));
        expect(screen.root.findAll(node => node.props.testID === 'profile-legacy-catalog-availability').length).toBeGreaterThan(0);
        await act(async () => catalog.applyAcpCatalogSnapshot(scope, { status: 'ready', revision: 1, record: catalogRecord }, true));
        expect(screen.findByType(ProfileNameSection).props.name).toBe('Unsaved edit');
    });

    it('keeps every visible Agent excluded when the only allowed one is hidden and the profile is renamed', async () => {
        const saveRef = { current: null as null | (() => boolean) };
        const onSave = vi.fn((_: AIBackendProfile) => true);
        const profile = { ...buildProfile(), compatibility: {},
            compatibilityByTargetKey: { 'agent:happier.agent.codex/codex': false, [buildBackendTargetKeyV2({ kind: 'backend', backendId: 'custom-backend', configuredBackendId: 'custom-backend', sourceKind: 'configured' })]: false, 'agent:happier.agent.gemini/gemini': true } };
        const screen = await renderScreen(React.createElement(ProfileEditForm, {
            profile, machineId: null, onSave, onCancel: vi.fn(), saveRef,
        }));
        await act(async () => screen.findByType(ProfileNameSection).props.onChangeName('Renamed'));
        expect(saveRef.current?.()).toBe(true);
        expect(onSave.mock.calls[0]?.[0].name).toBe('Renamed');
        expect(onSave.mock.calls[0]?.[0].compatibilityByTargetKey).toEqual({ 'agent:happier.agent.codex/codex': false, [buildBackendTargetKeyV2({ kind: 'backend', backendId: 'custom-backend', configuredBackendId: 'custom-backend', sourceKind: 'configured' })]: false, 'agent:happier.agent.gemini/gemini': true });
    });

    it('gives an Agent that arrives later the profile\'s own answer', async () => {
        const [{ getStorage }, , catalog] = await loadProfileEditFormCatalogFixtureOwners();
        const scope = getStorage().getState().settingsScope;
        if (!scope) throw new Error('Expected the profile editor fixture scope');
        const saveRef = { current: null as null | (() => boolean) };
        const onSave = vi.fn((_: AIBackendProfile) => true);
        const late = (id: string) => buildBackendTargetKeyV2({ kind: 'backend', backendId: id, configuredBackendId: id, sourceKind: 'configured' });
        const base = buildProfile();
        const profile = { ...base, compatibilityByTargetKey: { ...base.compatibilityByTargetKey, [late('allowed')]: true, [late('excluded')]: false } };
        await renderScreen(React.createElement(ProfileEditForm, { profile, machineId: null, onSave, onCancel: vi.fn(), saveRef }));
        await act(async () => catalog.applyAcpCatalogSnapshot(scope, { status: 'ready', revision: 2, record: { ...catalogRecord,
            definitions: [...catalogRecord.definitions, ...['allowed', 'excluded'].map(id => ({ ...catalogRecord.definitions[0]!, id, name: id, title: id }))],
        } }, true));
        expect(saveRef.current?.()).toBe(true);
        expect(onSave.mock.calls[0]?.[0].compatibilityByTargetKey).toMatchObject({ [late('allowed')]: true, [late('excluded')]: false });
    });

    it('renders configured ACP backends as editable backend rows and persists target compatibility changes', async () => {
        capture.reset();
        const saveRef = { current: null as null | (() => boolean) };
        const onSave = vi.fn((_: AIBackendProfile) => true);
        const { ProfileEditForm } = await loadProfileEditForm();

        await renderScreen(React.createElement(ProfileEditForm, {
            profile: buildProfile(),
            machineId: null,
            onSave,
            onCancel: vi.fn(),
            saveRef,
        }));

        expect(capture.customBackendPress).toBeTruthy();

        await act(async () => {
            capture.customBackendPress?.();
        });

        const result = saveRef.current?.();
        expect(result).toBe(true);
        expect(onSave.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
            compatibilityByTargetKey: expect.objectContaining({
                [buildBackendTargetKeyV2({
                    kind: 'backend',
                    backendId: 'custom-backend',
                    configuredBackendId: 'custom-backend',
                    sourceKind: 'configured',
                })]: true,
            }),
        }));
    });

    it('clears the saved default when that target is explicitly disabled', async () => {
        capture.reset();
        const saveRef = { current: null as null | (() => boolean) };
        const onSave = vi.fn((_: AIBackendProfile) => true);
        const targetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'custom-backend', configuredBackendId: 'custom-backend', sourceKind: 'configured' });
        const base = buildProfile();
        const profile = { ...base, defaultBackendTargetKey: targetKey,
            compatibilityByTargetKey: { ...base.compatibilityByTargetKey, [targetKey]: true } };
        await renderScreen(React.createElement(ProfileEditForm, { profile, machineId: null, onSave, onCancel: vi.fn(), saveRef }));
        expect(capture.customBackendPress).toBeTruthy();
        await act(async () => { capture.customBackendPress?.(); });
        expect(saveRef.current?.()).toBe(true);
        expect(onSave.mock.calls[0]?.[0].defaultBackendTargetKey).toBeUndefined();
        expect(onSave.mock.calls[0]?.[0].compatibilityByTargetKey[targetKey]).toBe(false);
    });

    it('persists the canonical machine-login target when exactly one login-capable Agent is compatible', async () => {
        const saveRef = { current: null as null | (() => boolean) };
        const onSave = vi.fn((_: AIBackendProfile) => true);
        const { ProfileEditForm } = await loadProfileEditForm();
        const machineLoginProfile = { ...AIBackendProfileSchema.parse({
            ...buildProfile(),
            authMode: 'machineLogin',
            compatibility: { codex: false, customAcp: false },
            compatibilityByTargetKey: {
                [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: true,
                [buildBackendTargetKey({ kind: 'configuredAcpBackend', backendId: 'custom-backend' })]: false,
            },
        }), profileRecordRevision: 1 };

        await renderScreen(React.createElement(ProfileEditForm, {
            profile: machineLoginProfile,
            machineId: null,
            onSave,
            onCancel: vi.fn(),
            saveRef,
        }));

        const result = saveRef.current?.();
        expect(result).toBe(true);
        expect(onSave.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
            authMode: 'machineLogin',
            requiresMachineLoginTargetKey: buildBackendTargetKeyV2({
                kind: 'backend',
                backendId: 'codex',
            }),
            requiresMachineLogin: undefined,
        }));
    });
});

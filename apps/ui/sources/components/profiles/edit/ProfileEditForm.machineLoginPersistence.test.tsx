import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { buildBackendTargetKey} from '@happier-dev/protocol/backends/targets/backendTargetRef';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { ProfileEditForm } from './ProfileEditForm';
import {
    installProfileEditFormModuleMocks,
    resetProfileEditFormTestState,
    publishProfileEditFormAcpCatalogFixture,
    loadProfileEditFormCatalogFixtureOwners,
    publishProfileEditFormPrivateRowFixture,
} from './profileEditFormTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

resetProfileEditFormTestState();
installProfileEditFormModuleMocks({
    storageModule: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useSetting: () => ({}),
            useActiveMachineFacts: () => [],
            useMachine: () => null,
            useSettings: () => settingsState,
            useSettingMutable: () => [{}, vi.fn()] as const,
        });
    },
});

vi.doMock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        rt: { themeName: 'light' },
    });
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));

const settingsState = {};
const catalogRecord = AcpCatalogRecordV1Schema.parse({
        v: 1,
        definitions: [
            {
                id: 'custom-backend',
                name: 'custom-backend',
                title: 'Custom Backend',
                launch: { kind: 'command' as const, command: 'custom-acp', args: ['serve'] },
                env: {},
                auth: { support: 'manual_only', machineLoginKey: 'codex' },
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

await loadProfileEditFormCatalogFixtureOwners();

vi.mock('@/agents/hooks/useEnabledAgentIds', () => ({
    useEnabledAgentIds: () => ['codex'],
}));

vi.mock('@/agents/catalog/catalog', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/agents/catalog/catalog')>();
    return {
        ...actual,
        AGENT_IDS: ['codex'],
        DEFAULT_AGENT_ID: 'codex',
        isBundledAgentId: (value: unknown): value is typeof actual.DEFAULT_AGENT_ID =>
            typeof value === 'string' && value === 'codex',
        getAgentCore: () => {
            const core = actual.getAgentCore('codex');
            if (!core) throw new Error('Expected the bundled Codex Agent core');
            return {
                ...core,
                // Both targets share the same machine-login key; this is the scenario that must clear persistence selection.
                cli: { ...core.cli, machineLoginKey: 'codex' },
                ui: { ...core.ui, agentPickerIconName: 'terminal-outline' },
                sessionStorage: { ...core.sessionStorage, direct: false },
            };
        },
        getAgentBehavior: () => {
            const behavior = actual.getAgentBehavior('codex');
            return {
                ...behavior,
                newSession: {
                    ...behavior.newSession,
                    supportsTranscriptStorageMode: () => true,
                },
            };
        },
    };
});

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: () => null,
}));

vi.mock('@/components/ui/lists/ItemList', () => ({
    ItemList: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: ({ title, onPress }: { title?: string; onPress?: () => void }) => React.createElement('Item', { title, onPress }),
}));

vi.mock('@/components/ui/forms/Switch', () => ({
    Switch: () => null,
}));

vi.mock('@/utils/sessions/machineUtils', () => ({
    isMachineOnline: () => true,
}));

vi.mock('@/sync/domains/profiles/profileUtils', () => ({
    getBuiltInProfileDocumentation: () => null,
}));

vi.mock('@/sync/domains/permissions/permissionModeOptions', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/permissions/permissionModeOptions')>(),
    getPermissionModeLabelForAgentType: () => '',
    getPermissionModeOptionsForAgentType: () => [],
    normalizePermissionModeForAgentType: <T,>(value: T) => value,
}));

vi.mock('@/components/ui/layout/layout', () => ({
    layout: { maxWidth: 900 },
    useLayoutMaxWidth: () => 900,
    useLayoutMaxWidthStyle: () => ({ maxWidth: 900 }),
}));

vi.mock('@/components/secrets/requirements', () => ({
    SecretRequirementModal: () => null,
}));

function buildProfile(): AIBackendProfile & { profileRecordRevision: number } {
    const configuredTargetKey = buildBackendTargetKey({ kind: 'configuredAcpBackend', backendId: 'custom-backend' });

    return {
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
            [configuredTargetKey]: true,
        },
        authMode: 'machineLogin',
        envVarRequirements: [],
        isBuiltIn: false,
        defaultEnabled: true,
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
        profileRecordRevision: 1,
    };
}

describe('ProfileEditForm machine-login persistence', () => {
    it.each([
        { support: 'manual_only', machineLoginKey: 'private-login' },
        { support: 'login_terminal', loginCommand: { command: 'custom-acp', args: ['login'] } },
    ] as const)('saves the authored Custom ACP login target with $support', async auth => {
        const first = catalogRecord.definitions[0]!;
        disposeCatalog?.();
        disposeCatalog = await publishProfileEditFormAcpCatalogFixture(AcpCatalogRecordV1Schema.parse({
            v: 1,
            definitions: [
                { ...first, auth },
                { ...first, id: 'public-backend', name: 'public-backend', title: 'Public Backend', auth: undefined },
            ],
        }));
        const profile = {
            ...buildProfile(),
            compatibility: { codex: false },
            compatibilityByTargetKey: {
                [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: false,
                [buildBackendTargetKey({ kind: 'configuredAcpBackend', backendId: first.id })]: true,
                [buildBackendTargetKey({ kind: 'configuredAcpBackend', backendId: 'public-backend' })]: true,
            },
        };
        disposePrivateRow?.();
        disposePrivateRow = await publishProfileEditFormPrivateRowFixture(profile);
        const onSave = vi.fn((_: AIBackendProfile) => true);
        const saveRef = { current: null as null | (() => boolean) };

        const firstOpen = await renderScreen(<ProfileEditForm profile={profile} machineId={null} onSave={onSave} onCancel={vi.fn()} saveRef={saveRef} />);
        await act(async () => {});

        expect(saveRef.current?.()).toBe(true);
        const saved = onSave.mock.calls[0]![0];
        expect(saved).toMatchObject({
            authMode: 'machineLogin',
            requiresMachineLoginTargetKey: buildBackendTargetKeyV2({
                kind: 'backend', backendId: first.id, configuredBackendId: first.id, sourceKind: 'configured',
            }),
            requiresMachineLogin: undefined,
        });
        await firstOpen.unmount();

        disposePrivateRow?.();
        disposePrivateRow = await publishProfileEditFormPrivateRowFixture(saved);
        const onDirtyChange = vi.fn<(dirty: boolean) => void>();
        const reopened = await renderScreen(<ProfileEditForm profile={saved} machineId={null}
            onSave={onSave} onCancel={vi.fn()} onDirtyChange={onDirtyChange} saveRef={saveRef} />);
        expect(onDirtyChange).toHaveBeenLastCalledWith(false);

        const toggle = () => reopened.findAllByType('Item')
            .find(item => item.props.title === t('profiles.machineLogin.title'))!.props.onPress();
        await act(async () => { toggle(); });
        expect(onDirtyChange).toHaveBeenLastCalledWith(true);
        expect(saveRef.current?.()).toBe(true);
        expect(onSave.mock.lastCall?.[0]).toMatchObject({
            authMode: undefined, requiresMachineLoginTargetKey: undefined, requiresMachineLogin: undefined,
        });

        await act(async () => { toggle(); });
        expect(onDirtyChange).toHaveBeenLastCalledWith(false);
        expect(saveRef.current?.()).toBe(true);
        expect(onSave.mock.lastCall?.[0]).toMatchObject({
            authMode: 'machineLogin', requiresMachineLoginTargetKey: saved.requiresMachineLoginTargetKey, requiresMachineLogin: undefined,
        });
    });

    it('clears machine-login persistence when multiple compatible targets share a machine-login key', async () => {
        const saveRef = { current: null as null | (() => boolean) };
        const onSave = vi.fn((_: AIBackendProfile) => true);
        const configuredTargetKey = buildBackendTargetKey({ kind: 'configuredAcpBackend', backendId: 'custom-backend' });

        await renderScreen(React.createElement(ProfileEditForm, {
                    profile: buildProfile(),
                    machineId: null,
                    onSave,
                    onCancel: vi.fn(),
                    saveRef,
                }));

        // Flush machine-login reconciliation effects.
        await act(async () => {});

        const result = saveRef.current?.();
        expect(result).toBe(true);
        expect(onSave).toHaveBeenCalledTimes(1);
        const savedProfile = onSave.mock.calls[0]?.[0] as AIBackendProfile | undefined;
        expect(savedProfile).toEqual(expect.objectContaining({
            authMode: undefined,
            requiresMachineLoginTargetKey: undefined,
        }));
        expect(savedProfile?.compatibilityByTargetKey).toEqual(expect.objectContaining({
            [buildBackendTargetKeyV2({
                kind: 'backend',
                backendId: 'codex',
                sourceKind: 'built_in',
            })]: true,
            [buildBackendTargetKeyV2({
                kind: 'backend',
                backendId: 'custom-backend',
                configuredBackendId: 'custom-backend',
                sourceKind: 'configured',
            })]: true,
        }));
    });
});

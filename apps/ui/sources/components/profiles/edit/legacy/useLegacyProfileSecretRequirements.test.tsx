import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';

import { createRenderCommitCounter, renderHook, useRenderCommitCounter } from '@/dev/testkit';
import { AIBackendProfileSchema } from '@/sync/domains/profiles/profileCompatibility';
import type { SecretRequirementModalResult } from '@/components/secrets/requirements';
import { useLegacyProfileSecretRequirements } from './useLegacyProfileSecretRequirements';
import { storage } from '@/sync/domains/state/storage';
import { settingsParse } from '@/sync/domains/settings/settings';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { applyProfileCatalogSnapshot, beginProfileCatalogLoad, getProfileCatalogSnapshot, resetProfileCatalogSnapshotsForTests } from '@/sync/store/settings/profileCatalogSnapshot';
import { applySavedSecretCatalogPage, resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { readAiLaunchProfileRecords, type AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import { ProfileRecordV1Schema, type ProfileRecordV1 } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';

const previousSettings = storage.getState().settings;
const previousScope = storage.getState().settingsScope;
const scope: AccountSettingsScope = { serverId: 'home', accountId: 'account' };
afterEach(() => {
    storage.setState({ settings: previousSettings, settingsScope: previousScope });
    resetProfileCatalogSnapshotsForTests();
    resetSavedSecretCatalogSnapshotsForTests();
});

function publishProfile(profile: AiLaunchProfile, secretBindings: ProfileRecordV1['secretBindings']) {
    storage.setState({ settingsScope: scope });
    applyProfileCatalogSnapshot(scope, { status: 'ready', source: 'destination', authority: 'active', control: null,
        controlRevision: 1, referenceGuardRevision: 1, diagnostics: [], records: [{ revision: 7,
            record: ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'legacy', profile: AIBackendProfileSchema.parse(profile) },
                enabled: false, promptStack: [], secretBindings }) }] }, true);
}

const capture = vi.hoisted(() => ({
    modalShow: vi.fn(),
    modalAlert: vi.fn(),
}));

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { show: capture.modalShow, alert: capture.modalAlert },
}).module);

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

describe('useLegacyProfileSecretRequirements', () => {
    it('refuses Save when matching private bindings were not captured', async () => {
        const profile = { ...AIBackendProfileSchema.parse({ id: 'legacy', name: 'Private draft',
            createdAt: 1, updatedAt: 1 }), profileRecordRevision: 8 };
        publishProfile(profile, { MASKED: null });
        const hook = await renderHook(() => useLegacyProfileSecretRequirements({ profile, profileName: profile.name,
            environmentVariables: profile.environmentVariables }));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toBeNull();
        act(() => hook.getCurrent().notifySaveUnavailable());
        expect(capture.modalAlert).toHaveBeenLastCalledWith('common.error', 'profile_editor_revision_unavailable');
    });

    it('keeps captured private bindings available for canonical Save during display refresh and revision changes', async () => {
        const profile = { ...AIBackendProfileSchema.parse({ id: 'legacy', name: 'Frontend review',
            environmentVariables: [], createdAt: 1, updatedAt: 1 }), profileRecordRevision: 7 };
        const bindings = { MASKED: null, TOKEN: 'happier:shared-secret:v1:retained' };
        publishProfile(profile, bindings);
        const catalog = getProfileCatalogSnapshot(scope)!.catalog;
        beginProfileCatalogLoad(scope);
        const counter = createRenderCommitCounter();
        const hook = await renderHook(() => {
            useRenderCommitCounter(counter);
            return useLegacyProfileSecretRequirements({ profile, profileName: profile.name,
                environmentVariables: profile.environmentVariables });
        });
        counter.reset();
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual(bindings);
        act(() => applyProfileCatalogSnapshot(scope, catalog, true));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual(bindings);
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        if (catalog.status !== 'ready') throw new Error('Expected the fixture census');
        act(() => applyProfileCatalogSnapshot(scope, { ...catalog, records: catalog.records.map(row => ({ ...row, revision: 8 })) }, true));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual(bindings);
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        await hook.unmount();
    });
    it('keeps a selected default secret in the profile draft until save', async () => {
        capture.modalShow.mockReset();
        storage.setState({ settings: settingsParse({
            secrets: [{
                id: 'secret-1', name: 'OpenRouter', kind: 'apiKey',
                encryptedValue: { _isSecretValue: true, value: 'secret-value' },
                createdAt: 1, updatedAt: 1,
            }],
        }) });
        const profile = { ...AIBackendProfileSchema.parse({
            id: 'profile-1',
            name: 'OpenRouter profile',
            environmentVariables: [{ name: 'TEST_API_KEY', value: '', isSecret: true }],
            envVarRequirements: [{ name: 'TEST_API_KEY', kind: 'secret', required: true }],
            isBuiltIn: false,
            createdAt: 1,
            updatedAt: 1,
            version: '1.0.0',
        }), profileRecordRevision: 7 };
        publishProfile(profile, {});
        const rowsBefore = structuredClone(getProfileCatalogSnapshot(scope)?.data);
        expect(rowsBefore).toMatchObject([{ revision: 7, record: { id: profile.id, secretBindings: {} } }]);
        applySavedSecretCatalogPage({ scope, entries: [SavedSecretCatalogEntryV1Schema.parse({ ref: 'secret-1', name: 'OpenRouter', kind: 'apiKey', source: 'personal',
            relationship: 'owner', revision: 1, materialStatus: 'ready', capabilities: {
                rename: true, rotate: true, delete: true, use: true, manageAccess: false,
            } })], observedAt: 1 });
        const hook = await renderHook(() => useLegacyProfileSecretRequirements({
            profile,
            profileName: profile.name,
            environmentVariables: profile.environmentVariables,
        }));

        act(() => hook.getCurrent().openDefaultSecretModalForSourceVar('TEST_API_KEY'));
        const modalConfig = capture.modalShow.mock.calls.at(-1)?.[0] as Readonly<{
            props: Readonly<{ onResolve: (result: SecretRequirementModalResult) => void }>;
        }>;
        await act(async () => {
            modalConfig.props.onResolve({
                action: 'selectSaved',
                envVarName: 'TEST_API_KEY',
                secretId: 'secret-1',
                setDefault: true,
            });
        });

        expect(hook.getCurrent().getDefaultSecretNameForSourceVar('TEST_API_KEY')).toBe('OpenRouter');
        expect(hook.getCurrent().profileSecretBindings).toEqual({ TEST_API_KEY: 'secret-1' });
        expect(getProfileCatalogSnapshot(scope)?.data).toEqual(rowsBefore);
    });

    it('keeps a newly created secret local until adding the variable and reads its current catalog label', async () => {
        capture.modalShow.mockReset();
        const profile = { ...AIBackendProfileSchema.parse({ id: 'new-variable', name: 'Work',
            environmentVariables: [], createdAt: 1, updatedAt: 1 }), profileRecordRevision: 7 };
        publishProfile(profile, {});
        const hook = await renderHook(() => useLegacyProfileSecretRequirements({
            profile, profileName: profile.name, environmentVariables: profile.environmentVariables,
        }));
        const onSelect = vi.fn();
        act(() => hook.getCurrent().openDefaultSecretModalForSourceVar('CUSTOM_CREDENTIAL', { secretId: null, onSelect }));
        const modalConfig = capture.modalShow.mock.calls.at(-1)?.[0] as Readonly<{
            props: { onResolve: (result: SecretRequirementModalResult) => void };
        }>;
        act(() => modalConfig.props.onResolve({
            action: 'selectSaved', envVarName: 'CUSTOM_CREDENTIAL', secretId: 'new-secret', setDefault: true,
        }));
        expect(onSelect).toHaveBeenCalledWith('new-secret');
        expect(hook.getCurrent().profileSecretBindings).toEqual({});
        act(() => applySavedSecretCatalogPage({ scope, entries: [SavedSecretCatalogEntryV1Schema.parse({
            ref: 'new-secret', name: 'New credential', kind: 'apiKey', source: 'personal',
            relationship: 'owner', revision: 1, materialStatus: 'ready', capabilities: {
                rename: true, rotate: true, delete: true, use: true, manageAccess: false,
            },
        })], observedAt: 1 }));
        expect(hook.getCurrent().getDefaultSecretNameForSourceVar('CUSTOM_CREDENTIAL', 'new-secret')).toBe('New credential');
        expect(hook.getCurrent().getDefaultSecretNameForSourceVar('CUSTOM_CREDENTIAL')).toBeNull();
        act(() => hook.getCurrent().updateSourceRequirement('CUSTOM_CREDENTIAL', { required: true, useSecretVault: true }, 'new-secret'));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({ CUSTOM_CREDENTIAL: 'new-secret' });
        expect(hook.getCurrent().derivedEnvVarRequirements).toEqual([{ name: 'CUSTOM_CREDENTIAL', kind: 'secret', required: true }]);
        expect(getProfileCatalogSnapshot(scope)?.data?.[0].record.secretBindings).toEqual({});
    });

    it('selects None against inherited defaults without pinning other defaults or losing private tombstones', async () => {
        capture.modalShow.mockReset();
        capture.modalAlert.mockClear();
        const inherited = 'happier:shared-secret:v1:inherited';
        const privateReference = 'happier:shared-secret:v1:private';
        const definition = AIBackendProfileSchema.parse({ id: 'profile-1', name: 'Deploy',
            environmentVariables: [],
            envVarRequirements: [{ name: 'DEPLOY_TOKEN', kind: 'secret', required: true }],
            isBuiltIn: false, createdAt: 1, updatedAt: 1 });
        const artifact = { artifactId: 'deploy-profile', header: { kind: 'launch-profile.v1', profileId: definition.id, name: definition.name },
            body: JSON.stringify({ kind: 'launch-profile.v1', profile: definition,
                secretBindings: { DEPLOY_TOKEN: inherited, OTHER: 'happier:shared-secret:v1:other-inherited' } }),
            access: 'owner' as const, revision: { headerVersion: 2, bodyVersion: 3 } };
        const record: ProfileRecordV1 = ProfileRecordV1Schema.parse({ v: 1, id: definition.id, definition: { kind: 'artifact', artifactId: artifact.artifactId },
            enabled: false, promptStack: [], secretBindings: { MASKED: null, PRIVATE: privateReference } });
        const artifactsById = new Map([[artifact.artifactId, artifact]]);
        const catalog = { status: 'ready' as const, source: 'destination' as const, authority: 'active' as const, control: null,
            controlRevision: 1, referenceGuardRevision: 1, diagnostics: [], records: [{ record, revision: 7 }] };
        storage.setState({ settingsScope: scope });
        applyProfileCatalogSnapshot(scope, catalog, true, artifactsById);
        const opened = readAiLaunchProfileRecords([record], { artifactsById, recordRevisionsById: new Map([[record.id, 7]]) }).entries[0];
        if (!opened || opened.kind === 'opaque') throw new Error('Expected readable Artifact profile');
        const profile = opened.profile;
        const hook = await renderHook(() => useLegacyProfileSecretRequirements({ profile, profileName: profile.name,
            environmentVariables: [{ name: 'DEPLOY_TOKEN', value: '', isSecret: true }] }));
        expect(hook.getCurrent().profileSecretBindings).toEqual({ MASKED: null, PRIVATE: privateReference });
        act(() => hook.getCurrent().openDefaultSecretModalForSourceVar('DEPLOY_TOKEN'));
        const modalConfig = capture.modalShow.mock.calls.at(-1)?.[0] as Readonly<{ props: Readonly<{
            defaultSecretId: string | null; onSetDefaultSecretId: (id: string | null) => void;
        }> }>;
        expect(modalConfig.props.defaultSecretId).toBe(inherited);
        act(() => modalConfig.props.onSetDefaultSecretId(null));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({ MASKED: null, PRIVATE: privateReference, DEPLOY_TOKEN: null });
        act(() => applyProfileCatalogSnapshot(scope, catalog, true, new Map([[artifact.artifactId,
            { ...artifact, revision: { headerVersion: 2, bodyVersion: 4 } }]])));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({ MASKED: null, PRIVATE: privateReference, DEPLOY_TOKEN: null });
        act(() => applyProfileCatalogSnapshot(scope, catalog, true, artifactsById));
        act(() => storage.setState({ settingsScope: { serverId: 'other-home', accountId: scope.accountId } }));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toBeNull();
        act(() => storage.setState({ settingsScope: scope }));
        act(() => beginProfileCatalogLoad(scope));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({ MASKED: null, PRIVATE: privateReference, DEPLOY_TOKEN: null });
    });

    it('authors a new V2 inline draft without a row and preserves captured clone overrides', async () => {
        storage.setState({ settingsScope: scope });
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: '93cc32f2-1811-4661-b62a-e9a99b7d7eec', name: 'Deploy',
            extraEnvironmentVariables: [{ name: 'DEPLOY_TOKEN', value: '', isSecret: true }],
            defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
            createdAt: 1, updatedAt: 1 });
        const inline = await renderHook(() => useLegacyProfileSecretRequirements({ profile, profileName: profile.name,
            environmentVariables: profile.extraEnvironmentVariables }));
        expect(inline.getCurrent().readPrivateSecretBindingsForSave()).toEqual({});
        const hook = await renderHook(() => useLegacyProfileSecretRequirements({ profile, profileName: profile.name,
            environmentVariables: profile.extraEnvironmentVariables, draftSecretBindings: { MASKED: null } }));
        act(() => hook.getCurrent().updateSourceRequirement('DEPLOY_TOKEN', { required: true, useSecretVault: true }));
        expect(hook.getCurrent().derivedEnvVarRequirements).toEqual([{ name: 'DEPLOY_TOKEN', kind: 'secret', required: true }]);
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({ MASKED: null });
    });

    it('starts without private bindings on a shared Preset the person may edit but has no own record for', async () => {
        storage.setState({ settingsScope: scope });
        applyProfileCatalogSnapshot(scope, { status: 'ready', source: 'destination', authority: 'active', records: [],
            control: null, controlRevision: 'absent', referenceGuardRevision: 'absent', diagnostics: [] }, true);
        const profile: AiLaunchProfile = { ...createEmptyCustomProfile(), name: 'Team preset', enabled: true, secretBindings: {}, artifactId: 'team-preset',
            revision: { headerVersion: 1, bodyVersion: 1 } };
        const hook = await renderHook(() => useLegacyProfileSecretRequirements({ profile, profileName: profile.name, environmentVariables: [] }));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({});
    });

    it('retains clone private bindings for canonical source admission regardless of display freshness', async () => {
        capture.modalAlert.mockClear();
        const source = { ...AIBackendProfileSchema.parse({ id: 'legacy-source', name: 'Login', authMode: 'machineLogin',
            isBuiltIn: false, createdAt: 1, updatedAt: 1 }), profileRecordRevision: 7 };
        publishProfile(source, { MASKED: null });
        const profile = { ...source, id: '93cc32f2-1811-4661-b62a-e9a99b7d7eec', profileRecordRevision: undefined };
        const hook = await renderHook(() => useLegacyProfileSecretRequirements({ profile, profileName: profile.name,
            environmentVariables: profile.environmentVariables, preserveSourceDefinition: true,
            draftSecretBindings: { MASKED: null }, legacyCloneSource: { id: source.id, revision: 7 } }));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({ MASKED: null });
        act(() => applyProfileCatalogSnapshot(scope, { status: 'ready', source: 'destination', authority: 'active', control: null,
            controlRevision: 1, referenceGuardRevision: 1, diagnostics: [], records: [{ revision: 8,
                record: ProfileRecordV1Schema.parse({ v: 1, id: source.id, definition: { kind: 'legacy', profile: AIBackendProfileSchema.parse(source) },
                    enabled: false, promptStack: [], secretBindings: { MASKED: null } }) }] }, true));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({ MASKED: null });

        act(() => beginProfileCatalogLoad(scope));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({ MASKED: null });
        act(() => applyProfileCatalogSnapshot(scope, { status: 'ready', source: 'destination', authority: 'active', records: [],
            control: null, controlRevision: 'absent', referenceGuardRevision: 'absent', diagnostics: [] }, true));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({ MASKED: null });

        capture.modalAlert.mockClear();
        act(() => storage.setState({ settingsScope: { ...scope, accountId: 'another-account' } }));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toBeNull();
        act(() => hook.getCurrent().notifySaveUnavailable());
        expect(capture.modalAlert).not.toHaveBeenCalled();
        await hook.unmount();
        act(() => storage.setState({ settingsScope: scope }));
        act(() => hook.getCurrent().notifySaveUnavailable());
        expect(capture.modalAlert).not.toHaveBeenCalled();
    });

    it('admits an unnamed V2 authoring draft and its requirement picker without fabricating a name', async () => {
        capture.modalShow.mockReset();
        storage.setState({ settingsScope: scope });
        const profile = { ...createEmptyCustomProfile(),
            extraEnvironmentVariables: [{ name: 'DEPLOY_TOKEN', value: '', isSecret: true }],
            envVarRequirements: [{ name: 'DEPLOY_TOKEN', kind: 'secret' as const, required: true }],
        };
        const hook = await renderHook(() => useLegacyProfileSecretRequirements({ profile, profileName: profile.name,
            environmentVariables: profile.extraEnvironmentVariables }));
        expect(hook.getCurrent().readPrivateSecretBindingsForSave()).toEqual({});
        expect(hook.getCurrent().derivedEnvVarRequirements).toEqual(profile.envVarRequirements);
        act(() => hook.getCurrent().openDefaultSecretModalForSourceVar('DEPLOY_TOKEN'));
        expect(capture.modalShow.mock.calls.at(-1)?.[0]).toMatchObject({ props: {
            profile: { id: profile.id, name: '' }, defaultSecretId: null,
        } });
    });
});

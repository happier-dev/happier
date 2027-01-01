import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { SavedSecretResourceMaterialV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';

import { createDeferred, createRenderCommitCounter, renderHook, renderScreen, standardCleanup, useRenderCommitCounter } from '@/dev/testkit';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { beginSavedSecretCatalogLoad, getSavedSecretCatalogSnapshot, invalidateSavedSecretCatalog, resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { resetTeamActionClientForTests } from '@/sync/ops/teams/teamActionClient';
import { publishHomeAccountChange, publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
let home: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | null = null;

beforeEach(() => {
    resetSavedSecretCatalogEngineForTests();
    resetSavedSecretCatalogSnapshotsForTests();
    resetTeamActionClientForTests();
});
afterEach(async () => {
    await standardCleanup();
    resetSavedSecretCatalogEngineForTests();
    await home?.dispose();
    home = null;
    installDisconnectedServerSocketBoundary();
});

describe('useSavedSecretCatalog resource authority', () => {
    it('isolates the requirement specimen while the signed-in requirement can read and create saved secrets', async () => {
        let catalogReads = 0;
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path => {
            if (path.split('?')[0] === '/v1/account/saved-secrets/resources') catalogReads++;
            return null;
        } });
        const { entry } = await home.addOwnerResource();
        if (!entry.name) throw new Error('Expected a named Account fixture');
        const savedName = entry.name;
        const { Modal } = await import('@/modal');
        const { SecretStatesSpecimen } = await import('@/components/dev/secrets/SecretStatesSpecimen');
        const { SecretRequirementModal } = await import('./requirements/SecretRequirementModal');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { t } = await import('@/text');
        const onClose = () => undefined;
        vi.mocked(Modal.show).mockClear();
        const specimen = await renderScreen(<SecretStatesSpecimen frame="requirement" />);
        const options = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        if (!options) throw new Error('Expected the requirement specimen to open its modal');
        const props = options.props as Omit<React.ComponentProps<typeof SecretRequirementModal>, 'onClose'>;
        const { accountScope, ...profileProps } = props;

        const fixture = await renderScreen(<SecretRequirementModal {...props} onClose={onClose} />);
        const fixtureHasAdd = Boolean(fixture.findByTestId('saved-secret-add'));
        const fixtureReads = catalogReads;
        await fixture.unmount();
        await specimen.unmount();

        const requirement = await renderScreen(<SecretRequirementModal {...profileProps} onClose={onClose} />);
        await vi.waitFor(() => expect(requirement.getTextContent().includes(savedName)).toBe(true));
        await requirement.pressByTestIdAsync('saved-secret-add');
        await act(async () => {
            requirement.changeTextByTestId('saved-secret-add-name', 'Requirement fixture');
            requirement.changeTextByTestId('saved-secret-add-value', globalThis.crypto.randomUUID());
        });
        const save = requirement.findAllByType(RoundButton).find(button => button.props.title === t('common.save'));
        expect(Boolean(save && !save.props.disabled)).toBe(true);
        await act(async () => { void save?.props.onPress(); });
        await vi.waitFor(() => expect(home?.creations.length).toBe(1));

        expect(accountScope).toBeNull();
        expect(fixtureHasAdd).toBe(false);
        expect(fixtureReads).toBe(0);
        expect(catalogReads).toBeGreaterThan(0);
    });

    it('discloses the answered private mutation refusal instead of only returning false', async () => {
        const { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
        let refuse = false;
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path =>
            refuse && path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']
                ? Response.json({ error: 'resource_changed' }, { status: 409 }) : null });
        const { entry } = await home.addOwnerResource();
        home.resources[0] = SavedSecretResourceMaterialV1Schema.parse({ ...home.resources[0],
            entry: { ...entry, audience: { accounts: [], teams: [], groups: [] } } });
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const hook = await renderHook(() => useSavedSecretCatalog({ includeMaterial: true, scope: home!.scope }));
        await act(async () => hook.getCurrent().reload());
        await act(async () => expect(await hook.getCurrent().personalMutations.rename(
            hook.getCurrent().picker.personalSecrets[0]!, 'Control name')).toBe(true));
        vi.mocked(Modal.alert).mockClear();
        refuse = true;
        await act(async () => expect(await hook.getCurrent().personalMutations.rotate(
            hook.getCurrent().picker.personalSecrets[0]!, 'private-draft-value')).toBe(false));
        const alert = vi.mocked(Modal.alert).mock.calls.at(-1);
        const details = alert?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
        expect(details).toBeDefined();
        details?.onPress?.();
        expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toContain('revision_conflict');
        expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toContain('dispatch');
        expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).not.toContain('private-draft-value');
    });

    it('shows the Home encryption refusal when changing a plain Saved Secret', async () => {
        const { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
        home = await createSecretSettingsTestHarness({ mode: 'plain', settings: settingsParse({ secrets: [] }), handleRequest: async path =>
            path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']
                ? Response.json({ error: 'broker_operation_unavailable', details: { reason: 'saved_secret_requires_encryption' } }, { status: 503 })
                : null });
        const { entry } = await home.addOwnerResource('plain');
        home.resources[0] = SavedSecretResourceMaterialV1Schema.parse({ ...home.resources[0],
            entry: { ...entry, audience: { accounts: [], teams: [], groups: [] } } });
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const hook = await renderHook(() => useSavedSecretCatalog({ includeMaterial: true, scope: home!.scope }));
        await act(async () => hook.getCurrent().reload());
        vi.mocked(Modal.alert).mockClear();

        await act(async () => expect(await hook.getCurrent().personalMutations.rotate(
            hook.getCurrent().picker.personalSecrets[0]!, 'private-draft-value')).toBe(false));

        expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toBe(t('workflows.triggers.custody.refusals.savedSecretNeedsEncryption'));
    });

    it.each([
        { refusal: 'in use', mode: 'plain', status: 400, error: 'resource_in_use' },
        { refusal: 'in use', mode: 'e2ee', status: 400, error: 'resource_in_use' },
        { refusal: 'forbidden', mode: 'plain', status: 403, error: 'forbidden' },
    ] as const)('says why a secret could not be deleted and keeps the secret ($refusal, $mode)', async ({ refusal, mode, status, error }) => {
        const settings = settingsParse({ secrets: [],
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'secrets.delete': ['ui'] } }),
        });
        home = await createSecretSettingsTestHarness({ mode, settings, ...(refusal === 'in use' ? { rawSettings: { ...settings,
            providerSettingsV1: { secretBindingsByConnectionId: { work: { account: { apiKey: 'happier:shared-secret:v1:resource-a' } } } },
        } } : {}), handleRequest: async path => path === '/v1/account/saved-secrets/resources/delete'
            ? Response.json({ error }, { status }) : null });
        const { entry } = await home.addOwnerResource(mode);
        home.resources[0] = SavedSecretResourceMaterialV1Schema.parse({ ...home.resources[0],
            entry: { ...entry, audience: { accounts: [], teams: [], groups: [] } } });
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const hook = await renderHook(() => useSavedSecretCatalog({ includeMaterial: true, scope: home!.scope }));
        await vi.waitFor(() => expect(hook.getCurrent().personalSecrets).toHaveLength(1));
        vi.mocked(Modal.alert).mockClear();

        await act(async () => { expect(await hook.getCurrent().personalMutations.delete(hook.getCurrent().personalSecrets[0]!)).toBe(false); });
        expect(Modal.alert).toHaveBeenCalledTimes(1);
        const [title, body] = vi.mocked(Modal.alert).mock.calls[0]!;
        if (refusal === 'in use') {
            expect(title).toBe(t('secrets.catalog.inUseTitle'));
            expect(body).not.toBe(t('secrets.catalog.inUseBody', { places: '' }));
        } else {
            const { resolveActionExecutionErrorMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
            expect(body).toBe(resolveActionExecutionErrorMessage({ code: 'forbidden' }, t('secrets.catalog.operationFailed')));
        }
        expect(hook.getCurrent().personalSecrets).toHaveLength(1);
    });

    it('shows the private creation Home cause in the picker and keeps the draft', async () => {
        const { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path =>
            path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']
                ? Response.json({ error: 'resource_changed' }, { status: 409 }) : null });
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const { SecretsList } = await import('./SecretsList');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const scope = home.scope;
        function Picker() {
            const current = useSavedSecretCatalog({ scope, includeMaterial: true });
            return React.createElement(SecretsList, {
                secrets: current.picker.personalSecrets,
                onCreatePersonal: current.personalMutations.create,
            });
        }

        vi.mocked(Modal.alert).mockClear();
        const screen = await renderScreen(React.createElement(Picker));
        await screen.pressByTestIdAsync('saved-secret-add');
        await act(async () => {
            screen.changeTextByTestId('saved-secret-add-name', 'Kept draft');
            screen.changeTextByTestId('saved-secret-add-value', 'private-secret-value');
        });
        const save = screen.findAllByType(RoundButton).find(button => button.props.title === t('common.save'));
        expect(save?.props.disabled).toBe(false);
        await act(async () => { void save?.props.onPress(); });

        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalled());
        const details = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
        expect(details).toBeDefined();
        details?.onPress?.();
        const technicalDetails = vi.mocked(Modal.alert).mock.calls.at(-1)?.[1];
        expect(technicalDetails).toContain('resource_changed');
        expect(technicalDetails).toContain('dispatch');
        expect(technicalDetails).not.toContain('private-secret-value');
        expect(screen.findByTestId('saved-secret-add-name')?.props.value).toBe('Kept draft');
    });

    it.each(['denied', 'private_error'] as const)('retains only typed currentness failure metadata before personal rename (%s)', async refusal => {
        // 1b8f0850661b: only a connected observation refreshes after invalidation.
        installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
        let refuseCurrentness = false;
        let refusedReads = 0;
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path => {
            if (refuseCurrentness && path === '/v1/account/encryption/currentness') {
                refusedReads++;
                if (refusal === 'private_error') throw Object.assign(new Error('private-boundary-message'), { code: 'private_boundary_code' });
                return Response.json({ error: 'forbidden' }, { status: 403 });
            }
            return null;
        } });
        const { entry } = await home.addOwnerResource();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { parseSavedSecretRefV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
        const ref = parseSavedSecretRefV1(entry.ref);
        if (ref.kind !== 'shared_resource') throw new Error('Expected an owner resource reference');
        const { invalidateAccountEncryptionModeCacheForChanges } = await import('@/sync/api/account/apiAccountEncryptionMode');
        refuseCurrentness = true;
        invalidateAccountEncryptionModeCacheForChanges([{ kind: 'account', entityId: 'self', hint: { encryptionMode: 'plain' } }],
            { serverId: home.scope.serverId });
        const result = await createDefaultActionExecutor().execute('secrets.update', {
            secretId: ref.resourceId, name: 'Retained draft', expectedUpdatedAt: entry.revision,
        }, { surface: 'ui', authority: 'present_user', serverId: home.scope.serverId, expectedAccountId: home.scope.accountId });
        expect(refusedReads, result.ok ? 'unexpected_success' : JSON.stringify(result)).toBeGreaterThan(0);
        if (refusal === 'denied') expect(result).toMatchObject({ ok: false,
            errorCode: 'forbidden', details: { httpStatus: 403 } });
        else {
            expect(result.ok).toBe(false);
            expect(JSON.stringify(result)).not.toContain('private-boundary-message');
            expect(JSON.stringify(result)).not.toContain('private_boundary_code');
        }
        expect(home.updates).toEqual([]);
    });

    it.each([false, true])('carries an answered catalog refusal through the real owner to Retry and recovers (material=%s)', async includeMaterial => {
        const { SavedSecretResourceActionErrorV1Schema } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
        let refused = true;
        let networkOffline = false;
        let refusedReads = 0;
        const catalogPath = `/v1/account/saved-secrets/resources${includeMaterial ? '/materials' : ''}`;
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path => {
            if (path.split('?')[0] !== catalogPath) return null;
            if (networkOffline) throw new TypeError('Failed to fetch');
            if (!refused) return null;
            refusedReads++;
            return Response.json(SavedSecretResourceActionErrorV1Schema.parse({ error: 'forbidden' }), { status: 403 });
        } });
        const { entry } = await home.addOwnerResource();
        const scope = home.scope;
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const { SecretsList } = await import('./SecretsList');
        const { renderScreen } = await import('@/dev/testkit');
        const { t } = await import('@/text');
        function Consumer() {
            const current = useSavedSecretCatalog({ scope, includeMaterial });
            return React.createElement(SecretsList, { secrets: [], sharedEntries: current.entries,
                sharedCatalogError: current.errorCause, sharedCatalogStale: current.error,
                onRetrySharedCatalog: current.reload });
        }
        const screen = await renderScreen(React.createElement(Consumer));
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-catalog-failed')).not.toBeNull());
        expect(refusedReads).toBeGreaterThan(0);
        expect(getSavedSecretCatalogSnapshot(scope)?.error).toEqual({ kind: 'forbidden', code: 'forbidden', retryable: false });
        expect(screen.getTextContent()).toContain(t('errors.permissionDenied'));
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        expect(screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'saved-secret-catalog-failed')
            ?.props.diagnosticDetail).toContain('forbidden');
        expect(screen.findByTestId(`saved-secret:${entry.ref}`)).toBeNull();

        refused = false;
        networkOffline = true;
        await screen.pressByTestIdAsync('saved-secret-catalog-retry');
        await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(scope)?.error).toEqual({ kind: 'unreachable', code: null, retryable: true }));
        expect(screen.getTextContent()).toContain(t('errors.networkError'));

        networkOffline = false;
        await screen.pressByTestIdAsync('saved-secret-catalog-retry');
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${entry.ref}`)).not.toBeNull());
        expect(getSavedSecretCatalogSnapshot(scope)?.error).toBeNull();
        expect(screen.findByTestId('saved-secret-catalog-failed')).toBeNull();
    });

    it('preserves typed causes without rerendering boolean-only readers', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { useSavedSecretCatalog, useSavedSecretCatalogError } = await import('./useSavedSecretCatalog');
        const { applySavedSecretCatalogFailure, applySavedSecretCatalogPage } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
        const scope = home.scope;
        const { entry } = await home.addOwnerResource();
        const catalog = await renderHook(() => useSavedSecretCatalog({ scope }));
        await act(async () => catalog.getCurrent().reload());
        await vi.waitFor(() => expect(catalog.getCurrent().entries.some(row => row.ref === entry.ref)).toBe(true));
        const { renderScreen } = await import('@/dev/testkit');
        const { SecretsList } = await import('./SecretsList');
        const { resolveActionExecutionErrorMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        function Consumer() {
            const current = useSavedSecretCatalog({ scope });
            return React.createElement(SecretsList, { secrets: [], sharedCatalogError: current.errorCause,
                sharedCatalogStale: current.error, onRetrySharedCatalog: current.reload });
        }
        const screen = await renderScreen(React.createElement(Consumer));
        let renders = 0;
        const selectUnavailable = (error: unknown) => Boolean(error);
        const unavailable = await renderHook(() => { renders++; return useSavedSecretCatalogError({ scope }, selectUnavailable); });
        await act(async () => { applySavedSecretCatalogFailure({ scope, error: { kind: 'unknown', code: 'credential_unavailable', retryable: true } }); });
        expect(catalog.getCurrent().errorCause?.code).toBe('credential_unavailable');
        expect(unavailable.getCurrent()).toBe(true);
        expect(screen.getTextContent()).toContain(resolveActionExecutionErrorMessage(catalog.getCurrent().errorCause, 'missing cause'));
        const baseline = renders;
        await act(async () => { applySavedSecretCatalogFailure({ scope, error: { kind: 'forbidden', code: 'permission_denied', retryable: false } }); });
        expect(renders).toBe(baseline);
        await act(async () => { applySavedSecretCatalogPage({ scope, entries: [], observedAt: 123 }); });
        expect(unavailable.getCurrent()).toBe(false);
        const settled = renders;
        await act(async () => { applySavedSecretCatalogPage({ scope, entries: [entry], observedAt: 124 }); });
        expect(renders).toBe(settled);
    });

    it('lists recipient grants in Credentials without fetching secret material and follows withdrawal', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        await home.addOwnerResource();
        const { SavedSecretCatalogEntryV1Schema } = await import('@happier-dev/protocol/account/settings/savedSecretCatalogV1');
        const resource = home.resources[0];
        if (!resource || !('resourceId' in resource)) throw new Error('Expected healthy owner resource');
        const entry = SavedSecretCatalogEntryV1Schema.parse({ ...resource.entry,
            relationship: 'recipient', ownerAccountId: 'sharing-account',
            capabilities: { use: true, reveal: true, rename: false, rotate: false, manageAccess: false, delete: false },
        });
        home.resources[0] = { ...resource, entry };
        const { useCredentialsSecrets } = await import('@/components/settings/connectedServices/index/CredentialsSecretsGroup');
        const hook = await renderHook(() => useCredentialsSecrets());
        await act(async () => hook.getCurrent().retry());
        await vi.waitFor(() => expect(hook.getCurrent().entries).toEqual([entry]));
        expect(hook.getCurrent().state).toBe('ready');
        expect(home.request.mock.calls.filter(([url]) =>
            new URL(String(url)).pathname === '/v1/account/saved-secrets/resources/materials')).toHaveLength(0);
        home.resources.splice(0);
        await act(async () => hook.getCurrent().retry());
        await vi.waitFor(() => expect(hook.getCurrent().state).toBe('empty'));
        expect(hook.getCurrent().entries).toEqual([]);
    });

    it('opens the warm Credentials catalog once when an exact Settings wake follows the initial metadata read', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        const { useCredentialsSecrets } = await import('@/components/settings/connectedServices/index/CredentialsSecretsGroup');
        const scope = home.scope;
        const reads = () => home!.request.mock.calls.filter(([url]) =>
            new URL(String(url)).pathname === '/v1/account/saved-secrets/resources').length;
        const baseline = reads();
        // Both mounted surfaces on Connected Services consume the same metadata catalog.
        const hook = await renderHook(() => ({ rail: useCredentialsSecrets(), overview: useCredentialsSecrets() }));
        await vi.waitFor(() => expect(hook.getCurrent().overview.entries).toEqual([entry]));
        expect(hook.getCurrent().rail.entries).toEqual([entry]);
        await act(async () => {
            publishHomeAccountChangeWake(scope.serverId, { t: 'account-settings-changed', settingsVersion: 2 }, 'socket');
        });
        expect(reads() - baseline).toBe(1);

        home.resources.splice(0);
        await act(async () => {
            publishHomeAccountChange(scope.serverId, [entry.ref], { changeKinds: ['savedSecretResource'] });
        });
        await vi.waitFor(() => expect(hook.getCurrent().rail.entries).toEqual([]));
        expect(hook.getCurrent().overview.entries).toEqual([]);
        expect(reads() - baseline).toBe(2);
    });

    it('joins credential-held resources with their grants, typed material state and canonical Used by references', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        const { AccountProfileSchema} = await import('@happier-dev/protocol/account/profile');
        const { SavedSecretCatalogEntryV1Schema, parseSavedSecretCatalogReferenceV1 } = await import('@happier-dev/protocol/account/settings/savedSecretCatalogV1');
        const { applySavedSecretCatalogPage } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { useConnectedAccountCredentialResources } = await import('@/hooks/server/connectedServices/useConnectedAccountCredentialResources');
        const { connectedEntitySubjectKeyV1 } = await import('@happier-dev/protocol/connect/connectedAccountPresentationSchemasV1');
        const resource = parseSavedSecretCatalogReferenceV1(entry.ref);
        if (resource?.kind !== 'shared_resource') throw new Error('Expected a resource fixture');
        const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        const account = { service, accountId: 'work' };
        const profile = (ref: typeof account, savedSecretResourceIds: readonly string[]) => ({
            ref, displayName: `Credential ${ref.accountId}`, status: 'connected', authenticationModeId: 'api-key', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true,
            configurationRevision: null, savedSecretResourceIds,
        });
        storage.getState().applyProfile(AccountProfileSchema.parse({ id: home.scope.accountId, connectedAccountsV4: [
            profile(account, [resource.id]), profile({ service, accountId: 'backup' }, [resource.id]),
            profile({ service: { ...service, pluginId: 'other.plugin' }, accountId: 'work' }, ['other-resource']),
        ] }));
        const hook = await renderHook(() => useConnectedAccountCredentialResources(account));
        const projected = SavedSecretCatalogEntryV1Schema.parse({ ...entry, materialStatus: 'update_required',
            audience: { accounts: [], teams: [{ kind: 'team', teamId: 'team-a', name: 'Team A' }], groups: [] },
        });
        await act(async () => applySavedSecretCatalogPage({ scope: home!.scope, entries: [projected], observedAt: 1 }));
        expect(hook.getCurrent().resources).toHaveLength(1);
        expect(hook.getCurrent().resources[0]).toMatchObject({ resourceId: resource.id, ref: entry.ref,
            entry: { materialStatus: 'update_required', audience: projected.audience },
            usedBy: [{ account, reference: { owner: 'connectedAccountCredential',
                referrer: { kind: 'connectedAccountCredential', id: connectedEntitySubjectKeyV1({ kind: 'account', account }), displayName: 'Credential work 1' } } },
                { account: { service, accountId: 'backup' }, reference: { owner: 'connectedAccountCredential',
                    referrer: { kind: 'connectedAccountCredential',
                        id: connectedEntitySubjectKeyV1({ kind: 'account', account: { service, accountId: 'backup' } }), displayName: 'Credential backup' } } }],
        });
        const previousPrivacy = storage.getState().localSettings.hideConnectedAccountIdentities;
        await act(async () => storage.getState().applyLocalSettings({ hideConnectedAccountIdentities: true }, { source: 'ui' }));
        try {
            const uses = hook.getCurrent().resources[0]?.usedBy ?? [];
            expect(uses.map(use => use.account.accountId)).toEqual(['work', 'backup']);
            expect(uses.map(use => use.reference.referrer?.displayName)).toEqual(['Anthropic account', 'Anthropic account 2']);
        } finally {
            await act(async () => storage.getState().applyLocalSettings({ hideConnectedAccountIdentities: previousPrivacy }, { source: 'ui' }));
        }
        expect(home.request.mock.calls.filter(([url]) =>
            new URL(String(url)).pathname === '/v1/account/saved-secrets/resources/materials')).toHaveLength(0);
    });

    it('selects credential metadata by reference and ignores unrelated resource changes without loading material', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        const { useSavedSecretCatalogEntries } = await import('./useSavedSecretCatalog');
        const { refreshSavedSecretCatalog } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
        const { applySavedSecretCatalogPage } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
        const counter = createRenderCommitCounter();
        const hook = await renderHook(() => {
            useRenderCommitCounter(counter);
            return useSavedSecretCatalogEntries({ scope: home!.scope, refs: [entry.ref] });
        });
        await act(async () => refreshSavedSecretCatalog(home!.scope, { includeMaterial: false }));
        const other = { ...entry, ref: 'happier:shared-secret:v1:other-resource' };
        await act(async () => applySavedSecretCatalogPage({ scope: home!.scope, entries: [entry, other], observedAt: 1 }));
        expect(hook.getCurrent()).toEqual([entry]);
        counter.reset();
        await act(async () => applySavedSecretCatalogPage({ scope: home!.scope,
            entries: [entry, { ...other, name: 'Unrelated rename', revision: 2 }], observedAt: 2 }));
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        await act(async () => applySavedSecretCatalogPage({ scope: home!.scope,
            entries: [{ ...entry, materialStatus: 'update_required' }, other], observedAt: 3 }));
        expect(hook.getCurrent()).toEqual([{ ...entry, materialStatus: 'update_required' }]);
        expect(counter.read()).toEqual({ renders: 1, commits: 1 });
        expect(home.request.mock.calls.filter(([url]) =>
            new URL(String(url)).pathname === '/v1/account/saved-secrets/resources/materials')).toHaveLength(0);
    });

    it('keeps a mounted exact name idle across unrelated publications and follows rename and withdrawal', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        if (entry.materialStatus !== 'ready' || entry.revision === null) {
            throw new Error('Expected a ready owner-resource fixture with a known revision');
        }
        const renamedRevision = entry.revision + 1;
        const { useSavedSecretCatalogName } = await import('./useSavedSecretCatalog');
        const { refreshSavedSecretCatalog } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
        const { applySavedSecretCatalogPage, applyAcknowledgedSavedSecretCatalogEntry,
            removeDeletedSavedSecretCatalogResource } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
        const counter = createRenderCommitCounter();
        const hook = await renderHook(() => {
            useRenderCommitCounter(counter);
            return useSavedSecretCatalogName(entry.ref, home!.scope);
        });
        await act(async () => refreshSavedSecretCatalog(home!.scope, { includeMaterial: false }));
        // Constructed scale; the selected row came through the real Home HTTP/catalog loader.
        const entries = [...Array.from({ length: 3006 }, (_, index) => ({ ...entry,
            ref: `happier:shared-secret:v1:unrelated-${index}` })), entry];
        await act(async () => applySavedSecretCatalogPage({ scope: home!.scope, entries, observedAt: 1 }));
        counter.reset();
        await act(async () => {
            for (let observedAt = 2; observedAt < 12; observedAt += 1) {
                applySavedSecretCatalogPage({ scope: home!.scope, entries, observedAt });
            }
            applySavedSecretCatalogPage({ scope: home!.scope, entries: entries.map((row, index) => index === 0
                ? { ...row, name: 'Unrelated name', revision: 2 } : row), observedAt: 12 });
            applySavedSecretCatalogPage({ scope: { ...home!.scope, serverId: 'other-home' }, entries, observedAt: 12 });
        });
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        await act(async () => applyAcknowledgedSavedSecretCatalogEntry(home!.scope,
            { ...entry, name: 'Renamed key', revision: renamedRevision }, true));
        expect(hook.getCurrent()).toEqual({ status: 'ready', name: 'Renamed key', resolving: false });
        expect(counter.read()).toEqual({ renders: 1, commits: 1 });
        await act(async () => removeDeletedSavedSecretCatalogResource(home!.scope,
            entry.ref.slice('happier:shared-secret:v1:'.length), renamedRevision));
        expect(hook.getCurrent()).toEqual({ status: 'unavailable', name: null, resolving: false,
            reason: { kind: 'reference_unavailable', retryable: false } });
        expect(counter.read()).toEqual({ renders: 2, commits: 2 });
    });

    it('reads metadata without bodies for reference demand and preserves a material consumer joining the same catalog', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const metadata = await renderHook(() => useSavedSecretCatalog({ scope: home!.scope }));
        await act(async () => metadata.getCurrent().reload());
        const materialReads = () => home!.request.mock.calls.filter(([url]) =>
            new URL(String(url)).pathname === '/v1/account/saved-secrets/resources/materials').length;
        expect(metadata.getCurrent().entries.map(row => row.ref)).toEqual([entry.ref]);
        expect(metadata.getCurrent().materializedSecrets).toEqual([]);
        expect(materialReads()).toBe(0);

        const material = await renderHook(() => useSavedSecretCatalog({ scope: home!.scope, includeMaterial: true }));
        await vi.waitFor(() => expect(material.getCurrent().usableSecrets.map(secret => secret.id)).toEqual([entry.ref]));
        expect(materialReads()).toBeGreaterThan(0);
        expect(metadata.getCurrent().materializedSecrets).toEqual([]);
        expect(metadata.getCurrent().resolveReference(entry.ref)).toMatchObject({ status: 'ready', secret: null });
        await material.unmount();
        const before = materialReads();
        await act(async () => metadata.getCurrent().reload());
        expect(metadata.getCurrent().entries.map(row => row.ref)).toEqual([entry.ref]);
        expect(metadata.getCurrent().materializedSecrets).toEqual([]);
        expect(materialReads() - before).toBe(0);
        await metadata.unmount();
    });
    it('honors waived private-secret deletion without a caller confirmation', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [],
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'secrets.delete': ['ui'] } }),
        }) });
        const { entry } = await home.addOwnerResource();
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear();
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const hook = await renderHook(() => useSavedSecretCatalog({ includeMaterial: true, scope: home!.scope }));
        await act(async () => hook.getCurrent().reload());
        const secret = hook.getCurrent().usableSecrets.find(secret => secret.id === entry.ref)!;
        expect(secret).toBeDefined();
        await act(async () => { expect(await hook.getCurrent().personalMutations.delete(secret)).toBe(true); });
        expect(home.deletes).toHaveLength(1);
        expect(Modal.confirm).not.toHaveBeenCalled();
    });
    it('preserves the admitted material read when an equivalent Account scope object is replaced', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        const firstReadStarted = createDeferred<void>();
        const firstRead = createDeferred<void>();
        const replacementRead = createDeferred<void>();
        const request = home.request.getMockImplementation();
        if (!request) throw new Error('Account HTTP boundary is missing');
        let materialReads = 0;
        home.request.mockImplementation(async (input, init) => {
            if (new URL(String(input)).pathname === '/v1/account/saved-secrets/resources/materials') {
                materialReads += 1;
                if (materialReads === 1) {
                    firstReadStarted.resolve();
                    await firstRead.promise;
                } else {
                    await replacementRead.promise;
                }
            }
            return request(input, init);
        });
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const scope = home.scope;
        const hook = await renderHook(({ scope }) => useSavedSecretCatalog({ includeMaterial: true, scope }), { initialProps: { scope } });
        try {
            await firstReadStarted.promise;
            await hook.rerender({ scope: { ...scope } });
            await act(async () => { firstRead.resolve(); });
            await vi.waitFor(() => expect(hook.getCurrent().usableSecrets.map(secret => secret.id)).toEqual([entry.ref]));
            const material = hook.getCurrent().materializedSecrets;
            expect(material).toHaveLength(1);
            await act(async () => { beginSavedSecretCatalogLoad(scope); });
            expect(hook.getCurrent().status).toBe('refreshing');
            expect(hook.getCurrent().materializedSecrets).toBe(material);
            expect(hook.getCurrent().resolveReference(entry.ref)).toMatchObject({ status: 'ready', secret: material[0] });
            await act(async () => { invalidateSavedSecretCatalog(scope); });
            expect(hook.getCurrent().materializedSecrets).toEqual([]);
            expect(hook.getCurrent().usableSecrets).toEqual([]);
            expect(hook.getCurrent().resolveReference(entry.ref).secret).toBeNull();
        } finally {
            firstRead.resolve();
            replacementRead.resolve();
            await hook.unmount();
        }
    });

    it.each([
        ['private', { accounts: [], teams: [], groups: [] }, true, true],
        ['shared', { accounts: [], teams: [{ kind: 'team', teamId: 'team-a', name: 'Research' }], groups: [] }, false, true],
        ['unknown audience', null, false, true],
        ['private material without use authority', { accounts: [], teams: [], groups: [] }, false, false],
    ] as const)('keeps the full catalog and projects mutation rows only for an active private resource: %s', async (_kind, audience, privateRow, canUse) => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        const resource = home.resources[0];
        if (!resource || !('resourceId' in resource)) throw new Error('Missing owner resource');
        home.resources[0] = SavedSecretResourceMaterialV1Schema.parse({ ...resource,
            entry: { ...entry, audience, capabilities: { ...entry.capabilities, use: canUse } } });
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const hook = await renderHook(() => useSavedSecretCatalog({ includeMaterial: true, scope: home!.scope }));
        await act(async () => hook.getCurrent().reload());
        expect(hook.getCurrent().entries.map(row => row.ref)).toEqual([entry.ref]);
        expect(hook.getCurrent().personalSecrets.map(secret => secret.id)).toEqual(privateRow ? [entry.ref] : []);
        expect(hook.getCurrent().sharedEntries.map(row => row.ref)).toEqual(privateRow ? [] : [entry.ref]);
        expect(hook.getCurrent().picker.personalSecrets.map(secret => secret.id)).toEqual(privateRow ? [entry.ref] : []);
        expect(hook.getCurrent().picker.sharedEntries.map(row => row.ref)).toEqual(privateRow ? [] : [entry.ref]);
        if (!canUse) {
            expect(hook.getCurrent().materializedSecrets.map(secret => secret.id)).toEqual([entry.ref]);
            expect(hook.getCurrent().usableSecrets).toEqual([]);
            expect(hook.getCurrent().resolveReference(entry.ref).status).toBe('temporarily_unavailable');
        }
        if (privateRow) {
            const secret = hook.getCurrent().picker.personalSecrets[0]!;
            await act(async () => {
                expect(await hook.getCurrent().personalMutations.rename(secret, 'Renamed private resource')).toBe(true);
            });
            expect(home.updates).toHaveLength(1);
            // The catalog remains addressable, but the newly focused Home cannot authorize its mutations.
            const { storage } = await import('@/sync/domains/state/storage');
            await act(async () => { storage.setState({ settingsScope: null }); });
            expect(hook.getCurrent().picker.personalSecrets).toEqual([]);
            expect(hook.getCurrent().picker.sharedEntries.map(row => row.ref)).toEqual([entry.ref]);
            await act(async () => {
                expect(await hook.getCurrent().personalMutations.rotate(secret, 'must-not-write')).toBe(false);
            });
            expect(home.updates).toHaveLength(1);
        } else if (_kind === 'shared') {
            const { Modal } = await import('@/modal');
            vi.mocked(Modal.confirm).mockClear();
            await act(async () => {
                const result = await hook.getCurrent().updateResource({ resourceId: resource.resourceId,
                    expectedRevision: entry.revision!, nextName: 'Shared rename', decryptDataKeyEnvelope: async () => null });
                expect(result.ok).toBe(true);
            });
            // A reversible rename uses canonical Action admission; it has no
            // extra caller confirmation (OWNER-RULINGS 2026-10-16).
            expect(Modal.confirm).not.toHaveBeenCalled();
            expect(home.updates).toHaveLength(1);
        }
        expect(home.settingsWrites).toEqual([]);
    });
    it('converts a private resource source through the same catalog update owner and revision', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource('plain');
        const resource = home.resources[0];
        if (!resource || !('resourceId' in resource)) throw new Error('Missing owner resource');
        home.resources[0] = SavedSecretResourceMaterialV1Schema.parse({ ...resource,
            entry: { ...entry, audience: { accounts: [], teams: [], groups: [] } } });
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const hook = await renderHook(() => useSavedSecretCatalog({ scope: home!.scope }));
        await act(async () => hook.getCurrent().reload());
        const source = { kind: 'external' as const, contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
            account: 'vault-account', reference: 'op://vault/item/password' };
        await act(async () => {
            expect(await hook.getCurrent().updateResource({ resourceId: resource.resourceId, expectedRevision: entry.revision!,
                nextSource: source, decryptDataKeyEnvelope: async () => null })).toEqual({ ok: true });
        });
        expect(home.updates).toHaveLength(1);
        expect(home.updates[0]).toMatchObject({ resourceId: resource.resourceId, expectedRevision: entry.revision });
        const updated = home.resources[0];
        if (!updated || !('resourceId' in updated) || !updated.storedContent) throw new Error('Missing updated material');
        expect(openSavedSecretResourceStoredContentV1({ resourceId: resource.resourceId, mode: 'plain', storedContent: updated.storedContent }))
            .toMatchObject({ v: 2, source });
        expect(home.settingsWrites).toEqual([]);
    });
    it('ends what the Home may read with every save of the key, and gives it a copy again only after the person says so', async () => {
        const resourceId = 'resource-a';
        const { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
        const readCopy = () => {
            const row = home!.resources[0];
            return row && 'resourceId' in row && row.storedContent?.t === 'encrypted' ? row.storedContent.homeCopy : undefined;
        };
        home = await createSecretSettingsTestHarness({ mode: 'e2ee', settings: settingsParse({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'secrets.shared.update': ['ui'], 'secrets.update': ['ui'] } }) }), handleRequest: async (path, init) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list']) return null;
            expect(JSON.parse(String(init?.body))).toEqual({ purpose: 'cloud_session', resourceId });
            return readCopy() ? Response.json({ resources: [{ resourceId, revision: 1, displayName: 'Key', source: 'standalone' }] })
                : Response.json({ error: 'hosted_worker_use_not_allowed' }, { status: 403 });
        } });
        const { entry } = await home.addOwnerResource('e2ee', resourceId);
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const { changeHomeKeyUse } = await import('./homeKeyUse');
        const { HomeKeyUseSection } = await import('./HomeKeyUseSection');
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        try {
            const hook = await renderHook(() => useSavedSecretCatalog({ includeMaterial: true, scope: home!.scope }));
            await act(async () => hook.getCurrent().reload());
            const save = (change: { nextName: string } | { nextValue: string }) => act(async () => {
                const row = home!.resources[0]!;
                expect(await hook.getCurrent().updateResource({ resourceId, expectedRevision: 'resourceId' in row ? row.entry.revision! : 0, ...change })).toEqual({ ok: true });
            });
            const allow = () => act(async () => { expect(await changeHomeKeyUse(home!.scope, resourceId, 'allow')).toBe(true); });

            // A key that was never allowed: nothing is asked.
            await save({ nextName: 'First name' });
            expect(confirm).not.toHaveBeenCalled();
            await allow();
            expect(readCopy()).toEqual({ consent: { service: 'always_on', purpose: 'cloud_session' }, value: 'shared-value' });

            // A new name ends it too. The person hears it here, and "Not now" writes nothing.
            await save({ nextName: 'Second name' });
            await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
            expect(confirm.mock.calls[0]?.[0]).toBe(t('secretsSettings.homeUseAgainTitle', { name: 'Second name' }));
            expect(readCopy()).toBeUndefined();
            expect(home.updates).toHaveLength(3);

            // A replaced key: only the person's yes gives the Home the new one.
            await allow();
            confirm.mockImplementationOnce(async () => { expect(readCopy()).toBeUndefined(); return true; });
            await save({ nextValue: 'new-value' });
            await vi.waitFor(() => expect(readCopy()).toMatchObject({ value: 'new-value' }));

            // Taking it back on the key's page is one save, and says what the Home could do until now.
            const row = home.resources[0]!;
            if (!('resourceId' in row)) throw new Error('Expected the key');
            const page = await renderScreen(<HomeKeyUseSection testID="key" scope={home.scope} entry={{ ...entry, ...row.entry }} disabled={false} />);
            await vi.waitFor(() => expect(page.findByTestId('key:withdraw')).not.toBeNull());
            await page.pressByTestIdAsync('key:withdraw');
            await vi.waitFor(() => expect(alert).toHaveBeenCalledWith(t('secretsSettings.homeUseWithdrawnTitle'), t('secretsSettings.homeUseWithdrawn')));
            expect(readCopy()).toBeUndefined();
            expect(page.findByTestId('key:withdraw')).toBeNull();
            expect(confirm).toHaveBeenCalledTimes(2);
        } finally {
            confirm.mockRestore();
            alert.mockRestore();
        }
    });
    it.each([
        { serverUrl: 'https://own.example.test', canAllow: true },
        { serverUrl: 'https://api.happier.dev', canAllow: false },
        { serverUrl: 'https://api-alpha.happier.dev', canAllow: false },
    ])('only sends a readable key when allowing an own Home ($serverUrl)', async ({ serverUrl, canAllow }) => {
        const sentBodies: string[] = [];
        home = await createSecretSettingsTestHarness({
            serverUrl, mode: 'e2ee',
            settings: settingsParse({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                approvalWaivedSurfaces: { 'secrets.shared.update': ['ui'] } }) }),
            handleRequest: async (_path, init) => {
                if (init?.body != null) sentBodies.push(String(init.body));
                return null;
            },
        });
        const resourceId = 'resource-a';
        await home.addOwnerResource('e2ee', resourceId);
        const { changeHomeKeyUse } = await import('./homeKeyUse');
        const result = await changeHomeKeyUse(home.scope, resourceId, 'allow');
        expect.soft(result).toBe(canAllow);
        if (canAllow) {
            expect(home.updates[0]?.storedContent).toMatchObject({ t: 'encrypted', homeCopy: { value: 'shared-value' } });
            expect(sentBodies.join('\n')).toContain('shared-value');
        } else {
            expect(sentBodies.join('\n')).not.toContain('shared-value');
            expect(home.updates).toHaveLength(0);
        }
    });
    it.each([
        { serverUrl: 'https://own.example.test', canAllow: true },
        { serverUrl: 'https://api.happier.dev', canAllow: false },
        { serverUrl: 'https://api-alpha.happier.dev', canAllow: false },
    ])('only sends a readable connected key when allowing an own Home ($serverUrl)', async ({ serverUrl, canAllow }) => {
        const { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
        const { QualifiedConnectedAccountCredentialSnapshotV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createUiConnectedAccountContent } = await import('@/sync/ops/connectedAccounts/connectedAccountContent');
        const { useHomeCloudConsent } = await import('@/components/settings/connectedServices/account/useHomeCloudConsent');
        const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'picked-cloud-account' };
        const value = 'connected-key-only-this-device-can-open';
        let snapshot: unknown;
        const bodies: string[] = [];
        home = await createSecretSettingsTestHarness({
            serverUrl, mode: 'e2ee',
            handleRequest: async (path, init) => {
                if (init?.body != null) bodies.push(String(init.body));
                if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list']) {
                    return Response.json({ resources: [] });
                }
                if (path.split('?')[0] === '/v4/connect/qualified/credential') return Response.json(snapshot);
                return null;
            },
        });
        const scope = home.scope;
        const context = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
        try {
            snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
                ref, content: await createUiConnectedAccountContent(context).seal('credential', 'e2ee', { v: 1, values: { apiKey: value } }),
                authenticationModeId: 'api-key', revisionSemantics: 'revisioned', credentialRevision: 'csr_test_cloud_key_revision',
                configurationRevision: null, metadata: { kind: 'token' },
            });
        } finally {
            context.dispose();
        }
        const hook = await renderHook(() => useHomeCloudConsent(scope, ref, 'start'));
        await vi.waitFor(() => expect(hook.getCurrent().canGrant).toBe(true));
        await act(async () => { await hook.getCurrent().change('grant'); });
        if (canAllow) {
            expect(home.creations).toHaveLength(1);
            expect(bodies.some(body => body.includes(value))).toBe(true);
        } else {
            expect.soft(bodies.some(body => body.includes(value))).toBe(false);
            expect(home.creations).toHaveLength(0);
        }
    });

    it('finishes an Allow while the page reads the Account again', async () => {
        const { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
        const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
        const { useHomeCloudConsent } = await import('@/components/settings/connectedServices/account/useHomeCloudConsent');
        const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'picked-cloud-account' };
        const pressed = createDeferred<void>();
        const release = createDeferred<void>();
        home = await createSecretSettingsTestHarness({
            serverUrl: 'https://own.example.test', mode: 'plain',
            handleRequest: async (path, init) => {
                if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list']) {
                    return Response.json({ resources: [] });
                }
                if (path === '/v1/account/saved-secrets/resources' && init?.method === 'POST') {
                    pressed.resolve();
                    await release.promise;
                }
                return null;
            },
        });
        const scope = home.scope;
        const hook = await renderHook(() => useHomeCloudConsent(scope, ref, 'start'));
        await vi.waitFor(() => expect(hook.getCurrent().canGrant).toBe(true));
        let allowed: Promise<boolean | undefined> | undefined;
        await act(async () => { allowed = hook.getCurrent().change('grant'); await pressed.promise; });
        await act(async () => { invalidateAccountEncryptionModeCache({ reason: 'account-changes', serverId: scope.serverId }); });
        await vi.waitFor(() => expect(hook.getCurrent().snapshot?.pins).toEqual([]));
        release.resolve();
        await act(async () => { expect(await allowed).toBe(true); });
        expect(home.creations).toHaveLength(1);
    });

    it('keeps private resource selection and personal Actions available while Teams sharing is disabled', async () => {
        home = await createSecretSettingsTestHarness({ sharedEnabled: false, settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const hook = await renderHook(() => useSavedSecretCatalog({ includeMaterial: true, scope: home!.scope, sharedEnabled: false }));
        await act(async () => hook.getCurrent().reload());
        expect(hook.getCurrent().sharedEnabled).toBe(false);
        expect(hook.getCurrent().entries.map(row => row.ref)).toEqual([entry.ref]);
        expect(hook.getCurrent().usableSecrets.map(secret => secret.id)).toEqual([entry.ref]);
        expect(hook.getCurrent().personalMutationsAvailable).toBe(true);
        let ref: string | null = null;
        await act(async () => { ref = await hook.getCurrent().personalMutations.create({ name: 'Private without Teams', value: 'private-no-teams-value' }); });
        expect(ref).toMatch(/^happier:shared-secret:v1:/);
        expect(home.creations).toMatchObject([{ accountGrants: [], teamGrants: [], groupGrants: [] }]);
        expect(home.settingsWrites).toEqual([]);
    });
    it.each(['plain','e2ee'] as const)('uses personal Actions over private resources with revision conflict and no Settings writer: %s',async mode=>{
        home=await createSecretSettingsTestHarness({mode,settings:settingsParse({secrets:[]})});
        const {createDefaultActionExecutor}=await import('@/sync/ops/actions/defaultActionExecutor');
        const executor=createDefaultActionExecutor();
        const {PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1}=await import('@happier-dev/protocol/account/settings/personalSavedSecretActionsV1');
        const {useSavedSecretCatalog}=await import('./useSavedSecretCatalog');
        const hook=await renderHook(()=>useSavedSecretCatalog({scope:home!.scope}));
        await act(async()=>hook.getCurrent().reload());
        let ref:string|null=null;
        await act(async()=>{ref=await hook.getCurrent().personalMutations.create({name:'Registry private',value:'private-producer-value'});});
        expect(ref).toMatch(/^happier:shared-secret:v1:/);
        const resource=home.resources.find(resource=>'resourceId'in resource&&resource.entry.ref===ref);
        if(!resource||!('resourceId'in resource))throw new Error('Expected private resource producer');
        expect(resource.storedContent?.t).toBe(mode==='plain'?'plain':'encrypted');
        if(mode==='e2ee')expect(JSON.stringify(resource.storedContent)).not.toContain('private-producer-value');
        expect(resource.entry.audience).toEqual({accounts:[],teams:[],groups:[]});
        expect(home.creations).toMatchObject([{accountGrants:[],teamGrants:[],groupGrants:[]}]);
        const listed=await executor.execute('secrets.list',{}, {surface:'ui',authority:'present_user',serverId:home.scope.serverId,expectedAccountId:home.scope.accountId});
        if(!listed.ok)throw new Error(listed.error);
        const metadata=PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].parse(listed.result);
        expect(metadata.secrets).toContainEqual({secretId:resource.resourceId,secretRef:resource.entry.ref,name:'Registry private',kind:'apiKey',updatedAt:1});
        expect(JSON.stringify(listed)).not.toContain('private-producer-value');
        const update=await executor.execute('secrets.update',{secretId:resource.resourceId,name:'Renamed private',expectedUpdatedAt:1},
            {surface:'ui',authority:'present_user',serverId:home.scope.serverId,expectedAccountId:home.scope.accountId});
        expect(update).toMatchObject({ok:true,result:{secretId:resource.resourceId,updatedAt:2}});
        const stale=await executor.execute('secrets.update',{secretId:resource.resourceId,value:'never-written',expectedUpdatedAt:1},
            {surface:'ui',authority:'present_user',serverId:home.scope.serverId,expectedAccountId:home.scope.accountId});
        expect(stale).toMatchObject({ok:false,errorCode:'revision_conflict'});
        expect(home.updates).toHaveLength(1);
        expect(home.settingsWrites).toEqual([]);
    });
    it('settles personal creation while the acknowledged material refresh is pending', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                approvalWaivedSurfaces: { 'secrets.shared.create': ['ui'] },
            }),
        }) });
        const { SharedSavedSecretCreateInputV1Schema } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const hook = await renderHook(() => useSavedSecretCatalog({ includeMaterial: true, scope: home!.scope }));
        await act(async () => hook.getCurrent().reload());
        const revalidation = createDeferred<void>();
        const request = home.request.getMockImplementation()!;
        let acknowledgedRef: string | null = null;
        home.request.mockImplementation(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/saved-secrets/resources' && init?.method === 'POST') {
                const created = SharedSavedSecretCreateInputV1Schema.parse(JSON.parse(String(init?.body)));
                acknowledgedRef = `happier:shared-secret:v1:${created.resourceId}`;
                return Response.json({ resourceId: created.resourceId, revision: 1 });
            }
            if (path === '/v1/account/saved-secrets/resources/materials' && acknowledgedRef !== null) await revalidation.promise;
            return request(input, init);
        });
        let settled = false;
        let operation!: Promise<string | null>;
        await act(async () => {
            operation = hook.getCurrent().personalMutations.create({ name: 'Acknowledged key', value: 'value' }).then(result => {
                settled = true;
                return result;
            });
        });
        try {
            await vi.waitFor(() => expect(acknowledgedRef).not.toBeNull());
            await act(async () => { await Promise.resolve(); });
            expect(settled).toBe(true);
            expect(hook.getCurrent().entries.find(row => row.ref === acknowledgedRef)).toMatchObject({ name: 'Acknowledged key' });
        } finally {
            await act(async () => { revalidation.resolve(); await operation; });
        }
    });

    it('settles personal rename while the acknowledged material refresh is pending', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                approvalWaivedSurfaces: { 'secrets.shared.update': ['ui'] },
            }),
        }) });
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const { entry } = await home.addOwnerResource();
        const hook = await renderHook(() => useSavedSecretCatalog({ includeMaterial: true, scope: home!.scope }));
        await act(async () => hook.getCurrent().reload());
        const secret = hook.getCurrent().usableSecrets.find(secret => secret.id === entry.ref);
        expect(secret).toBeDefined();
        if (!secret) throw new Error('Expected an admitted owner resource');
        const revalidation = createDeferred<void>();
        const request = home.request.getMockImplementation()!;
        home.request.mockImplementation(async (input, init) => {
            if (new URL(String(input)).pathname === '/v1/account/saved-secrets/resources/materials'
                && home!.updates.length > 0) await revalidation.promise;
            return request(input, init);
        });
        let settled = false;
        let operation!: Promise<boolean>;
        await act(async () => {
            operation = hook.getCurrent().personalMutations.rename(secret, 'Acknowledged name').then(result => {
                settled = true;
                return result;
            });
        });
        try {
            await vi.waitFor(() => expect(home!.updates).toHaveLength(1));
            await act(async () => { await Promise.resolve(); });
            expect(settled).toBe(true);
            expect(hook.getCurrent().entries.find(row => row.ref === entry.ref)).toMatchObject({ name: 'Acknowledged name', revision: entry.revision! + 1 });
        } finally {
            await act(async () => { revalidation.resolve(); await operation; });
        }
    });

    // Private creation, Teams-off selection and collision import are exercised
    // through real HTTP/Action owners in savedSecretResourceOperations.test.ts.
    it('does not project caller-supplied legacy Settings values while private resource ownership stays available', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        // Match the app entry: restore the canonical Sync singleton before its consumers load.
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const scope = home.scope;
        const hook = await renderHook(() => useSavedSecretCatalog({ scope, sharedEnabled: false,
            personalSecrets: [{ id: 'legacy-personal', name: 'Legacy token', kind: 'token',
                encryptedValue: { _isSecretValue: true, value: 'legacy-value' }, createdAt: 1, updatedAt: 1 }],
        }));
        await hook.getCurrent().reload();

        expect(hook.getCurrent().usableSecrets).toEqual([]);
        expect(hook.getCurrent().personalSecrets).toEqual([]);
        expect(hook.getCurrent().personalMutationsAvailable).toBe(true);
        expect(hook.getCurrent().resolveReference('legacy-personal')).toMatchObject({ status: 'deleted', secret: null });
        expect(hook.getCurrent().resolveReference('happier:shared-secret:v1:resource-a')).toMatchObject({
            kind: 'shared_resource', status: 'access_removed', secret: null, revision: null,
        });
        const requestPaths = home.request.mock.calls.map(([url]) => new URL(String(url)).pathname);
        expect(requestPaths).toContain('/v1/account/saved-secrets/resources');
        expect(requestPaths).not.toContain('/v1/account/saved-secrets/resources/materials');
    });

    it('keeps always-mounted reference readers idle across catalog lifecycle and follows a catch-up through the real loader', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        const resource = home.resources[0];
        if (!resource || !('resourceId' in resource)) throw new Error('Missing owner resource');
        home.resources[0] = SavedSecretResourceMaterialV1Schema.parse({ ...resource,
            entry: { ...entry, audience: { accounts: [], teams: [], groups: [] } } });
        const { useSavedSecretReferenceResolver, useUsableSavedSecrets } = await import('./useSavedSecretCatalog');
        const { invalidateSavedSecretCatalogProjection } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
        const scope = home.scope;
        const unused = createRenderCommitCounter();
        const selected = createRenderCommitCounter();
        const personal = createRenderCommitCounter();
        // A runtime with no Saved Secret bound resolves nothing during render.
        const unusedReader = await renderHook(() => {
            useRenderCommitCounter(unused);
            return useSavedSecretReferenceResolver({ scope, refs: [] });
        });
        const selectedReader = await renderHook(() => {
            useRenderCommitCounter(selected);
            return useSavedSecretReferenceResolver({ includeMaterial: true, scope, refs: [entry.ref] }).resolve(entry.ref);
        });
        const personalReader = await renderHook(() => {
            useRenderCommitCounter(personal);
            return useUsableSavedSecrets({ scope });
        });
        await vi.waitFor(() => expect(selectedReader.getCurrent()).toMatchObject({ status: 'ready', secret: { id: entry.ref } }));
        expect(personalReader.getCurrent().map(secret => secret.id)).toEqual([entry.ref]);
        const idleResolver = unusedReader.getCurrent();
        const selectedResolution = selectedReader.getCurrent();
        const personalSecrets = personalReader.getCurrent();
        for (const counter of [unused, selected, personal]) counter.reset();

        // Lifecycle only: the admitted material stays current while a read is in flight.
        await act(async () => beginSavedSecretCatalogLoad(scope));
        expect(getSavedSecretCatalogSnapshot(scope)?.status).toBe('refreshing');
        for (const counter of [unused, selected, personal]) expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        expect(selectedReader.getCurrent()).toBe(selectedResolution);
        expect(personalReader.getCurrent()).toBe(personalSecrets);

        // An Account-change catch-up withdraws then re-admits material through the real HTTP loader.
        await act(async () => invalidateSavedSecretCatalogProjection(scope));
        await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(scope)).toMatchObject({ status: 'ready', stale: false }));
        expect(unused.read()).toEqual({ renders: 0, commits: 0 });
        expect(unusedReader.getCurrent()).toBe(idleResolver);
        expect(selectedReader.getCurrent()).toMatchObject({ status: 'ready', secret: { id: entry.ref } });
        expect(personalReader.getCurrent().map(secret => secret.id)).toEqual([entry.ref]);
        await act(async () => invalidateSavedSecretCatalog(scope));
        expect(selectedReader.getCurrent()).toMatchObject({ status: 'temporarily_unavailable', secret: null });
        // The value is withdrawn until it is read again; which secrets can be chosen is still known.
        expect(personalReader.getCurrent()).toEqual(personalSecrets);
        expect(unused.read()).toEqual({ renders: 0, commits: 0 });
    });

    it('keeps reference census demand separate from credential material demand', async () => {
        let deploymentReferenceState: 'referenced' | 'unavailable' = 'referenced';
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path => {
            if (path === '/v1/account/saved-secrets/resources') return Response.json({
                resources: home!.resources.map(row => ({ ...row.entry, deploymentReferenceState })),
            });
            if (!path.startsWith('/v1/account/saved-secrets/resources/materials?includeReferenceCensus=true')) return null;
            // HTTP boundary models the server's global census, including a foreign deployment or unknown capture.
            return Response.json({ resources: home!.resources.map(row => ({ ...row, entry: { ...row.entry, deploymentReferenceState } })) });
        } });
        const { entry } = await home.addOwnerResource();
        const { refreshSavedSecretCatalog } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
        const scope = home.scope;
        const reads = () => home!.request.mock.calls.map(([url]) => new URL(String(url)))
            .filter(url => url.pathname === '/v1/account/saved-secrets/resources/materials');
        const { observeSavedSecretUsedBySources } = await import('@/sync/store/settings/savedSecretUsedBy');
        const release = observeSavedSecretUsedBySources(scope);
        await act(async () => refreshSavedSecretCatalog(scope, { includeMaterial: false }));
        expect(reads()).toHaveLength(0);
        expect(home.request.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v1/account/saved-secrets/resources')).toBe(true);
        expect(getSavedSecretCatalogSnapshot(scope)?.data?.find(row => row.ref === entry.ref)?.deploymentReferenceState).toBe(deploymentReferenceState);
        deploymentReferenceState = 'unavailable';
        await act(async () => refreshSavedSecretCatalog(scope));
        expect(reads().length).toBeGreaterThan(0);
        expect(reads().at(-1)?.searchParams.get('includeReferenceCensus')).toBe('true');
        expect(getSavedSecretCatalogSnapshot(scope)?.data?.find(row => row.ref === entry.ref)?.deploymentReferenceState).toBe(deploymentReferenceState);
        release();
        const readsWithCensus = reads().length;
        await act(async () => refreshSavedSecretCatalog(scope));
        expect(reads().length).toBeGreaterThan(readsWithCensus);
        expect(reads().at(-1)?.searchParams.has('includeReferenceCensus')).toBe(false);
    });

    it('releases current reference material demand on deselection and follows only the replacement', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        const { entry: other } = await home.addOwnerResource('plain', 'resource-b');
        const { useSavedSecretReferenceResolver } = await import('./useSavedSecretCatalog');
        const { invalidateSavedSecretCatalogProjection } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
        const scope = home.scope;
        const hook = await renderHook(({ refs }: { refs: string[] }) => {
            const reader = useSavedSecretReferenceResolver({ includeMaterial: true, scope, refs });
            return refs.map(ref => reader.resolve(ref));
        }, { initialProps: { refs: [entry.ref] } });
        await vi.waitFor(() => expect(hook.getCurrent()[0]?.status).toBe('ready'));
        await hook.rerender({ refs: [] });
        const count = () => home!.request.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith('/resources/materials')).length;
        const before = count();
        for (let wake = 0; wake < 3; wake++) await act(async () => invalidateSavedSecretCatalogProjection(scope));
        expect(count() - before).toBe(0);
        await hook.rerender({ refs: [other.ref] });
        await vi.waitFor(() => expect(hook.getCurrent()[0]).toMatchObject({ status: 'ready', secret: { id: other.ref } }));
        const resource = home.resources.find(row => 'resourceId' in row && row.entry.ref === other.ref);
        if (!resource || !('resourceId' in resource)) throw new Error('Expected the selected saved secret resource');
        resource.entry.name = 'Changed selected name';
        await act(async () => invalidateSavedSecretCatalogProjection(scope));
        expect(hook.getCurrent()[0]?.entry?.name).toBe('Changed selected name');
    });

    it('reads the catalog only for a reader that resolves a shared reference, not on every mount of an idle reader', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
        const { entry } = await home.addOwnerResource();
        const { useSavedSecretReferenceResolver } = await import('./useSavedSecretCatalog');
        const scope = home.scope;
        const catalogReads = () => home!.request.mock.calls.filter(([url]) =>
            new URL(String(url)).pathname.startsWith('/v1/account/saved-secrets/resources')).length;
        const before = catalogReads();
        // A revealed transcript row mounts a readiness reader that binds no Saved Secret; each reveal remounts it.
        for (let reveal = 0; reveal < 5; reveal++) {
            const idle = await renderHook(() => useSavedSecretReferenceResolver({ scope, refs: [] }));
            await idle.unmount();
        }
        expect(catalogReads() - before).toBe(0);
        // A reader that resolves a shared reference still demands and follows it.
        const reader = await renderHook(() => useSavedSecretReferenceResolver({ includeMaterial: true, scope, refs: [entry.ref] }).resolve(entry.ref));
        await vi.waitFor(() => expect(reader.getCurrent()).toMatchObject({ status: 'ready', secret: { id: entry.ref } }));
        expect(catalogReads() - before).toBeGreaterThan(0);
    });

    it('keeps healthy material selectable beside a corrupt row and reconciles its owner repair', async () => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                approvalWaivedSurfaces: { 'secrets.shared.delete': ['ui'] },
            }),
        }) });
        const { useSavedSecretCatalog } = await import('./useSavedSecretCatalog');
        const { entry } = await home.addOwnerResource();
        const corrupt = SavedSecretResourceMaterialV1Schema.parse({ entry: {
            materialStatus: 'resource_corrupt', relationship: 'owner',
            repair: { kind: 'delete_resource', resourceId: 'opaque-row-id', expectedRevision: -3 },
        } });
        if ('resourceId' in corrupt || corrupt.entry.relationship !== 'owner') throw new Error('Expected an owner repair fixture');
        const corruptEntry = corrupt.entry;
        home.resources.push(corrupt);
        const scope = home.scope;
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useSavedSecretCatalog({ includeMaterial: true, scope }); });
        await act(async () => hook.getCurrent().reload());
        await vi.waitFor(() => expect(hook.getCurrent().corruptEntries).toEqual([corruptEntry]));
        expect(hook.getCurrent().entries.map(row => row.ref)).toEqual([entry.ref]);
        expect(hook.getCurrent().usableSecrets.map(secret => secret.id)).toEqual([entry.ref]);

        const repair = hook.getCurrent().deleteCorruptResource;
        // The finite reload resolves its usable foreground before legacy-import
        // maintenance publishes. Measure unrelated Settings only once that
        // independently owned catalog publication has settled.
        const baseline = renders;
        const currentSettings = home.persistedSettings;
        for (let version = 2; version <= 21; version += 1) {
            await act(async () => { home!.replaceSettings(currentSettings, { version }); });
        }
        expect(renders - baseline).toBe(0);
        const { storage } = await import('@/sync/domains/state/storage');
        await act(async () => { storage.setState({ settingsScope: { ...scope, accountId: 'another-account' } }); });
        expect(await repair(corruptEntry)).toEqual({ ok: false, reason: 'unavailable' });
        expect(home.deletes).toEqual([]);
        await act(async () => { storage.setState({ settingsScope: scope }); });
        await act(async () => {
            const result = await repair(corruptEntry);
            // Keep failures attributable to their real HTTP boundary without
            // printing bodies, credentials or Saved Secret material.
            const boundary = !result.ok ? await Promise.all(home!.request.mock.calls.map(async ([url, init], index) => {
                const response = home!.request.mock.results[index];
                return { path: new URL(String(url)).pathname, method: init?.method ?? 'GET',
                    status: response?.type === 'return' ? (await response.value).status : response?.type };
            })) : [];
            expect(result, JSON.stringify(boundary)).toEqual({ ok: true });
        });
        expect(home.deletes).toEqual([expect.objectContaining({
            resourceId: 'opaque-row-id', expectedRevision: -3, expectedSettingsVersion: 21,
            referenceCensus: expect.objectContaining({ notificationChannels: { revision: 'absent', resourceRefs: [] } }),
        })]);
        await vi.waitFor(() => expect(hook.getCurrent().corruptEntries).toEqual([]));
        await vi.waitFor(() => expect(hook.getCurrent().usableSecrets.map(secret => secret.id)).toEqual([entry.ref]));
    });
});
// Native filesystem classes are an OS boundary, not part of this source-driven UI journey.
vi.mock('expo-file-system', async () =>
    (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);

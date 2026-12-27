import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQualifiedQuotaTestHarness, quotaTestRef as ref } from './qualifiedConnectedAccountQuotaTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { rememberMachineAdministrationTargetObservation, clearMachineAdministrationTargetObservation } from '@/sync/domains/state/machineAdministrationUiState';
import { storage } from '@/sync/domains/state/storageStore';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { resolveConnectedServiceSettingsErrorMessage } from '@/components/settings/connectedServices/connectedServiceSettingsErrors';
import { refreshQualifiedConnectedAccountQuota } from '@/sync/api/account/qualifiedConnectedAccountQuotaTransport';
import { machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
installDisconnectedServerSocketBoundary();

describe('qualified quota refresh Action authority', () => {
    let boundary: Awaited<ReturnType<typeof createQualifiedQuotaTestHarness>>;

    beforeEach(async () => { boundary = await createQualifiedQuotaTestHarness(); });
    afterEach(async () => { const scope = storage.getState().settingsScope; if (scope) clearMachineAdministrationTargetObservation(scope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts); await boundary?.dispose(); vi.restoreAllMocks(); });

    it('refreshes through the persisted second machine rather than inventory order or an automatic observation', async () => {
        const scope = storage.getState().settingsScope;
        if (!scope) throw new Error('Expected active settings scope');
        rememberMachineAdministrationTargetObservation(scope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts, { serverIdentityId: boundary.account.home.serverIdentityId!, machineId: 'machine-first' });
        await expect(refreshQualifiedConnectedAccountQuota(boundary.context())).resolves.toBeUndefined();
        expect(boundary.controls).toEqual([{ machineId: 'machine-selected', command: {
            operation: 'describeService', service: ref.service, requiredOperation: 'quota_refresh',
        } }]);
        expect(boundary.refresh).toHaveBeenCalledWith(ref);
    });

    it.each([null, 'machine-first'])('refuses an explicit nonselected refresh target %s before any effect', async (refreshMachineId) => {
        await expect(refreshQualifiedConnectedAccountQuota({ ...boundary.context(), refreshMachineId })).rejects.toBeDefined();
        expect(boundary.controls).toEqual([]);
        expect(boundary.refresh).not.toHaveBeenCalled();
    });

    it('refuses a persisted foreign Home selection before any effect', async () => {
        storage.getState().applySettings({ ...storage.getState().settings, ...machineAdministrationTargetPreferencesFixture({
            [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts]: {
                serverIdentityId: 'srv_another_home', machineId: 'machine-selected',
            },
        })}, 2);
        await expect(refreshQualifiedConnectedAccountQuota(boundary.context())).rejects.toBeDefined();
        expect(boundary.controls).toEqual([]);
        expect(boundary.refresh).not.toHaveBeenCalled();
    });

    it('refreshes through the automatic device target when the explicit preference is empty', async () => {
        storage.getState().applySettings({ ...storage.getState().settings, ...machineAdministrationTargetPreferencesFixture({})}, 2);
        const scope = storage.getState().settingsScope;
        if (!scope) throw new Error('Expected active settings scope');
        rememberMachineAdministrationTargetObservation(scope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts, { serverIdentityId: boundary.account.home.serverIdentityId!, machineId: 'machine-selected' });
        await expect(refreshQualifiedConnectedAccountQuota(boundary.context())).resolves.toBeUndefined();
        expect(boundary.controls[0]?.machineId).toBe('machine-selected');
        expect(boundary.refresh).toHaveBeenCalledWith(ref);
    });

    it('refuses a missing persisted selection even with available machines', async () => {
        storage.getState().applySettings({ ...storage.getState().settings, ...machineAdministrationTargetPreferencesFixture({})}, 2);
        const error = await refreshQualifiedConnectedAccountQuota(boundary.context()).catch(error => error);
        expect(error).toMatchObject({ code: 'connected_account_machine_required' });
        expect(resolveConnectedServiceSettingsErrorMessage(error)).toBe('settingsPlugins.registriesNoMachine');
        expect(boundary.controls).toEqual([]);
        expect(boundary.refresh).not.toHaveBeenCalled();
    });

    it('refuses a captured retired generation before any effect', async () => {
        const context = boundary.context();
        await expect(refreshQualifiedConnectedAccountQuota({
            ...context, serverBasis: { ...context.serverBasis, generation: context.serverBasis.generation - 1 },
        })).rejects.toBeDefined();
        expect(boundary.controls).toEqual([]);
        expect(boundary.refresh).not.toHaveBeenCalled();
    });

    it('refuses credentials captured for another Account before any effect', async () => {
        const context = boundary.context();
        const token = `e30.${Buffer.from(JSON.stringify({ sub: 'another-account' })).toString('base64url')}.signature`;
        await expect(refreshQualifiedConnectedAccountQuota({ ...context, credentials: { token } })).rejects.toBeDefined();
        expect(boundary.controls).toEqual([]);
        expect(boundary.refresh).not.toHaveBeenCalled();
    });
});

describe('qualified Account quota browser placement', () => {
    it.each([
        ['happier.agent.claude/claude-subscription', false],
        ['happier.machine.vercel/vercel-account', true],
        ['happier.agent.opencode/opencode-go', true],
    ] as const)('offers direct browser quota for %s only when the vendor allows it', async (key, expected) => {
        const { BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS } = await import('@/agents/registry/generatedBundledPluginEntries');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const { offersQualifiedAccountQuotaRefresh } = await import('@/sync/api/account/qualifiedConnectedAccountQuotaTransport');
        const declaration = BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS[key]!;
        const projection = {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            connectedAccountDescriptorsById: { [key]: {
                id: key, pluginId: declaration.service.pluginId,
                definition: declaration.descriptor,
                occurrenceId: 'bundled', hostAccountOrigin: { serverId: 'home', accountId: 'person', custodyId: 'bundled', sourceCustody: { kind: 'bundled_first_party' as const, packagedRuntime: { kind: 'source_declaration' as const, packageName: 'fixture' } } },
            } },
        };
        const availability = { readAccountUiProjection: () => projection };
        expect(offersQualifiedAccountQuotaRefresh(availability, declaration.service)).toBe(expected);
        if (!expected) {
            vi.stubGlobal('__TAURI_INTERNALS__', { invoke() {} });
            try {
                expect(offersQualifiedAccountQuotaRefresh(availability, declaration.service)).toBe(true);
            } finally {
                vi.unstubAllGlobals();
            }
        }
    });
});

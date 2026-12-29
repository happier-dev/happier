import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { homeGovernanceProjectionFixture, homeSettingEntryFixture, homeSettingsProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { HOME_NAME_SETTING_KEY } from '@/sync/domains/home/governance/homeNameSetting';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { HomeClientCertificateDisplay, NativeCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';

const routes = createExpoRouterMock();
vi.mock('expo-router', () => routes.module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The device's certificate store below is what makes this a device that can hold one; the rest of the platform
// (credential storage included) is the harness's web one.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const runtime = await createReactNativeWebMock({ Platform: { OS: 'web' } });
    return { ...runtime, Platform: { ...runtime.Platform, get OS() { return device.readsAndroidPolicy ? 'android' : 'web'; } } };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
const modal = vi.hoisted(() => ({ confirm: null as null | ((...args: unknown[]) => Promise<boolean>) }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const mock = createModalModuleMock({ confirmResult: true });
    modal.confirm = mock.module.Modal.confirm as never;
    return mock.module;
});

// The device's certificate store (iOS keychain / Android KeyChain) is the boundary: what it keeps for an origin, and
// removing it. Everything above it (selection, the saved-change owner, the page) runs for real.
const device = vi.hoisted(() => ({
    bindings: new Map<string, unknown>(),
    managedBinding: null as HomeClientCertificateDisplay | NativeCertificateFailure | null,
    managedPolicy: null as string | null,
    readsAndroidPolicy: false,
    removed: [] as string[],
    beforeRemove: null as (() => Promise<void>) | null,
    listeners: new Set<(event: { origin: string }) => void>(),
    policyListeners: new Set<(event: Record<string, never>) => void>(),
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async readBinding(origin: string) { return device.bindings.get(origin) ?? null; },
        async readManagedOrganizationPolicy() { return device.managedPolicy; },
        async readManagedBinding() { return device.managedBinding ?? { status: 'failed', code: 'client_certificate_unavailable' }; },
        async choose() { return { status: 'cancelled' }; },
        async cancel() {},
        async removeBinding(origin: string) {
            await device.beforeRemove?.();
            device.removed.push(origin);
            device.bindings.delete(origin);
            // Like the iOS and Android modules, a committed removal publishes `bindingChanged` for the origin.
            for (const listener of device.listeners) listener({ origin });
            return { status: 'removed', previousBindingId: null };
        },
        async prepareBinding() { return { status: 'unbound' }; },
        async startEndpoint() { return { handle: 'fixture', capability: 'local-only', port: 49152 }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        addListener(event: string, listener: (event: { origin?: string }) => void) {
            if (event === 'managedOrganizationPolicyChanged') {
                device.policyListeners.add(listener);
                return { remove() { device.policyListeners.delete(listener); } };
            }
            if (event !== 'bindingChanged') return { remove() {} };
            device.listeners.add(listener);
            return { remove() { device.listeners.delete(listener); } };
        },
    },
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { HomeSettingsPage } = await import('./HomeSettingsPage');
const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { HomesCollectionProvider } = await import('./HomesCollection');
const { t } = await import('@/text');

const ORIGIN = 'https://harbor.example.test:8443';
const CERTIFICATE = 'settings.homes.home.certificate';
const CARD = `${CERTIFICATE}.card`;
const ATTENTION = 'settings.homes.home.attention';

beforeEach(async () => {
    await home.reset();
    routes.resetParams();
    routes.spies.replace.mockClear();
    vi.mocked(modal.confirm!).mockReset().mockResolvedValue(true);
    device.bindings.clear();
    device.managedBinding = null;
    device.removed.length = 0;
    device.beforeRemove = null;
    device.managedPolicy = null;
    await home.addHome({ name: 'Harbor', serverUrl: ORIGIN, accountId: null, active: true });
});

afterEach(async () => {
    standardCleanup();
    await home.reset();
});

async function renderHome(credentials: Awaited<ReturnType<typeof createSecretSettingsTestHarness>>['credentials'] | null = null) {
    const { listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
    const profile = listServerProfiles().find((candidate) => candidate.serverUrl === ORIGIN);
    return renderScreen(<AuthProvider initialCredentials={credentials}>
        <HomesCollectionProvider><HomeSettingsPage homeId={profile?.id ?? ''} /></HomesCollectionProvider>
    </AuthProvider>);
}

function cardAction(screen: Awaited<ReturnType<typeof renderHome>>, id: string) {
    return screen.findAll((node) => Array.isArray(node.props?.actions) && node.props?.overflowTriggerTestID === `${CARD}.options`)
        .flatMap((node) => node.props.actions as Array<{ id: string; onPress: () => void }>)
        .find((action) => action.id === id);
}

describe('Rename from the saved Home page', () => {
    it.each([
        { availability: 'signed out', viewAdministration: false, manageHomeSettings: false, nameFixed: false, showRename: false },
        { availability: 'refused', viewAdministration: false, manageHomeSettings: false, nameFixed: false, showRename: false },
        { availability: 'a read-only administrator', viewAdministration: true, manageHomeSettings: false, nameFixed: false, showRename: false },
        { availability: 'an owner with a deployment-fixed name', viewAdministration: true, manageHomeSettings: true, nameFixed: true, showRename: false },
        { availability: 'an owner with an editable name', viewAdministration: true, manageHomeSettings: true, nameFixed: false, showRename: true },
    ])('offers the addressed Home name editor for $availability according to its settings', async ({
        availability, viewAdministration, manageHomeSettings, nameFixed, showRename,
    }) => {
        routes.spies.push.mockClear();
        const accountId = 'account-ada';
        const serverId = await home.addHome({ name: 'Harbor', serverUrl: ORIGIN,
            accountId: availability === 'signed out' ? null : accountId, active: true });
        const projection = homeGovernanceProjectionFixture();
        home.answer(serverId, '/v1/home/governance/get', {
            body: {
                ...projection,
                viewer: { ...projection.viewer, homeRole: manageHomeSettings ? 'owner' : 'admin' },
                capabilities: { ...projection.capabilities, viewAdministration, manageHomeSettings },
            },
        });
        home.answer(serverId, '/v1/home/settings/get', {
            body: homeSettingsProjectionFixture({
                entries: [homeSettingEntryFixture(HOME_NAME_SETTING_KEY, { fixed: nameFixed })],
            }),
        });
        const screen = await renderHome();
        const action = (id: string) => screen.findAll((node) => Array.isArray(node.props?.actions))
            .flatMap((node) => node.props.actions as Array<{ testID?: string; onSelect?: () => Promise<void> }>)
            .find(item => item.testID === `settings.homes.home.menu.${id}`);
        await vi.waitFor(() => expect(action('remove')).toBeDefined());
        if (availability !== 'signed out') {
            const { getHomeGovernanceSnapshot } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
            await vi.waitFor(() => expect(getHomeGovernanceSnapshot({ serverId, accountId })?.data?.capabilities.viewAdministration).toBe(viewAdministration));
        }

        if (viewAdministration) {
            await vi.waitFor(() => expect(screen.findByTestId('settings.homes.home.administration')).not.toBeNull());
        }
        if (manageHomeSettings) {
            const { getHomeSettingsSnapshot } = await import('@/sync/store/home/governance/homeSettingsSnapshots');
            await vi.waitFor(() => expect(
                getHomeSettingsSnapshot({ serverId, accountId })?.settings?.entries[0]?.fixed,
            ).toBe(nameFixed));
        }
        if (showRename) {
            await vi.waitFor(() => expect(action('rename')).toBeDefined());
            const rename = action('rename');
            await act(async () => { await rename?.onSelect?.(); });
            const { buildSettingHref } = await import('@/components/settings/catalog/settingDeclarations');
            const { homeAdministrationOverviewPath } = await import('@/components/settings/home/governance/homeAdministrationRoutes');
            const { HOME_OVERVIEW_SETTINGS } = await import('@/components/settings/home/governance/homeOverviewSettings');
            expect(routes.spies.push).toHaveBeenCalledWith(
                buildSettingHref(homeAdministrationOverviewPath(serverId), HOME_OVERVIEW_SETTINGS.settings.homeName),
            );
        } else {
            expect(action('rename')).toBeUndefined();
        }
    });
});

describe('A saved Home’s certificate on this device', () => {
    it('shows the certificate this device keeps for the Home, for its exact address, and removes it only after asking', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Maya Chen', issuer: 'Harbor CA', expiresAt: null, status: 'available', managed: false, locked: false,
        });
        const screen = await renderHome();

        await vi.waitFor(() => expect(screen.findByTestId(CARD)).not.toBeNull());
        expect(screen.getTextContent()).toContain('Maya Chen');
        expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.forAddress', { address: 'harbor.example.test:8443' }));
        expect(cardAction(screen, 'replace')).toBeTruthy();

        const removing = createDeferred<void>();
        const release = createDeferred<void>();
        device.beforeRemove = () => {
            removing.resolve();
            return release.promise;
        };

        // Pause at the device boundary after the person confirms removal.
        act(() => { cardAction(screen, 'remove')?.onPress(); });
        try {
            await removing.promise;
            expect(modal.confirm).toHaveBeenCalledTimes(1);
            expect(screen.findByTestId(CARD)).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.checking'));
            expect(screen.findByTestId(`${CARD}.cancel`)).toBeNull();
        } finally {
            await act(async () => { release.resolve(); });
            await vi.waitFor(() => expect(device.removed).toEqual([ORIGIN]), { timeout: 15_000 });
            await vi.waitFor(() => expect(screen.findByTestId(CARD)).toBeNull());
        }
    });

    it.each(['remove', 'forget'] as const)('can %s the certificate at the saved Home’s admitted gateway', async operation => {
        const gateway = 'https://gateway.harbor.example.test';
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({
            descriptor: {
                v: 1, revision: 1, homeServerIdentityId: 'srv_certificate_gateway',
                canonicalServerUrl: ORIGIN, endpoints: [{ kind: 'https', url: gateway }],
            },
            source: 'qr', descriptorAuthority: 'current_connection_observation',
        });
        device.bindings.set(gateway, {
            label: 'Harbor gateway certificate', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false,
        });
        const screen = await renderHome();
        if (operation === 'remove') {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Harbor gateway certificate'));
            const remove = screen.findAll((node) => Array.isArray(node.props?.actions))
                .flatMap((node) => node.props.actions as Array<{ id: string; onPress?: () => void }>)
                .find(action => action.id === 'remove' && action.onPress);
            expect(remove).toBeDefined();
            act(() => { remove?.onPress?.(); });
        } else {
            const forget = screen.findAll((node) => Array.isArray(node.props?.actions))
                .flatMap((node) => node.props.actions as Array<{ testID?: string; onSelect?: () => Promise<void> }>)
                .find(action => action.testID === 'settings.homes.home.menu.remove');
            expect(forget).toBeDefined();
            await act(async () => { await forget?.onSelect?.(); });
        }
        await vi.waitFor(() => expect(device.removed).toContain(gateway));
    });

    it.each([
        { others: 0, lands: '/' },
        { others: 1, lands: '/settings/server' },
    ])('leaves the page of a Home it removed, with $others other Home(s) saved', async ({ others, lands }) => {
        const { listServerProfiles, removeServerProfile } = await import('@/sync/domains/server/serverProfiles');
        for (const saved of listServerProfiles()) if (saved.serverUrl !== ORIGIN) await removeServerProfile(saved.id);
        if (others) await home.addHome({ name: 'Atlas', serverUrl: 'https://atlas.example.test', accountId: null, active: false });
        const screen = await renderHome();
        const remove = screen.findAll((node) => Array.isArray(node.props?.actions))
            .flatMap((node) => node.props.actions as Array<{ testID?: string; onSelect?: () => Promise<void> }>)
            .find((action) => action.testID === 'settings.homes.home.menu.remove');
        await act(async () => { await remove?.onSelect?.(); });
        if (others) return vi.waitFor(() => expect(routes.spies.replace).toHaveBeenCalledWith(lands));
        // The last Home takes the signed-in shell with it: the page that is left goes to Welcome, and nothing
        // navigates (and so saves tabs) in the Account that was just forgotten.
        await vi.waitFor(() => expect(screen.findAllByType('Redirect' as never).map(node => node.props.href)).toEqual([lands]));
        expect(routes.spies.replace).not.toHaveBeenCalled();
    });

    it('keeps the certificate when the person does not confirm Remove', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Maya Chen', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false,
        });
        vi.mocked(modal.confirm!).mockResolvedValueOnce(false);
        const screen = await renderHome();
        await vi.waitFor(() => expect(screen.findByTestId(CARD)).not.toBeNull());

        await act(async () => { cardAction(screen, 'remove')?.onPress(); });
        await vi.waitFor(() => expect(modal.confirm).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(cardAction(screen, 'remove')).toBeTruthy());
        expect(device.removed).toEqual([]);
        expect(screen.findByTestId(CARD)).not.toBeNull();
    });

    it.each([
        { mode: 'default', confirm: true, prompts: 1, removed: true },
        { mode: 'ask_first', confirm: true, prompts: 1, removed: true },
        { mode: 'ask_first', confirm: false, prompts: 1, removed: false },
        { mode: 'allowed', confirm: true, prompts: 0, removed: true },
        { mode: 'off', confirm: true, prompts: 0, removed: false },
    ] as const)('uses the signed-in Action policy for Remove ($mode, confirm $confirm)', async scenario => {
        const account = await createSecretSettingsTestHarness({ serverUrl: ORIGIN, serverIdentityId: 'srv_certificate_remove' });
        device.bindings.set(ORIGIN, {
            label: 'Maya Chen', issuer: 'Harbor CA', expiresAt: null, status: 'available', managed: false, locked: false,
        });
        try {
            if (scenario.mode !== 'default') {
                const execute = createFrontDoorActionExecute();
                await expect(execute('actions.policy.set', {
                    actionId: 'homes.clientCertificate.remove', audience: 'ui', mode: scenario.mode,
                }, { surface: 'ui', ...account.scope, expectedAccountId: account.scope.accountId }))
                    .resolves.toMatchObject({ ok: true, result: { mode: scenario.mode } });
            }
            const screen = await renderHome(account.credentials);
            await vi.waitFor(() => expect(cardAction(screen, 'remove')).toBeTruthy());
            const confirm = vi.mocked(modal.confirm!);
            confirm.mockClear().mockResolvedValue(scenario.confirm);

            await act(async () => { cardAction(screen, 'remove')?.onPress(); });
            if (scenario.prompts > 0) await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
            if (scenario.removed) {
                await vi.waitFor(() => expect(screen.findByTestId(CARD)).toBeNull());
            } else {
                await vi.waitFor(() => expect(cardAction(screen, 'remove')).toBeTruthy());
            }
            expect(device.removed).toEqual(scenario.removed ? [ORIGIN] : []);
            expect(confirm).toHaveBeenCalledTimes(scenario.prompts);
            if (scenario.prompts) expect(confirm).toHaveBeenCalledWith(
                t('homesJourneys.certificate.removeTitle'),
                t('homesJourneys.certificate.removeBody', { host: 'harbor.example.test:8443' }),
                expect.objectContaining({ destructive: true }),
            );
            if (!scenario.confirm) expect(screen.findByTestId(`${CERTIFICATE}.failure`)).toBeNull();
        } finally {
            await account.dispose();
        }
    });

    it('shows current Homes sharing the exact certificate origin when opening its details', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Maya Chen', issuer: 'Harbor CA', expiresAt: null, status: 'available', managed: false, locked: false,
        });
        const screen = await renderHome();
        await vi.waitFor(() => expect(screen.findByTestId(CARD)).not.toBeNull());

        const { adoptHomeProfile, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const canonicalServerUrl = 'https://workshop.example.test';
        const serverIdentityId = 'srv_workshop_home';
        await act(async () => {
            await adoptHomeProfile({
                descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: serverIdentityId },
                addressSelection: { enteredUrl: `${ORIGIN}/workshop`, canonicalServerUrl, serverIdentityId, useCanonical: false },
                suggestedName: 'Workshop Home',
                source: 'manual',
            });
            await upsertServerProfile({ serverUrl: 'https://harbor.example.test/other', name: 'Other port', source: 'manual' });
        });

        expect(screen.getTextContent()).not.toContain('Workshop Home');
        expect(screen.findByTestId(`${CERTIFICATE}.details.header`)).not.toBeNull();
        await act(async () => { screen.pressByTestId(`${CERTIFICATE}.details.header`); });
        const details = screen.getTextContent();
        expect(details).toContain('Harbor CA');
        expect(details).toContain('Workshop Home');
        expect(details).toContain(`${ORIGIN}/workshop`);
        expect(details).not.toContain('Other port');
    });

    it('shows nothing for a Home this device keeps no certificate for', async () => {
        const screen = await renderHome();
        await vi.waitFor(() => expect(screen.findByTestId('settings.homes.home.header')).not.toBeNull());
        expect(screen.findByTestId(CARD)).toBeNull();
        expect(screen.getTextContent()).not.toContain('homesJourneys.certificate');
    });

    it.each([
        ['client_certificate_required', 'homesJourneys.certificate.requiredTitle', 'homesJourneys.certificate.use'],
        ['client_certificate_expired', 'homesJourneys.certificate.expiredTitle', 'homesJourneys.certificate.replace'],
    ] as const)('offers a certificate for the Home in use when its gateway says %s, and not for another Home', async (code, title, press) => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { serverId, serverUrl, generation } = getActiveServerSnapshot();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), false);
        const screen = await renderHome();
        await vi.waitFor(() => expect(screen.findByTestId('settings.homes.home.header')).not.toBeNull());
        try {
            act(() => {
                storage.getState().setHomeAdmission({ target: { serverId, serverUrl, generation },
                    verdict: { kind: 'refused', code, retryable: false } });
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t(title)));
            // The page gives one reason and one way on, not also the advice for a Home that is switched off.
            expect(screen.getTextContent().split(t(title))).toHaveLength(2);
            expect(screen.getTextContent().split(t(press))).toHaveLength(2);
            expect(screen.getTextContent()).not.toContain(t('server.homes.unavailableDescription'));
            expect(screen.findByTestId(`${ATTENTION}.action`)).not.toBeNull();

            await home.addHome({ name: 'Other', serverUrl: 'https://other.example.test', accountId: null, active: false });
            const { listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
            const other = listServerProfiles().find(candidate => candidate.name === 'Other');
            const otherPage = await renderScreen(<AuthProvider initialCredentials={null}>
                <HomesCollectionProvider><HomeSettingsPage homeId={other?.id ?? ''} /></HomesCollectionProvider>
            </AuthProvider>);
            await vi.waitFor(() => expect(otherPage.findByTestId('settings.homes.home.header')).not.toBeNull());
            expect(otherPage.findByTestId(ATTENTION)).toBeNull();
        } finally {
            act(() => { storage.getState().setHomeAdmission(null); });
        }
    });

    it('updates the mounted Home through managed policy, grant renewal and withdrawal', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Personal certificate', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false,
        });
        const { initializeMobileOrganizationPolicy, readOrganizationPolicy } = await import('@/sync/domains/organizationPolicy/organizationPolicy');
        // Start native configuration observation while retaining the mounted harness's web storage boundary.
        device.readsAndroidPolicy = true;
        try {
            await initializeMobileOrganizationPolicy();
        } finally {
            device.readsAndroidPolicy = false;
        }
        const screen = await renderHome();
        await vi.waitFor(() => expect(screen.findByTestId(CARD)).not.toBeNull());
        expect(cardAction(screen, 'remove')).toBeTruthy();

        async function publishGrant(binding: typeof device.managedBinding) {
            await act(async () => {
                device.managedBinding = binding;
                for (const listener of device.listeners) listener({ origin: ORIGIN });
            });
        }

        try {
            await act(async () => {
                device.managedPolicy = JSON.stringify({
                    schemaVersion: 4,
                    organization: 'Harbor',
                    home: { url: ORIGIN, locked: true, clientCertificate: { reference: 'harbor-managed', locked: true } },
                });
                for (const listener of device.policyListeners) listener({});
                await initializeMobileOrganizationPolicy();
            });
            expect(readOrganizationPolicy()).toMatchObject({ status: 'loaded' });
            await vi.waitFor(() => expect(screen.findByTestId(`${CERTIFICATE}.failure`)).not.toBeNull());
            expect(screen.findByTestId(CARD)).toBeNull();
            expect(screen.getTextContent()).toContain('homesJourneys.certificate.managedUnavailableBody');
            expect(screen.findByTestId(`${CERTIFICATE}.choose-another`)).toBeNull();

            const managed: HomeClientCertificateDisplay = {
                label: 'Managed certificate A', issuer: null, expiresAt: null, status: 'available', managed: true, locked: true,
            };
            await publishGrant(managed);
            expect(screen.getTextContent()).toContain('Managed certificate A');
            expect(cardAction(screen, 'remove')).toBeUndefined();

            await publishGrant({ ...managed, label: 'Managed certificate B' });
            expect(screen.getTextContent()).toContain('Managed certificate B');
            expect(screen.getTextContent()).not.toContain('Managed certificate A');

            await publishGrant({ status: 'failed', code: 'client_certificate_revoked' });
            expect(screen.findByTestId(CARD)).toBeNull();
            expect(screen.findByTestId(`${CERTIFICATE}.failure`)).not.toBeNull();
            expect(screen.getTextContent()).not.toContain('Personal certificate');
        } finally {
            await act(async () => {
                device.managedPolicy = null;
                for (const listener of device.policyListeners) listener({});
                await initializeMobileOrganizationPolicy();
            });
        }
        expect(screen.getTextContent()).toContain('Personal certificate');
        expect(cardAction(screen, 'remove')).toBeTruthy();
    });
});

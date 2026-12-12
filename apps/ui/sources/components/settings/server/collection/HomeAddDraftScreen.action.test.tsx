import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSignInServiceFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { AuthProvider } from '@/auth/context/AuthContext';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { t } from '@/text';

const routes = createExpoRouterMock();
vi.mock('expo-router', () => routes.module);
installProviderSettingsRpcBoundary(createProviderSettingsHarness({ machines: [] }));
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { getActiveServerId, listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
const { HomeAddDraftScreen } = await import('@/components/homes/add/HomeAddDraftScreen');
const { AddHomeSheetContent } = await import('@/components/homes/add/AddHomeSheetContent');
const { ModalChromeHost } = await import('@/dev/testkit/harness/modalChromeHost');

const address = 'https://another-home.test';

afterEach(async () => {
    await standardCleanup();
    await account.reset();
    routes.resetParams();
});

async function prepareHomeConnection(disabled: boolean) {
    const scope = await account.restore({
        machines: [],
        currentAccount: true,
        settings: { actionsSettingsV1: { v: 1, actions: disabled ? { 'homes.connect': { disabledSurfaces: ['ui'] } } : {} } },
    });
    const probes: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== address) return account.home.request(input, init);
        probes.push(url.pathname);
        return Response.json(url.pathname === '/health' ? { status: 'ok' } : createSignInServiceFeaturesResponse(address), {
            status: url.pathname === '/health' || url.pathname === '/v1/features' ? 200 : 404,
        });
    });
    return { scope, activeHome: getActiveServerId(), probes };
}

async function mountDraft(disabled: boolean, automatic = false) {
    const setup = await prepareHomeConnection(disabled);
    if (!automatic) {
        // A typed address is the Add a Home sheet's; its footer draws Connect.
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalChromeHost>{(setChrome) => (
            <AddHomeSheetContent initialPath="direct" initialAddress={address} setChrome={setChrome} onClose={() => {}} />
        )}</ModalChromeHost></AuthProvider>);
        return { ...setup, screen };
    }
    routes.state.router.setParams({ address, path: 'direct', auto: '1', source: 'notification' });
    const screen = await renderScreen(<AuthProvider initialCredentials={null}><HomeAddDraftScreen /></AuthProvider>);
    return { ...setup, screen };
}

function savedHomes() {
    return listServerProfiles().filter((profile) => profile.serverUrl === address);
}

it.each([true, false])('applies the signed-in Account policy when Connect is pressed (disabled: %s)', async (disabled) => {
    const { activeHome, probes, screen } = await mountDraft(disabled);
    await vi.waitFor(() => expect(screen.findHostByTestId('add-home-sheet.primary')?.props.accessibilityState?.disabled).toBe(false));
    expect(screen.findByTestId('already-use-happier.home-address')?.props.value).toBe(address);
    expect(savedHomes()).toHaveLength(0);
    expect(probes).toEqual([]);
    await screen.pressByTestIdAsync('add-home-sheet.primary');
    if (disabled) {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('actionConfirmations.turnedOffUnnamedMessage')));
        expect(probes).toEqual([]);
        expect(savedHomes()).toHaveLength(0);
    } else {
        await vi.waitFor(() => expect(savedHomes()).toHaveLength(1));
    }
    expect(getActiveServerId()).toBe(activeHome);
});

it.each([true, false])('applies the signed-in Account policy to a notification add (disabled: %s)', async (disabled) => {
    const { activeHome, probes, screen } = await mountDraft(disabled, true);
    if (disabled) {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('actionConfirmations.turnedOffUnnamedMessage')));
        expect(probes).toEqual([]);
        expect(savedHomes()).toHaveLength(0);
    } else {
        await vi.waitFor(() => expect(savedHomes()).toHaveLength(1));
        expect(savedHomes()[0]?.source).toBe('notification');
    }
    expect(getActiveServerId()).toBe(activeHome);
});

it('saves a Home through Agent invocation under the same Account without changing focus', async () => {
    const { scope, activeHome } = await prepareHomeConnection(true);
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const result = await createDefaultActionExecutor().execute('homes.connect', { address }, {
        surface: 'agent',
        authority: 'account_automation',
        serverId: scope.serverId,
        expectedAccountId: scope.accountId,
    });
    expect(result).toMatchObject({ ok: true, result: { kind: 'connected', serverUrl: address } });
    expect(savedHomes()).toHaveLength(1);
    expect(savedHomes()[0]?.source).toBe('manual');
    expect(getActiveServerId()).toBe(activeHome);
});

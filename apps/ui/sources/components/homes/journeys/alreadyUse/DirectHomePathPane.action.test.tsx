import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { t } from '@/text';

vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async readBinding() { return null; },
        async choose() {
            return { status: 'selected', binding: {
                label: 'Fixture certificate', issuer: 'Fixture CA', expiresAt: null,
                status: 'available', managed: false, locked: false,
            } };
        },
        async cancel() {},
        async prepareBinding(_origin: string, attempt: string | null) {
            return attempt ? { status: 'ready', bindingId: 'staged' } : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'fixture', capability: 'local-only', port: 49152 }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        addListener() { return { remove() {} }; },
    },
}));

installProviderSettingsRpcBoundary(createProviderSettingsHarness({ machines: [] }));
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { DirectHomePathPane } = await import('./DirectHomePathPane');
const { useHomeAddressConnection } = await import('../../add/useHomeAddressConnection');
const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
const { HomeClientCertificateSavedSelectionProvider, useHomeClientCertificate } = await import('@/hooks/home/useHomeClientCertificate');

afterEach(async () => {
    await standardCleanup();
    await account.reset();
});

it.each([true, false])('checks signed-in Action admission before probing (disabled: %s)', async (disabled) => {
    await account.restore({
        machines: [],
        currentAccount: true,
        settings: { actionsSettingsV1: { v: 1, actions: disabled ? { 'homes.connect': { disabledSurfaces: ['ui'] } } : {} } },
    });
    const address = 'https://another-home.test';
    const probes: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== address) return account.home.request(input, init);
        probes.push(url.pathname);
        return new Response('{}', { status: 404 });
    });
    const screen = await renderScreen(<DirectHomePathPane initialAddress={address} onHomeConnected={() => {}} onLeave={() => {}} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.home-connect')?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('already-use-happier.home-connect');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(disabled
        ? t('actionConfirmations.turnedOffUnnamedMessage') : t('homesJourneys.homeUnreachable')));
    expect(probes.sort()).toEqual(disabled ? [] : ['/health', '/v1/features']);
});

it('uses the certificate selected for the displayed origin before signed-in Home discovery', async () => {
    await account.restore({ machines: [], currentAccount: true });
    const address = 'https://another-home.test:8443';
    const discovery: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname !== '127.0.0.1' && url.hostname !== 'another-home.test') return account.home.request(input, init);
        discovery.push(url.origin);
        return new Response('{}', { status: 400 });
    });
    const hook = await renderHook(() => useHomeAddressConnection({ manualCertificateAddress: address }));
    await vi.waitFor(() => expect(hook.getCurrent().ready).toBe(true));
    await act(async () => {
        expect(await hook.getCurrent().certificate.choose()).toBe('selected');
        expect(await hook.getCurrent().connect({
            serverUrl: address,
            confirmed: true,
            confirmInsecureHttp: async () => false,
            confirmCanonicalUrl: async () => false,
        })).toMatchObject({ kind: 'unreachable', certificateFailure: { code: 'http_bad_request' } });
    });
    expect(discovery.length).toBeGreaterThan(0);
    expect([...new Set(discovery)]).toEqual(['http://127.0.0.1:49152']);
});

it('keeps a saved verification visible on the collection row and shows the result when details reopen', async () => {
    await account.restore({ machines: [], currentAccount: false });
    const address = 'https://saved-home.test:8443';
    await upsertServerProfile({ serverUrl: address, source: 'manual' });
    let finishGateway!: () => void;
    const pendingGateway = new Promise<void>(resolve => { finishGateway = resolve; });
    const discovery: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== 'http://127.0.0.1:49152') return account.home.request(input, init);
        discovery.push(url.pathname);
        await pendingGateway;
        return new Response(null, { status: 400 });
    });

    type CertificateView = ReturnType<typeof useHomeClientCertificate>;
    let detail!: CertificateView;
    let row!: CertificateView;
    function Detail() {
        detail = useHomeClientCertificate({ address, mode: 'saved', enabled: true });
        return null;
    }
    function CollectionRow() {
        row = useHomeClientCertificate({ address, mode: 'saved', enabled: true, observeBinding: false });
        return null;
    }
    const layout = (showDetail: boolean) => <HomeClientCertificateSavedSelectionProvider>
        <CollectionRow />
        {showDetail ? <Detail /> : null}
    </HomeClientCertificateSavedSelectionProvider>;
    const screen = await renderScreen(layout(true));
    let outcome: ReturnType<CertificateView['choose']> | undefined;
    try {
        await act(async () => { outcome = detail.choose(); });
        await vi.waitFor(() => expect(discovery.length).toBeGreaterThan(0));
        await screen.update(layout(false));
        expect(row.phase).toBe('checking');
        expect(row.candidate?.label).toBe('Fixture certificate');
        await act(async () => {
            finishGateway();
            await expect(outcome).resolves.toBe('failed');
        });
        await screen.update(layout(true));
        expect(detail.phase).toBe('idle');
        expect(detail.failure).toEqual({ code: 'http_bad_request' });
        expect(detail.candidate).toBeNull();
    } finally {
        finishGateway();
        await outcome;
    }
});

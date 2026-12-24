import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDesktopHostInternals } from '@/dev/testkit/harness/desktopHttpHost';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

it('shows only this Home’s managed desktop certificate without local replacement controls', async () => {
    const origin = 'https://managed.example.test:8443';
    const home = { id: 'managed-home', name: 'Managed Home', serverUrl: `${origin}/home`, createdAt: 0, updatedAt: 0, lastUsedAt: 0 };
    const browser = await installBrowserRuntimeForTests({ url: 'https://tauri.localhost' });
    const host = createDesktopHostInternals(({ command, args }) => {
        if (command === 'desktop_home_certificate_read' && args.reference === 'installed-grant') {
            return { expiresAt: Date.UTC(2050, 0, 1) };
        }
        if (command === 'desktop_home_certificate_saved') return null;
        if (command.startsWith('plugin:event|')) return 1;
        throw new Error(`Unexpected desktop IPC: ${command}`);
    });
    Object.assign(browser.window, {
        __TAURI_INTERNALS__: host.internals, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        __HAPPIER_WEB_RUNTIME_CONFIG__: {
            homeClientCertificates: true,
            organizationPolicyJson: JSON.stringify({
                schemaVersion: 4, organization: 'Managed Home',
                home: { url: home.serverUrl, locked: true, clientCertificate: { reference: 'installed-grant', locked: true } },
            }),
        },
    });
    try {
        const { HomeDeviceCertificateSection } = await import('./HomeDeviceCertificateSection');
        const { HomeAddressCertificatePanel } = await import('@/components/homes/add/HomeAddressCertificate');
        const { useHomeClientCertificate } = await import('@/hooks/home/useHomeClientCertificate');
        function AddressCertificate() {
            const certificate = useHomeClientCertificate({ address: home.serverUrl, mode: 'connect', enabled: true });
            return <HomeAddressCertificatePanel certificate={certificate} onChoose={certificate.choose} testID="address-certificate" />;
        }
        const screen = await renderScreen(<>
            <HomeDeviceCertificateSection home={home} testID="managed-certificate" />
            <HomeDeviceCertificateSection home={{ ...home, id: 'sibling-home', serverUrl: 'https://managed.example.test/home' }} testID="sibling-certificate" />
            <AddressCertificate />
        </>);
        await vi.waitFor(() => expect(screen.findByTestId('managed-certificate.card')).not.toBeNull(), { timeout: 2_000 });
        await vi.waitFor(() => expect(screen.findByTestId('address-certificate.card')).not.toBeNull(), { timeout: 2_000 });
        expect(screen.findByTestId('managed-certificate.card.options')).toBeNull();
        expect(screen.findByTestId('address-certificate.card.options')).toBeNull();
        expect(screen.findByTestId('sibling-certificate.card')).toBeNull();
        await screen.unmount();
    } finally {
        browser.restore();
    }
});

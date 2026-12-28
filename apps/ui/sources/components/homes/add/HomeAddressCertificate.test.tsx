import * as React from 'react';
import { expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { resolveHomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import type { HomeClientCertificateControl } from '@/hooks/home/useHomeClientCertificate';

import { HomeAddressCertificatePanel } from './HomeAddressCertificate';

/** A saved Home whose person just chose an expired file; `saved` is the certificate this device already keeps. */
function afterChoosingExpiredFile(saved: 'available' | 'expired'): HomeClientCertificateControl {
    const nothing = async () => {};
    return {
        origin: 'https://home.example.test', availability: 'native', locked: false, policyLocked: false, phase: 'idle',
        binding: { label: 'Work phone', issuer: null, expiresAt: Date.UTC(saved === 'available' ? 2050 : 2020, 0, 1), status: saved, managed: false, locked: false },
        candidate: null, certificateAttempt: null, failure: { code: 'client_certificate_expired' },
        remedy: { code: 'client_certificate_expired', action: 'replace_certificate' },
        readOtherUses: () => [], choose: async () => 'failed', cancel: () => {}, remove: nothing,
        readCertificateAttempt: () => null, takeCertificateAttempt: () => null,
        registerImportPasswordInput: () => {}, submitImportPassword: nothing,
    };
}

async function renderFailure(saved: 'available' | 'expired'): Promise<string> {
    const screen = await renderScreen(<HomeAddressCertificatePanel certificate={afterChoosingExpiredFile(saved)}
        onChoose={() => {}} onRemove={() => {}} testID="certificate" />);
    const text = screen.getTextContent();
    await screen.unmount();
    return text;
}

it('says that the file just chosen has expired while the saved certificate stays in use', async () => {
    const text = await renderFailure('available');
    expect(text).toContain('The certificate you chose has expired');
    expect(text).toContain('Your current certificate stays in use.');
    expect(text).not.toContain('Your certificate has expired');
});

it.each(['http_bad_request', 'server_certificate_untrusted'] as const)('shows the saved identity and the right recovery after %s', async (code) => {
    const failure = { code };
    const screen = await renderScreen(<HomeAddressCertificatePanel
        certificate={{ ...afterChoosingExpiredFile('available'), failure, remedy: resolveHomeCertificateRemedy(failure, 'native') }}
        onChoose={() => {}} onRemove={() => {}} testID="certificate" />);
    expect(screen.getTextContent()).toContain('Work phone');
    expect(screen.findHostByTestId('certificate.failure')).not.toBeNull();
    if (code === 'http_bad_request') {
        expect(screen.getTextContent()).toContain('Your current certificate stays in use.');
        expect(screen.findHostByTestId('certificate.choose-another')).not.toBeNull();
    } else {
        expect(screen.findHostByTestId('certificate.choose-another')).toBeNull();
    }
});

it('shows a failed Add alongside the existing managed certificate and its retry', async () => {
    const control = afterChoosingExpiredFile('available');
    if (!control.binding) throw new Error('Expected a saved binding in the fixture');
    const failure = { code: 'client_certificate_import_invalid' } as const;
    const screen = await renderScreen(<HomeAddressCertificatePanel certificate={{
        ...control,
        binding: { ...control.binding, label: 'Managed certificate', managed: true },
        failure,
        remedy: resolveHomeCertificateRemedy(failure, 'native'),
    }} onChoose={() => {}} testID="certificate" />);
    try {
        expect(screen.getTextContent()).toContain('Managed certificate');
        expect(screen.findHostByTestId('certificate.failure')).not.toBeNull();
        expect(screen.findHostByTestId('certificate.choose-another')).not.toBeNull();
    } finally {
        await screen.unmount();
    }
});

it('promises no certificate in use when the saved one has expired too', async () => {
    const text = await renderFailure('expired');
    expect(text).toContain('Your certificate has expired');
    expect(text).not.toContain('stays in use');
});

it('shows device certificate states on the certificate development page', async () => {
    const { default: CertificateDevScreen } = await import('@/app/(app)/dev/certificate');
    const page = await renderScreen(<CertificateDevScreen />);
    try {
        expect(page.findHostByTestId('device-certificate.none.choose')).not.toBeNull();
        expect(page.findHostByTestId('device-certificate.checking.card.cancel')).not.toBeNull();
        expect(page.findHostByTestId('device-certificate.saved.card.options')).not.toBeNull();
        expect(page.findHostByTestId('device-certificate.expired.card')).not.toBeNull();
        expect(page.findHostByTestId('device-certificate.refused.failure')).not.toBeNull();
        expect(page.findHostByTestId('device-certificate.invalid-file.choose-another')).not.toBeNull();
        expect(page.findHostByTestId('device-certificate.wrong-password.password')).not.toBeNull();
        expect(page.findHostByTestId('device-certificate.shared.card')).not.toBeNull();
        expect(page.getTextContent()).toContain('Research Home');
        expect(page.findHostByTestId('device-certificate.managed.card')).not.toBeNull();
        expect(page.findHostByTestId('device-certificate.managed.card.options')).toBeNull();
    } finally {
        await page.unmount();
    }
});

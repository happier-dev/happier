import { afterEach, expect, it, vi } from 'vitest';

import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDesktopHostInternals } from '@/dev/testkit/harness/desktopHttpHost';
import { t } from '@/text';

let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;

afterEach(() => {
    browser?.restore();
    browser = undefined;
    vi.resetModules();
});

it('says which authority this computer does not trust when a Home cannot be reached because of it', async () => {
    const host = createDesktopHostInternals(({ command }) => {
        if (command === 'desktop_http_fetch') throw 'server_certificate_untrusted:Example%20B%C3%BCro%20Root';
        if (command === 'desktop_home_certificate_binding_id') return null;
        throw new Error(`Unexpected desktop IPC: ${command}`);
    });
    browser = await installBrowserRuntimeForTests({ url: 'https://tauri.localhost' });
    Object.assign(browser.window, { __TAURI_INTERNALS__: host.internals, __HAPPIER_WEB_RUNTIME_CONFIG__: { homeClientCertificates: true } });
    const { connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
    const { resolveHomeCertificateRemedy } = await import('@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation');
    const { describeHomeCertificateProblem } = await import('@/components/homes/add/homeClientCertificatePresentation');

    const result = await connectHomeAtAddress({
        serverUrl: 'https://home.example.test:8443', confirmInsecureHttp: async () => false, confirmCanonicalUrl: async () => true,
    } as Parameters<typeof connectHomeAtAddress>[0]);
    if (result.kind !== 'unreachable') throw new Error(`Unexpected result: ${result.kind}`);
    expect(describeHomeCertificateProblem(resolveHomeCertificateRemedy(result.certificateFailure, 'native'))).toEqual({
        title: t('homesJourneys.certificate.untrustedTitle'),
        body: t('homesJourneys.certificate.untrustedIssuerBody', { issuer: 'Example Büro Root' }),
        action: null,
    });
});

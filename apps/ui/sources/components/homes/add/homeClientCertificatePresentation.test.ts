import { expect, it } from 'vitest';

import { resolveHomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import { t } from '@/text';
import { describeHomeCertificateProblem } from './homeClientCertificatePresentation';

it('tells a person whose browser certificate was refused that it may have expired, since the browser cannot say which', () => {
    const problem = describeHomeCertificateProblem({ code: 'client_certificate_rejected', action: 'certificate_guidance' });
    expect(problem).toEqual({
        title: t('homesJourneys.certificate.rejectedTitle'),
        body: t('homesJourneys.certificate.rejectedInstallBody'),
        action: null,
    });
});

it('tells a person when their managed certificate is unsupported on this device', () => {
    const remedy = resolveHomeCertificateRemedy({ code: 'client_certificate_unsupported' }, 'native', true);
    expect(describeHomeCertificateProblem(remedy)).toEqual({
        title: t('homesJourneys.certificate.unsupportedTitle'),
        body: t('homesJourneys.certificate.unsupportedBody'),
        action: null,
    });
});

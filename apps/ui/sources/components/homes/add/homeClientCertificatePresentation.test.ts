import { expect, it } from 'vitest';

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

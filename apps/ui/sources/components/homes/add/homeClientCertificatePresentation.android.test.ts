import { expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'android' } }));

import { t } from '@/text';
import { describeHomeCertificateProblem } from './homeClientCertificatePresentation';

it('tells a person on Android to install the certificate, since the system picker closes silently when it has none', () => {
    const problem = describeHomeCertificateProblem({ code: 'client_certificate_required', action: 'choose_certificate' });
    expect(problem).toMatchObject({ body: t('homesJourneys.certificate.installBody'), action: 'choose' });
});

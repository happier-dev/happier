import { describe, expect, it } from 'vitest';

import { resolveHomeCertificateRemedy } from './homeCertificateReachabilityRemediation';

describe('Home certificate remedies', () => {
    it('offers certificate selection for a bare 400 and preserves the HTTP diagnosis', () => {
        expect(resolveHomeCertificateRemedy({ code: 'http_bad_request' }, 'native')).toEqual({
            code: 'http_bad_request', action: 'choose_certificate',
        });
        expect(resolveHomeCertificateRemedy({ code: 'http_bad_request' }, 'browser')).toBeNull();
    });

    it('preserves the known repair for an expired binding and a server trust failure', () => {
        expect(resolveHomeCertificateRemedy({ code: 'client_certificate_expired' }, 'native')).toEqual({
            code: 'client_certificate_expired', action: 'replace_certificate',
        });
        expect(resolveHomeCertificateRemedy({ code: 'server_certificate_untrusted' }, 'native')).toEqual({
            code: 'server_certificate_untrusted', action: 'server_trust_guidance',
        });
    });
});

import type { HomeClientCertificateFailure, HomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';

type CertificateAvailability = 'native' | 'browser' | 'unavailable';
type CertificateRemedyAction = 'choose_certificate' | 'replace_certificate' | 'retry_password'
    | 'server_trust_guidance' | 'network_guidance' | 'certificate_guidance';

export type HomeCertificateRemedy = Readonly<{
    code: HomeClientCertificateFailureCode;
    action: CertificateRemedyAction;
}>;

export function resolveHomeCertificateRemedy(
    failure: HomeClientCertificateFailure | null | undefined,
    availability: CertificateAvailability,
    locked = false,
): HomeCertificateRemedy | null {
    if (!failure) return null;
    const { code } = failure;
    const canChoose = availability === 'native' && !locked;
    switch (code) {
        case 'http_bad_request':
            return canChoose ? { code, action: 'choose_certificate' } : null;
        case 'client_certificate_required':
        case 'client_certificate_rejected':
        case 'client_certificate_unavailable':
        case 'client_certificate_import_invalid':
        case 'client_certificate_import_no_identity':
            return { code, action: canChoose ? 'choose_certificate' : 'certificate_guidance' };
        case 'client_certificate_expired':
            return { code, action: canChoose ? 'replace_certificate' : 'certificate_guidance' };
        case 'client_certificate_import_authentication':
            return { code, action: canChoose ? 'retry_password' : 'certificate_guidance' };
        case 'client_certificate_proxy_required':
            return { code, action: 'network_guidance' };
        case 'server_certificate_untrusted':
            return { code, action: 'server_trust_guidance' };
        case 'client_certificate_unsupported':
            return { code, action: 'certificate_guidance' };
    }
}

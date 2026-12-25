import { splitHomeClientCertificateFailureCode, type HomeClientCertificateFailure, type HomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';

export type HomeCertificateAvailability = 'native' | 'browser' | 'unavailable';
type CertificateRemedyAction = 'choose_certificate' | 'replace_certificate' | 'retry_password'
    | 'server_trust_guidance' | 'network_guidance' | 'certificate_guidance';

export type HomeCertificateRemedy = Readonly<{
    code: HomeClientCertificateFailureCode;
    action: CertificateRemedyAction;
    locked?: true;
}>;

export function resolveHomeCertificateRemedy(
    failure: HomeClientCertificateFailure | null | undefined,
    availability: HomeCertificateAvailability,
    locked = false,
): HomeCertificateRemedy | null {
    if (!failure) return null;
    const { code } = failure;
    const guidance: HomeCertificateRemedy = {
        code, action: 'certificate_guidance', ...(locked ? { locked: true } : {}),
    };
    const canChoose = availability === 'native' && !locked;
    switch (splitHomeClientCertificateFailureCode(code).code) {
        case 'http_bad_request':
            return canChoose ? { code, action: 'choose_certificate' } : null;
        case 'client_certificate_required':
        case 'client_certificate_rejected':
        case 'client_certificate_unavailable':
        case 'client_certificate_import_invalid':
        case 'client_certificate_import_no_identity':
            return canChoose ? { code, action: 'choose_certificate' } : guidance;
        case 'client_certificate_expired':
            return canChoose ? { code, action: 'replace_certificate' } : guidance;
        case 'client_certificate_import_authentication':
            return canChoose ? { code, action: 'retry_password' } : guidance;
        case 'client_certificate_proxy_required':
            return { code, action: 'network_guidance' };
        case 'server_certificate_untrusted':
            return { code, action: 'server_trust_guidance' };
        case 'client_certificate_locked':
        case 'client_certificate_revoked':
            return code === 'client_certificate_revoked' && canChoose ? { code, action: 'choose_certificate' } : guidance;
        case 'client_certificate_unsupported':
            return guidance;
    }
}

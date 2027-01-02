import { Platform } from 'react-native';

import type { HomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import { splitHomeClientCertificateFailureCode, type HomeCertificateChangeFailure, type HomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';
import { t } from '@/text';
import { isDesktopHost } from '@/utils/platform/desktopHost';

/** An inconclusive reply or a rejection may clear while the saved certificate remains usable. */
export function canRetryHomeCertificateFailure(failure: HomeClientCertificateFailureCode): boolean {
    const { code } = splitHomeClientCertificateFailureCode(failure);
    return code === 'client_certificate_rejected' || code === 'http_bad_request';
}

type CertificateCopy = Readonly<{ title: string; body: string }>;

/**
 * What a certificate failure says (lab Plan 1 "It doesn't connect" / "Adding it fails"). An unclear answer (a bare
 * 400) names no cause: the address step keeps its ordinary notice and its "Use a client certificate" phrase.
 */
export function describeHomeCertificateFailure(
    failureCode: HomeClientCertificateFailureCode, locked = false, at: 'home' | 'account_service' = 'home',
): CertificateCopy | null {
    const service = at === 'account_service';
    const { code, issuer } = splitHomeClientCertificateFailureCode(failureCode);
    if (locked && (code === 'client_certificate_unavailable' || code === 'client_certificate_expired'
        || code === 'client_certificate_rejected' || code === 'client_certificate_required')) {
        return { title: t('homesJourneys.certificate.unavailableTitle'), body: t('homesJourneys.certificate.managedUnavailableBody') };
    }
    switch (code) {
        case 'client_certificate_required':
            return { title: t(service ? 'homesJourneys.certificate.service.requiredTitle' : 'homesJourneys.certificate.requiredTitle'),
                body: t(service ? 'homesJourneys.certificate.service.requiredBody' : 'homesJourneys.certificate.requiredBody') };
        case 'client_certificate_rejected':
            return { title: t('homesJourneys.certificate.rejectedTitle'), body: t(service ? 'homesJourneys.certificate.service.rejectedBody' : 'homesJourneys.certificate.rejectedBody') };
        case 'client_certificate_expired':
            return { title: t('homesJourneys.certificate.expiredTitle'), body: t('homesJourneys.certificate.expiredBody') };
        case 'client_certificate_unavailable':
            return { title: t('homesJourneys.certificate.unavailableTitle'), body: t('homesJourneys.certificate.unavailableBody') };
        case 'client_certificate_locked':
            return { title: t('homesJourneys.certificate.lockedTitle'), body: t('homesJourneys.certificate.lockedBody') };
        case 'client_certificate_revoked':
            return { title: t('homesJourneys.certificate.revokedTitle'), body: t(service ? 'homesJourneys.certificate.service.revokedBody' : 'homesJourneys.certificate.revokedBody') };
        case 'client_certificate_unsupported':
            return { title: t('homesJourneys.certificate.unsupportedTitle'), body: t('homesJourneys.certificate.unsupportedBody') };
        case 'client_certificate_import_invalid':
            return { title: t('homesJourneys.certificate.unreadableTitle'), body: t('homesJourneys.certificate.unreadableBody') };
        case 'client_certificate_import_no_identity':
            return { title: t('homesJourneys.certificate.noKeyTitle'), body: t(isDesktopHost() ? 'homesJourneys.certificate.noKeyFileBody' : 'homesJourneys.certificate.noKeyBody') };
        case 'client_certificate_import_authentication':
            return { title: t('homesJourneys.certificate.wrongPasswordTitle'), body: t('homesJourneys.certificate.wrongPasswordBody') };
        case 'client_certificate_proxy_required':
            return { title: t('homesJourneys.certificate.proxyTitle'), body: t('homesJourneys.certificate.proxyBody') };
        case 'server_certificate_untrusted':
            return { title: t(service ? 'homesJourneys.certificate.service.untrustedTitle' : 'homesJourneys.certificate.untrustedTitle'), body: issuer
                ? t(service ? 'homesJourneys.certificate.service.untrustedIssuerBody' : 'homesJourneys.certificate.untrustedIssuerBody', { issuer })
                : t(service ? 'homesJourneys.certificate.service.untrustedBody' : 'homesJourneys.certificate.untrustedBody') };
        case 'http_bad_request':
            return null;
    }
}

export function describeHomeCertificateChangeFailure(
    failure: HomeCertificateChangeFailure, home: string, locked: boolean,
): CertificateCopy | null {
    if (failure.code === 'home_identity_mismatch') {
        return { title: t('welcome.serverUnavailableTitle'), body: t('errors.homeIdentityMismatch', { home }) };
    }
    if (failure.code === 'server_unreachable') {
        return { title: t('welcome.homeUnreachableTitle', { home }), body: t('homesJourneys.homeUnreachable') };
    }
    return describeHomeCertificateFailure(failure.code, locked);
}

export type HomeCertificateProblem = CertificateCopy & Readonly<{
    /** The one press that can fix it on this device, or none (the words say what to do elsewhere). */
    action: 'choose' | 'replace' | null;
}>;

/** A connect failure the address step becomes: its words and its one button, from the canonical remedy. */
export function describeHomeCertificateProblem(remedy: HomeCertificateRemedy | null): HomeCertificateProblem | null {
    if (!remedy) return null;
    const copy = describeHomeCertificateFailure(remedy.code, remedy.locked);
    if (!copy) return null;
    switch (remedy.action) {
        case 'choose_certificate':
            // Android offers only certificates installed on the phone, and closes its picker without a word when there are none.
            return Platform.OS === 'android' && remedy.code === 'client_certificate_required'
                ? { title: copy.title, body: t('homesJourneys.certificate.installBody'), action: 'choose' }
                : { ...copy, action: 'choose' };
        case 'replace_certificate':
            return { ...copy, action: 'replace' };
        case 'certificate_guidance':
            // A certificate this device cannot add here: the cause, then where the certificate goes instead.
            // A browser refused for an expired certificate hears only that it was refused.
            if (remedy.code === 'client_certificate_rejected' && !remedy.locked) {
                return { title: copy.title, body: t('homesJourneys.certificate.rejectedInstallBody'), action: null };
            }
            return remedy.locked || remedy.code === 'client_certificate_unsupported' || remedy.code === 'client_certificate_locked'
                || remedy.code === 'client_certificate_revoked'
                ? { ...copy, action: null }
                : { title: copy.title, body: t('homesJourneys.certificate.installBody'), action: null };
        case 'retry_password':
        case 'server_trust_guidance':
        case 'network_guidance':
            return { ...copy, action: null };
    }
}

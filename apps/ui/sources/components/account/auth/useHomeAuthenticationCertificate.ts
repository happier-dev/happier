import type { HomeTargetInput } from '@happier-dev/cli-common/homeTarget';

import { resolveHomeCertificateSignInSources } from '@/auth/flows/homeCertificateSignIn';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { useHomeClientCertificate } from '@/hooks/home/useHomeClientCertificate';
import { supportsHomeClientCertificateTransport } from '@/sync/runtime/homeClientCertificates/runtime';

import type { HomeAuthenticationCertificate } from './homeAuthenticationActionPresentation';

export function useHomeAuthenticationCertificate(target: HomeTargetInput | null | undefined, enabled: boolean): HomeAuthenticationCertificate | null {
    const certificateTarget = enabled && supportsHomeClientCertificateTransport && target ? resolveHomeAuthenticationTarget(target)?.certificateTarget : null;
    const address = certificateTarget?.status === 'ready' ? certificateTarget.applicationUrl : '';
    const certificate = useHomeClientCertificate({ address, mode: 'saved', enabled: Boolean(address) });
    const { device, browser } = resolveHomeCertificateSignInSources(certificate.binding, certificate.locked);
    return device ? { label: device.label, browserAvailable: browser } : null;
}

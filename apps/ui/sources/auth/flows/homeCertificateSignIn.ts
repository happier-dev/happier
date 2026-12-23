import type { HomeClientCertificateDisplay, NativeCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';

export type HomeCertificateSignInSource = 'browser' | 'device';

export function resolveHomeCertificateSignInSources(
    binding: HomeClientCertificateDisplay | NativeCertificateFailure | null,
    managedLock: boolean,
) {
    return {
        device: binding?.status === 'available' && (binding.managed || !binding.locked) ? binding : null,
        browser: !managedLock && !(binding && 'locked' in binding && binding.locked),
    };
}

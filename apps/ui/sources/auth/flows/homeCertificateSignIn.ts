import { encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { digest } from '@/platform/digest';
import { getRandomBytesAsync } from '@/platform/cryptoRandom';
import { resolveAppUrlScheme } from '@/utils/url/appScheme';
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

export async function prepareCertificateBrowserProof(webOrigin: string | undefined, desktop: boolean) {
    const callbackUrl = webOrigin ? new URL('/mtls', webOrigin) : new URL(`${resolveAppUrlScheme()}:///mtls`);
    const proof = encodeBase64(await getRandomBytesAsync(32), 'base64url');
    const proofHash = encodeHex(await digest('SHA-256', new TextEncoder().encode(proof))).toLowerCase();
    const desktopAttemptId = desktop ? encodeHex(await getRandomBytesAsync(16)) : undefined;
    if (desktopAttemptId) callbackUrl.searchParams.set('desktopAttemptId', desktopAttemptId);
    return { callbackUrl, proof, proofHash, desktopAttemptId };
}

import { encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { digest } from '@/platform/digest';
import { getRandomBytesAsync } from '@/platform/cryptoRandom';
import { Modal } from '@/modal';
import { t } from '@/text';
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

type CertificateAccountCreationChallenge = Readonly<{ teamInvitation: boolean }>;

export function readCertificateAccountCreationChallenge(status: number, payload: unknown): CertificateAccountCreationChallenge | null {
    if (status !== 403 || typeof payload !== 'object' || payload === null
        || !('error' in payload) || payload.error !== 'keyed-authentication-required') return null;
    return { teamInvitation: 'teamInvitation' in payload && payload.teamInvitation === true };
}

export function confirmCertificateTeamInvitation(mode: 'plain' | 'e2ee', signal?: AbortSignal): Promise<boolean> {
    const join = t('teams.join.createCertificateAccountAndJoin');
    return Modal.confirm(
        t('teams.join.joinThisTeamTitle'),
        mode === 'plain' ? `${t('welcome.certificateCreatePlain')}\n\n${join}` : join,
        { confirmText: t('teams.join.createAccountAndJoin'), cancelText: t('teams.join.notNow'), signal },
    );
}

export function confirmCertificateAccountCreation(
    mode: 'plain' | 'e2ee',
    signal?: AbortSignal,
    challenge?: CertificateAccountCreationChallenge,
): Promise<boolean> {
    if (challenge?.teamInvitation) return confirmCertificateTeamInvitation(mode, signal);
    return Modal.confirm(
        t('welcome.createAccount'),
        t(mode === 'e2ee' ? 'welcome.chooseEncryptionEncrypted' : 'welcome.certificateCreatePlain'),
        { confirmText: t('welcome.createAccount'), cancelText: t('common.cancel'), signal },
    );
}

export async function prepareCertificateBrowserProof(webOrigin: string | undefined, desktop: boolean) {
    const callbackUrl = webOrigin ? new URL('/mtls', webOrigin) : new URL(`${resolveAppUrlScheme()}:///mtls`);
    const proof = encodeBase64(await getRandomBytesAsync(32), 'base64url');
    const proofHash = encodeHex(await digest('SHA-256', new TextEncoder().encode(proof))).toLowerCase();
    const desktopAttemptId = desktop ? encodeHex(await getRandomBytesAsync(16)) : undefined;
    if (desktopAttemptId) callbackUrl.searchParams.set('desktopAttemptId', desktopAttemptId);
    return { callbackUrl, proof, proofHash, desktopAttemptId };
}

import { resolveEmailPasswordProvisionModes } from '@/auth/capabilities/authMethodCapabilities';
import { fetchHomeAuthEntry } from '@/auth/entry/authEntryClient';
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

export function confirmCertificateGateway(
    applicationUrl: string, signal?: AbortSignal, at: 'home' | 'account_service' = 'home',
): Promise<boolean> {
    return Modal.confirm(
        t('homesJourneys.certificate.gatewayQuestion'),
        t(at === 'account_service' ? 'homesJourneys.certificate.service.gatewayQuestionBody' : 'homesJourneys.certificate.gatewayQuestionBody',
            { address: applicationUrl }),
        { confirmText: t('common.continue'), cancelText: t('common.cancel'), signal },
    );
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
    title = t('welcome.createAccount'),
): Promise<boolean> {
    if (challenge?.teamInvitation) return confirmCertificateTeamInvitation(mode, signal);
    return Modal.confirm(
        title,
        t(mode === 'e2ee' ? 'welcome.chooseEncryptionEncrypted' : 'welcome.certificateCreatePlain'),
        { confirmText: t('welcome.createAccount'), cancelText: t('common.cancel'), signal },
    );
}

/** Creating an Account with a certificate: the person picks the protection, or confirms the only one offered. */
export async function chooseCertificateAccountCreation(
    modes: readonly ('plain' | 'e2ee')[],
    reason: 'chosen' | 'no_account',
    signal?: AbortSignal,
    at: 'home' | 'account_service' = 'account_service',
): Promise<'plain' | 'e2ee' | null> {
    const noAccount = reason === 'no_account' ? t('welcome.certificateNoAccountTitle') : undefined;
    const [only] = modes;
    if (only && modes.length === 1) {
        return await confirmCertificateAccountCreation(only, signal, undefined, noAccount) ? only : null;
    }
    let chosen: 'plain' | 'e2ee' | null = null;
    await Modal.alertAsync(noAccount ?? t('welcome.chooseEncryptionTitle'), t(at === 'home' ? 'welcome.chooseEncryptionBody' : 'welcome.chooseEncryptionServiceBody'), [
        { text: t('welcome.chooseEncryptionEncrypted'), onPress: () => { chosen = 'e2ee'; } },
        { text: t('welcome.chooseEncryptionPlain'), onPress: () => { chosen = 'plain'; } },
        { text: t('common.cancel'), style: 'cancel' },
    ], { signal });
    return signal?.aborted ? null : chosen;
}

/**
 * A Home found no Account for this certificate and may create an unencrypted one. Its own ways in say whether the
 * person can also have an encrypted one; when that can't be read, nothing is created.
 */
export async function chooseHomeCertificateAccountCreation(
    home: NonNullable<Parameters<typeof fetchHomeAuthEntry>[0]>,
    signal?: AbortSignal,
): Promise<'plain' | 'e2ee' | 'unavailable' | null> {
    const entry = await fetchHomeAuthEntry({ ...home, signal });
    if (signal?.aborted) return null;
    if (entry.kind !== 'unsupported' && (entry.kind !== 'ready' || entry.projection.state !== 'ready')) return 'unavailable';
    const encrypted = entry.kind === 'ready' && entry.projection.state === 'ready' && entry.projection.actions.some((action) =>
        action.kind === 'authenticate' && action.methodId === 'mtls' && action.action === 'provision'
        && resolveEmailPasswordProvisionModes(action.mode).includes('e2ee'));
    return encrypted
        ? await chooseCertificateAccountCreation(['plain', 'e2ee'], 'no_account', signal, 'home')
        : await confirmCertificateAccountCreation('plain', signal) ? 'plain' : null;
}

export async function prepareCertificateBrowserProof(webOrigin: string | undefined, desktop: boolean) {
    const callbackUrl = webOrigin ? new URL('/mtls', webOrigin) : new URL(`${resolveAppUrlScheme()}:///mtls`);
    const proof = encodeBase64(await getRandomBytesAsync(32), 'base64url');
    const proofHash = encodeHex(await digest('SHA-256', new TextEncoder().encode(proof))).toLowerCase();
    const desktopAttemptId = desktop ? encodeHex(await getRandomBytesAsync(16)) : undefined;
    if (desktopAttemptId) callbackUrl.searchParams.set('desktopAttemptId', desktopAttemptId);
    return { callbackUrl, proof, proofHash, desktopAttemptId };
}

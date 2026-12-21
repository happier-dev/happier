import type { ClassifiedPairingLink } from '@/auth/pairing/classifyPairingLink';
import { buildExpiredHomeQrRestoreRoutePath, buildHomeQrInviteRestoreRoutePath } from '@/auth/pairing/pairingUrl';
import { Modal } from '@/modal';
import { t } from '@/text';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import type { CanonicalAddressChoice, ConnectHomeAtAddressResult, HomeAddressChangeConfirmation } from '@/sync/ops/home/connectHomeAtAddress';
import { describeHomeCertificateFailure } from './homeClientCertificatePresentation';

/** The destinations accepted by the add-Home form's link entry points. */
export function resolveHomeConnectLink(link: ClassifiedPairingLink): string | null | undefined {
    switch (link.kind) {
        case 'home_qr_invite':
            return buildHomeQrInviteRestoreRoutePath(link.rawLink, 'add_home');
        case 'expired_home_qr_invite':
            return buildExpiredHomeQrRestoreRoutePath('add_home', link.direction);
        case 'team_join':
        case 'source_setup':
            return link.path;
        case 'unknown':
            // The caller can try it as an address.
            return undefined;
        default:
            // A recognized link outside the add-Home flow.
            return null;
    }
}

export async function confirmInsecureHomeHttp(): Promise<boolean> {
    return Boolean(await Modal.confirm(
        t('server.insecureHttpUrlTitle'),
        t('server.insecureHttpUrlBody'),
        { confirmText: t('common.ok'), cancelText: t('common.cancel') },
    ));
}

export async function confirmCanonicalHomeUrl(addressChange?: HomeAddressChangeConfirmation, choice?: CanonicalAddressChoice): Promise<boolean> {
    if (addressChange) {
        return Boolean(await Modal.confirm(
            t('errors.homeAddressMismatchTitle'),
            t('errors.homeAddressMismatchBody', { reached: addressChange.nextUrl, claimed: addressChange.previousUrl }),
            { confirmText: t('common.continue'), cancelText: t('common.cancel') },
        ));
    }
    if (!choice) return false;
    return Boolean(await Modal.confirm(
        t('server.useCanonicalServerUrlTitle'),
        t('server.useCanonicalServerUrlBody', { entered: toServerUrlDisplay(choice.enteredUrl), canonical: toServerUrlDisplay(choice.canonicalUrl) }),
        { confirmText: t('common.use'), cancelText: t('common.keep') },
    ));
}

export function describeUnreachableHome(home: string) {
    return { title: t('welcome.homeUnreachableTitle', { home }), retryLabel: t('common.retry') };
}

export function homeConnectFailureMessage(result: ConnectHomeAtAddressResult): string | null {
    switch (result.kind) {
        case 'connected':
        case 'declined':
            return null;
        case 'invalid_address':
            return t('errors.invalidFormat');
        case 'mixed_content':
            return t('homeAdd.mixedContent');
        case 'identity_mismatch':
            return t('errors.homeIdentityMismatch', { home: result.home });
        case 'unreachable':
            return (result.certificateFailure && describeHomeCertificateFailure(result.certificateFailure.code)?.title)
                ?? t('homesJourneys.homeUnreachable');
        default:
            return t('errors.operationFailed');
    }
}

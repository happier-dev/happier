import { t } from '@/text';
import {
    HOME_ADDRESS_MISMATCH_AUTH_CODE,
    HOME_IDENTITY_MISMATCH_AUTH_CODE,
} from './authenticationFailure';
import { HappyError } from '@/utils/errors/errors';
import { resolveHomeDisplayAddressForUrl } from '@/components/settings/server/homeDisplayName';

/** Present proof failures using the Home captured by the authentication flow. */
export function authenticationErrorMessage(
    error: unknown,
    home?: string,
    context: Readonly<{ isPersonalHome?: boolean; isRecoveryKeySignIn?: boolean }> = {},
): string | null {
    if (!(error instanceof HappyError) || error.kind !== 'auth') return null;
    // The flow's audience and persistence stay canonical; the person is told the address this device uses.
    const homeAddress = home ? resolveHomeDisplayAddressForUrl(home) : undefined;
    if (error.code === 'account-disabled' && error.status === 403 && homeAddress) {
        return t('errors.accountDisabled', { home: homeAddress });
    }
    if (context.isRecoveryKeySignIn && error.code === 'invalid-signature' && error.status === 401) {
        return t('errors.recoveryKeyDoesNotOpenAccount');
    }
    if (error.code === 'account-not-found' && error.status === 401 && homeAddress) {
        return t('errors.recoveryKeyAccountNotFound', { home: homeAddress });
    }
    if (error.code === HOME_IDENTITY_MISMATCH_AUTH_CODE && homeAddress) {
        return t('errors.homeIdentityMismatch', { home: homeAddress });
    }
    if (error.code === HOME_ADDRESS_MISMATCH_AUTH_CODE && homeAddress) {
        return t('errors.homeAddressNotConfirmed', { home: homeAddress });
    }
    if (error.code === 'signup-disabled') {
        return context.isPersonalHome === true
            ? t('personalHome.auth.signupClosed')
            : t('errors.signupDisabled');
    }
    return error.status === 403 ? t('errors.permissionDenied') : t('errors.authenticationFailed');
}

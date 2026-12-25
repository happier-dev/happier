import { t } from '@/text';

export function resolveSshSignInFailureCopy(code: unknown): string | undefined {
    switch (code) {
        case 'ssh_password_authentication_failed':
        case 'native_ssh_key_authentication_failed':
            return t('settings.accessEndpoints.limitation.authentication-failed');
        case 'ssh_host_key_changed':
            return t('settings.accessEndpoints.limitation.host-key-mismatch');
        case 'ssh_host_key_unverified':
            return t('settings.accessEndpoints.limitation.host-key-untrusted');
    }
}

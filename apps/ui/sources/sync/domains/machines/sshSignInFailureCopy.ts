import { GUEST_CLI_LIBATOMIC_MISSING, readGuestCliLibatomicInstallCommand } from '@happier-dev/protocol/ssh/commandFailure';

import { t } from '@/text';

export function resolveSshSignInFailureCopy(code: unknown, message?: unknown): string | undefined {
    switch (code) {
        case GUEST_CLI_LIBATOMIC_MISSING: {
            const command = readGuestCliLibatomicInstallCommand(message);
            return command
                ? t('setupOnboarding.remoteSshChecklist.guestCliLibatomicInstall', { command })
                : t('setupOnboarding.remoteSshChecklist.guestCliLibatomicMissing');
        }
        case 'ssh_approval_sign_in_required':
        case 'ssh_approval_account_mismatch':
            return t('setupOnboarding.remoteSshChecklist.localApprovalAccountRequired');
        case 'ssh_approval_check_unavailable':
            return t('setupOnboarding.remoteSshChecklist.localApprovalCliUpdateRequired');
        case 'ssh_password_authentication_failed':
        case 'native_ssh_key_authentication_failed':
            return t('settings.accessEndpoints.limitation.authentication-failed');
        case 'ssh_host_key_changed':
            return t('settings.accessEndpoints.limitation.host-key-mismatch');
        case 'ssh_host_key_unverified':
            return t('settings.accessEndpoints.limitation.host-key-untrusted');
        // The server's key couldn't be read, so it never got as far as a sign-in.
        case 'native_ssh_host_key_unavailable':
            return t('pluginSurfaces.state.unreachable.title');
    }
}

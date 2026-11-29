import type { AccountSignIn } from '@happier-dev/protocol/auth/accountSignIns';

import { t } from '@/text';

function describeSignInMethod(method: string | null): string | null {
    switch (method) {
        case 'email_password': return t('settingsAccount.deviceSignIns.methods.password');
        case 'key_challenge': return t('settingsAccount.deviceSignIns.methods.recoveryKey');
        case 'terminal_pairing': return t('settingsAccount.deviceSignIns.methods.terminalPairing');
        case 'deployment_app': return t('settingsAccount.deviceSignIns.methods.deploymentApp');
        case 'mtls': return t('settingsAccount.deviceSignIns.methods.certificate');
        case 'qr': return t('settingsAccount.deviceSignIns.methods.qr');
        case 'account_directory': return t('settingsAccount.deviceSignIns.methods.accountDirectory');
        case 'upgraded': return t('settingsAccount.deviceSignIns.methods.upgraded');
        default: return method;
    }
}

export function describeAccountSignIn(signIn: AccountSignIn, machineName?: string) {
    const kind = signIn.kind === 'terminal' || signIn.machineId ? 'cli'
        : signIn.kind === 'account_directory' ? 'accountDirectory' : 'app';
    const method = describeSignInMethod(signIn.method);
    const kindName = t(`settingsAccount.deviceSignIns.kinds.${kind}`);
    const name = kind === 'cli' && machineName ? machineName : signIn.label;
    return { kind, kindName, name, method };
}

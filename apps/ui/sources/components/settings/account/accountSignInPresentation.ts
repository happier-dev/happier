import { OTHER_COMPUTER_SIGN_IN_METHOD_V1, type AccountSignIn } from '@happier-dev/protocol/auth/accountSignIns';

import { getPreferredLanguage, t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';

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
        case OTHER_COMPUTER_SIGN_IN_METHOD_V1: return t('settingsAccount.deviceSignIns.methods.otherComputer');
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

/**
 * One device of this list as a request to sign it out names it: its name, or the day it signed in when it has none
 * or shares its name with another device. Null when the list doesn't hold it.
 */
export function nameListedAccountSignIn(signIns: readonly AccountSignIn[], id: string,
    machineNames: Readonly<Record<string, string>>): string | null {
    const signIn = signIns.find(row => row.id === id);
    if (!signIn) return null;
    const readName = (row: AccountSignIn) => describeAccountSignIn(row, row.machineId ? machineNames[row.machineId] : undefined).name?.trim() || null;
    const name = readName(signIn);
    const date = formatCalendarDate(signIn.createdAt, getPreferredLanguage());
    const device = !name ? t('settingsAccount.deviceSignIns.unnamedDevice', { date })
        : signIns.some(row => row.id !== id && readName(row) === name)
            ? [name, t('settingsAccount.deviceSignIns.signedInAt', { date })].join(' · ') : name;
    return signIn.current ? t('settingsAccount.deviceSignIns.requestCurrentDevice', { name: device }) : device;
}

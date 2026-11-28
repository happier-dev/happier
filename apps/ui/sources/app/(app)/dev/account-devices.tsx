import React from 'react';
import type { AccountSignIn } from '@happier-dev/protocol/auth/accountSignIns';

import { AccountAddDeviceMenu } from '@/components/settings/account/AccountAddDeviceAction';
import { AccountDevicesSectionView } from '@/components/settings/account/AccountDevicesSection';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Modal } from '@/modal';
import { t } from '@/text';

const signIns: readonly AccountSignIn[] = [
    { id: 'current', kind: 'account', method: 'email_password', label: 'Chrome', createdAt: 1_785_678_000_000,
        lastSeenAt: 1_786_196_700_000, machineId: null, current: true },
    { id: 'terminal', kind: 'terminal', method: 'terminal_pairing', label: null, createdAt: 1_785_678_000_000,
        lastSeenAt: 1_786_193_100_000, machineId: 'studio', current: false },
    { id: 'phone', kind: 'account', method: 'qr', label: 'iPhone', createdAt: 1_785_678_000_000,
        lastSeenAt: 1_786_106_700_000, machineId: null, current: false },
];
const machineNames = { studio: 'Studio Mac' };

export default function AccountDevicesDevScreen() {
    const [rows, setRows] = React.useState(signIns);
    return (
        <ItemList>
            <SettingsPageHeader title={t('settings.account')} alwaysShowTitle />
            <AccountDevicesSectionView
                signIns={rows}
                machineNames={machineNames}
                addDevice={<AccountAddDeviceMenu showAddHome showAddPhone showLinkDevice onAddPhone={() => {}} onAddHome={() => {}} onLinkDevice={() => {}} />}
                onLogout={async () => {
                    await Modal.confirm(t('settingsAccount.deviceSignIns.logOut'), t('settingsAccount.deviceSignIns.logoutConsequence'));
                }}
                onSignOut={async (id, name) => {
                    const confirmed = await Modal.confirm(
                        t('settingsAccount.deviceSignIns.confirmTitle', { name }),
                        t('settingsAccount.deviceSignIns.consequence'),
                        { confirmText: t('settingsAccount.deviceSignIns.signOut'), destructive: true },
                    );
                    if (confirmed) setRows(previous => previous.filter(row => row.id !== id));
                }}
            />
        </ItemList>
    );
}

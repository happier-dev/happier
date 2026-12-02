import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import type { AccountSignIn } from '@happier-dev/protocol/auth/accountSignIns';

import { RecoveryKeyUnlockModal } from '@/components/account/RecoveryKeyUnlockModal';
import { AccountAddDeviceMenu } from '@/components/settings/account/AccountAddDeviceAction';
import { AccountDevicesSectionView } from '@/components/settings/account/AccountDevicesSection';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { Item } from '@/components/ui/lists/Item';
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
    // A sign-in that never reported a name: titled by what it is.
    { id: 'unnamed', kind: 'account', method: 'key_challenge', label: null, createdAt: 1_786_100_000_000,
        lastSeenAt: null, machineId: null, current: false },
];
const machineNames = { studio: 'Studio Mac' };

export default function AccountDevicesDevScreen() {
    const { scene } = useLocalSearchParams<{ scene?: string }>();
    const refusal = scene === 'permission-refused';
    const [rows, setRows] = React.useState(signIns);
    const [showLegacy, setShowLegacy] = React.useState(true);
    return (
        <ItemList>
            <SettingsPageHeader title={t('settings.account')} alwaysShowTitle />
            <AccountDevicesSectionView
                signIns={refusal ? null : rows}
                loadFailure={refusal ? { cause: { code: 'present_user_required' } } : null}
                legacySignIns={!refusal && showLegacy ? 'possible' : 'none'}
                onSignOutLegacy={async () => {
                    const confirmed = await Modal.confirm(
                        t('settingsAccount.deviceSignIns.legacyConfirmTitle'),
                        t('settingsAccount.deviceSignIns.legacyConsequence'),
                        { confirmText: t('settingsAccount.deviceSignIns.signOut'), destructive: true },
                    );
                    if (confirmed) setShowLegacy(false);
                }}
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
            <Item
                title={t('settingsAccount.showRecoveryKey')}
                testID="dev-phone-recovery-key-unlock"
                onPress={() => {
                    Modal.show({
                        component: RecoveryKeyUnlockModal,
                        props: {
                            email: 'person@example.test',
                            request: async () => Response.json({}, { status: 401 }),
                            onUnlocked: () => {},
                            unlockWithPhone: async () => 'failed' as const,
                        },
                    });
                }}
            />
        </ItemList>
    );
}

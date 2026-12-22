import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import type { AccountSignIn } from '@happier-dev/protocol/auth/accountSignIns';

import { RecoveryKeyUnlockModal } from '@/components/account/RecoveryKeyUnlockModal';
import { AccountAddDeviceMenu } from '@/components/settings/account/AccountAddDeviceAction';
import { AccountDevicesPageList } from '@/components/settings/account/AccountDevicesSection';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { Item } from '@/components/ui/lists/Item';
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

function withVolume(base: readonly AccountSignIn[]): readonly AccountSignIn[] {
    const names = ['Chrome', 'Safari', 'iPhone', 'Pixel 9', 'Firefox', null];
    return [...base, ...Array.from({ length: 235 }, (_, index): AccountSignIn => ({
        id: `volume-${index}`, kind: 'account', method: index % 3 ? 'qr' : 'email_password', label: names[index % names.length]!,
        createdAt: 1_785_000_000_000 - index * 7_200_000, lastSeenAt: 1_786_000_000_000 - index * 3_600_000, machineId: null, current: false,
    }))];
}

export default function AccountDevicesDevScreen() {
    const { scene } = useLocalSearchParams<{ scene?: string }>();
    const refusal = scene === 'permission-refused';
    // `?scene=volume`: an Account with hundreds of sign-ins (QA A holds 239), through the same virtualized list.
    const volume = scene === 'volume';
    const [rows, setRows] = React.useState(() => volume ? withVolume(signIns) : signIns);
    const [showLegacy, setShowLegacy] = React.useState(true);
    return (
        <AccountDevicesPageList
            header={<SettingsPageHeader title={t('settings.account')} alwaysShowTitle />}
            footer={<RecoveryKeyRow />}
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
    );
}

function RecoveryKeyRow() {
    return (
        <Item
            title={t('settingsAccount.showRecoveryKey')}
            testID="dev-phone-recovery-key-unlock"
            onPress={() => {
                Modal.show({
                    component: RecoveryKeyUnlockModal,
                    props: {
                        email: 'person@example.test',
                        request: async () => Response.json({}, { status: 401 }),
                        readAddress: () => null,
                        onUnlocked: () => {},
                        unlockWithPhone: async () => 'failed' as const,
                    },
                });
            }}
        />
    );
}

import React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { ADD_HOME_RESTORE_PATH } from '@/auth/pairing/homeQrEntryIntent';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { showHomePairingModal } from '@/components/auth/pairing/HomePairingModal';
import { isComputerForDeviceSetup } from '@/components/hub/setup/useSetupDevice';
import { readOrganizationPolicyFieldState } from '@/components/organizationPolicy/OrganizationPolicyFieldNotice';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { useConnectAccount } from '@/hooks/auth/useConnectAccount';
import { t } from '@/text';
import { canUseCurrentDeviceQrScanner } from '@/utils/platform/qrScannerSupport';

export function AccountAddDeviceAction() {
    const router = useRouter();
    const { connectAccount, isLoading: isConnecting } = useConnectAccount();
    return (
        <AccountAddDeviceMenu
            showAddPhone={isComputerForDeviceSetup()}
            showAddHome={!readOrganizationPolicyFieldState('home').disabled}
            showLinkDevice={canUseCurrentDeviceQrScanner()}
            connecting={isConnecting}
            onAddPhone={() => showHomePairingModal('phone')}
            onAddHome={() => router.push(ADD_HOME_RESTORE_PATH)}
            onLinkDevice={() => { void connectAccount(); }}
        />
    );
}

export function AccountAddDeviceMenu(props: Readonly<{
    showAddPhone: boolean;
    showAddHome: boolean;
    showLinkDevice: boolean;
    connecting?: boolean;
    onAddPhone: () => void;
    onAddHome: () => void;
    onLinkDevice: () => void;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const color = theme.colors.text.secondary;
    const items: DropdownMenuItem[] = [];
    if (props.showAddPhone) items.push({
        id: 'addPhone', testID: 'settings-account-add-your-phone',
        title: t('settings.addYourPhone'), subtitle: t('settings.addYourPhoneSubtitle'),
        icon: <Icon name="device-mobile" size={20} color={color} />,
    });
    if (props.showAddHome) items.push({
        id: 'addHome', testID: 'settings-account-add-home',
        title: t('settingsAccount.addAnotherHome'), subtitle: t('settingsAccount.addAnotherHomeSubtitle'),
        icon: <Icon name="house" size={20} color={color} />,
    });
    if (props.showLinkDevice) items.push({
        id: 'linkDevice', testID: 'settings-account-link-new-device',
        title: t('settingsAccount.linkNewDevice'),
        subtitle: props.connecting ? t('common.scanning') : t('settingsAccount.linkNewDeviceSubtitle'),
        disabled: props.connecting,
        icon: <Icon name="qr-code" size={20} color={color} />,
    });
    if (items.length === 0) return null;
    return (
        <DropdownMenu
            testID="settings-account-add-device-menu"
            open={open}
            onOpenChange={setOpen}
            items={items}
            onSelect={id => {
                if (id === 'addPhone') props.onAddPhone();
                else if (id === 'addHome') props.onAddHome();
                else if (id === 'linkDevice') props.onLinkDevice();
            }}
            trigger={({ toggle, open }) => (
                <SectionActionButton
                    testID="settings-account-add-device"
                    title={t('settingsAccount.deviceSignIns.addDevice')}
                    icon="plus"
                    expanded={open}
                    onPress={toggle}
                />
            )}
            variant="slim"
            search={false}
        />
    );
}

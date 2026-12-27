import React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { ADD_HOME_RESTORE_PATH } from '@/auth/pairing/homeQrEntryIntent';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { isComputerForDeviceSetup } from '@/components/hub/setup/useSetupDevice';
import { readOrganizationPolicyFieldState } from '@/components/organizationPolicy/OrganizationPolicyFieldNotice';
import { DropdownMenu, type DropdownMenuItem, type DropdownMenuProps } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { t } from '@/text';

export function AccountAddDeviceAction(props: Readonly<{
    accountRow?: Readonly<{
        targetProfileId: string;
        onClose: () => void;
        render: (onPress: () => void, expanded?: boolean) => React.ReactNode;
    }>;
}>) {
    const router = useRouter();
    const row = props.accountRow;
    const computer = isComputerForDeviceSetup();
    const showCode = async () => {
        row?.onClose();
        const { showHomePairingModal } = await import('@/components/auth/pairing/HomePairingModal');
        showHomePairingModal('phone', row?.targetProfileId);
    };
    // On a computer the account shortcut shows its code directly. A phone can scan either way.
    if (row && computer) return row.render(showCode);
    return (
        <AccountAddDeviceMenu
            trigger={row && (({ toggle, open }) => row.render(toggle, open))}
            showAddPhone={computer}
            showAddHome={!row && !readOrganizationPolicyFieldState('home').disabled}
            onAddPhone={showCode}
            onAddHome={() => router.push(ADD_HOME_RESTORE_PATH)}
            onLinkDevice={() => {
                row?.onClose();
                router.push('/scan/account');
            }}
        />
    );
}

export function AccountAddDeviceMenu(props: Readonly<{
    trigger?: DropdownMenuProps['trigger'];
    showAddPhone: boolean;
    showAddHome: boolean;
    onAddPhone: () => void;
    onAddHome: () => void;
    onLinkDevice: () => void;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const color = theme.colors.text.secondary;
    const items: DropdownMenuItem[] = [props.showAddPhone ? {
        id: 'addPhone', testID: 'settings-account-add-your-phone',
        title: t('settings.addYourPhone'), subtitle: t('settings.addYourPhoneSubtitle'),
        icon: <Icon name="device-mobile" size={20} color={color} />,
    } : {
        id: 'addPhone', testID: 'settings-account-show-qr',
        title: t('homeSetup.addPhoneAction'), subtitle: t('connect.signInShowQr'),
        icon: <Icon name="qr-code" size={20} color={color} />,
    }];
    if (props.showAddHome) items.push({
        id: 'addHome', testID: 'settings-account-add-home',
        title: t('settingsAccount.addAnotherHome'), subtitle: t('settingsAccount.addAnotherHomeSubtitle'),
        icon: <Icon name="house" size={20} color={color} />,
    });
    // Scan first on a phone. Without a camera the same page takes the pasted link.
    const scan: DropdownMenuItem = {
        id: 'linkDevice', testID: 'settings-account-link-new-device',
        title: props.showAddPhone ? t('settingsAccount.linkNewDevice') : t('connect.scanQrCodeOnDevice'),
        subtitle: t('settingsAccount.linkNewDeviceSubtitle'),
        icon: <Icon name={props.showAddPhone ? 'qr-code' : 'camera'} size={20} color={color} />,
    };
    if (props.showAddPhone) items.push(scan);
    else items.unshift(scan);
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
            trigger={props.trigger ?? (({ toggle, open }) => (
                <SectionActionButton
                    testID="settings-account-add-device"
                    title={t('settingsAccount.deviceSignIns.addDevice')}
                    icon="plus"
                    expanded={open}
                    onPress={toggle}
                />
            ))}
            variant="slim"
            search={false}
        />
    );
}

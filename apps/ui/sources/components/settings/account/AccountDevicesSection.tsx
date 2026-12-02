import React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AccountSignIn, LegacySignInsStatus } from '@happier-dev/protocol/auth/accountSignIns';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { t } from '@/text';

import { ACCOUNT_SETTINGS } from './accountSettings';
import { describeAccountSignIn } from './accountSignInPresentation';
import { useAccountSignIns, type AccountSignInsLoadFailure } from './useAccountSignIns';

const EMPTY_SIGN_INS: readonly AccountSignIn[] = [];
type SignInList = readonly AccountSignIn[];

/** This device's own glyph from what it runs on; another device's platform is not reported, so it keeps the app glyph. */
const THIS_DEVICE_GLYPH = Platform.OS === 'web' ? 'browsers' : 'device-mobile';

const AccountDeviceRow = React.memo(function AccountDeviceRow(props: Readonly<{
    signIn: AccountSignIn;
    machineName?: string;
    disabled?: boolean;
    onLogout: () => void | Promise<void>;
    onSignOut: (id: string, name: string) => Promise<void>;
    onMachinePress?: (id: string) => void;
}>) {
    const { signIn, machineName, onSignOut, onMachinePress } = props;
    const { theme } = useUnistyles();
    const { kind, kindName, name: deviceName, method } = describeAccountSignIn(signIn, machineName);
    const name = deviceName ?? kindName;
    // Ages, not dates: when a device was last here is what decides whether to sign it out.
    const lastSeenAge = useRelativeTime(signIn.lastSeenAt ?? signIn.createdAt);
    const signedInAge = useRelativeTime(signIn.createdAt);
    const lastSeen = signIn.lastSeenAt === null ? t('settingsAccount.deviceSignIns.neverSeen')
        : t('settingsAccount.deviceSignIns.lastSeen', { date: lastSeenAge });
    const signedIn = t('settingsAccount.deviceSignIns.signedInAt', { date: signedInAge });
    const [pending, actOnDevice] = useHappyAction(async () => {
        if (signIn.current) await props.onLogout();
        else await onSignOut(signIn.id, name);
    });
    // One verb on every row, this device's included.
    const actionName = t('settingsAccount.deviceSignIns.signOut');
    const title = signIn.current ? t('settingsAccount.deviceSignIns.current', { name }) : name;
    const machineId = signIn.machineId;
    const openMachine = machineId && onMachinePress ? () => onMachinePress(machineId) : undefined;
    return (
        <Item
            testID={`settings-account-device:${signIn.id}`}
            title={title}
            subtitle={[name === kindName ? null : kindName, method, lastSeen, signedIn, machineName && machineName !== name ? machineName : null].filter(Boolean).join(' · ')}
            subtitleLines={0}
            icon={<Icon name={kind === 'cli' ? 'terminal' : kind === 'accountDirectory' ? 'house' : signIn.current ? THIS_DEVICE_GLYPH : 'device-mobile'} size={20} color={theme.colors.text.secondary} />}
            onPress={openMachine}
            showChevron={Boolean(openMachine)}
            keepChevronWithRightElement
            rightElementOutsidePressable={Boolean(openMachine)}
            rightElement={(
                <RoundButton
                    testID={`settings-account-device-action:${signIn.id}`}
                    size="small"
                    display="inverted"
                    title={actionName}
                    accessibilityLabel={t('settingsAccount.deviceSignIns.actionLabel', { action: actionName, name })}
                    disabled={props.disabled}
                    loading={pending}
                    onPress={actOnDevice}
                />
            )}
        />
    );
});

export type AccountDevicesSectionViewProps = Readonly<{
    signIns: SignInList | null;
    legacySignIns: LegacySignInsStatus;
    onSignOutLegacy: () => Promise<void>;
    machineNames?: Readonly<Record<string, string>>;
    loadFailure?: AccountSignInsLoadFailure | null;
    homeServerIds?: readonly string[];
    onRetry?: () => Promise<void>;
    addDevice?: React.ReactNode;
    disabled?: boolean;
    onLogout: () => void | Promise<void>;
    onSignOut: (id: string, name: string) => Promise<void>;
    onMachinePress?: (id: string) => void;
}>;

/** The same Account section renders in Settings and the development specimen. */
export function AccountDevicesSectionView(props: AccountDevicesSectionViewProps) {
    const { signIns, legacySignIns, loadFailure, homeServerIds, onRetry } = props;
    const failureCode = readActionErrorCodeV1(loadFailure?.cause);
    const refusal = failureCode === 'present_user_required' ? t('errors.permissionDenied')
        : failureCode === 'action_home_signed_out' ? t('connectionStatus.summary.signInAgain')
            : null;
    const { theme } = useUnistyles();
    const [signingOutLegacy, signOutLegacy] = useHappyAction(props.onSignOutLegacy);
    const legacyTitle = t('settingsAccount.deviceSignIns.legacyTitle');
    const signOutLabel = t('settingsAccount.deviceSignIns.signOut');
    const rowContent = React.useMemo(() => signIns?.map(signIn => (
        <AccountDeviceRow
            key={signIn.id}
            signIn={signIn}
            machineName={signIn.machineId ? props.machineNames?.[signIn.machineId] : undefined}
            disabled={props.disabled}
            onLogout={props.onLogout}
            onSignOut={props.onSignOut}
            onMachinePress={props.onMachinePress}
        />
    )), [signIns, props.machineNames, props.disabled, props.onLogout, props.onSignOut, props.onMachinePress]);
    return (
        <ItemGroup
            title={t(ACCOUNT_SETTINGS.settings.devices.titleKey)}
            description={t('settingsAccount.deviceSignIns.description')}
            action={props.addDevice}
        >
            {signIns && signIns.length > 0 ? (
                // The section's own rows on its sheet, like every sibling section (a pane list here drew no sheet edges).
                rowContent
            ) : null}
            {legacySignIns !== 'none' && (
                <Item
                    testID="settings-account-legacy-sign-ins"
                    title={legacyTitle}
                    subtitle={t(legacySignIns === 'sign_in_required'
                        ? 'settingsAccount.deviceSignIns.legacySignInRequired'
                        : 'settingsAccount.deviceSignIns.legacyDescription')}
                    subtitleLines={0}
                    icon={<Icon name="device-mobile" size={20} color={theme.colors.text.secondary} />}
                    showChevron={false}
                    rightElement={legacySignIns === 'possible' && (
                        <RoundButton
                            testID="settings-account-legacy-sign-out"
                            size="small"
                            display="inverted"
                            title={signOutLabel}
                            accessibilityLabel={t('settingsAccount.deviceSignIns.actionLabel', { action: signOutLabel, name: legacyTitle })}
                            disabled={props.disabled}
                            loading={signingOutLegacy}
                            onPress={signOutLegacy}
                        />
                    )}
                />
            )}
            {loadFailure ? (
                <ItemLoadStateRows testID="settings-account-devices-unavailable" state={{
                    kind: 'failed',
                    reason: refusal ?? resolveActionExecutionErrorMessage(loadFailure.cause,
                        t('settingsAccount.deviceSignIns.loadFailed'), { closedCodesOnly: true }),
                    ...(refusal ? {} : { onRetry, homeServerIds }),
                }} />
            ) : signIns === null ? (
                <ItemLoadStateRows
                    testID="settings-account-devices-loading"
                    state={{ kind: 'loading' }}
                    rows={2}
                    lines={2}
                    accessibilityLabel={t('settingsAccount.devices')}
                />
            ) : signIns.length === 0 && legacySignIns === 'none' ? (
                <Item title={t('settingsAccount.deviceSignIns.noRecordedDevices')} mode="info" showChevron={false} />
            ) : null}
        </ItemGroup>
    );
}

export function AccountDevicesSection({ scope, addDevice, onLogout }: Readonly<{
    scope: AccountSettingsScope | null;
    addDevice: React.ReactNode;
    onLogout: () => Promise<void>;
}>) {
    const { signIns, legacySignIns, loadFailure, ready, refresh, signOut } = useAccountSignIns(scope);
    const router = useRouter();
    const serverId = scope?.serverId;
    const homeServerIds = React.useMemo(() => serverId ? [serverId] : undefined, [serverId]);
    const machineIds = React.useMemo(() => (signIns ?? EMPTY_SIGN_INS).flatMap(row => row.machineId ? [row.machineId] : []), [signIns]);
    const machineNames = useMachineDisplayNamesById(machineIds, { serverId });
    const openMachine = React.useCallback((machineId: string) => {
        router.push(machinePageHref({ door: 'settings', target: { machineId, serverId } }));
    }, [router, serverId]);

    return (
        <SettingAnchor setting={ACCOUNT_SETTINGS.settings.devices}>
            <AccountDevicesSectionView
                signIns={signIns}
                legacySignIns={legacySignIns}
                onSignOutLegacy={() => signOut(null, t('settingsAccount.deviceSignIns.legacyTitle'))}
                machineNames={machineNames}
                loadFailure={loadFailure}
                onRetry={refresh}
                homeServerIds={homeServerIds}
                addDevice={addDevice}
                disabled={!ready}
                onLogout={onLogout}
                onSignOut={signOut}
                onMachinePress={openMachine}
            />
        </SettingAnchor>
    );
}

import React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import {
    ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1,
    ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AccountSignInsListOutputSchema, type AccountSignIn } from '@happier-dev/protocol/auth/accountSignIns';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { CollectionList } from '@/components/ui/lists/collection/CollectionList';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { Modal } from '@/modal';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { t } from '@/text';
import { getPreferredLanguage } from '@/text/i18n';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { ACCOUNT_SETTINGS } from './accountSettings';

const EMPTY_SIGN_INS: readonly AccountSignIn[] = [];
const signInKey = (signIn: AccountSignIn) => signIn.id;
type SignInList = readonly AccountSignIn[];

function formatDeviceDate(timestamp: number): string {
    return formatWithCachedDateTimeFormatter(timestamp, getPreferredLanguage(), { dateStyle: 'medium', timeStyle: 'short' });
}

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
    const kind = signIn.kind === 'terminal' || signIn.machineId ? 'cli'
        : signIn.kind === 'account_directory' ? 'accountDirectory' : 'app';
    const method = describeSignInMethod(signIn.method);
    const category = [t(`settingsAccount.deviceSignIns.kinds.${kind}`), method].filter(Boolean).join(' · ');
    const name = kind === 'cli' && machineName ? machineName : signIn.label ?? category;
    const lastSeen = signIn.lastSeenAt === null ? t('settingsAccount.deviceSignIns.neverSeen')
        : t('settingsAccount.deviceSignIns.lastSeen', { date: formatDeviceDate(signIn.lastSeenAt) });
    const signedIn = t('settingsAccount.deviceSignIns.signedInAt', { date: formatDeviceDate(signIn.createdAt) });
    const [pending, actOnDevice] = useHappyAction(async () => {
        if (signIn.current) await props.onLogout();
        else await onSignOut(signIn.id, name);
    });
    const actionName = t(signIn.current ? 'settingsAccount.deviceSignIns.logOut' : 'settingsAccount.deviceSignIns.signOut');
    const title = signIn.current ? t('settingsAccount.deviceSignIns.current', { name }) : name;
    const machineId = signIn.machineId;
    const openMachine = machineId && onMachinePress ? () => onMachinePress(machineId) : undefined;
    return (
        <Item
            rowRole="catalogRow"
            testID={`settings-account-device:${signIn.id}`}
            title={title}
            subtitle={[name === category ? null : category, lastSeen, signedIn, machineName && machineName !== name ? machineName : null].filter(Boolean).join(' · ')}
            subtitleLines={0}
            icon={<Icon name={kind === 'cli' ? 'terminal' : kind === 'accountDirectory' ? 'house' : 'device-mobile'} size={20} color={theme.colors.text.secondary} />}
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
    machineNames?: Readonly<Record<string, string>>;
    failed?: boolean;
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
    const { signIns, failed, homeServerIds, onRetry } = props;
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
            title={signIns ? t('settingsAccount.deviceSignIns.countTitle', { count: signIns.length }) : t(ACCOUNT_SETTINGS.settings.devices.titleKey)}
            description={t('settingsAccount.deviceSignIns.description')}
            action={props.addDevice}
        >
            {signIns && signIns.length > 0 ? (
                <CollectionList testID="settings-account-device-list" scrollContent={rowContent} />
            ) : null}
            {failed ? (
                <ItemLoadStateRows testID="settings-account-devices-unavailable" state={{
                    kind: 'failed', reason: t('settingsAccount.deviceSignIns.loadFailed'), onRetry, homeServerIds,
                }} />
            ) : signIns === null ? (
                <ItemLoadStateRows
                    testID="settings-account-devices-loading"
                    state={{ kind: 'loading' }}
                    rows={2}
                    lines={2}
                    accessibilityLabel={t('settingsAccount.devices')}
                />
            ) : signIns.length === 0 ? (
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
    const { executeForPresentation, isCurrent, ready, getSignal } = useMountedActionExecution(scope);
    const router = useRouter();
    const [signIns, setSignIns] = React.useState<SignInList | null>(null);
    const [failed, setFailed] = React.useState(false);
    const serverId = scope?.serverId;
    const homeServerIds = React.useMemo(() => serverId ? [serverId] : undefined, [serverId]);
    const machineIds = React.useMemo(() => (signIns ?? EMPTY_SIGN_INS).flatMap(row => row.machineId ? [row.machineId] : []), [signIns]);
    const machineNames = useMachineDisplayNamesById(machineIds, { serverId });
    const openMachine = React.useCallback((machineId: string) => {
        router.push(machinePageHref({ door: 'settings', target: { machineId, serverId } }));
    }, [router, serverId]);

    const refresh = React.useCallback(async () => {
        try {
            const result = await executeForPresentation(ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, {});
            if (!result) return;
            const parsed = result.ok && AccountSignInsListOutputSchema.safeParse(result.result);
            if (!parsed || !parsed.success) {
                setFailed(true);
                return;
            }
            const rows = parsed.data.signIns;
            setSignIns(previous => retainKeyedRows(previous ?? EMPTY_SIGN_INS, rows, signInKey));
            setFailed(false);
        } catch {
            if (isCurrent()) setFailed(true);
        }
    }, [executeForPresentation, isCurrent]);

    React.useEffect(() => {
        if (ready) void refresh();
    }, [ready, refresh]);

    const signOut = React.useCallback(async (id: string, name: string) => {
        if (!isCurrent()) return;
        const confirmed = await Modal.confirm(
            t('settingsAccount.deviceSignIns.confirmTitle', { name }),
            t('settingsAccount.deviceSignIns.consequence'),
            { confirmText: t('settingsAccount.deviceSignIns.signOut'), destructive: true, signal: getSignal() },
        );
        if (!confirmed || !isCurrent()) return;
        const result = await executeForPresentation(ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, { signInId: id }, { confirmed: true });
        if (!result) return;
        if (result.ok) {
            setSignIns(previous => previous?.filter(row => row.id !== id) ?? null);
        } else if (!isActionApprovalDeclinedErrorCode(result.errorCode)) {
            const gone = result.errorCode === 'sign_in_not_found';
            await Modal.alertAsync(t('common.error'), t(gone ? 'settingsAccount.deviceSignIns.notFound' : 'settingsAccount.deviceSignIns.signOutFailed'));
            if (gone || result.errorCode === 'outcome_unknown') await refresh();
        }
    }, [executeForPresentation, getSignal, isCurrent, refresh]);

    return (
        <SettingAnchor setting={ACCOUNT_SETTINGS.settings.devices}>
            <AccountDevicesSectionView
                signIns={signIns}
                machineNames={machineNames}
                failed={failed}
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

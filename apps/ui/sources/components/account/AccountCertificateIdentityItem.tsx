import * as React from 'react';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';

import { oauthProviderIconName } from '@/components/account/auth/homeAuthenticationActionPresentation';
import { identityAdministrationFailureMessage } from '@/components/settings/identity/identityAdministrationFailure';
import { homeCollectionHref } from '@/components/settings/server/collection/homeCollectionModel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeClientCertificateControlNative } from '@/sync/runtime/homeClientCertificates/runtime';
import { t } from '@/text';
import {
    useAccountCertificateIdentity,
    type AccountCertificateIdentityInput,
    type AccountCertificateIdentityState,
} from './useAccountCertificateIdentity';

export type AccountCertificateIdentityItemProps = AccountCertificateIdentityInput & Readonly<{
    displayName: string;
    badgeIconName?: string | undefined;
}>;

function failureMessage(code: string): string {
    switch (code) {
        case 'identity_unavailable': return t('settingsAccount.certificateConnectedElsewhere');
        case 'last_login_method': return t('settingsAccount.certificateLastLoginMethod');
        case 'destination_unavailable': return t('settingsAccount.connectionNotOffered');
        case 'certificate_required': return t('welcome.certificateRequiredBody');
        default: return identityAdministrationFailureMessage(code);
    }
}

/** Why a linked certificate can't be disconnected now, as the row says it; null when it can. */
function certificateDisconnectBlockedReason(
    management: AccountCertificateIdentityInput['management'],
    reason: AccountCertificateIdentityState['disconnectReason'],
): string | null {
    switch (reason) {
        case 'last_login_method':
            return t('settingsAccount.certificateLastLoginMethod');
        case 'required_by_team':
            return t('teams.groups.managedBy', {
                source: management?.requiredByTeams.map((team) => team.name).join(', ')
                    || (management?.managedBy?.kind === 'team' ? management.managedBy.team.name : t('identityAdministration.providerOwnerHome')),
            });
        case 'management_unavailable':
            return t('settingsAccount.certificateManagementUnavailable');
        default:
            return null;
    }
}

export function AccountCertificateIdentityItem(props: AccountCertificateIdentityItemProps) {
    const state = useAccountCertificateIdentity(props);
    const { theme } = useUnistyles();
    const router = useRouter();
    const iconName = oauthProviderIconName('mtls', { displayName: props.displayName, iconHint: props.badgeIconName ?? null });
    const icon = <Icon name={iconName} color={theme.colors.text.secondary} />;

    // Account → Security, Certificate (Plan 2 AS1–AS5, lab certificate-final-1220 as1/as5): Connect while
    // unlinked; once linked, a quiet "Connected" with Replace and Disconnect from account in its menu, and any
    // reason it can't be disconnected written on the row itself, not only in the menu.
    const busy = state.pending !== null;
    const actionsReady = state.ready;
    const failure = state.failure ? failureMessage(state.failure.code) : null;
    const homeId = props.scope?.serverId;
    if (state.status === 'unlinked') {
        return (
            <Item
                title={props.displayName}
                subtitle={failure ?? (state.canConnect
                    ? t('settingsAccount.certificateConnectHint')
                    : t('settingsAccount.connectionNotOffered'))}
                mode="info"
                showChevron={false}
                icon={icon}
                rightElementOutsidePressable
                rightElement={!state.canConnect ? undefined : (
                    <RoundButton
                        testID="settings-account-identity-mtls-connect"
                        size="small"
                        display="secondary"
                        title={t('settingsAccount.connect')}
                        accessibilityLabel={t('friends.providerGate.connect', { provider: props.displayName })}
                        onPress={state.connect}
                        disabled={busy || !actionsReady}
                        loading={state.pending === 'connect'}
                    />
                )}
            />
        );
    }
    const blockedReason = certificateDisconnectBlockedReason(props.management, state.disconnectReason);
    const home = homeId ? getServerProfileById(homeId) : null;
    const canOpenDeviceCertificate = resolveHomeClientCertificateControlNative(home ? resolveHomeConnectionAddress(home) : null) !== null;
    const certificateMenu: ItemAction[] = [
        {
            id: 'replace',
            title: t('settingsAccount.replaceCertificate'),
            icon: 'arrows-clockwise',
            disabled: !state.canReplace || !actionsReady,
            onPress: state.replace,
        },
        // Replacing or removing the certificate this device holds is the Home's "This device" section, not an
        // Account change; only a device that can hold one has that section.
        ...(canOpenDeviceCertificate && homeId ? [{
            id: 'device',
            title: t('settingsAccount.certificateOnThisDevice'),
            icon: 'device-mobile' as const,
            onPress: () => router.push(homeCollectionHref(homeId) as never),
        }] : []),
        {
            id: 'disconnect',
            title: t('settingsAccount.disconnectCertificate'),
            icon: 'trash',
            destructive: true,
            disabled: !state.canDisconnect || !actionsReady,
            ...(blockedReason ? { subtitle: t('settingsAccount.certificateDisconnectBlocked') } : {}),
            onPress: state.disconnect,
        },
    ];
    const note = [blockedReason, failure === blockedReason ? null : failure].filter(Boolean).join(' · ');
    return (
        <Item
            title={props.displayName}
            subtitle={note
                ? t('settingsAccount.certificateConnectedWithNote', { note })
                : t('settingsAccount.certificateConnected')}
            subtitleTestID="settings-account-identity-mtls-status"
            mode="info"
            showChevron={false}
            icon={icon}
            loading={busy}
            rightElementOutsidePressable
            rightElement={busy ? undefined : (
                <ItemRowActions
                    title={props.displayName}
                    actions={certificateMenu}
                    overflowOnly
                    overflowTriggerTestID="settings-account-identity-mtls-options"
                    overflowTriggerAccessibilityLabel={t('settingsAccount.certificateOptions')}
                />
            )}
        />
    );
}

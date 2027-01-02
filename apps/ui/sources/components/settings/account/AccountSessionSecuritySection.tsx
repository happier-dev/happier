import React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { AccountSessionsSignOutEverywhereActionOutputV1Schema } from '@happier-dev/protocol/auth/accountSessions';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { useAuth } from '@/auth/context/AuthContext';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { describeRemovedAccountKey, readRemovedAccountKey } from '@/components/account/removedAccountKey';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SettingAnchor, SettingRow } from '@/components/settings/shell/SettingRow';
import { ACCOUNT_SECURITY_SETTINGS } from './accountSecuritySettings';
import { ACCOUNT_SETTINGS } from './accountSettings';
import { buildSettingHref } from '@/components/settings/catalog/settingDeclarations';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Icon } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useActiveServerAccountScopeLifetime, useProfile } from '@/sync/store/hooks';
import { completeApiTokenSettingsSignOutEverywhere } from '@/components/settings/apiTokens/apiTokenSettingsSignOutLifecycle';
import { resolveApiTokenOperationErrorMessageKey } from '@/components/settings/apiTokens/apiTokenSettingsPresentation';
import { confirmForCapturedAccount } from '@/components/settings/apiTokens/confirmForCapturedAccount';
import { homeCollectionHref } from '@/components/settings/server/collection/homeCollectionModel';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { getLinkedProvider, type Profile } from '@/sync/domains/profiles/profile';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeClientCertificateControlNative } from '@/sync/runtime/homeClientCertificates/runtime';

export function confirmAccountSignOutEverywhere(signal?: AbortSignal, options?: Readonly<{ certificateLinked?: boolean; credentials?: AuthCredentials | null }>) {
    // A device that still holds a valid certificate can sign in again (Plan 2 U3 Lifecycle, lab as3 `out`).
    const body = options?.certificateLinked
        ? `${t('settingsApiTokens.signOutEverywhere.body')} ${t('settingsAccount.signOutEverywhereCertificate')}`
        : t('settingsApiTokens.signOutEverywhere.body');
    // No other device stays signed in to approve this one, so only the saved recovery key opens encrypted content again.
    const keyLoss = readRemovedAccountKey([options?.credentials ?? null]) ? describeRemovedAccountKey('recovery') : null;
    return Modal.confirm(
        t('settingsApiTokens.signOutEverywhere.title'),
        [body, keyLoss].filter(Boolean).join('\n\n'),
        {
            cancelText: t('common.cancel'),
            confirmText: t('settingsApiTokens.signOutEverywhere.confirm'),
            destructive: true,
            signal,
            toggle: {
                label: t('settingsApiTokens.signOutEverywhere.revokeApiTokens'),
                description: t('settingsApiTokens.signOutEverywhere.revokeApiTokensDescription'),
            },
        },
    );
}

const LINKED_PROVIDER_KEYS = ['linkedProviders'] as const;
const selectCertificateLinked = (profile: Pick<Profile, 'linkedProviders'>) => getLinkedProvider(profile, 'mtls') !== null;

/** Whether this Account signs in with a certificate: its own linked identities say so. */
function useAccountCertificateLinked(): boolean {
    return useProfile(selectCertificateLinked, LINKED_PROVIDER_KEYS);
}

/**
 * "Lost a device?" beside the signed-in devices (Plan 2 U3 Lifecycle, lab as3): signing a device out is the row above;
 * the certificate that device holds is replaced or removed in its Home's This device section, which this links to. Only a
 * device that can hold a certificate for this Home has that section, so only it shows the note.
 */
const AccountLostDeviceNote = React.memo(function AccountLostDeviceNote() {
    const router = useRouter();
    const homeId = useActiveServerSnapshot().serverId;
    useServerProfilesGeneration();
    const home = getServerProfileById(homeId);
    const homeName = useHomeDisplayLabel(home);
    if (resolveHomeClientCertificateControlNative() === null) return null;
    return (
        <SectionContentRow showDivider={false} continuesRow inset="text" testID="settings-account-lost-device">
            <Text variant="meta" emphasis="semiBold" style={styles.lostTitle}>{t('settingsAccount.lostDeviceTitle')}</Text>
            <View style={styles.lostLine}>
                <Text variant="meta" style={styles.lostBody}>{t('settingsAccount.lostDeviceBody')}</Text>
                <TextLinkButton
                    testID="settings-account-lost-device-this-device"
                    label={t('settingsAccount.lostDeviceLink', { home: homeName })}
                    size="meta"
                    tone="strong"
                    onPress={() => router.push(homeCollectionHref(homeId) as never)}
                />
            </View>
        </SectionContentRow>
    );
});

/**
 * Ends every signed-in session for this Account: a quiet bordered button in the page-closing row
 * (`patterns.md` → Leaving and destroying), never a red row inside a sheet.
 */
export const AccountSignOutEverywhereButton = React.memo(function AccountSignOutEverywhereButton() {
    const auth = useAuth();
    const router = useRouter();
    const lifetime = useActiveServerAccountScopeLifetime();
    const execution = useMountedActionExecution(lifetime?.scope);
    const certificateLinked = useAccountCertificateLinked();
    const pending = React.useRef(false);
    const [loading, setLoading] = React.useState(false);

    const signOut = async () => {
        if (pending.current || !execution.isCurrent()) return;
        pending.current = true;
        const signal = execution.getSignal();
        try {
            let revokeApiTokens = false;
            const target = await confirmForCapturedAccount({ captureDestructiveTarget: () => lifetime }, async () => {
                const decision = await confirmAccountSignOutEverywhere(signal, { certificateLinked, credentials: auth.credentials });
                revokeApiTokens = decision.checked;
                return decision.confirmed;
            });
            if (!target || signal.aborted) return;
            setLoading(true);
            let errorCode: unknown;
            const completed = await completeApiTokenSettingsSignOutEverywhere({
                signOutEverywhere: async () => {
                    if (signal.aborted) return false;
                    if (!target.isCurrent()) { errorCode = 'account_changed'; return false; }
                    try {
                        const result = await execution.executeForPresentation('account.sessions.signOutEverywhere',
                            revokeApiTokens ? { revokeApiTokens } : {}, { confirmed: true });
                        if (!result || !target.isCurrent()) return false;
                        if (result.ok && AccountSessionsSignOutEverywhereActionOutputV1Schema.safeParse(result.result).success) return true;
                        errorCode = result.ok ? 'invalid_response' : result.errorCode;
                    } catch (error) {
                        errorCode = error instanceof Error ? error.message : 'unavailable';
                    }
                    return false;
                },
                logout: auth.logout,
                replace: (path) => router.replace(path),
            });
            if (!completed && errorCode && !signal.aborted) {
                await Modal.alertAsync(t('common.error'), t(resolveApiTokenOperationErrorMessageKey(errorCode)));
            }
        } finally {
            pending.current = false;
            setLoading(false);
        }
    };

    return (
        <RoundButton
            testID="settings-account-sign-out-everywhere"
            size="small"
            display="secondary"
            title={t('settingsApiTokens.signOutEverywhere.title')}
            accessibilityHint={t('settingsApiTokens.signOutEverywhere.subtitle')}
            disabled={!auth.credentials || !execution.ready || loading}
            loading={loading}
            onPress={signOut}
        />
    );
});

/**
 * Closes the security page. Sessions is the devices row on its sheet, described by what that row does; ending every
 * session is an action with its own subject, so it is a titled section without a sheet: its consequence above the
 * button (`patterns.md` → Leaving and destroying, DR4 D25). Search's "Sign out everywhere" anchors that section alone,
 * never the devices sheet above it (the devices row anchors itself). Render it last.
 */
export const AccountSessionSecuritySection = React.memo(function AccountSessionSecuritySection() {
    const router = useRouter();
    const certificateLinked = useAccountCertificateLinked();
    return (
        <>
            <ItemGroup title={t('settingsAccount.sessionsSectionTitle')}
                description={t('settingsAccount.deviceSignIns.description')}>
                <SettingRow
                    setting={ACCOUNT_SECURITY_SETTINGS.settings.signedInDevices}
                    icon={<Icon name="laptop" />}
                    onPress={() => router.push(buildSettingHref(SETTINGS_ROUTES.account, ACCOUNT_SETTINGS.settings.devices))}
                />
                {certificateLinked ? <AccountLostDeviceNote /> : null}
            </ItemGroup>
            <SettingAnchor setting={ACCOUNT_SECURITY_SETTINGS.settings.signOutEverywhere}>
                <ItemGroup testID="settings-account-sign-out-everywhere-section" surface="none"
                    title={t('settingsApiTokens.signOutEverywhere.title')}
                    description={t('settingsApiTokens.signOutEverywhere.subtitle')}>
                    <SectionButtonRow>
                        <AccountSignOutEverywhereButton />
                    </SectionButtonRow>
                </ItemGroup>
            </SettingAnchor>
        </>
    );
});

const styles = StyleSheet.create((theme) => ({
    lostTitle: {
        color: theme.colors.text.primary,
    },
    lostLine: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        columnGap: theme.space.s4,
        marginTop: theme.space.s2,
    },
    lostBody: {
        color: theme.colors.text.secondary,
    },
}));

import React from 'react';
import { AccountSessionsSignOutEverywhereActionOutputV1Schema } from '@happier-dev/protocol/auth/accountSessions';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { useAuth } from '@/auth/context/AuthContext';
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
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { completeApiTokenSettingsSignOutEverywhere } from '@/components/settings/apiTokens/apiTokenSettingsSignOutLifecycle';
import { resolveApiTokenOperationErrorMessageKey } from '@/components/settings/apiTokens/apiTokenSettingsPresentation';
import { confirmForCapturedAccount } from '@/components/settings/apiTokens/confirmForCapturedAccount';

export function confirmAccountSignOutEverywhere(signal?: AbortSignal) {
    return Modal.confirm(
        t('settingsApiTokens.signOutEverywhere.title'),
        t('settingsApiTokens.signOutEverywhere.body'),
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

/**
 * Ends every signed-in session for this Account: a quiet bordered button in the page-closing row
 * (`patterns.md` → Leaving and destroying), never a red row inside a sheet.
 */
export const AccountSignOutEverywhereButton = React.memo(function AccountSignOutEverywhereButton() {
    const auth = useAuth();
    const router = useRouter();
    const lifetime = useActiveServerAccountScopeLifetime();
    const execution = useMountedActionExecution(lifetime?.scope);
    const pending = React.useRef(false);
    const [loading, setLoading] = React.useState(false);

    const signOut = async () => {
        if (pending.current || !execution.isCurrent()) return;
        pending.current = true;
        const signal = execution.getSignal();
        try {
            let revokeApiTokens = false;
            const target = await confirmForCapturedAccount({ captureDestructiveTarget: () => lifetime }, async () => {
                const decision = await confirmAccountSignOutEverywhere(signal);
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
                            revokeApiTokens ? { revokeApiTokens } : {});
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
    return (
        <>
            <ItemGroup title={t('settingsAccount.sessionsSectionTitle')}
                description={t('settingsAccount.deviceSignIns.description')}>
                <SettingRow
                    setting={ACCOUNT_SECURITY_SETTINGS.settings.signedInDevices}
                    icon={<Icon name="laptop" />}
                    onPress={() => router.push(buildSettingHref(SETTINGS_ROUTES.account, ACCOUNT_SETTINGS.settings.devices))}
                />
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

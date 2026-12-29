import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import React, { useState } from 'react';
import { View } from 'react-native';
import { useAuth } from '@/auth/context/AuthContext';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useSettingMutable, useProfile } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Switch } from '@/components/ui/forms/Switch';
import { getAvatarUrl } from '@/sync/domains/profiles/profile';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { HappyError } from '@/utils/errors/errors';
import { alertActionFailure, readSafeFailureDetails } from '@/utils/errors/alertActionFailure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PROJECT_SOURCE_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { checkAccountUsername, releaseAccountUsername, setAccountUsername } from '@/sync/api/account/apiUsername';
import { setAccountName } from '@/sync/api/account/apiAccountName';
import { removeAccountAvatar, setAccountAvatar } from '@/sync/api/account/apiAccountAvatar';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useFriendsEnabled } from '@/hooks/server/useFriendsEnabled';
import { useFriendsIdentityReadiness } from '@/hooks/server/useFriendsIdentityReadiness';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Icon } from '@/components/ui/icons/Icon';
import { accountErasureDeploymentRecovery, accountErasureFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { buildDeploymentEnvironmentHref } from '@/components/projects/deployments/deploymentNavigation';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { SettingsHistorySection } from '@/components/settings/account/SettingsHistorySection';
import { PaidAutomaticWorkSettingsSection } from '@/components/settings/account/PaidAutomaticWorkSettingsSection';
import { AccountServiceSettingsSection } from '@/components/settings/account/AccountServiceSettingsSection';
import { AccountIdentifier } from '@/components/settings/account/AccountIdentifier';
import { resolveAccountIdentityFacts } from '@/components/settings/account/accountIdentityFacts';
import { parseToken } from '@/utils/auth/parseToken';
import { AccountSignInSecuritySection } from '@/components/settings/account/AccountSignInSecuritySection';
import { useAccountSecurityProjectionReader } from '@/components/settings/account/useAccountSecurityProjection';
import { AccountDevicesSection } from '@/components/settings/account/AccountDevicesSection';
import { AccountAddDeviceAction } from '@/components/settings/account/AccountAddDeviceAction';
import { useAccountContentRelink } from '@/components/settings/account/useAccountContentRelink';
import { ACCOUNT_SETTINGS } from '@/components/settings/account/accountSettings';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingAnchor, SettingRow } from '@/components/settings/shell/SettingRow';
import { AccountDirectConnectionsSection } from '@/components/settings/connections/DirectConnectionSettings';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { AccountNameField } from '@/components/account/AccountNameField';
import { AccountAvatarPicker } from '@/components/account/AccountAvatarPicker';
import { AccountUsernameField, type AccountUsernameCheck } from '@/components/account/AccountUsernameField';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayName } from '@/components/settings/server/homeDisplayName';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { isAbortError } from '@/sync/http/abortError';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';

export const WorkspaceRouteBody = React.memo(() => {
    const { theme } = useUnistyles();
    const auth = useAuth();
    const router = useRouter();
    const accountScope = useAccountSettingsScope();
    const accountExecution = useMountedActionExecution(accountScope);
    const [accountDeletionPending, setAccountDeletionPending] = useState(false);
    const [analyticsOptOut, setAnalyticsOptOut] = useSettingMutable('analyticsOptOut');
    const [crashReportsOptOut, setCrashReportsOptOut] = useSettingMutable('crashReportsOptOut');
    const profile = useProfile(
        ({ id, name, username, avatar, linkedProviders, linkedIdentityManagementV1 }) =>
            ({ id, name, username, avatar, linkedProviders, linkedIdentityManagementV1 }),
        ['id', 'name', 'username', 'avatar', 'linkedProviders', 'linkedIdentityManagementV1'],
    );
    const friendsIdentityReadiness = useFriendsIdentityReadiness();
    const friendsEnabled = useFriendsEnabled();
    const applyProfile = useStorage((state) => state.applyProfile);
    const activeServer = useActiveServerSnapshot();
    // The Home's name, never its address; a sentence without one says "this Home".
    const activeHomeName = resolveHomeDisplayName(getServerProfileById(activeServer.serverId));
    const activeHomeLabel = activeHomeName ?? t('settingsAccount.thisHome');
    // Profile display values
    const displayName = formatAccountDisplayName(profile);
    const { state: security, retry: retrySecurity } = useAccountSecurityProjectionReader();
    const homeServerIds = React.useMemo(() => [activeServer.serverId], [activeServer.serverId]);
    const publicProfilesEnabled = useFeatureDecision('account.publicProfiles', { scopeKind: 'runtime' })?.state === 'enabled';
    // One username serves Friends and the public page; either feature lets the Account choose it.
    const canSetUsername = publicProfilesEnabled || (
        friendsEnabled &&
        !friendsIdentityReadiness.isLoadingFeatures &&
        friendsIdentityReadiness.gate.gateVariant === 'username');

    // The profile editor: the Account's name for everyone, and its username where Friends uses one.
    const [profileDraft, setProfileDraft] = useState<ProfileDraft | null>(null);
    const [nameError, setNameError] = useState<string | null>(null);
    const [usernameError, setUsernameError] = useState<string | null>(null);
    const [usernameCheck, setUsernameCheck] = useState<AccountUsernameCheck | null>(null);
    const openProfileEditor = () => {
        setNameError(null);
        setUsernameError(null);
        setUsernameCheck(null);
        const initial = { name: profile.name ?? '', username: profile.username ?? '' };
        setProfileDraft({ ...initial, initial });
    };
    // Public profile sends the person here for a username (`?edit=username`): the editor opens on that field, once.
    const usernameRequested = useLocalSearchParams<{ edit?: string }>().edit === 'username';
    const [startAtUsername, setStartAtUsername] = useState(false);
    React.useEffect(() => {
        if (!usernameRequested || !canSetUsername || !profile.id) return;
        setStartAtUsername(true);
        openProfileEditor();
        router.setParams({ edit: undefined });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the request itself opens the editor, not later profile changes
    }, [usernameRequested, canSetUsername, profile.id]);
    const nameChanged = profileDraft !== null && profileDraft.name.trim() !== profileDraft.initial.name.trim();
    const usernameChanged = canSetUsername && profileDraft !== null && profileDraft.username.trim() !== profileDraft.initial.username.trim();
    // The service's answer is advisory; a service that cannot answer still decides on Save.
    const checkUsername = async (raw: string): Promise<AccountUsernameCheck | null> => {
        if (!auth.credentials || !raw) return null;
        try {
            const answer = { raw, result: await checkAccountUsername(auth.credentials, raw, accountExecution) };
            setUsernameCheck(answer);
            return answer;
        } catch {
            return null;
        }
    };
    const checkDraftUsername = () => {
        const raw = profileDraft?.username.trim() ?? '';
        if (usernameChanged && raw && usernameCheck?.raw !== raw) void checkUsername(raw);
    };
    const [savingProfile, saveProfile] = useHappyAction(async () => {
        if (!auth.credentials || profileDraft === null) return;
        if (nameChanged) {
            setNameError(null);
            try {
                // The API publishes the Home's acknowledgment itself; nothing captured here is re-applied.
                const saved = await setAccountName(auth.credentials, profileDraft.name, accountExecution);
                // If the username write fails, retry it without resending the acknowledged name.
                setProfileDraft(current => current === profileDraft
                    ? { ...current, initial: { ...current.initial, name: saved.name ?? '' } }
                    : current);
            } catch {
                setNameError(t('settingsAccount.nameSaveFailed'));
                return;
            }
        }
        if (usernameChanged) {
            setUsernameError(null);
            const raw = profileDraft.username.trim();
            const answer = usernameCheck?.raw === raw ? usernameCheck : await checkUsername(raw);
            if (answer && answer.result.availability !== 'available') return;
            try {
                await setAccountUsername(auth.credentials, answer?.result.username ?? raw, accountExecution);
            } catch (e) {
                if (!(e instanceof HappyError)) throw e;
                setUsernameError(
                    e.message === 'username-taken' ? t('friends.username.taken')
                        : e.message === 'invalid-username' ? t('friends.username.invalid')
                            : e.message === 'username-disabled' ? t('friends.username.disabled')
                                : e.message === 'friends-disabled' ? t('friends.disabled')
                                    : t('errors.operationFailed'),
                );
                return;
            }
        }
        setProfileDraft(null);
        // Another page asked for this username: the person goes back to where it now shows.
        if (startAtUsername) safeRouterBack({ router, fallbackHref: SETTINGS_ROUTES.accountPublicProfile });
    });
    const cancelProfileEditor = () => { if (!savingProfile && !releasingUsername) setProfileDraft(null); };
    const [releasingUsername, releaseUsername] = useHappyAction(async () => {
        if (!auth.credentials) return;
        setUsernameError(null);
        try {
            await releaseAccountUsername(auth.credentials, accountExecution);
        } catch (e) {
            if (e instanceof HappyError && isActionApprovalDeclinedErrorCode(e.code)) return;
            setUsernameError(t('publicIdentity.handle.releaseFailed'));
            return;
        }
        setProfileDraft(null);
    });
    const cancelOnEscape = (event: { nativeEvent: { key: string } }) => { if (event.nativeEvent.key === 'Escape') cancelProfileEditor(); };

    const bindErasureRecovery = (recovery?: { label: string; href: Parameters<typeof router.push>[0] }) => recovery && {
        label: recovery.label,
        onPress: () => { if (accountExecution.isCurrent()) router.push(recovery.href); },
    };

    const executeLeavingAction = async (actionId: 'account.signOut' | 'account.credentials.forgetAll' | 'account.delete') => {
        if (!accountScope) throw new Error('Account is unavailable');
        const outcome = await accountExecution.execute(actionId, { ...accountScope,
            ...(actionId === 'account.credentials.forgetAll' ? { scope: 'all-credentials' } : {}) });
        if (!outcome.ok && isActionApprovalDeclinedErrorCode(outcome.errorCode)) return;
        if (!outcome.ok && actionId === 'account.delete') {
            if (!accountExecution.isCurrent()) return;
            const error = new HappyError(outcome.error, false, {
                code: outcome.errorCode, details: outcome.details, failureCause: outcome.failureCause,
            });
            const deploymentRecovery = accountErasureDeploymentRecovery(error);
            const blocker = deploymentRecovery?.blocker;
            const binding = accountExecution.binding;
            const environmentId = blocker?.environmentId;
            const targetLinkId = blocker?.targetLinkId;
            const signal = accountExecution.getSignal();
            let environment: { projectSourceId: string; name?: string; targetName?: string; platform?: string } | undefined;
            if (environmentId && binding) {
                const { createDeploymentReadTransport } = await import('@/components/projects/deployments/deploymentReadTransport');
                const transport = createDeploymentReadTransport(binding);
                if (targetLinkId) {
                    const result = await transport.readEnvironmentTargetIdentity(binding.scope, environmentId, targetLinkId, { signal });
                    if (result.ok) environment = result.value;
                } else {
                    const result = await transport.readEnvironmentNames(binding.scope, { environmentId }, { signal });
                    if (result.ok) [environment] = result.value.items;
                }
                if (!accountExecution.isCurrent()) return;
            }
            let projectName: string | undefined;
            if (binding && blocker?.reason === 'source_sharing' && blocker.projectSourceId) {
                const sourceId = blocker.projectSourceId;
                const read = await accountExecution.execute(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId: binding.scope.serverId, sourceId });
                if (!accountExecution.isCurrent()) return;
                const result = ProjectSourcesReadOutputV1Schema.safeParse(read.ok ? read.result : null);
                if (result.success && result.data.ok && result.data.source.id === sourceId) projectName = result.data.source.name;
            }
            const notice = accountErasureFailureNotice(error, projectName ? { name: projectName } : environment);
            let recovery = bindErasureRecovery(notice.recovery);
            if (environment && environmentId && binding && deploymentRecovery) {
                const { nextAction, blocker } = deploymentRecovery;
                const address = { environmentId, serverId: binding.scope.serverId, projectSourceId: environment.projectSourceId };
                if (nextAction === 'wait_for_deployment') {
                    recovery = bindErasureRecovery({
                        label: t('homeGovernance.erasureViewDeployment'),
                        href: buildDeploymentEnvironmentHref({ ...address, tab: 'history', deploymentId: blocker.deploymentId }),
                    });
                }
            }
            alertActionFailure({ title: notice.title, reason: presentActionExecutionFailure(outcome, notice.body).reason, code: outcome.errorCode,
                requestId: outcome.requestId, context: readSafeFailureDetails(outcome.details), failureCause: outcome.failureCause, recovery });
            return;
        }
        if (!outcome.ok && accountExecution.isCurrent()) {
            alertActionFailure({
                reason: presentActionExecutionFailure(outcome).reason,
                code: outcome.errorCode,
                requestId: outcome.requestId,
                context: readSafeFailureDetails(outcome.details),
                failureCause: outcome.failureCause,
            });
        }
    };
    const handleLogout = async () => {
        await executeLeavingAction('account.signOut');
    };
    const handleForgetAllCredentials = async () => {
        await executeLeavingAction('account.credentials.forgetAll');
    };
    const handleDeleteAccount = async () => {
        if (accountDeletionPending) return;
        setAccountDeletionPending(true);
        try {
            await executeLeavingAction('account.delete');
        } catch (error) {
            if (isAbortError(error)) return;
            // The Home's typed verdict names the real obstacle — the last Home
            // or Team owner must hand ownership on first — so it is shown
            // through the same owner that names it for administrators. Only an
            // answer without a verdict keeps the "not confirmed" notice.
            const notice = accountErasureFailureNotice(error);
            const recovery = bindErasureRecovery(notice.recovery);
            if (recovery && error instanceof HappyError && accountExecution.isCurrent()) {
                alertActionFailure({ title: notice.title, reason: notice.body, code: error.code ?? null, recovery });
            } else {
                await Modal.alertAsync(notice.title, notice.body);
            }
        }
        finally { setAccountDeletionPending(false); }
    };

    // The Account ID on this Home is the subject of the signed-in credential.
    const accountId = React.useMemo(() => {
        if (!auth.credentials) return null;
        try {
            return parseToken(auth.credentials.token) || null;
        } catch {
            return null;
        }
    }, [auth.credentials]);
    // A stable element: every mounted Devices cell reads it.
    const addDevice = React.useMemo(() => <AccountAddDeviceAction />, []);
    const onRelink = useAccountContentRelink(router, accountScope);
    const identityMeta = resolveAccountIdentityFacts({ username: profile.username, homeName: activeHomeName, security });
    return (
        // One virtualized page: the sections above Devices are its header, the Devices sheet its rows (an Account can hold
        // hundreds of sign-ins), the sections below its footer.
        // No key on the list: the sign-ins owner keeps each Account scope's rows apart itself, and a key here would
        // remount the whole page (and every operation in it) when the scope resolves.
        <AccountDevicesSection
            scope={accountScope}
            addDevice={addDevice}
            onRelink={onRelink}
            onLogout={handleLogout}
            style={ACCOUNT_LIST_STYLE}
            header={<>
            <SettingsPageHeader
                testID="settings-account-identity"
                {...(displayName ? { title: displayName, alwaysShowTitle: true } : {})}
                details={accountId ? <AccountIdentifier accountId={accountId} /> : undefined}
                meta={identityMeta}
                leading={(
                    <Avatar
                        id={profile.id}
                        size={56}
                        imageUrl={getAvatarUrl(profile)}
                        thumbhash={profile.avatar?.thumbhash}
                    />
                )}
                // Naming yourself is this page's own operation: it stays by the identity on phones too.
                actionsPlacement="page"
                actions={(
                    <RoundButton
                        testID="settings-account-edit-profile"
                        display="secondary"
                        title={profile.name ? t('settingsAccount.editProfile') : t('settingsAccount.addName')}
                        accessibilityHint={canSetUsername && !profile.username ? t('friends.username.required') : undefined}
                        onPress={() => { setStartAtUsername(false); openProfileEditor(); }}
                        disabled={profileDraft !== null}
                    />
                )}
            />

            {profileDraft !== null ? (
                <ItemGroup
                    title={t('settingsAccount.profileTitle')}
                    description={t('settingsAccount.profileDescription', { home: activeHomeLabel })}
                >
                    {accountExecution.approval.approvalPending && accountExecution.approval.approvalId && accountExecution.binding ? (
                        <ActionApprovalPendingNotice
                            testID="settings-account-profile-approval-pending"
                            message={t('approvals.waitingForYou')}
                            summary={accountExecution.approval.approvalSummary}
                            onOpenApproval={() => router.pushRetainingCurrent(buildApprovalHref(accountExecution.approval.approvalId!, accountExecution.binding!.scope.serverId))}
                        />
                    ) : null}
                    <AccountAvatarPicker
                        accountId={profile.id}
                        currentAvatarUrl={getAvatarUrl(profile)}
                        currentAvatarThumbhash={profile.avatar?.thumbhash}
                        disabled={savingProfile || releasingUsername || !accountExecution.ready || !auth.credentials}
                        onUpload={async (source) => {
                            if (!auth.credentials) return;
                            await setAccountAvatar(auth.credentials, source, accountExecution);
                        }}
                        onRemove={profile.avatar ? async () => {
                            if (!auth.credentials) return;
                            await removeAccountAvatar(auth.credentials, accountExecution);
                        } : undefined}
                    />
                    <SectionContentRow>
                        <AccountNameField
                            testID="settings-account-name-field"
                            value={profileDraft.name}
                            onChangeText={(name) => { setNameError(null); setProfileDraft({ ...profileDraft, name }); }}
                            error={nameError}
                            autoFocus={!startAtUsername}
                            editable={!savingProfile}
                            returnKeyType={canSetUsername ? 'next' : 'done'}
                            onSubmitEditing={saveProfile}
                            onKeyPress={cancelOnEscape}
                        />
                    </SectionContentRow>
                    {canSetUsername ? (
                        <SectionContentRow>
                            <AccountUsernameField
                                testID="settings-account-username-field"
                                value={profileDraft.username}
                                onChangeText={(username) => { setUsernameError(null); setProfileDraft({ ...profileDraft, username }); }}
                                currentUsername={profile.username ?? null}
                                check={usernameCheck}
                                error={usernameError}
                                autoFocus={startAtUsername}
                                editable={!savingProfile && !releasingUsername}
                                onBlur={checkDraftUsername}
                                onSubmitEditing={saveProfile}
                                onKeyPress={cancelOnEscape}
                            />
                        </SectionContentRow>
                    ) : null}
                    {canSetUsername && profile.username ? (
                        <Item
                            testID="settings-account-username-release"
                            title={t('publicIdentity.handle.releaseTitle')}
                            subtitle={t('publicIdentity.handle.releaseDetail', { username: profile.username })}
                            subtitleLines={0}
                            showChevron={false}
                            rightElement={(
                                <RoundButton
                                    testID="settings-account-username-release-button"
                                    size="small"
                                    display="destructive"
                                    title={t('publicIdentity.handle.releaseAction')}
                                    disabled={savingProfile || releasingUsername || !accountExecution.ready}
                                    loading={releasingUsername && !accountExecution.approval.approvalPending}
                                    onPress={releaseUsername}
                                />
                            )}
                        />
                    ) : null}
                    <SectionContentRow>
                        <View style={accountStyles.editorActions}>
                            <RoundButton testID="settings-account-profile-cancel" size="small" display="secondary" title={t('common.cancel')} disabled={savingProfile} onPress={cancelProfileEditor} />
                            <RoundButton
                                testID="settings-account-profile-save"
                                size="small"
                                title={t('common.save')}
                                disabled={savingProfile || !accountExecution.ready || !(nameChanged || usernameChanged) || (usernameChanged && !profileDraft.username.trim())}
                                loading={savingProfile && !accountExecution.approval.approvalPending}
                                onPress={saveProfile}
                            />
                        </View>
                    </SectionContentRow>
                </ItemGroup>
            ) : null}

            {/* Also with the feature off: the page says so, and lets a person withdraw what is already public. */}
            <ItemGroup>
                <Item
                    testID="settings-account-public-profile"
                    icon={<Icon name="globe" size={20} color={theme.colors.text.secondary} />}
                    title={t('publicIdentity.profile.title')}
                    subtitle={t('publicIdentity.profile.entrySubtitle')}
                    onPress={() => router.push(SETTINGS_ROUTES.accountPublicProfile)}
                />
            </ItemGroup>

            <AccountSignInSecuritySection
                homeName={activeHomeLabel}
                security={security}
                onRetrySecurity={retrySecurity}
                homeServerIds={homeServerIds}
                profile={profile}
                credentials={auth.credentials}
                applyProfile={applyProfile}
            />

            <AccountServiceSettingsSection />

            </>}
            footer={<>

            <AccountDirectConnectionsSection />

            {accountScope ? <PaidAutomaticWorkSettingsSection key={JSON.stringify([accountScope.serverId, accountScope.accountId])} /> : null}

            <ItemGroup title={t('settingsAccount.privacy')}>
                <SettingRow
                    setting={ACCOUNT_SETTINGS.settings.analytics}
                    subtitleLines={2}
                    rightElement={
                        <Switch
                            testID="settings-account-analytics-switch"
                            value={!analyticsOptOut}
                            onValueChange={(value) => {
                                const optOut = !value;
                                setAnalyticsOptOut(optOut);
                            }}
                            trackColor={{
                                false: theme.colors.switch.track.inactive,
                                true: theme.colors.switch.track.active,
                            }}
                            thumbColor={!analyticsOptOut ? theme.colors.switch.thumb.active : theme.colors.switch.thumb.inactive}
                        />
                    }
                    showChevron={false}
                />
                <SettingRow
                    setting={ACCOUNT_SETTINGS.settings.crashReports}
                    rightElement={
                        <Switch
                            testID="settings-account-crash-reports-switch"
                            value={!crashReportsOptOut}
                            onValueChange={(value) => {
                                const optOut = !value;
                                setCrashReportsOptOut(optOut);
                            }}
                            trackColor={{
                                false: theme.colors.switch.track.inactive,
                                true: theme.colors.switch.track.active,
                            }}
                            thumbColor={!crashReportsOptOut ? theme.colors.switch.thumb.active : theme.colors.switch.thumb.inactive}
                        />
                    }
                    showChevron={false}
                />
                {/* Settings history: the client-side classification-aware restore owner, as a disclosure. */}
                <SettingAnchor setting={ACCOUNT_SETTINGS.settings.settingsHistory}>
                    <SettingsHistorySection
                        credentials={auth.credentials}
                    />
                </SettingAnchor>
            </ItemGroup>

            <ItemGroup title={t('settingsAccount.accountDetails')}>
                <Item
                    title={t('settingsAccount.anonymousId')}
                    detail={sync.anonID || t('settingsAccount.notAvailable')}
                    showChevron={false}
                    copy={!!sync.anonID}
                    detailStyle={sync.anonID ? accountStyles.identifier : undefined}
                />
                <Item
                    title={t('settingsAccount.status')}
                    detail={auth.isAuthenticated ? t('settingsAccount.statusActive') : t('settingsAccount.statusNotAuthenticated')}
                    mode="info"
                    showChevron={false}
                />
            </ItemGroup>

            {/* Leaving: one group of rows; Delete is its only destructive row. */}
            <ItemGroup title={t('settingsAccount.dangerZone')}>
                <Item
                    testID="settings-account-logout"
                    icon={<Icon name="sign-out" size={20} color={theme.colors.text.secondary} />}
                    title={t('settingsAccount.logoutHome', { home: activeHomeLabel })}
                    subtitle={t('settingsAccount.logoutHomeSubtitle', { home: activeHomeLabel })}
                    subtitleLines={0}
                    showChevron={false}
                    disabled={accountDeletionPending}
                    onPress={handleLogout}
                />
                <Item
                    testID="settings-account-forget-all-credentials"
                    icon={<Icon name="key" size={20} color={theme.colors.text.secondary} />}
                    title={t('settingsAccount.forgetAllCredentials')}
                    subtitle={t('settingsAccount.forgetAllCredentialsSubtitle')}
                    subtitleLines={0}
                    showChevron={false}
                    disabled={accountDeletionPending}
                    onPress={handleForgetAllCredentials}
                />
                <Item
                    testID="settings-account-delete"
                    icon={<Icon name="trash" size={20} color={theme.colors.state.danger.foreground} />}
                    title={t('settingsAccount.deleteAccountEllipsis')}
                    subtitle={t('settingsAccount.deleteAccountSubtitle')}
                    subtitleLines={0}
                    destructive
                    showChevron={false}
                    disabled={accountDeletionPending}
                    loading={accountDeletionPending}
                    onPress={handleDeleteAccount}
                />
            </ItemGroup>
            </>}
        />
    );
});

const ACCOUNT_LIST_STYLE = { paddingTop: 0 } as const;

type ProfileFields = Readonly<{ name: string; username: string }>;
type ProfileDraft = ProfileFields & Readonly<{ initial: ProfileFields }>;

const accountStyles = StyleSheet.create((theme) => ({
    identifier: {
        ...Typography.mono(),
        fontSize: 12.5,
        color: theme.colors.text.secondary,
    },
    editorActions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        gap: theme.space.s8,
    },
}));
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }

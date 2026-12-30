import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { HomeGovernanceErrorV1Schema, type HomeAccountDetailV1, type HomeRoleV1 } from '@happier-dev/protocol/home/governance';
import { ARTIFACT_KEY_HANDOFF_REQUIRED_V1, readArtifactKeyHandoffItemsV1, type TeamArtifactCustodyLossV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ManagedResourceDispositionV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';

import { presentAccountErasureWarning } from '@/components/settings/account/presentAccountErasureWarning';
import { confirmForCapturedAccount } from '@/components/settings/apiTokens/confirmForCapturedAccount';
import { reviewManagedResourceRemoval } from '@/components/settings/machines/managed/reviewManagedResourceRemoval';
import { teamRoleLabel } from '@/components/settings/teams/teamLabels';
import { teamDetailPath } from '@/components/settings/teams/teamsRoutes';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Typography } from '@/constants/Typography';
import { useHomeAccountDetail } from '@/hooks/home/useHomeAccountDetail';
import { Modal } from '@/modal';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { joinList } from '@/utils/text/joinList';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import {
    resolveHomeAccountAdministrationActions,
    resolveHomePublicProfileModeration,
    type HomeAccountActionAvailability,
} from '@/sync/domains/home/governance/homeAccountAdministration';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    deleteHomeAccount,
    disableHomeAccount,
    enableHomeAccount,
    getHomeAccount,
    moderateHomePublicProfile,
    reclaimHomePublicProfileHandle,
    setHomeAccountRole,
    signOutHomeAccountEverywhere,
    type HomeGovernanceMutationOutcome,
} from '@/sync/ops/home/homeGovernanceOperations';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';

import { HomeActivityRow } from './HomeAdministrationActivityScreen';
import { HomeAdministrationSection } from './HomeAdministrationSection';
import { HomeBillingPersonSection } from './billing/HomeBillingPersonSection';
import { HomeConsoleBackScope, useHomeConsoleFeatures } from './HomeConsoleNavigation';
import { isHomeConsoleDestinationAvailable } from './homeConsoleDestinations';
import type { HomeAdministrationContext } from './homeAdministrationContext';
import { homeAdministrationPeoplePath, homeAdministrationTargetActivityPath } from './homeAdministrationRoutes';
import {
    homeAccountStatusLabel,
    homeActionUnavailableReasonLabel,
    homeGovernanceFailureNotice,
    homeRoleLabel,
} from './homeGovernanceLabels';

const TEAM_MARK_SIZE = 28;

type PendingAction = Readonly<
    | { kind: 'role'; role: HomeRoleV1 }
    | { kind: 'disable' | 'enable' | 'delete' | 'signOutEverywhere' | 'restrictProfile' | 'restoreProfile' | 'reclaimHandle' }
>;

/** The reason an entitled-but-blocked action gives instead of an inert control. */
function unavailableReason(availability: HomeAccountActionAvailability): string | undefined {
    return availability.state === 'unavailable'
        ? homeActionUnavailableReasonLabel(availability.reason)
        : undefined;
}

function pendingActionLabel(action: PendingAction): string {
    switch (action.kind) {
        case 'role':
            return `${t('homeGovernance.changeRole')}: ${homeRoleLabel(action.role)}`;
        case 'disable':
            return t('homeGovernance.disable');
        case 'enable':
            return t('homeGovernance.enable');
        case 'delete':
            return t('homeGovernance.deleteAccount');
        case 'signOutEverywhere':
            return t('homeGovernance.person.signOutEverywhereDone');
        case 'restrictProfile':
            return t('homeGovernance.person.publicProfileRestrictedDone');
        case 'restoreProfile':
            return t('homeGovernance.person.publicProfileRestoredDone');
        case 'reclaimHandle':
            return t('homeGovernance.person.publicProfileReclaimedDone');
    }
}

/** Method and provider ids named the way this Home names its sign-in methods; an unnamed id stays as is. */
function useMethodLabels(context: HomeAdministrationContext): (ids: readonly string[]) => string[] {
    const methods = context.projection.authenticationOptions.methods;
    return React.useCallback((ids: readonly string[]) => {
        const labelById = new Map(methods.flatMap((method) => {
            const label = method.displayName?.trim();
            return label ? [[method.id, label] as const] : [];
        }));
        return [...new Set(ids.map((id) => labelById.get(id) ?? id))];
    }, [methods]);
}

const PersonDetail = React.memo(function PersonDetail(props: Readonly<{
    /** The Home's condition banners, under this person's identity header. */
    banners?: React.ReactNode;
    context: HomeAdministrationContext;
    detail: HomeAccountDetailV1;
    onChanged: () => void;
}>) {
    const router = useRouter();
    const { context, detail, onChanged } = props;
    const [pendingAction, setPendingAction] = React.useState<PendingAction | null>(null);
    const operationInFlightRef = React.useRef(false);
    const reclaimDraftRef = React.useRef({ reason: '', notice: '' });
    const busy = pendingAction !== null;
    const labelMethods = useMethodLabels(context);
    // A person's billing is the Billing page's data: it shows by that page's rule (a Home that sells plans, its owners).
    const billing = isHomeConsoleDestinationAvailable('billing', context.projection, useHomeConsoleFeatures(context.scope.serverId));

    const actions = React.useMemo(() => resolveHomeAccountAdministrationActions({
        target: detail,
        mutationsAvailable: context.mutationsAvailable,
    }), [context.mutationsAvailable, detail]);

    const person = resolveAccountDisplayName({
        profile: detail.profile,
        accountId: detail.accountId,
        signInEmail: detail.authentication.signInEmail,
        viewerAccountId: context.scope.accountId,
    });
    const name = person.name;

    const otherPerson = detail.accountId !== context.scope.accountId;

    const run = React.useCallback(async (
        action: PendingAction,
        operation: () => Promise<HomeGovernanceMutationOutcome | null>,
    ): Promise<HomeGovernanceMutationOutcome | null> => {
        // The visible disabled state follows on the next render; this ref also
        // closes the same-frame double-activation window on fast pointer/touch.
        if (operationInFlightRef.current) return null;
        operationInFlightRef.current = true;
        setPendingAction(action);
        try {
            const outcome = await operation();
            if (!outcome) return null;
            if (outcome.kind === 'succeeded') {
                announceAccessibilityMessage(`${pendingActionLabel(action)}. ${t('common.success')}`);
                const warning = outcome.erasure && presentAccountErasureWarning(outcome.erasure, { otherPerson });
                if (warning) await Modal.alertAsync(t('settingsAccount.deleteAccountDeletedTitle'), warning);
                onChanged();
                return outcome;
            }
            if (outcome.kind === 'incomplete') {
                const warning = outcome.erasure && presentAccountErasureWarning(outcome.erasure, { otherPerson });
                await Modal.alertAsync(
                    t('homeGovernance.deleteIncompleteTitle'),
                    [t('homeGovernance.deleteIncompleteBody'), warning].filter(Boolean).join('\n\n'),
                );
                onChanged();
                return outcome;
            }
            if (outcome.kind === 'approval_pending') {
                context.requestApproval?.(outcome.artifactId);
                return outcome;
            }
            if (isActionApprovalDeclinedErrorCode(outcome.failure.code)) return outcome;
            const accountAction = action.kind === 'signOutEverywhere' || action.kind === 'disable' || action.kind === 'enable'
                ? action.kind : undefined;
            const notice = homeGovernanceFailureNotice(outcome.failure, { effect: 'write', accountAction });
            await Modal.alertAsync(notice.title, notice.body);
            // The refusal is itself evidence this Home moved under us.
            context.refresh();
            onChanged();
            return outcome;
        } finally {
            operationInFlightRef.current = false;
            setPendingAction(null);
        }
    }, [context, onChanged, otherPerson]);

    /** Capture the exact credential lifetime; the Action executor owns confirmation. */
    const runForCapturedAccount = React.useCallback(async (
        action: PendingAction,
        operation: (scope: ServerAccountScope, target: ServerAccountScopeLifetime) => Promise<HomeGovernanceMutationOutcome | null>,
    ): Promise<HomeGovernanceMutationOutcome | null> => {
        if (operationInFlightRef.current) return null;
        const target = await confirmForCapturedAccount(
            { captureDestructiveTarget: () => context.captureDestructiveTarget?.() ?? null },
            async () => true,
        );
        if (!target) return null;
        return await run(action, () => operation(target.scope, target));
    }, [context, run]);

    const changeRole = React.useCallback((nextRole: HomeRoleV1) => {
        if (nextRole === detail.homeRole || detail.mutationCapabilities.setRole[nextRole].status !== 'available') return;
        void runForCapturedAccount(
            { kind: 'role', role: nextRole },
            (scope) => setHomeAccountRole({ scope, accountId: detail.accountId, homeRole: nextRole }),
        );
    }, [runForCapturedAccount, detail]);

    /** Asks for the audited reason first; a cancelled or blank reason sends nothing. */
    const moderateProfile = React.useCallback(async (operation: 'restrict' | 'restore') => {
        if (operationInFlightRef.current) return;
        const restricting = operation === 'restrict';
        const reason = (await Modal.prompt(
            restricting
                ? t('homeGovernance.person.publicProfileRestrictTitle', { account: name })
                : t('homeGovernance.person.publicProfileRestoreTitle', { account: name }),
            restricting
                ? t('homeGovernance.person.publicProfileRestrictBody')
                : t('homeGovernance.person.publicProfileRestoreBody'),
            {
                placeholder: t('homeGovernance.person.publicProfileReason'),
                confirmText: restricting
                    ? t('homeGovernance.person.publicProfileRestrictAction')
                    : t('homeGovernance.person.publicProfileRestoreAction'),
            },
        ))?.trim();
        if (!reason) return;
        await runForCapturedAccount(
            { kind: restricting ? 'restrictProfile' : 'restoreProfile' },
            (scope) => moderateHomePublicProfile({ scope, accountId: detail.accountId, operation, reason }),
        );
    }, [runForCapturedAccount, detail.accountId, name]);

    const reclaimHandle = React.useCallback(async () => {
        const username = detail.profile.username;
        if (operationInFlightRef.current || !username) return;
        const title = t('homeGovernance.person.publicProfileReclaimTitle', { username });
        const reason = (await Modal.prompt(title, t('homeGovernance.person.publicProfileReclaimReasonBody'), {
            placeholder: t('homeGovernance.person.publicProfileReason'),
            defaultValue: reclaimDraftRef.current.reason,
            confirmText: t('common.continue'),
        }))?.trim();
        if (!reason) return;
        reclaimDraftRef.current.reason = reason;
        const notice = (await Modal.prompt(title, t('homeGovernance.person.publicProfileReclaimNoticeBody'), {
            placeholder: t('homeGovernance.person.publicProfileReclaimNotice'),
            defaultValue: reclaimDraftRef.current.notice,
            confirmText: t('homeGovernance.person.publicProfileReclaim'),
        }))?.trim();
        if (!notice) return;
        reclaimDraftRef.current.notice = notice;
        const outcome = await runForCapturedAccount({ kind: 'reclaimHandle' }, scope => reclaimHomePublicProfileHandle({
            scope, accountId: detail.accountId, username, reason, notice,
        }));
        if (outcome?.kind === 'succeeded') reclaimDraftRef.current = { reason: '', notice: '' };
    }, [detail.accountId, detail.profile.username, runForCapturedAccount]);

    const confirmSignOutEverywhere = React.useCallback(() => {
        void runForCapturedAccount(
            { kind: 'signOutEverywhere' },
            (scope) => signOutHomeAccountEverywhere({ scope, accountId: detail.accountId }),
        );
    }, [runForCapturedAccount, detail.accountId]);

    const confirmDisable = React.useCallback(() => {
        void runForCapturedAccount(
            { kind: 'disable' },
            (scope) => disableHomeAccount({ scope, accountId: detail.accountId }),
        );
    }, [runForCapturedAccount, detail.accountId]);

    const confirmEnable = React.useCallback(() => {
        void runForCapturedAccount(
            { kind: 'enable' },
            (scope) => enableHomeAccount({ scope, accountId: detail.accountId }),
        );
    }, [runForCapturedAccount, detail.accountId]);

    const confirmDelete = React.useCallback(async () => {
        const outcome = await runForCapturedAccount(
            { kind: 'delete' },
            async (scope, target) => {
                let reviewedTeamArtifactIds: readonly string[] | undefined;
                let managedResourceDispositions: readonly ManagedResourceDispositionV1[] | undefined;
                while (target.isCurrent()) {
                    const result = await deleteHomeAccount({ scope, accountId: detail.accountId,
                        ...(reviewedTeamArtifactIds ? { reviewedTeamArtifactIds } : {}),
                        ...(managedResourceDispositions ? { managedResourceDispositions } : {}),
                        ...(context.requestApproval ? { onApprovalPending: context.requestApproval } : {}),
                    });
                    if (result.kind !== 'failed') return result;
                    const review = HomeGovernanceErrorV1Schema.safeParse(result.failure.details);
                    if (!review.success) return result;
                    if (review.data.error === ARTIFACT_KEY_HANDOFF_REQUIRED_V1) {
                        const items = readArtifactKeyHandoffItemsV1(review.data.error, review.data);
                        if (!items.length) return result;
                        const current = await confirmForCapturedAccount({ captureDestructiveTarget: () => target }, async () => {
                            const teamNames = new Map(detail.teams.map(team => [team.teamId, team.name]));
                            const byTeam = new Map<string, TeamArtifactCustodyLossV1[]>();
                            for (const item of items) {
                                const teamItems = byTeam.get(item.teamId) ?? [];
                                teamItems.push(item);
                                byTeam.set(item.teamId, teamItems);
                            }
                            if ([...byTeam.keys()].some(teamId => !teamNames.has(teamId))) {
                                const refreshed = await getHomeAccount({ scope, accountId: detail.accountId });
                                if (refreshed.kind === 'succeeded') {
                                    for (const team of refreshed.value.teams) teamNames.set(team.teamId, team.name);
                                }
                            }
                            const headers = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope)
                                .then(account => account.readArtifactHeaders(items.map(({ artifactId }) => artifactId), { fresh: true }))
                                .catch(() => []);
                            const titles = new Map(headers.flatMap(result => {
                                const artifact = result.status === 'fulfilled' ? result.value : null;
                                return artifact?.isDecrypted && artifact.title ? [[artifact.id, artifact.title] as const] : [];
                            }));
                            const lines = [...byTeam].map(([teamId, teamItems]) => {
                                const readable = teamItems.flatMap(({ artifactId }) => titles.get(artifactId) ?? []);
                                return t('homeGovernance.erasureTeamItemsRemoval', {
                                    team: teamNames.get(teamId) ?? teamId, count: teamItems.length,
                                    names: readable.length ? joinList(readable) : '',
                                });
                            });
                            if (!target.isCurrent()) return false;
                            return Modal.confirm(t('homeGovernance.deleteAccount'), [
                                ...lines, t('homeGovernance.erasureSuspendedTeamMembers'),
                            ].join('\n\n'), { confirmText: t('homeGovernance.erasureDeleteAnyway'), destructive: true });
                        });
                        if (!current) return null;
                        reviewedTeamArtifactIds = items.map(({ artifactId }) => artifactId);
                        continue;
                    }
                    if (review.data.error !== 'account_erasure_managed_resources_review_required') return result;
                    const resources = review.data.resources;
                    let reviewed: readonly ManagedResourceDispositionV1[] | null = null;
                    const current = await confirmForCapturedAccount({ captureDestructiveTarget: () => target }, async () => {
                        reviewed = await reviewManagedResourceRemoval(resources, undefined, { accountErasure: true });
                        return reviewed !== null;
                    });
                    if (!current || !reviewed) return null;
                    managedResourceDispositions = reviewed;
                }
                return null;
            },
        );
        // Only a finished deletion removes the person this page is about.
        if (outcome?.kind === 'succeeded') router.back();
    }, [runForCapturedAccount, context.requestApproval, detail.accountId, detail.teams, router]);

    // A Retired Account whose deletion did not finish is retried with the same
    // authorized operation, so the destructive verb stays honest.
    const deleteTitle = detail.status === 'disabled'
        ? t('homeGovernance.retryDeletion')
        : t('homeGovernance.deleteAccount');

    const publicProfile = resolveHomePublicProfileModeration({
        target: detail,
        mutationsAvailable: context.mutationsAvailable,
    });
    const now = Date.now();
    const methodLabels = labelMethods(detail.authentication.usableMethodIds);
    const providerLabels = labelMethods(detail.authentication.linkedProviderIds);
    const accessActions = [actions.enable, actions.disable, actions.delete].filter((action) => action.state !== 'hidden');
    const accessActionsAllBlocked = accessActions.length > 0 && accessActions.every((action) => action.state === 'unavailable');

    return (
        <>
            <PageHeader
                testID="home-account-header"
                alwaysShowTitle
                title={name}
                leading={<Avatar id={detail.accountId} size={44} imageUrl={detail.profile.avatarUrl ?? null} />}
                meta={[
                    ...(person.hint ? [{ key: 'hint', text: person.hint }] : []),
                    ...(detail.profile.username ? [{ key: 'username', text: `@${detail.profile.username}` }] : []),
                    { key: 'role', text: homeRoleLabel(detail.homeRole) },
                    { key: 'status', text: homeAccountStatusLabel(detail.status) },
                ]}
            />
            {props.banners}

            <ItemGroup title={t('homeGovernance.accountSection')}>
                <Item
                    testID="home-account-id"
                    title={t('settingsAccount.accountIdLabel')}
                    detail={detail.accountId}
                    detailStyle={Typography.mono()}
                    copy={detail.accountId}
                    showChevron={false}
                />
                <Item
                    testID="home-account-created"
                    title={t('homeGovernance.person.created')}
                    detail={formatCalendarDate(detail.createdAt, undefined, now)}
                    mode="info"
                    showChevron={false}
                />
            </ItemGroup>

            {actions.setRole.state === 'available' ? (
                <ItemGroup title={t('homeGovernance.roleSheetTitle')}>
                    <SegmentedChoiceItem<HomeRoleV1>
                        testID="home-account-role"
                        title={t('homeGovernance.roleSheetTitle')}
                        subtitle={t('homeGovernance.person.roleDescription')}
                        subtitleLines={0}
                        mode="info"
                        options={actions.assignableRoles.map((role) => ({
                            id: role,
                            label: homeRoleLabel(role),
                            disabled: busy || (role !== detail.homeRole
                                && detail.mutationCapabilities.setRole[role].status !== 'available'),
                        }))}
                        value={pendingAction?.kind === 'role' ? pendingAction.role : detail.homeRole}
                        onChange={changeRole}
                        disabled={busy}
                        testIDPrefix="home-account-role"
                    />
                </ItemGroup>
            ) : actions.setRole.state === 'unavailable' ? (
                <ItemGroup title={t('homeGovernance.roleSheetTitle')}>
                    <Item
                        testID="home-account-role"
                        title={t('homeGovernance.roleSheetTitle')}
                        subtitle={`${homeRoleLabel(detail.homeRole)} · ${unavailableReason(actions.setRole)}`}
                        subtitleLines={0}
                        showChevron={false}
                        mode="info"
                    />
                </ItemGroup>
            ) : null}

            {billing ? (
                <HomeBillingPersonSection
                    scope={context.scope}
                    credentialLifetime={context.credentialLifetime}
                    accountId={detail.accountId}
                    name={name}
                    avatarUrl={detail.profile.avatarUrl ?? null}
                    {...(context.requestApproval ? { requestApproval: context.requestApproval } : {})}
                />
            ) : null}

            <ItemGroup title={t('homeGovernance.person.signIn')} description={t('homeGovernance.person.signInDescription')}>
                <Item
                    testID="home-account-sign-in-email"
                    title={t('settingsAccount.nativePassword.signInEmail')}
                    detail={detail.authentication.signInEmail ?? t('settingsAccount.nativePassword.signInEmailNotSet')}
                    mode="info"
                    showChevron={false}
                />
                <Item
                    testID="home-account-sign-in-methods"
                    title={t('homeGovernance.person.methods')}
                    detail={methodLabels.length > 0
                        ? methodLabels.join(' · ')
                        : t('settingsAccount.nativePassword.notEligible')}
                    mode="info"
                    showChevron={false}
                />
                <Item
                    testID="home-account-linked-providers"
                    title={t('homeGovernance.person.linkedProviders')}
                    detail={providerLabels.length > 0 ? providerLabels.join(' · ') : t('homeGovernance.person.none')}
                    mode="info"
                    showChevron={false}
                />
            </ItemGroup>

            <ItemGroup title={t('homeGovernance.person.teams')}>
                {detail.teams.length === 0 ? (
                    <SurfaceStateCard testID="home-account-teams-empty" kind="empty" size="line" title={t('homeGovernance.person.noTeams')} />
                ) : detail.teams.map((team) => (
                    <Item
                        key={team.teamId}
                        testID={`home-account-team:${team.teamId}`}
                        title={team.name}
                        subtitle={[
                            teamRoleLabel(team.role),
                            team.status === 'suspended' ? t('homeGovernance.person.teamSuspended') : null,
                            team.archived ? t('homeGovernance.person.teamArchived') : null,
                        ].filter((part): part is string => part !== null).join(' · ')}
                        icon={<Avatar id={team.teamId} square size={TEAM_MARK_SIZE} monogram={team.name} />}
                        onPress={() => router.push(teamDetailPath({ serverId: context.scope.serverId, teamId: team.teamId }) as never)}
                    />
                ))}
            </ItemGroup>

            <ItemGroup title={t('homeGovernance.person.access')} description={t('homeGovernance.person.accessDescription')}>
                <Item
                    testID="home-account-machines"
                    title={t('homeGovernance.person.machines')}
                    detail={String(detail.machines.count)}
                    mode="info"
                    showChevron={false}
                />
                <Item
                    testID="home-account-api-tokens"
                    title={t('homeGovernance.person.apiTokens')}
                    subtitle={detail.apiTokens.count === 0
                        ? undefined
                        : detail.apiTokens.lastUsedAt === null
                            ? t('homeGovernance.person.apiTokensNeverUsed')
                            : t('homeGovernance.person.apiTokensLastUsed', {
                                time: formatRelativeTimeShort(detail.apiTokens.lastUsedAt, now),
                            })}
                    detail={String(detail.apiTokens.count)}
                    mode="info"
                    showChevron={false}
                />
                {actions.signOutEverywhere.state !== 'hidden' ? (
                    <Item
                        testID="home-account-sign-out-everywhere"
                        title={t('homeGovernance.person.signOutEverywhere')}
                        subtitle={unavailableReason(actions.signOutEverywhere)
                            ?? t('homeGovernance.person.signOutEverywhereDescription')}
                        subtitleLines={0}
                        showChevron={false}
                        mode="info"
                        accessoryLayout="adaptive"
                        rightElement={actions.signOutEverywhere.state === 'available' ? (
                            <RoundButton
                                testID="home-account-sign-out-everywhere-button"
                                size="small"
                                display="secondary"
                                title={t('homeGovernance.person.signOutEverywhere')}
                                disabled={busy}
                                loading={pendingAction?.kind === 'signOutEverywhere'}
                                onPress={busy ? undefined : confirmSignOutEverywhere}
                            />
                        ) : undefined}
                    />
                ) : null}
            </ItemGroup>

            {publicProfile.state === 'hidden' ? null : (
                <ItemGroup
                    title={t('homeGovernance.person.publicProfile')}
                    description={t('homeGovernance.person.publicProfileDescription')}
                >
                    {publicProfile.state === 'unavailable' ? (
                        <Item
                            testID="home-account-public-profile-unavailable"
                            title={t('homeGovernance.person.publicProfileUnavailable')}
                            subtitle={homeActionUnavailableReasonLabel(publicProfile.reason)}
                            subtitleLines={0}
                            showChevron={false}
                            mode="info"
                        />
                    ) : null}
                    {publicProfile.state === 'available' && !detail.publicProfile?.restricted ? (
                        <Item
                            testID="home-account-public-profile-restrict-row"
                            title={t('homeGovernance.person.publicProfileRestrict')}
                            subtitle={t('homeGovernance.person.publicProfileRestrictDescription')}
                            subtitleLines={0}
                            showChevron={false}
                            mode="info"
                            accessoryLayout="adaptive"
                            rightElement={(
                                <RoundButton
                                    testID="home-account-public-profile-restrict"
                                    size="small"
                                    display="secondary"
                                    title={t('homeGovernance.person.publicProfileRestrictAction')}
                                    disabled={busy}
                                    loading={pendingAction?.kind === 'restrictProfile'}
                                    onPress={busy ? undefined : () => { void moderateProfile('restrict'); }}
                                />
                            )}
                        />
                    ) : null}
                    {publicProfile.state === 'available' && detail.publicProfile?.restricted ? (
                        <Item
                            testID="home-account-public-profile-restore-row"
                            title={t('homeGovernance.person.publicProfileRestore')}
                            subtitle={t('homeGovernance.person.publicProfileRestoreDescription')}
                            subtitleLines={0}
                            showChevron={false}
                            mode="info"
                            accessoryLayout="adaptive"
                            rightElement={(
                                <RoundButton
                                    testID="home-account-public-profile-restore"
                                    size="small"
                                    display="secondary"
                                    title={t('homeGovernance.person.publicProfileRestoreAction')}
                                    disabled={busy}
                                    loading={pendingAction?.kind === 'restoreProfile'}
                                    onPress={busy ? undefined : () => { void moderateProfile('restore'); }}
                                />
                            )}
                        />
                    ) : null}
                    {publicProfile.state === 'available' && detail.profile.username ? (
                        <Item
                            testID="home-account-public-profile-reclaim-row"
                            title={t('homeGovernance.person.publicProfileReclaim')}
                            subtitle={t('homeGovernance.person.publicProfileReclaimDescription', { username: detail.profile.username })}
                            subtitleLines={0}
                            showChevron={false}
                            mode="info"
                            accessoryLayout="adaptive"
                            rightElement={(
                                <RoundButton
                                    testID="home-account-public-profile-reclaim"
                                    size="small"
                                    display="secondary"
                                    title={t('homeGovernance.person.publicProfileReclaim')}
                                    disabled={busy}
                                    loading={pendingAction?.kind === 'reclaimHandle'}
                                    onPress={busy ? undefined : () => { void reclaimHandle(); }}
                                />
                            )}
                        />
                    ) : null}
                </ItemGroup>
            )}

            <ItemGroup
                title={t('homeGovernance.person.recentActivity')}
                action={detail.recentEvents.length > 0 ? (
                    <SectionActionButton
                        testID="home-account-activity-all"
                        icon="clock-counter-clockwise"
                        title={t('homeGovernance.person.showAllActivity')}
                        onPress={() => router.push(homeAdministrationTargetActivityPath(context.scope.serverId, detail.accountId) as never)}
                    />
                ) : undefined}
            >
                {detail.recentEvents.length === 0 ? (
                    <SurfaceStateCard testID="home-account-activity-empty" kind="empty" size="line" title={t('homeGovernance.person.noRecentActivity')} />
                ) : detail.recentEvents.map((event) => <HomeActivityRow key={event.id} event={event} now={now} scope={context.scope} />)}
            </ItemGroup>

            {accessActions.length === 0 ? null : accessActionsAllBlocked ? (
                <ItemGroup>
                    <Item
                        testID="home-account-access-unavailable"
                        title={t('homeGovernance.person.disableOrDelete')}
                        subtitle={accessActions.map(unavailableReason).find((reason): reason is string => reason !== undefined)}
                        subtitleLines={0}
                        mode="info"
                        showChevron={false}
                    />
                </ItemGroup>
            ) : (
                <ItemGroup surface="none">
                    {/* The consequence reads under the buttons it explains (lab `hcPeople-D`); a reason an
                        action can't run replaces it. */}
                    <SectionButtonRow
                        footnote={accessActions.map(unavailableReason)
                            .find((reason): reason is string => reason !== undefined)
                            // The Home doesn't say why an Account is retired: by a deletion, which it finishes itself, or by a replacement.
                            ?? (detail.status === 'disabled' ? t('homeGovernance.person.retiredFootnote')
                                : billing ? t('homeGovernance.billing.person.dangerFootnote') : t('homeGovernance.person.dangerFootnote'))}
                        trailing={actions.delete.state === 'available' ? (
                            <RoundButton
                                testID="home-account-delete"
                                size="small"
                                display={detail.status === 'disabled' ? 'secondary' : 'destructive'}
                                title={deleteTitle}
                                titleNumberOfLines="complete"
                                disabled={busy}
                                loading={pendingAction?.kind === 'delete'}
                                onPress={busy ? undefined : () => { void confirmDelete(); }}
                            />
                        ) : undefined}
                    >
                        {actions.enable.state === 'available' ? (
                            <RoundButton
                                testID="home-account-enable"
                                size="small"
                                display="secondary"
                                title={t('homeGovernance.enable')}
                                disabled={busy}
                                loading={pendingAction?.kind === 'enable'}
                                onPress={busy ? undefined : confirmEnable}
                            />
                        ) : null}
                        {actions.disable.state === 'available' ? (
                            <RoundButton
                                testID="home-account-disable"
                                size="small"
                                display="secondary"
                                title={t('homeGovernance.disable')}
                                disabled={busy}
                                loading={pendingAction?.kind === 'disable'}
                                onPress={busy ? undefined : confirmDisable}
                            />
                        ) : null}
                    </SectionButtonRow>
                </ItemGroup>
            )}
        </>
    );
});

const PersonLookup = React.memo(function PersonLookup(props: Readonly<{
    context: HomeAdministrationContext;
    accountId: string;
    banners?: React.ReactNode;
}>) {
    const { context, accountId } = props;
    const canView = context.projection.capabilities.viewAdministration;
    const person = useHomeAccountDetail(context.scope, accountId, canView);

    if (canView && person.detail) {
        return <PersonDetail context={context} detail={person.detail} onChanged={person.reload} banners={(
            <>
                {props.banners}
                {person.error ? (
                    <SurfaceFreshnessLine
                        testID="home-account-refresh-error"
                        tone="warning"
                        reason={homeGovernanceFailureNotice(person.error, { effect: 'read' }).body}
                        action={person.error.retryable ? { label: t('homeGovernance.retry'), onPress: person.reload } : undefined}
                    />
                ) : null}
            </>
        )} />;
    }

    // Until the person is read the page is titled by its destination, with the Home's banners.
    const withHeader = (content: React.ReactNode) => (
        <>
            <PageHeader testID="home-account-header" title={t('homeGovernance.people')} meta={[
                { key: 'home', icon: 'house', text: context.homeName },
            ]} />
            {props.banners}
            {content}
        </>
    );

    if (!canView) {
        return withHeader(
            <ItemGroup>
                <SurfaceStateCard testID="home-admin-viewer-forbidden" kind="denied" size="line"
                    title={t('homeGovernance.forbiddenTitle')} reason={t('homeGovernance.forbiddenBody')} />
            </ItemGroup>,
        );
    }

    if (person.error) {
        // The Home's resource-specific refusal is more precise than the
        // transport's deliberately existence-concealing access classification.
        if (person.error.code === 'home_account_not_found') {
            return withHeader(
                <ItemGroup>
                    <SurfaceStateCard testID="home-account-unavailable" kind="unavailable" size="line"
                        title={t('homeGovernance.errorAccountNotFound')} />
                </ItemGroup>,
            );
        }
        if (person.error.kind === 'forbidden' || person.error.kind === 'unauthorized') {
            return withHeader(
                <ItemGroup>
                    <SurfaceStateCard testID="home-account-forbidden" kind="denied" size="line"
                        title={t('homeGovernance.forbiddenTitle')} reason={t('homeGovernance.forbiddenBody')} />
                </ItemGroup>,
            );
        }
        const unsupported = person.error.kind === 'unsupported';
        return withHeader(
            <ItemGroup>
                <SurfaceStateCard
                    testID={unsupported ? 'home-account-unsupported' : 'home-account-error'}
                    kind={unsupported ? 'unavailable' : 'error'}
                    size="line"
                    title={unsupported ? t('homeGovernance.rosterUnavailableTitle') : t('homeGovernance.unavailableTitle')}
                    reason={unsupported ? t('homeGovernance.rosterUnavailableBody') : t('homeGovernance.unavailableBody')}
                    action={person.error.retryable
                        ? { testID: 'home-account-retry', label: t('homeGovernance.retry'), onPress: person.reload }
                        : undefined}
                />
            </ItemGroup>,
        );
    }

    return withHeader(
        <ItemGroup>
            <ItemLoadStateRows testID="home-account-loading" state={{ kind: 'loading' }} rows={3}
                accessibilityLabel={t('homeGovernance.loading')} />
        </ItemGroup>,
    );
});

/**
 * One person on one Home (plan §3.12, lab `hcPeople-D/O/S/PD`): who they are, their role, what they
 * can sign in with, their Teams, what access they hold and the latest administration about them, read
 * in one `home.accounts.get`. Unavailable actions say why instead of rendering an inert control.
 */
export const HomeAdministrationAccountScreen = React.memo(function HomeAdministrationAccountScreen(
    props: Readonly<{ serverId: string; accountId: string }>,
) {
    return (
        // Beside People's rail the person's page needs no way back to that list.
        <HomeConsoleBackScope parentPathname={homeAdministrationPeoplePath(props.serverId)} shownBy="peopleRail">
            <HomeAdministrationSection serverId={props.serverId} title={t('homeGovernance.people')} childRendersHeader>
                {/* The shell discards this section when the Home/Account scope
                    changes; this key covers the other identity dimension, the exact
                    person being administered. */}
                {(context, banners) => (
                    <PersonLookup
                        key={props.accountId}
                        context={context}
                        accountId={props.accountId}
                        banners={banners}
                    />
                )}
            </HomeAdministrationSection>
        </HomeConsoleBackScope>
    );
});

import * as React from 'react';
import { TeamLeaveAction } from './TeamLeaveAction';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import {
    type TeamActionIdV1,
    type TeamMembershipV1,
    type TeamRoleV1,
} from '@happier-dev/protocol/teams';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader, PageHeaderPlaceholder } from '@/components/ui/layout/PageHeader';
import { HappierSkeletonBlock } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useTeamsDirectoryRow } from '@/hooks/teams/useTeamsDirectoryRow';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { teamReadFailureLabel } from '@/components/settings/teams/teamMutationPresentation';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { useTeamReadFailureAction } from '@/components/settings/teams/useTeamReadFailureAction';
import { useTeamMemberGroups, type TeamMemberGroups } from '@/hooks/teams/useTeamMemberGroups';
import { useTeamGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import {
    getTeamMember,
    reactivateTeamMember,
    removeTeamMember,
    setTeamMemberManagement,
    setTeamMemberRole,
    suspendTeamMember,
    type TeamMemberChangeContinuation,
} from '@/sync/ops/teams/teamMemberOperations';
import {
    isTeamActionApprovalPendingError,
    type HomeDomainFailure,
} from '@/sync/ops/teams/teamActionClient';
import { isTeamHomeAccountChange, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { readTeamSeats } from '@/sync/ops/teams/teamSeatOperations';
import { getTeamMembersSnapshot, teamMembersQueryKey } from '@/sync/store/teams/teamsSnapshots';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';

import { TeamSection } from '../TeamSection';
import type { TeamSectionContext } from '../teamSectionContext';
import {
    groupManagementLabel,
    membershipManagementLabel,
    teamRoleDescription,
    teamRoleLabel,
} from '../teamLabels';
import { recordTeamMembersCollectionVisit } from '../collection/teamsCollection';
import { teamDirectorySourcePath, teamGroupDetailPath, teamIdentityConnectionPath, teamMembersPath } from '../teamsRoutes';
import { useDirectoryAdministration } from '../identity/useDirectoryAdministration';
import { TeamMemberSeatSection, useTeamMemberSeatShown } from '../plan/TeamMemberSeatSection';
import { shownTeamSeatPrice } from '../plan/teamPlanOverviewSummary';
import { showTeamSeatReview, type TeamSeatReviewSubject } from '../plan/TeamSeatReviewSheet';
import { useTeamPlanRead } from '../plan/useTeamPlanRead';
import type { TeamMemberSectionRenderer } from './teamMemberSectionContext';
import { Icon } from '@/components/ui/icons/Icon';
import {
    resolveTeamMemberManagementChoices,
    teamMemberRefusalAction,
    teamMemberRefusalLabel,
    type TeamMemberManagementChoiceId,
} from './teamMemberPresentation';

const MEMBER_HEADER_AVATAR_SIZE = 44;
/** A representative date for the pending "Joined …" fact: only its width is drawn. */
const REPRESENTATIVE_JOINED_AT = Date.UTC(2026, 8, 30);

/**
 * A person's page header while the Team or the person is read: their avatar's place, a pending name and the
 * facts the arriving header draws, so the person's own header lands where this one stood (never the Members
 * sub-page header first).
 */
const TeamMemberLoadingHeader = React.memo(function TeamMemberLoadingHeader(props: Readonly<{
    /** The Team's name once known (its directory row or the read Team); pending until then. */
    teamName: string | null;
    homeName: string | undefined;
}>) {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    return (
        <PageHeaderPlaceholder
            testID="team-member-identity-loading"
            alwaysShowTitle
            leading={(
                <HappierSkeletonBlock
                    testID="team-member-identity-loading-avatar"
                    color={theme.colors.surface.skeleton}
                    reducedMotion={reducedMotion}
                    width={MEMBER_HEADER_AVATAR_SIZE}
                    height={MEMBER_HEADER_AVATAR_SIZE}
                    radius={MEMBER_HEADER_AVATAR_SIZE / 2}
                />
            )}
            meta={[
                { key: 'role', text: teamRoleLabel('member'), pending: true },
                { key: 'joined', text: t('teams.members.joined', {
                    when: formatCalendarDate(REPRESENTATIVE_JOINED_AT, undefined),
                }), pending: true },
                // The exact Team and Home, as the person's header says them.
                props.teamName !== null
                    ? { key: 'team', text: props.teamName }
                    : { key: 'team', text: t('teams.title'), pending: true },
                ...(props.homeName ? [{ key: 'home', icon: 'house' as const, text: props.homeName }] : []),
            ]}
        />
    );
});
/** While the Team is read: its directory row names it when this device holds one. */
const TeamMemberTeamLoadingHeader = React.memo(function TeamMemberTeamLoadingHeader(props: Readonly<{
    teamId: string;
    homeName: string | undefined;
    scope: ServerAccountScope | null;
}>) {
    const row = useTeamsDirectoryRow(props.scope, props.teamId);
    return <TeamMemberLoadingHeader teamName={row?.name ?? null} homeName={props.homeName} />;
});

type MembershipLoad =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'unavailable' }>
    | Readonly<{ kind: 'ready'; membership: TeamMembershipV1 }>;

const LOADING: MembershipLoad = Object.freeze({ kind: 'loading' as const });
/** The person's Groups hold at most this many rows while they are read. */
const MEMBER_GROUPS_RESERVE_MAX = 2;
const UNAVAILABLE: MembershipLoad = Object.freeze({ kind: 'unavailable' as const });

/** The fixed order roles are offered in, most authority first. */
const ROLE_ORDER: readonly TeamRoleV1[] = Object.freeze(['owner', 'admin', 'member', 'guest']);

/** A segmented control holds two to four choices; past that the same choice is a field select. */
const SEGMENTED_CHOICE_LIMIT = 4;

/**
 * The Groups this membership is effectively in.
 *
 * Read-only and offered to every viewer the Home answers: a person's Group
 * membership explains where their access comes from, and hiding it from a
 * non-manager would leave the roster unable to answer its own question. Each row
 * opens the same Group destination the Group list opens.
 */
const MemberGroupsSection = React.memo(function MemberGroupsSection(props: Readonly<{
    context: TeamSectionContext;
    groups: TeamMemberGroups;
}>) {
    const router = useRouter();
    const { context, groups } = props;
    const readFailureAction = useTeamReadFailureAction(context.address);
    const groupDisplayNames = useTeamGroupDisplayNames({ scope: context.scope, groups: groups.rows });

    if (!context.team.capabilities.viewRoster) return null;
    // The Team summary counts its Groups: a person can be in at most that many, so a Team with none says so at once,
    // and a waiting list reserves no more rows than could arrive.
    const teamGroups = context.team.counts?.groups ?? null;

    // A still-loading list is not an empty one, and an unreachable Home is not an empty one
    // either: each says exactly what it knows, in the section's own place.
    const failure = groups.error ? (
        <SurfaceStateCard
            testID="team-member-groups-unavailable"
            kind="error"
            size="line"
            title={teamReadFailureLabel(groups.error)}
            action={readFailureAction(groups.error, { onPress: () => void groups.reload(), testIDPrefix: 'team-member-groups', reloadsFirstPage: true })}
            accessibilitySemantics="alert"
        />
    ) : null;

    return (
        <ItemGroup title={t('teams.members.detailGroups')}>
            {groups.rows.map((group) => {
                // The Home lists only effective Groups, so an archived Group is never here.
                const managedBy = groupManagementLabel(group);
                return (
                    <Item
                        key={group.id}
                        testID={`team-member-group:${group.id}`}
                        title={groupDisplayNames.get(group.id) ?? t('common.unavailable')}
                        subtitle={managedBy ?? undefined}
                        onPress={() => router.push(teamGroupDetailPath(context.address, group.id))}
                    />
                );
            })}
            {/* Rows already read stay on screen through a failure. */}
            {failure ?? (groups.rows.length > 0 ? null : groups.status === 'ready' || groups.status === 'refreshing' || teamGroups === 0 ? (
                <SurfaceStateCard
                    testID="team-member-groups-empty"
                    kind="empty"
                    size="line"
                    title={t('teams.members.detailGroupsEmpty')}
                />
            ) : (
                <ItemLoadStateRows
                    testID="team-member-groups-loading"
                    state={{ kind: 'loading' }}
                    rows={Math.min(teamGroups ?? MEMBER_GROUPS_RESERVE_MAX, MEMBER_GROUPS_RESERVE_MAX)}
                    accessibilityLabel={t('teams.members.detailGroups')}
                />
            ))}
            {!groups.error && groups.hasMore ? (
                <Item
                    testID="team-member-groups-load-more"
                    title={t('homeGovernance.loadMore')}
                    loading={groups.status === 'loading_more'}
                    disabled={groups.status === 'loading_more'}
                    onPress={() => void groups.loadMore()}
                    showChevron={false}
                />
            ) : null}
        </ItemGroup>
    );
});

/**
 * Who manages this membership (lab `tsMembers-D`): the directory that owns it, or Happier.
 *
 * It renders only behind the Home's own `setManagement` capability, which is
 * false when the conversion would refuse by construction — there is no local
 * reconstruction of whether a source could take this person over. Returning to
 * native management names no source; binding names the exact one, because a
 * vague "manage externally" would let the client pick a source it did not
 * choose. The transfer preserves the lifetime, role, status and horizon, which
 * is what the line beneath says.
 */
const MemberManagementRow = React.memo(function MemberManagementRow(props: Readonly<{
    context: TeamSectionContext;
    membership: TeamMembershipV1;
    busy: boolean;
    onTransfer: (
        management: Readonly<{ kind: 'native' }> | Readonly<{ kind: 'directory_source'; directorySourceId: string }>,
    ) => Promise<void>;
}>) {
    const { context, membership } = props;
    const [open, setOpen] = React.useState(false);

    // Directory sources are read from the destination that owns them, and only
    // when this viewer may reach that destination at all.
    const canReadSources = context.team.capabilities.manageAuthentication;
    const directory = useDirectoryAdministration(
        context.scope,
        context.address.teamId,
        canReadSources,
    );
    const sources = canReadSources && directory.state.kind === 'ready'
        ? directory.state.items
        : [];
    const choices = React.useMemo(
        () => resolveTeamMemberManagementChoices(membership, sources),
        [membership, sources],
    );

    const enabled = context.canMutate && !props.busy;
    const choose = (id: TeamMemberManagementChoiceId) => {
        if (id === choices.selectedId) return;
        void props.onTransfer(id === 'native'
            ? { kind: 'native' }
            : { kind: 'directory_source', directorySourceId: id });
    };

    if (choices.options.length > SEGMENTED_CHOICE_LIMIT) {
        return (
            <DropdownMenu
                testID="team-member-management"
                open={open}
                onOpenChange={setOpen}
                selectedId={choices.selectedId}
                items={choices.options.map((option) => ({
                    id: option.id,
                    title: option.label,
                    testID: `team-member-management:${option.id}`,
                    disabled: !enabled,
                }))}
                onSelect={(id) => {
                    setOpen(false);
                    choose(id);
                }}
                itemTrigger={{
                    title: t('teams.members.detailManagedBy'),
                    subtitle: t('teams.members.managementHelp'),
                    showSelectedSubtitle: false,
                }}
            />
        );
    }

    return (
        <SegmentedChoiceItem<TeamMemberManagementChoiceId>
            testID="team-member-management"
            title={t('teams.members.detailManagedBy')}
            subtitle={t('teams.members.managementHelp')}
            subtitleLines={0}
            options={choices.options}
            value={choices.selectedId}
            onChange={choose}
            disabled={!enabled}
            testIDPrefix="team-member-management"
        />
    );
});

const MemberDetail = React.memo(function MemberDetail(props: Readonly<{
    context: TeamSectionContext;
    membershipId: string;
    renderEncryptionSection?: TeamMemberSectionRenderer;
    /** The Team's condition banners; they sit under this page's identity header. */
    banners?: React.ReactNode;
}>) {
    const router = useRouter();
    const { context, membershipId } = props;
    const readFailureAction = useTeamReadFailureAction(context.address);
    // The roster this device already read holds this person's row: the page opens on it (last-known) while the
    // Home is asked for the current membership, instead of a "Members" header that the person's own replaces.
    const [load, setLoad] = React.useState<MembershipLoad>(() => {
        const known = getTeamMembersSnapshot(context.scope, context.address, teamMembersQueryKey('all'))?.data
            ?.find((membership) => membership.id === membershipId);
        return known ? Object.freeze({ kind: 'ready' as const, membership: known }) : LOADING;
    });
    const [readFailure, setReadFailure] = React.useState<HomeDomainFailure | null>(null);
    const readStateRef = React.useRef({ load, readFailure });
    readStateRef.current = { load, readFailure };
    const [busy, setBusy] = React.useState(false);
    const transitionInFlightRef = React.useRef(false);
    /** The Home's own refusal, kept until the next attempt clears it. */
    const [mutationFailure, setMutationFailure] = React.useState<HomeDomainFailure | null>(null);
    const notice = mutationFailure ? teamMemberRefusalLabel(mutationFailure) : null;
    /** The role or reactivation the Home queued behind a paid seat; nothing moved yet. */
    const [seatRequested, setSeatRequested] = React.useState(false);
    const mutationRecovery = mutationFailure
        ? teamMemberRefusalAction(mutationFailure, context.address, (href) => router.push(href))
        : undefined;
    const generation = React.useRef(0);
    const readRequest = React.useRef<AbortController | null>(null);

    const serverId = context.scope.serverId;
    const accountId = context.scope.accountId;
    const teamId = context.address.teamId;

    const groups = useTeamMemberGroups({
        scope: context.scope,
        address: context.address,
        membershipId,
        enabled: context.team.capabilities.viewRoster,
    });
    const seatShown = useTeamMemberSeatShown(context);
    // The seat's price is the billing owner's read. Where it can be shown, their own press is the yes to the charge.
    const ownsSeats = seatShown && context.team.capabilities.manageOwners;
    const seatsRead = useTeamPlanRead(context, readTeamSeats, ownsSeats);

    const reload = React.useCallback(() => {
        const currentGeneration = (generation.current += 1);
        readRequest.current?.abort();
        const controller = new AbortController();
        readRequest.current = controller;
        void (async () => {
            const outcome = await getTeamMember({
                scope: { serverId, accountId },
                address: { serverId, teamId },
                membershipId,
                signal: controller.signal,
            }).catch(error => {
                if (controller.signal.aborted) return null;
                throw error;
            });
            if (!outcome || currentGeneration !== generation.current) return;
            if (outcome.kind === 'succeeded') {
                setReadFailure(null);
                setLoad(Object.freeze({ kind: 'ready' as const, membership: outcome.value }));
                return;
            }
            setReadFailure(outcome.failure);
            // A transient refresh failure cannot erase a member the Home
            // already projected. An authoritative refusal does withdraw it.
            setLoad((current) => isAuthoritativeScopedSnapshotRefusalKind(outcome.failure.kind)
                ? UNAVAILABLE
                : current.kind === 'ready'
                    ? current
                    : UNAVAILABLE);
        })();
    }, [serverId, accountId, teamId, membershipId]);

    React.useEffect(() => {
        reload();
        return () => {
            generation.current += 1;
            readRequest.current?.abort();
        };
    }, [reload]);

    // Point detail has no separate cache: a content-free Team change wakes this
    // exact Home reader and the Home remains the sole source of the membership.
    // This covers changes made by another device or an external source while
    // the detail stays mounted.
    React.useEffect(() => subscribeHomeAccountChange((event) => {
        if (event.serverId !== serverId) return;
        if (!isTeamHomeAccountChange(event, teamId)) return;
        reload();
    }, { reconnect: { readNotCurrent: () => readStateRef.current.load.kind !== 'ready' || readStateRef.current.readFailure !== null } }), [serverId, reload, teamId]);

    /**
     * One place where a membership transition is run. A refused transition
     * reports the Home's own reason and then re-reads rather than guessing:
     * the refusal usually means this screen's projection is already behind,
     * and silence would leave a manager believing a change landed when nothing
     * moved. The loaded member stays on screen throughout.
     */
    const run = React.useCallback(async (
        actionId: TeamActionIdV1,
        operation: (continuation: TeamMemberChangeContinuation) => Promise<
            Readonly<
                | { kind: 'succeeded'; value?: unknown }
                | { kind: 'failed'; failure: HomeDomainFailure }
                | { kind: 'seatPending'; requestId: string }
            >
        >,
        onSucceeded?: () => void,
    ) => {
        // The `busy` disabled state only takes effect on the next render, so the
        // ref is what actually closes the same-frame double-activation window on
        // fast pointer/touch. A membership transition is not something to send
        // twice because a control had not repainted yet.
        if (transitionInFlightRef.current) return;
        transitionInFlightRef.current = true;
        setMutationFailure(null);
        setSeatRequested(false);
        setBusy(true);
        try {
            const outcome = await operation({
                onApprovalFailed: (code, refusal) => setMutationFailure(
                    homeDomainFailureFromActionFailure(refusal ?? { errorCode: code }, actionId),
                ),
            });
            if (outcome.kind === 'failed') setMutationFailure(outcome.failure);
            else if (outcome.kind === 'seatPending') setSeatRequested(true);
            else if (onSucceeded) {
                context.refresh();
                onSucceeded();
                return;
            }
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) {
                context.requestApproval(cause.registration);
                return;
            }
            throw cause;
        } finally {
            transitionInFlightRef.current = false;
            setBusy(false);
        }
        reload();
        context.refresh();
    }, [reload, context]);

    /**
     * The management transfer executes through its Action policy.
     *
     * A refusal is reported in the Home's own terms rather than as a generic
     * failure: `management_conflict` means the named source holds no identity
     * this membership could be bound to, which is an actionable fact about the
     * source, not a permission problem.
     */
    const transferManagement = React.useCallback(async (
        membership: TeamMembershipV1,
        management:
            | Readonly<{ kind: 'native' }>
            | Readonly<{ kind: 'directory_source'; directorySourceId: string }>,
    ) => {
        if (transitionInFlightRef.current) return;
        transitionInFlightRef.current = true;
        setMutationFailure(null);
        setBusy(true);
        let outcome: Awaited<ReturnType<typeof setTeamMemberManagement>>;
        try {
            outcome = await setTeamMemberManagement({
                scope: context.scope,
                address: context.address,
                membershipId: membership.id,
                management,
            });
        } catch (cause) {
            transitionInFlightRef.current = false;
            setBusy(false);
            if (isTeamActionApprovalPendingError(cause)) {
                context.requestApproval(cause.registration);
                return;
            }
            throw cause;
        }
        transitionInFlightRef.current = false;
        setBusy(false);
        if (outcome.kind === 'failed') setMutationFailure(outcome.failure);
        // The Home's answer is authoritative either way: a refusal usually means
        // this projection is already behind.
        reload();
        context.refresh();
    }, [context, reload]);

    if (load.kind === 'loading') {
        return (
            <>
                <TeamMemberLoadingHeader teamName={context.team.name} homeName={context.homeName} />
                {props.banners}
                {/* The page's known first section holds its place while the person is read. */}
                <ItemGroup title={t('teams.members.roleLabel')}>
                    <ItemLoadStateRows
                        testID="team-member-loading"
                        state={{ kind: 'loading' }}
                        rows={1}
                        accessibilityLabel={t('teams.loading')}
                    />
                </ItemGroup>
            </>
        );
    }

    if (load.kind === 'unavailable') {
        // Someone removed since this page was linked or opened is gone; the Home did not refuse this viewer.
        const gone = readFailure?.code === 'membership_not_found';
        return (
            <>
                <PageHeader testID="team-member-header" title={t('teams.tabs.members')} alwaysShowTitle meta={[
                    { key: 'team', text: context.team.name },
                    { key: 'home', icon: 'house', text: context.homeName },
                ]} />
                {props.banners}
                <SurfaceStateCard
                    testID="team-member-unavailable"
                    kind="unavailable"
                    title={gone ? teamMemberRefusalLabel(readFailure) ?? t('teams.errors.notFound')
                        : readFailure ? teamReadFailureLabel(readFailure) : t('teams.errors.notFound')}
                    action={gone ? teamMemberRefusalAction(readFailure, context.address, (href) => router.dismissTo(href))
                        : readFailure ? readFailureAction(readFailure, { onPress: reload }) : undefined}
                    accessibilitySemantics="alert"
                />
            </>
        );
    }

    const { membership } = load;
    const person = resolveAccountDisplayName({ profile: membership.account, accountId: membership.accountId, viewerAccountId: context.scope.accountId });
    const displayName = person.name;
    const managedBy = membershipManagementLabel(membership);
    // Every control is gated by the host's readiness *and* the server's own
    // per-membership capability. Neither alone is sufficient.
    const canAct = context.canMutate && !busy && !context.approvalPending;
    const readingSeatPrice = ownsSeats && seatsRead.loading && !seatsRead.value;
    /** Shows the owner what the seat costs and takes their yes there; anywhere else the Home queues the seat. */
    const reviewSeat = (subject: Readonly<{ kind: 'guest'; role: Exclude<TeamRoleV1, 'guest'> }> | Readonly<{ kind: 'suspended' }>): boolean => {
        const seats = seatsRead.value;
        if (!seats || seats.paidSeats === 0 || !shownTeamSeatPrice(seats)) return false;
        // Automatic seats are the owner's standing yes; only an ending plan's renewal still needs one.
        if (seats.autoApproveSeats && !seats.billingActions?.cancellationScheduled) return false;
        showTeamSeatReview({
            context,
            subject: { ...subject, membershipId: membership.id, name: displayName, accountId: membership.accountId,
                avatarUrl: membership.account.avatarUrl, joinedAt: membership.joinedAt } satisfies TeamSeatReviewSubject,
            seats,
            onDecided: () => {
                seatsRead.reload();
                reload();
                context.refresh();
            },
        });
        return true;
    };
    const assignableRoles = membership.capabilities.assignableRoles;
    // Withheld rather than offered and refused; the section says why.
    const ownerWithheld = membership.capabilities.setRole
        && context.team.capabilities.manageMembers
        && !context.team.capabilities.manageOwners;
    // The Home's answer, not the whole enum: a role it would refuse is not offered. When the
    // current role is not among them (the owner-required recovery), no choice is marked and the
    // row names the current role beneath its label instead.
    const roleOptions = ROLE_ORDER
        .filter((role) => assignableRoles.includes(role))
        .map((role) => ({ id: role, label: teamRoleLabel(role), description: teamRoleDescription(role) }));

    const memberContext = {
        requestApproval: context.requestApproval,
        scope: context.scope,
        address: context.address,
        team: context.team,
        membership,
        mutationsAvailable: canAct,
        refresh: () => {
            reload();
            context.refresh();
        },
    };

    const remove = () => run('teams.members.remove', (continuation) => removeTeamMember({
        scope: context.scope,
        address: context.address,
        membershipId: membership.id,
        ...continuation,
    }), () => {
        // Whoever removed themselves can no longer open this Team's roster.
        if (membership.accountId === context.scope.accountId) {
            context.settleLeave({ kind: 'succeeded' });
            return;
        }
        // Beside the rail the members page opens the person seen last, and the last-known roster still lists
        // whoever was just removed: it opens the viewer instead.
        const own = getTeamMembersSnapshot(context.scope, context.address, teamMembersQueryKey('all'))?.data
            ?.find(({ accountId: id }) => id === context.scope.accountId);
        if (own) recordTeamMembersCollectionVisit({ address: context.address, membershipId: own.id });
        router.dismissTo(teamMembersPath(context.address));
    });

    const management = membership.management;
    const canOpenSource = management.kind !== 'native' && context.team.capabilities.manageAuthentication;
    const canLeave = membership.accountId === context.scope.accountId && context.team.capabilities.leave;
    const hasLifecycleActions = canLeave || membership.capabilities.suspend
        || membership.capabilities.reactivate
        || membership.capabilities.remove;
    // An admin finds no Remove on an owner's page: the row it would stand in says who has it.
    const ownerLifecycleNote = membership.role === 'owner'
        && context.team.capabilities.manageMembers && !context.team.capabilities.manageOwners;

    return (
        <>
            <PageHeader
                testID="team-member-identity"
                alwaysShowTitle
                title={displayName}
                leading={(
                    <Avatar
                        id={membership.accountId}
                        size={MEMBER_HEADER_AVATAR_SIZE}
                        imageUrl={membership.account.avatarUrl}
                        supporter={membership.account.supporter === true}
                    />
                )}
                meta={[
                    { key: 'role', text: teamRoleLabel(membership.role) },
                    ...(person.viewer && person.named
                        ? [{ key: 'you', text: t('teams.members.you') }]
                        : []),
                    ...(membership.status === 'suspended'
                        ? [{ key: 'status', testID: 'team-member-status', text: t('teams.status.suspended') }]
                        : []),
                    {
                        key: 'joined',
                        text: t('teams.members.joined', {
                            when: formatCalendarDate(membership.joinedAt, undefined),
                        }),
                    },
                    ...(managedBy ? [{ key: 'managed', testID: 'team-member-managed-by', text: managedBy }] : []),
                    // The exact Team and Home this person is a member of, as every Team page says.
                    { key: 'team', text: context.team.name },
                    { key: 'home', icon: 'house' as const, text: context.homeName },
                ]}
            />
            {props.banners}
            {notice ? (
                <AttentionBanner
                    testID="team-member-notice"
                    title={notice}
                    action={mutationRecovery ? { ...mutationRecovery, testID: 'team-member-refusal-action' } : undefined}
                    accessibilityLiveRegion="polite"
                />
            ) : null}
            {readFailure && teamReadFailureLabel(readFailure) !== notice ? (
                <AttentionBanner
                    testID="team-member-read-failure"
                    title={teamReadFailureLabel(readFailure)}
                    action={readFailureAction(readFailure, { onPress: reload, testIDPrefix: 'team-member' })}
                />
            ) : null}

            {/* Role (lab `tsMembers-A`/`D`/`R`): a manager chooses among the roles the Home would
                accept, each with its one sentence of consequence; anyone else reads the role and
                who changes it. A directory-managed membership says where its role is set. */}
            <ItemGroup
                title={t('teams.members.roleLabel')}
                // Where seats are sold, the section says which roles hold one (lab `ts2Member-A`).
                description={management.kind === 'directory_source'
                    ? t('teams.members.managedReadOnly')
                    : ownerWithheld
                        ? t('teams.members.ownerOnlyAction')
                        : seatShown ? t('teams.billing.roleSeatDescription') : undefined}
            >
                {assignableRoles.length > 0 ? (
                    <SegmentedChoiceItem<TeamRoleV1>
                        testID="team-member-role"
                        title={t('teams.members.roleLabel')}
                        subtitle={teamRoleLabel(membership.role)}
                        subtitleLines={0}
                        options={roleOptions}
                        value={membership.role}
                        onChange={(role) => {
                            // Choosing the current role again takes back a role that waits for its seat.
                            if (role === membership.role && !seatRequested) return;
                            if (membership.role === 'guest' && membership.status === 'active' && role !== 'guest'
                                && reviewSeat({ kind: 'guest', role })) return;
                            void run('teams.members.role.set', (continuation) => setTeamMemberRole({
                                ...continuation,
                                scope: context.scope,
                                address: context.address,
                                membershipId: membership.id,
                                role,
                            }));
                        }}
                        disabled={!canAct || (membership.role === 'guest' && readingSeatPrice)}
                        testIDPrefix="team-member-role"
                    />
                ) : (
                    <Item
                        testID="team-member-role"
                        title={teamRoleLabel(membership.role)}
                        // "Only owners and admins change roles" is said only to a viewer who is
                        // neither; a manager looking at a role they cannot change here (their own,
                        // the last owner's) reads what the role means.
                        subtitle={management.kind === 'native'
                            ? context.team.capabilities.manageMembers
                                ? teamRoleDescription(membership.role)
                                : `${teamRoleDescription(membership.role)} ${t('teams.members.roleReadOnly')}`
                            : t('teams.members.roleSetBy', { source: management.label })}
                        subtitleLines={0}
                        mode="info"
                        showChevron={false}
                    />
                )}
                {seatRequested ? (
                    <Item
                        testID="team-member-seat-pending"
                        title={t('teams.billing.requestedTitle')}
                        subtitle={t('teams.billing.waitsOnSeats')}
                        subtitleLines={0}
                        mode="info"
                        showChevron={false}
                    />
                ) : null}
                {/* Where an externally owned membership is owned (lab `tsMembers-D`). The source id
                    is navigation, not authority: the directory destination re-checks its own
                    capability, so the row is offered only to a viewer who can reach it. */}
                {management.kind !== 'native' && canOpenSource ? (
                    <Item
                        testID="team-member-open-source"
                        icon={<Icon name="tree-structure" />}
                        title={management.label}
                        onPress={() => router.push(
                            management.kind === 'directory_source'
                                ? teamDirectorySourcePath(context.address, management.directorySourceId)
                                : teamIdentityConnectionPath(context.address, management.identityConnectionId),
                        )}
                    />
                ) : null}
                {/* Decided here, so the section knows which row is its last. */}
                {membership.capabilities.setManagement ? (
                    <MemberManagementRow
                        context={context}
                        membership={membership}
                        busy={busy}
                        onTransfer={(next) => transferManagement(membership, next)}
                    />
                ) : null}
            </ItemGroup>

            {seatShown ? <TeamMemberSeatSection context={context} membership={membership} busy={busy} /> : null}

            <MemberGroupsSection context={context} groups={groups} />

            <ItemGroup title={t('teams.members.accessSection')}>
                <Item
                    testID="team-member-history"
                    title={t('teams.history.label')}
                    subtitle={membership.historyAccess === 'all_existing'
                        ? t('teams.history.allExisting')
                        : t('teams.history.fromMembership')}
                    subtitleLines={0}
                    mode="info"
                    showChevron={false}
                />
            </ItemGroup>

            {/* Contributed sections mount here with the host's own resolved
                Home, Team, membership and readiness. */}
            {props.renderEncryptionSection?.(memberContext) ?? null}

            {/* The page closes with the quiet leave-and-destroy row: suspension on the left, the
                irreversible removal at the far edge, their consequences beneath. Any further
                destructive action on this membership (the member leaving) belongs in this row. */}
            {ownerLifecycleNote ? (
                <SectionButtonRow footnote={t('teams.members.ownerLifecycleNote')}>{null}</SectionButtonRow>
            ) : null}
            {hasLifecycleActions ? (
                <ItemGroup surface="none">
                    <SectionButtonRow
                        // The footnote explains the operations this row offers: a suspended member is reactivated, not suspended.
                        // Where seats are sold it also says what leaving does to the seat: a guest holds none.
                        footnote={membership.status === 'suspended'
                            ? t('teams.members.lifecycleFootnoteSuspended')
                            : !seatShown
                                ? t('teams.members.lifecycleFootnote')
                                : membership.role === 'guest'
                                    ? t('teams.billing.footnoteGuest')
                                    : t('teams.billing.footnoteSeat')}
                        trailing={canLeave ? (
                            <TeamLeaveAction context={context} testID="team-member-leave" presentation="button" />
                        ) : membership.capabilities.remove ? (
                            <RoundButton
                                testID="team-member-remove"
                                size="small"
                                display="destructive"
                                title={t('teams.members.removal.action')}
                                disabled={!canAct}
                                onPress={remove}
                            />
                        ) : undefined}
                    >
                    {membership.capabilities.suspend ? (
                        <RoundButton
                            testID="team-member-suspend"
                            size="small"
                            display="secondary"
                            title={t('teams.members.suspend')}
                            disabled={!canAct}
                            onPress={async () => {
                                await run('teams.members.suspend', (continuation) => suspendTeamMember({
                                    ...continuation,
                                    scope: context.scope,
                                    address: context.address,
                                    membershipId: membership.id,
                                }));
                            }}
                        />
                    ) : null}
                    {membership.capabilities.reactivate ? (
                        <RoundButton
                            testID="team-member-reactivate"
                            size="small"
                            display="secondary"
                            title={t('teams.members.reactivate')}
                            disabled={!canAct || (membership.role !== 'guest' && readingSeatPrice)}
                            onPress={async () => {
                                if (membership.role !== 'guest' && reviewSeat({ kind: 'suspended' })) return;
                                await run('teams.members.reactivate', (continuation) => reactivateTeamMember({
                                    ...continuation,
                                    scope: context.scope,
                                    address: context.address,
                                    membershipId: membership.id,
                                }));
                            }}
                        />
                    ) : null}
                    </SectionButtonRow>
                </ItemGroup>
            ) : null}
        </>
    );
});

/**
 * One Team membership.
 *
 * This is the single host for member-detail sections. Contributions mount
 * through `renderEncryptionSection` with the resolved
 * {@link TeamMemberSectionContext}; they never resolve their own Home, Account,
 * Team or membership, and never decide readiness for themselves.
 */
export const TeamMemberDetailScreen = React.memo(function TeamMemberDetailScreen(props: Readonly<{
    serverId: string;
    teamId: string;
    membershipId: string;
    renderEncryptionSection?: TeamMemberSectionRenderer;
}>) {
    return (
        <TeamSection serverId={props.serverId} teamId={props.teamId} title={t('teams.tabs.members')} childRendersHeader
            renderLoadingHeader={(known) => (
                <TeamMemberTeamLoadingHeader teamId={props.teamId} homeName={known.homeName} scope={known.scope} />
            )}>
            {(context, banners) => (
                <MemberDetail
                    context={context}
                    membershipId={props.membershipId}
                    renderEncryptionSection={props.renderEncryptionSection}
                    banners={banners}
                />
            )}
        </TeamSection>
    );
});

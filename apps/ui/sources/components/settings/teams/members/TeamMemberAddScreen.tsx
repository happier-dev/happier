import * as React from 'react';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import {
    HomeAccountSearchResultV1Schema,
    type HomeAccountPickerRowV1,
} from '@happier-dev/protocol/home/governance';
import {
    isTeamSeatPriceConfirmationRequiredV1,
    type SessionHistoryAccessV1,
    type TeamAdmissibleRoleV1,
} from '@happier-dev/protocol/teams';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import {
    isTeamActionApprovalPendingError,
    runTeamAction,
    type HomeDomainFailure,
} from '@/sync/ops/teams/teamActionClient';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { teamMemberDetailPath, teamMembersPath } from '@/components/settings/teams/teamsRoutes';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { addTeamMember } from '@/sync/ops/teams/teamMemberOperations';
import { readTeamSeats } from '@/sync/ops/teams/teamSeatOperations';
import { getPreferredLanguage, t } from '@/text';

import { TeamSection } from '../TeamSection';
import type { TeamSectionContext } from '../teamSectionContext';
import { teamRoleLabel } from '../teamLabels';
import { sessionHistoryChoiceOptions } from '../teamPolicyPresentation';
import { teamReadFailureLabel } from '../teamMutationPresentation';
import { useTeamMemberSeatShown } from '../plan/TeamMemberSeatSection';
import { readTeamSeatCost, TeamSeatReceipt } from '../plan/TeamSeatReceipt';
import { shownTeamSeatPrice } from '../plan/teamPlanOverviewSummary';
import { useTeamPlanRead } from '../plan/useTeamPlanRead';
import { teamMemberRefusalAction, teamMemberRefusalLabel } from './teamMemberPresentation';
import { leaveTeamMemberHistoryPreparation, teamMemberHistoryArrivalKey } from './teamMemberHistoryHandoff';

const ADMISSIBLE_ROLES: readonly TeamAdmissibleRoleV1[] = Object.freeze(['admin', 'member', 'guest']);
const SEARCH_DEBOUNCE_MS = 250;

type MemberSearchState = Readonly<{
    status: 'idle' | 'loading' | 'ready' | 'error';
    candidates: readonly HomeAccountPickerRowV1[];
    failure?: HomeDomainFailure;
}>;

function roleHelp(role: TeamAdmissibleRoleV1): string {
    switch (role) {
        case 'admin':
            return t('teams.roleHelp.admin');
        case 'member':
            return t('teams.roleHelp.member');
        case 'guest':
            return t('teams.roleHelp.guest');
    }
}

const AddMemberForm = React.memo(function AddMemberForm(props: Readonly<{ context: TeamSectionContext }>) {
    const router = useRouter();
    const { context } = props;
    const [query, setQuery] = React.useState('');
    const [search, setSearch] = React.useState<MemberSearchState>({ status: 'idle', candidates: [] });
    const [searchRetry, setSearchRetry] = React.useState(0);
    const [selected, setSelected] = React.useState<HomeAccountPickerRowV1 | null>(null);
    const [role, setRole] = React.useState<TeamAdmissibleRoleV1>('member');
    // The Team's own default preselects the horizon; the manager still decides.
    const [historyAccess, setHistoryAccess] = React.useState<SessionHistoryAccessV1>(
        context.team.policy.defaultSessionHistoryAccess,
    );
    const [submitting, setSubmitting] = React.useState(false);
    const [failure, setFailure] = React.useState<HomeDomainFailure | null>(null);
    // The person the Home queued behind a paid seat: nothing joined yet, and
    // the same form must not be submitted again for them.
    const [seatRequestedFor, setSeatRequestedFor] = React.useState<Readonly<{ name: string; approved: boolean }> | null>(null);
    // The seat's price is the billing owner's read: beside the button it makes this one press their yes to the charge.
    const paidSeats = useTeamMemberSeatShown(context) && context.team.capabilities.manageOwners;
    const seatsRead = useTeamPlanRead(context, readTeamSeats, paidSeats);
    const seatCost = role !== 'guest' && seatsRead.value && seatsRead.value.paidSeats > 0 && shownTeamSeatPrice(seatsRead.value)
        ? readTeamSeatCost(seatsRead.value, getPreferredLanguage()) : null;
    const needsPriceConfirmation = failure !== null && isTeamSeatPriceConfirmationRequiredV1(failure.code, failure.details);
    const readingSeatCost = paidSeats && role !== 'guest' && seatsRead.loading && (!seatsRead.value || needsPriceConfirmation);
    const retryPriceRead = needsPriceConfirmation && (seatsRead.failure !== null || !seatsRead.value);
    const reloadSeats = seatsRead.reload;
    const error = failure ? teamMemberRefusalLabel(failure) : null;
    const blocksAdmission = Boolean(error && failure && (
        !failure.retryable || failure.code === 'team_authentication_unavailable'
        // Nobody was added; the same press tries again once the card works, or with the price as it is now.
    ) && failure.code !== 'payment_failed' && failure.code !== 'team_seat_request_conflict');
    const recovery = failure ? teamMemberRefusalAction(failure, context.address, (href) => router.push(href)) : undefined;

    const clearAccountRefusal = () => setFailure((current) => (
        current?.code === 'account_not_found' || current?.code === 'account_ineligible' ? null : current
    ));

    const serverId = context.scope.serverId;
    const accountId = context.scope.accountId;
    const teamId = context.address.teamId;
    const searchGeneration = React.useRef(0);

    React.useEffect(() => {
        const trimmed = query.trim();
        if (trimmed.length === 0) {
            searchGeneration.current += 1;
            setSearch({ status: 'idle', candidates: [] });
            return;
        }
        const generation = (searchGeneration.current += 1);
        setSearch({ status: 'loading', candidates: [] });
        const timer = setTimeout(() => {
            void (async () => {
                const outcome = await runTeamAction({
                    scope: { serverId, accountId },
                    actionId: 'home.accounts.search',
                    // The Team scope is what makes the picker's `eligible` flag
                    // mean "can join *this* Team"; a Home-wide search could not.
                    input: { query: trimmed, scope: { kind: 'team', teamId } },
                    parse: (value) => HomeAccountSearchResultV1Schema.parse(value),
                });
                if (generation !== searchGeneration.current) return;
                setSearch(outcome.kind === 'succeeded'
                    ? { status: 'ready', candidates: outcome.value.accounts }
                    : { status: 'error', candidates: [], failure: outcome.failure });
            })();
        }, SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [query, searchRetry, serverId, accountId, teamId]);

    const candidates = search.candidates;

    // A guest never receives Team-principal access, so offering it a Team
    // history choice would promise access the role does not carry. The server
    // projects that rule so this screen and the invitation screen share it.
    const historyChoiceAvailable = context.team.admission.historyChoice[role] === 'choice';

    // The visible disabled state follows on the next render; this ref also
    // closes the same-frame double-activation window on fast pointer/touch, the
    // same guard the Group and Home Administration surfaces already use.
    const submitInFlightRef = React.useRef(false);
    /**
     * One settlement for the immediate admission and the approved one.
     *
     * Both continue at the created member: beside its open person the member
     * list has no page of its own, so going back would show somebody else.
     * Including existing history is an instruction, not just a stored policy:
     * the one preparation operation starts there. Replacing this screen keeps
     * Back pointing at the member list instead of at a form that has already
     * been submitted. An admission
     * granted through approval is the same admission and carries the same
     * instruction, so it must not be reduced to "somebody joined, reload".
     */
    const settleAdmission = React.useCallback((
        membership: Readonly<{ id: string; accountId: string }>,
        includeHistory: boolean,
    ) => {
        context.refresh();
        if (includeHistory) {
            leaveTeamMemberHistoryPreparation(teamMemberHistoryArrivalKey(
                context.scope, context.address.teamId, membership.id, membership.accountId,
            ));
        }
        router.replace(teamMemberDetailPath(context.address, membership.id));
    }, [context, router]);

    const submit = React.useCallback(async () => {
        if (!selected || submitting || blocksAdmission || readingSeatCost || submitInFlightRef.current) return;
        if (retryPriceRead) return reloadSeats();
        submitInFlightRef.current = true;
        setSubmitting(true);
        setFailure(null);
        // The admission decision this exact submission carries, captured before
        // the await so a later form edit cannot retarget an approved answer.
        const includeHistory = historyChoiceAvailable && historyAccess === 'all_existing';
        const candidateName = resolveAccountDisplayName({ profile: selected.profile, accountId: selected.accountId }).name;
        const approveSeat = seatCost !== null;
        let outcome: Awaited<ReturnType<typeof addTeamMember>>;
        try {
            outcome = await addTeamMember({
                scope: context.scope,
                address: context.address,
                accountId: selected.accountId,
                role,
                historyAccess: historyChoiceAvailable ? historyAccess : 'from_membership',
                approveSeat,
                renewalShown: seatCost?.renewsAgain,
                purchaseShown: seatCost?.purchaseShown,
                onApprovalSucceeded: (membership) => settleAdmission(membership, includeHistory),
                onApprovalSeatPending: () => {
                    context.refresh();
                    setSeatRequestedFor({ name: candidateName, approved: approveSeat });
                },
                onApprovalFailed: (code, refused) => {
                    const failure = homeDomainFailureFromActionFailure(refused ?? { errorCode: code }, 'teams.members.add');
                    setFailure(failure);
                    if (isTeamSeatPriceConfirmationRequiredV1(failure.code, failure.details)) reloadSeats();
                },
            });
        } catch (cause) {
            submitInFlightRef.current = false;
            // The admission was deferred, not lost. Registering this exact
            // request is what lets its approved answer continue the history
            // journey here; settlement never redispatches, because the Home
            // admits the person when the approval is granted.
            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
            else setFailure({ kind: 'unknown', code: null, retryable: false });
            setSubmitting(false);
            return;
        }
        submitInFlightRef.current = false;
        setSubmitting(false);
        if (outcome.kind === 'succeeded') {
            settleAdmission(outcome.value, includeHistory);
            return;
        }
        if (outcome.kind === 'seatPending') {
            context.refresh();
            setSeatRequestedFor({ name: candidateName, approved: approveSeat });
            return;
        }
        setFailure(outcome.failure);
        if (isTeamSeatPriceConfirmationRequiredV1(outcome.failure.code, outcome.failure.details)) reloadSeats();
        if (outcome.failure.kind === 'outcome_unknown') context.refresh();
    }, [selected, submitting, blocksAdmission, readingSeatCost, retryPriceRead, reloadSeats, seatCost, context, role, historyAccess, historyChoiceAvailable, settleAdmission]);

    if (!context.team.capabilities.manageMembers) {
        return (
            <ItemGroup>
                <SurfaceStateCard
                    testID="team-member-add-forbidden"
                    kind="denied"
                    size="line"
                    title={t('teams.denied.title')}
                />
            </ItemGroup>
        );
    }

    return (
        <>
            <ItemGroup
                title={t('teams.members.personLabel')}
                // A Team search finds an exact account ID or verified email, never a name prefix.
                description={t('teams.members.personHelp')}
                accessibilityRole={candidates.length > 0 ? 'radiogroup' : undefined}
                accessibilityLabel={t('teams.members.personLabel')}
            >
                <SectionContentRow>
                    <CompactSearchField
                        testID="team-member-add-search"
                        value={query}
                        onChangeText={(value) => {
                            setQuery(value);
                            setSelected(null);
                            clearAccountRefusal();
                        }}
                        placeholder={t('teams.members.personPlaceholder')}
                    />
                </SectionContentRow>
                {candidates.map((candidate) => (
                    <Item
                        key={candidate.accountId}
                        testID={`team-member-add-candidate:${candidate.accountId}`}
                        title={resolveAccountDisplayName({ profile: candidate.profile, accountId: candidate.accountId }).name}
                        subtitle={[
                            resolveAccountDisplayName({ profile: candidate.profile, accountId: candidate.accountId }).hint,
                            candidate.eligible ? null : t('teams.members.ineligible'),
                        ].filter((part): part is string => part !== null).join(' · ') || undefined}
                        selected={selected?.accountId === candidate.accountId}
                        accessibilityRole="radio"
                        webRole="radio"
                        accessibilityChecked={selected?.accountId === candidate.accountId}
                        // An ineligible Account stays visible and unselectable
                        // so the manager can see it was found, not missing —
                        // and is told why it cannot be chosen.
                        disabled={!candidate.eligible}
                        leftElement={(
                            <Avatar
                                id={candidate.accountId}
                                size={PAGE_LIST_METRICS.rowIdentityMarkPx}
                                imageUrl={candidate.profile.avatarUrl}
                            />
                        )}
                        onPress={() => {
                            if (selected?.accountId !== candidate.accountId) clearAccountRefusal();
                            setSelected(candidate);
                        }}
                        showChevron={false}
                    />
                ))}
                {search.status === 'loading' ? (
                    <Item
                        testID="team-member-add-search-loading"
                        title={t('teams.members.personLabel')}
                        loading
                        mode="info"
                        showChevron={false}
                    />
                ) : null}
                {search.status === 'ready' && candidates.length === 0 ? (
                    <Item
                        testID="team-member-add-search-empty"
                        title={t('teams.members.personEmptyTitle')}
                        subtitle={t('teams.members.personEmptyBody')}
                        mode="info"
                        showChevron={false}
                    />
                ) : null}
                {search.status === 'error' ? (
                    <Item
                        testID={search.failure?.retryable
                            ? 'team-member-add-search-retry'
                            : 'team-member-add-search-unavailable'}
                        title={search.failure
                            ? teamReadFailureLabel(search.failure)
                            : t('teams.errors.generic')}
                        subtitleLines={0}
                        detail={search.failure?.retryable ? t('teams.unavailable.retry') : undefined}
                        onPress={search.failure?.retryable
                            ? () => setSearchRetry((value) => value + 1)
                            : undefined}
                        showChevron={false}
                    />
                ) : null}
            </ItemGroup>

            <ItemGroup>
                <SegmentedChoiceItem
                    title={t('teams.members.roleLabel')}
                    options={ADMISSIBLE_ROLES.map((candidate) => ({
                        id: candidate,
                        label: teamRoleLabel(candidate),
                        description: roleHelp(candidate),
                    }))}
                    value={role}
                    onChange={setRole}
                    testIDPrefix="team-member-add-role"
                    subtitleLines={0}
                />
                {historyChoiceAvailable ? (
                    <SegmentedChoiceItem<SessionHistoryAccessV1>
                        testID="team-member-add-history"
                        testIDPrefix="team-member-add-history"
                        title={t('teams.history.label')}
                        subtitleLines={0}
                        options={sessionHistoryChoiceOptions()}
                        value={historyAccess}
                        onChange={setHistoryAccess}
                    />
                ) : null}
            </ItemGroup>

            {seatCost && !seatRequestedFor ? (
                <ItemGroup title={t('teams.billing.seat')} description={seatCost.renewsAgain ? t('planSurface.renewsAgain') : undefined}>
                    <SectionContentRow testID="team-member-add-seat">
                        <TeamSeatReceipt cost={seatCost} testID="team-member-add-seat-receipt" />
                    </SectionContentRow>
                </ItemGroup>
            ) : null}

            <ItemGroup surface="none">
                {seatRequestedFor ? (
                    <SectionButtonRow
                        footnote={seatRequestedFor.approved
                            ? t('teams.billing.requestAdding')
                            : t('teams.billing.requestedFor', { name: seatRequestedFor.name })}
                        footnoteTestID="team-member-add-seat-pending"
                    >
                        <RoundButton
                            testID="team-member-add-done"
                            size="small"
                            title={t('common.done')}
                            onPress={() => safeRouterBack({ router, fallbackHref: teamMembersPath(context.address) })}
                        />
                    </SectionButtonRow>
                ) : (
                <SectionButtonRow
                    footnote={error}
                    footnoteTone="danger"
                    footnoteTestID="team-member-add-error"
                >
                    <RoundButton
                        testID="team-member-add-submit"
                        size="small"
                        title={retryPriceRead ? t('common.retry') : seatCost?.monthlyIncrease
                            ? `${t('teams.members.addSubmit')} · +${t('teams.billing.perMonthShort', { price: seatCost.monthlyIncrease })}`
                            : t('teams.members.addSubmit')}
                        loading={submitting}
                        disabled={!selected || submitting || blocksAdmission || readingSeatCost || !context.canMutate}
                        onPress={() => void submit()}
                    />
                    {recovery ? (
                        <RoundButton
                            testID="team-member-add-refusal-action"
                            size="small"
                            title={recovery.label}
                            onPress={recovery.onPress}
                        />
                    ) : null}
                </SectionButtonRow>
                )}
            </ItemGroup>
        </>
    );
});

export const TeamMemberAddScreen = React.memo(function TeamMemberAddScreen(props: Readonly<{
    serverId: string;
    teamId: string;
}>) {
    return (
        <TeamSection
            serverId={props.serverId}
            teamId={props.teamId}
            title={t('teams.members.add')}
            description={t('teams.pages.addMember')}
        >
            {(context) => <AddMemberForm context={context} />}
        </TeamSection>
    );
});

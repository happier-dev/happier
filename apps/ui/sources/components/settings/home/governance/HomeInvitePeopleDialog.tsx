import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField, HappierInlineStateRow } from '@happier-dev/plugin-ui/presentation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { resolveTeamsCreateGuidance } from '@/components/settings/teams/collection/teamsCreateGuidance';
import { teamsCreateEligibilityFailureText, teamsCreateRefusalText } from '@/components/settings/teams/collection/teamsCreateGuidanceText';
import { TeamSection } from '@/components/settings/teams/TeamSection';
import { teamsCreatePath } from '@/components/settings/teams/teamsRoutes';
import { TeamInvitationForm } from '@/components/settings/teams/invitations/TeamInvitationCreateScreen';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import type { PageHeaderPrimaryAction } from '@/components/ui/layout/PageHeader';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { teamInvitationSheetChrome } from '@/components/settings/teams/invitations/TeamInvitationSheet';
import { useHomeGovernanceEligibilitySnapshots } from '@/hooks/home/useHomeGovernanceEligibilitySnapshots';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { FocusReturnRef } from '@/keyboard/focusReturn';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalChromeCardConfig, CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

import type { HomeAdministrationContext } from './homeAdministrationContext';
import { HomeTeamsDirectoryFailure } from './HomeTeamsDirectoryFailure';

export type HomeInvitePeopleDialogProps = CustomModalInjectedProps & Readonly<{
    serverId: string;
    /**
     * Opened from one Team's own page (its Overview or Members): that Team is the only one to
     * invite to, so the dialog renders its invitation form directly instead of asking which Team.
     */
    teamId?: string;
}>;

/**
 * "Invite people" (plan §3.10, R9; lab `hcTeams-I`): the one dialog that Overview, People and Teams
 * all open. A Home admits people only through a Team invitation, so the dialog owns no invitation of
 * its own: it chooses the Team — none to choose when the viewer can invite to exactly one, as on a
 * Personal Home — and renders that Team's invitation form (`TeamInvitationForm`), with the Team's own
 * conditions (`TeamSection`, embedded).
 */
export const HomeInvitePeopleDialog = React.memo(function HomeInvitePeopleDialog(props: HomeInvitePeopleDialogProps) {
    // The Team is fixed for the dialog's lifetime, so the two compositions never swap in place.
    return props.teamId
        ? <TeamInvitePeople serverId={props.serverId} teamId={props.teamId} onClose={props.onClose} setChrome={props.setChrome} />
        : <HomeInvitePeopleChooser {...props} />;
});

/** The invitation form of one known Team, with that Team's own conditions (embedded `TeamSection`). */
const TeamInvitePeople = React.memo(function TeamInvitePeople(props: Readonly<{
    serverId: string;
    teamId: string;
    onClose: () => void;
    setChrome?: CustomModalInjectedProps['setChrome'];
}>) {
    return (
        <View testID="home-invite-people">
            <TeamSection serverId={props.serverId} teamId={props.teamId} presentation="embedded">
                {(context) => <TeamInvitationForm context={context} onDone={props.onClose} setChrome={props.setChrome} />}
            </TeamSection>
        </View>
    );
});

/** The dialog's frame before a Team is chosen: the invitation flow sheet's, titled by the chooser. */
function homeInvitePeopleChrome(text: Readonly<{ title: string; subtitle: string; footer?: React.ReactNode }>): CustomModalChromeCardConfig {
    return teamInvitationSheetChrome(text);
}

const HomeInvitePeopleChooser = React.memo(function HomeInvitePeopleChooser(props: HomeInvitePeopleDialogProps) {
    const serverIds = React.useMemo(() => [props.serverId], [props.serverId]);
    const directory = useTeamsDirectory({ scope: 'administered', serverIds });
    // Only active Teams whose projected capabilities back an invitation are offered.
    const teams = React.useMemo(
        () => directory.rows.filter((row) => row.team.archivedAt === null && row.team.capabilities.manageInvitations),
        [directory.rows],
    );
    const governedTeams = directory.rows.filter((row) => row.team.archivedAt === null).length;
    const creation = useTeamCreationOffer(props.serverId, directory.scopes);
    const router = useRouter();
    const { onClose } = props;
    const createTeam = React.useCallback(() => {
        onClose();
        router.push(teamsCreatePath({ administrationServerId: props.serverId }) as never);
    }, [onClose, props.serverId, router]);
    const [chosenTeamId, setChosenTeamId] = React.useState<string | null>(null);
    const teamItems = React.useMemo(() => teams.map((row) => ({ id: row.address.teamId, title: row.team.name })), [teams]);
    const selected = teams.length === 1 && !directory.hasMore
        ? teams[0]!
        : teams.find((row) => row.address.teamId === chosenTeamId) ?? null;
    const loading = directory.kind === 'loading'
        && directory.rows.length === 0
        && directory.unavailableHomes.every((home) => home.reason === 'loading');
    const failed = !loading && directory.rows.length === 0 && directory.partial;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);

    const nothingToInvite = teams.length === 0 && !directory.hasMore && !loading && !failed;
    // Until a Team is chosen the chooser owns the footer; the chosen Team's form publishes its own.
    const footer = selected ? undefined : (
        <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'home-invite-people-cancel' }}>
            {nothingToInvite && creation.kind === 'refused' && creation.retry ? (
                <RoundButton testID="home-invite-people-eligibility-retry" size="small" title={t('common.retry')} onPress={creation.retry} />
            ) : nothingToInvite && creation.kind === 'can_create' ? (
                // Nothing to invite to here: the next step is a Team of the viewer's own.
                <RoundButton testID="home-invite-people-create-team" size="small" title={t('homeGovernance.invite.createTeam')} onPress={createTeam} />
            ) : null}
        </ModalCardFooterActions>
    );
    useModalCardChrome(selected ? undefined : props.setChrome, React.useMemo(() => footer === undefined ? null : homeInvitePeopleChrome({
        title: t('homeGovernance.invite.action'),
        subtitle: t('homeGovernance.invite.description'),
        footer,
    }), [footer]));

    return (
        <View testID="home-invite-people">
            {loading ? (
                <ItemGroup>
                    <ItemLoadStateRows testID="home-invite-people-teams-loading" state={{ kind: 'loading' }} rows={1} lines={1} />
                </ItemGroup>
            ) : failed ? (
                <ItemGroup>
                    <HomeTeamsDirectoryFailure
                        testID="home-invite-people-teams-failed"
                        home={directory.unavailableHomes.find((home) => home.reason !== 'loading')}
                        serverIds={serverIds}
                        refresh={directory.refresh}
                    />
                </ItemGroup>
            ) : teams.length === 0 && !directory.hasMore && governedTeams > 0 ? (
                // The Home has Teams, but a Team's own owners and admins are who invite to it.
                <View style={styles.body}>
                    <HappierInlineStateRow
                        testID="home-invite-people-not-administered"
                        theme={pluginTheme}
                        title={t('homeGovernance.invite.notAdministered')}
                        subtitle={creation.kind === 'can_create'
                            ? t('homeGovernance.invite.notAdministeredBody')
                            : [t('homeGovernance.invite.notAdministeredAskBody'), creation.kind === 'refused' ? creation.reason : null].filter(Boolean).join(' ')}
                    />
                </View>
            ) : teams.length === 0 && !directory.hasMore ? (
                <View style={styles.body}>
                    <HappierInlineStateRow
                        testID="home-invite-people-no-teams"
                        theme={pluginTheme}
                        title={t('homeGovernance.invite.noTeams')}
                        subtitle={creation.kind === 'can_create'
                            ? t('homeGovernance.invite.noTeamsBody')
                            : [t('homeGovernance.invite.joinByTeam'), creation.kind === 'refused' ? creation.reason : null].filter(Boolean).join(' ')}
                    />
                </View>
            ) : teams.length > 1 || directory.hasMore ? (
                // One field, whatever the count (a Home can hold dozens of Teams): the sheet keeps its
                // height and the Teams stay one search away in the field's menu.
                <View style={[styles.body, selected ? styles.bodyAboveForm : null]}>
                    <HappierField label={t('homeGovernance.invite.team')} theme={pluginTheme}>
                        <ValueFieldSelect
                            testID="home-invite-people-team"
                            label={t('homeGovernance.invite.team')}
                            items={teamItems}
                            selectedId={selected?.address.teamId ?? null}
                            onSelect={setChosenTeamId}
                            fill
                            placeholder={t('homeGovernance.invite.teamChoose')}
                            searchPlaceholder={t('homeGovernance.invite.teamSearch')}
                            footer={directory.hasMore ? (
                                <Item
                                    testID="home-invite-people-teams-load-more"
                                    title={t('homeGovernance.loadMore')}
                                    onPress={directory.loadMore}
                                    showChevron={false}
                                />
                            ) : undefined}
                        />
                    </HappierField>
                </View>
            ) : null}

            {selected ? (
                // Keyed by Team: another Team is another invitation, so its draft and bearer never carry over.
                <TeamSection
                    key={selected.address.teamId}
                    serverId={props.serverId}
                    teamId={selected.address.teamId}
                    presentation="embedded"
                >
                    {(context) => <TeamInvitationForm context={context} onDone={props.onClose} setChrome={props.setChrome} />}
                </TeamSection>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    // The flow sheet's body edge, as the invitation form's.
    body: {
        paddingHorizontal: theme.space.s24,
        paddingBottom: theme.space.s8,
    },
    bodyAboveForm: {
        paddingBottom: theme.space.s16,
    },
}));

type TeamCreationOffer =
    | Readonly<{ kind: 'unknown' }>
    | Readonly<{ kind: 'can_create' }>
    | Readonly<{ kind: 'refused'; reason: string; retry?: () => void }>;

/**
 * Whether the viewer can create a Team on this Home, and if not why and who can: the Home's current
 * eligibility answer through the Teams page's own guidance owner, so the dialog never offers a
 * creation the Home would refuse. `unknown` until the Home has answered.
 */
function useTeamCreationOffer(
    serverId: string,
    scopes: ReturnType<typeof useTeamsDirectory>['scopes'],
): TeamCreationOffer {
    const eligibility = useHomeGovernanceEligibilitySnapshots(scopes);
    const snapshot = eligibility.snapshotsByServerId.get(serverId);
    if (snapshot?.status === 'error' && snapshot.error) {
        return {
            kind: 'refused',
            reason: teamsCreateEligibilityFailureText(snapshot.error),
            retry: snapshot.error.retryable ? eligibility.refresh : undefined,
        };
    }
    const answer = snapshot?.status === 'ready' && !snapshot.stale && snapshot.data?.teamsEnabled === true ? snapshot.data : null;
    if (!answer) return { kind: 'unknown' };
    if (answer.createTeam) return { kind: 'can_create' };
    const { refusal } = resolveTeamsCreateGuidance({
        homesInView: 1,
        answers: [{ serverId, homeName: resolveHomeDisplayLabel(getServerProfileById(serverId), serverId), eligibility: answer }],
    });
    return refusal ? { kind: 'refused', reason: teamsCreateRefusalText(refusal) } : { kind: 'unknown' };
}

/** Shows the dialog; focus goes back to `focusReturnRef` (the action that opened it) when it closes. */
export function presentHomeInvitePeople(input: Readonly<{
    serverId: string;
    /** Invite to this Team (a Team page's own action) rather than choosing among the Home's Teams. */
    teamId?: string;
    focusReturnRef?: FocusReturnRef;
}>): string {
    return Modal.show({
        component: HomeInvitePeopleDialog,
        props: { serverId: input.serverId, ...(input.teamId ? { teamId: input.teamId } : {}) },
        ...(input.focusReturnRef ? { focusReturnRef: input.focusReturnRef } : {}),
        closeOnBackdrop: true,
        webPlacement: 'top',
        chrome: homeInvitePeopleChrome({
            title: t('homeGovernance.invite.action'),
            subtitle: t('homeGovernance.invite.description'),
        }),
    });
}

/**
 * Whether this viewer can invite people from the console: Teams are on and the viewer governs this
 * Home's Teams. Which Team, and whether that Team admits an invitation, is the dialog's to say.
 */
export function canInvitePeople(context: HomeAdministrationContext): boolean {
    return context.projection.teamsEnabled && context.projection.capabilities.manageAllTeams;
}

/**
 * Invite people as a page's primary action. Overview and People draw it quietly beside the page's content
 * on wide layouts (`secondary`, their labs); Teams, where people are admitted, draws it filled (`primary`,
 * lab `hcTeams-A`). On a phone it is the navigation header's primary either way, so the Home's name keeps
 * the width. Absent when this viewer cannot invite.
 */
export function homeInvitePeopleAction(
    context: HomeAdministrationContext,
    testID: string,
    presentation: 'primary' | 'secondary' = 'secondary',
): PageHeaderPrimaryAction | undefined {
    if (!canInvitePeople(context)) return undefined;
    return invitePeopleAction({ serverId: context.scope.serverId, testID, presentation });
}

/** The same action on a Team's own pages (its Overview and Invitations): it invites to that Team, filled. */
export function teamInvitePeopleAction(input: Readonly<{
    serverId: string;
    teamId: string;
    testID: string;
    disabled?: boolean;
}>): PageHeaderPrimaryAction {
    return invitePeopleAction({ ...input, presentation: 'primary' });
}

function invitePeopleAction(input: Readonly<{
    serverId: string;
    teamId?: string;
    testID: string;
    presentation: 'primary' | 'secondary';
    disabled?: boolean;
}>): PageHeaderPrimaryAction {
    const { serverId, teamId } = input;
    return {
        title: t('homeGovernance.invite.action'),
        icon: 'plus',
        ...(input.presentation === 'secondary' ? { presentation: input.presentation } : {}),
        testID: input.testID,
        ...(input.disabled === undefined ? {} : { disabled: input.disabled }),
        onPress: () => { presentHomeInvitePeople({ serverId, ...(teamId ? { teamId } : {}) }); },
    };
}

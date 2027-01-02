import { canRequestDiscussionModelParticipantStart, discussionParticipantSessionId, resolveDiscussionParticipantPresentation, resolveDiscussionParticipantPresentations } from './discussionParticipantPresentation';
import { discussionFailureLabel } from './discussionFailureLabel';
import { useShareGrantRowPresentation } from '@/components/sharing/sharePresentationHost';
import { isDiscussionCrewParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';
import { answerPolicyDescription, answerPolicyLabel } from './discussionAnswerPolicyLabels';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import * as React from 'react';
import type { TranscriptAccountActor } from '@happier-dev/session-core/messages';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  DiscussionAnswerPolicyV1Schema,
  type DiscussionAnswerPolicyV1,
} from '@happier-dev/protocol/discussions/participants';

import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { AvatarStack, type AvatarStackEntry } from '@/components/ui/avatar/AvatarStack';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { CollectionListGroupLabel } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import {
  MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
  Popover,
} from '@/components/ui/popover';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { resolveAccountActorAvatar } from '@/sync/domains/account/accountActorPresentation';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import type { useInviteDraftDiscussionAgents } from './draftDiscussionAgents';
import { useDiscussionCrewGroups } from './useDiscussionCrewGroups';
import type { useDiscussionParticipantManagement } from './useDiscussionParticipantManagement';
import { ShareRowAction } from '@happier-dev/plugin-ui/components';
import type { SharePrincipalPresentation } from '@/components/sharing/shareSheetTypes';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { artifactViewRoute } from '@/components/artifacts/artifactBrowserModel';
import { useArtifactHeaderProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { showTaskShareSheet } from '@/components/sharing/tasks/showTaskShareSheet';
import { TaskShareSheet, type TaskShareSheetProps } from '@/components/sharing/tasks/TaskShareSheet';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { renderSelectionListAccessory, SelectionList, type SelectionListOption, type SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import type { AuthoredExecutableParticipantSelectionV1, ExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { ContextualStartComposerBody, useContextualStartComposer, useContextualStartParticipantSource,
  type ContextualStartAdmissibleSet } from '@/components/sessions/authoring/ContextualStartComposer';
import { isDiscussionParticipantMuted, setDiscussionParticipantMuted } from './discussionParticipantMute';
import { useAccountSessionFollowEditorHost } from '@/components/sessions/follow/useAccountSessionFollowEditorHost';
import { useActivityPersonalSessionMembership } from '@/activity/source/activityPersonalSessionMembership';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useDiscussionSessionAgentIdProjection } from './discussionSessionLabel';
import { useMachineListForServer, useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import {
  resolveSessionSpawnNewActionFailureMessage,
  resolveSessionSpawnNewResultFailureMessage,
} from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import {
  DISCUSSION_AGENT_START_AS,
  DiscussionParticipantOperationLine,
  DiscussionParticipantsSheet,
  DiscussionSheetHeader,
} from './DiscussionInviteSheet';

const AVATAR_PX = 28;
const NO_MACHINES: readonly never[] = [];
const NO_SECTIONS: readonly SelectionListSectionDescriptor[] = Object.freeze([]);
const NO_AGENT_SELECTIONS: readonly ExecutableParticipantSelectionV1[] = Object.freeze([]);
const noAgentChange = () => undefined;
/** The Agents tab adds Sessions, Bots and new agents, saved Roles and Presets included; people join through the participants sheet. */
const AGENTS_TAB_ADMISSIBLE = {
  who: ['role', 'preset', 'newAgent', 'session', 'bot'], machine: 'fixed', folder: 'fixed',
} as const satisfies ContextualStartAdmissibleSet;

export function resolveDiscussionOwnerTransferAvatar(
  actor: TranscriptAccountActor | null | undefined,
  accountId: string,
  scope: ServerAccountScope,
) {
  return resolveAccountActorAvatar({ serverId: scope.serverId, accountId }, actor, scope);
}

const styles = StyleSheet.create((theme) => ({
  body: { paddingBottom: theme.space.s4, minWidth: 0 },
  headerSlot: { paddingTop: theme.space.s8 },
  groupNote: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    flexShrink: 1,
    textAlign: 'right',
  },
  rowControls: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1, minWidth: 0 },
  // The pill gives way before the agent's name does; its menu says each policy in full.
  policyTrigger: { justifyContent: 'center', flexShrink: 1, minWidth: 0, maxWidth: 240 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  footerEnd: { marginLeft: 'auto' },
  footerWide: { flex: 1 },
  panel: { flex: 1, minHeight: 0, minWidth: 0 },
  panelBody: { flex: 1, minHeight: 0, minWidth: 0 },
  agentsContent: { paddingBottom: theme.space.s12 },
  agentsPicker: { paddingHorizontal: theme.space.s12, paddingTop: theme.space.s12 },
  agentsLeadNote: { alignItems: 'flex-start', paddingHorizontal: theme.space.s12, paddingTop: theme.space.s8 },
  resolutionBody: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s12,
    paddingBottom: theme.space.s4,
  },
  resolutionArchive: { marginTop: theme.space.s8 },
}));

/** A Task's comments are read by whoever may open the Task: its own sharing window says who, the roster can't. */
export type DiscussionShareRef =
  | (Readonly<{ kind: 'task' }> & Pick<TaskShareSheetProps, 'taskId' | 'ownerAccountId' | 'scope'>)
  | Readonly<{ kind: 'artifact'; artifactId: string }>
  | Readonly<{ kind: 'publicReview' }>;

/** What the roster says about this Discussion: who reads it, and who may answer. */
export type DiscussionRosterFacts = Readonly<{
  peopleCount: number;
  agentCount: number;
  /** The Team itself was invited, so everybody in it reads along. An invited Group is not the whole Team. */
  inherited: boolean;
  /** The owner is always in, so one person in a Discussion is you only when it is yours. */
  viewerIsOwner: boolean;
}>;

/** The faces of who is in this Discussion (lab T2-A header): people first, then each agent's mark. */
/** Deduplicate account ids in O(G) while keeping the viewer last, as in the roster. */
export function orderDiscussionRosterPeopleAccountIds(
  accountIds: readonly string[],
  viewerAccountId: string,
): string[] {
  const others: string[] = [];
  let viewerCount = 0;
  for (let i = 0; i < accountIds.length; i += 1) {
    const id = accountIds[i]!;
    if (id === viewerAccountId) viewerCount += 1;
    else others.push(id);
  }
  for (let i = 0; i < viewerCount; i += 1) others.push(viewerAccountId);
  return others;
}

export function collectDiscussionRosterPeopleAccountIds(
  ownerAccountId: string,
  grants: readonly Readonly<{ principal: Readonly<{ kind: string; accountId?: string }> }>[] | undefined,
  viewerAccountId: string,
): string[] {
  const seen = new Set<string>([ownerAccountId]);
  const others: string[] = [];
  let hasViewer = ownerAccountId === viewerAccountId;
  if (!hasViewer) others.push(ownerAccountId);
  if (grants) {
    for (let i = 0; i < grants.length; i += 1) {
      const principal = grants[i]!.principal;
      if (principal.kind !== 'account' || typeof principal.accountId !== 'string') continue;
      const accountId = principal.accountId;
      if (seen.has(accountId)) continue;
      seen.add(accountId);
      if (accountId === viewerAccountId) hasViewer = true;
      else others.push(accountId);
    }
  }
  if (hasViewer) others.push(viewerAccountId);
  return others;
}

const ROSTER_FACE_PX = 20;
const ROSTER_FACE_LIMIT = 6;
export const DiscussionRosterFaces = React.memo(function DiscussionRosterFaces(
  props: Readonly<{
    accountActors: ReadonlyMap<string, TranscriptAccountActor>;
    viewerAccountId: string;
    accessibilityLabel: string;
    /** The Discussion's Home, so a Session participant shows its own Agent's mark. */
    serverId: string;
  }> & (
    | Readonly<{ roster: DiscussionParticipantRoster; members?: undefined }>
    /** Who the Discussion's summary names, before its roster is read. */
    | Readonly<{ roster?: undefined; members: Readonly<{ accountIds: readonly string[]; sessionIds: readonly string[] }> }>
  ),
) {
  const { roster, members } = props;
  const isSessionVisible = useSessionRecordingVisibility();
  // A Session that loads after the roster still gives its Agent's mark.
  const sessionAddresses = React.useMemo(() => (roster ? roster.participants.map((participant) =>
    discussionParticipantSessionId(participant) ?? '') : members!.sessionIds)
    .map((sessionId) => ({ serverId: props.serverId, sessionId })), [members, props.serverId, roster]);
  const sessionAgentIds = useSessionDisplayNameProjections(sessionAddresses, useDiscussionSessionAgentIdProjection());
  const entries = React.useMemo(() => {
    const ordered = roster
      ? collectDiscussionRosterPeopleAccountIds(roster.ownerAccountId, roster.grants, props.viewerAccountId)
      : orderDiscussionRosterPeopleAccountIds(members!.accountIds, props.viewerAccountId);
    const faces: AvatarStackEntry[] = ordered.map((accountId) => {
      const avatar = resolveAccountActorAvatar({ serverId: props.serverId, accountId }, props.accountActors.get(accountId),
        { serverId: props.serverId, accountId: props.viewerAccountId });
      return { key: `account:${accountId}`,
        content: <Avatar id={avatar.id} imageUrl={avatar.imageUrl ?? null} size={ROSTER_FACE_PX} /> };
    });
    // Each agent wears its own Agent's mark, as its rows and answers do; one not yet born (or not on this
    // device) keeps the neutral kind glyph.
    const agentMarks = roster
      ? roster.participants.map((participant) => resolveDiscussionParticipantPresentation(participant, props.serverId, null, isSessionVisible))
      : members!.sessionIds.map((_, index) => ({ agentId: sessionAgentIds[index] ?? null, machineId: null, serverId: props.serverId }));
    const agents: AvatarStackEntry[] = agentMarks.map((mark, index) => ({
      key: `agent:${index}`,
      avatar: false,
      content: <View style={rosterFaceStyles.agentMark}>
        <ParticipantAgentMark {...mark} size={ICON_SIZE.xs} />
      </View>,
    }));
    return [...faces, ...agents].slice(0, ROSTER_FACE_LIMIT);
  }, [isSessionVisible, members, props.accountActors, props.serverId, props.viewerAccountId, roster, sessionAgentIds]);
  return <AvatarStack testID="session-discussion-roster-faces" size={ROSTER_FACE_PX} entries={entries} accessibilityLabel={props.accessibilityLabel} />;
});

/**
 * A participant's Agent mark (lab T2-S): its Session's Agent, or the Agent a model slot's launch names, through
 * the catalog owner; a participant whose Agent this device cannot see keeps the catalog's neutral mark.
 * `face`: it stands where a person's face would (who leads linked work, lab agents-at-work-1227 11-9), in a ringed
 * disc `size` across.
 */
export function ParticipantAgentMark(props: Readonly<{ agentId: string | null | undefined; machineId: string | null; serverId: string | null; size: number; face?: boolean }>) {
  const size = props.face ? Math.round(props.size * FACE_MARK_SHARE) : props.size;
  const mark = props.agentId
    ? <SessionAgentCatalogIdentityIcon agentId={props.agentId} machineId={props.machineId} serverId={props.serverId} size={size} />
    : <AgentIcon agentId={null} size={size} />;
  return props.face
    ? <View style={[rosterFaceStyles.face, { width: props.size, height: props.size, borderRadius: props.size / 2 }]}>{mark}</View>
    : mark;
}

/** An Agent's mark inside its face: it clears the ring as a person's initial does. */
const FACE_MARK_SHARE = 0.56;

const rosterFaceStyles = StyleSheet.create((theme) => ({
  agentMark: {
    width: ROSTER_FACE_PX + 4,
    height: ROSTER_FACE_PX + 4,
    borderRadius: (ROSTER_FACE_PX + 4) / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.surface.base,
  },
  face: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: theme.colors.edge.default,
    backgroundColor: theme.colors.surface.base,
  },
}));

export function summarizeDiscussionRoster(
  roster: DiscussionParticipantRoster,
  viewerAccountId: string | null,
): DiscussionRosterFacts {
  const invited = new Set<string>([roster.ownerAccountId]);
  let inherited = false;
  for (const grant of roster.grants) {
    if (grant.principal.kind === 'account')
      invited.add(grant.principal.accountId);
    else if (grant.principal.kind === 'team') inherited = true;
  }
  return {
    peopleCount: invited.size,
    agentCount: roster.participants.length,
    inherited,
    viewerIsOwner: roster.ownerAccountId === viewerAccountId,
  };
}

export function formatDiscussionRosterLine(
  facts: DiscussionRosterFacts,
): string {
  return facts.agentCount > 0
    ? t('session.collaboration.discussion.participants.peopleAndAgents', {
        people: facts.peopleCount,
        agents: facts.agentCount,
      })
    : t(facts.peopleCount === 1 && !facts.viewerIsOwner
        ? 'session.collaboration.pane.followersPeople' : 'session.collaboration.discussion.participants.people', {
        count: facts.peopleCount,
      });
}

const ANSWER_POLICIES = DiscussionAnswerPolicyV1Schema.options;

export type DiscussionParticipantManagement = ReturnType<
  typeof useDiscussionParticipantManagement
> & Readonly<{
  /** Inviting a Crew's members, one after the other; absent where nothing invites them. */
  crews?: Pick<ReturnType<typeof useInviteDraftDiscussionAgents>, 'inviteCrew' | 'queuedAgents'>
    /** Who answers what names nobody (null: no one); absent where this person can't choose. */
    & Readonly<{ defaultResponder?: string | null;
      /** Keeps that choice read while a list to invite from is open. */
      watchDefaultResponder?: () => () => void }>;
}>;
type RosterParticipant =
  DiscussionParticipantRoster['participants'][number];

/**
 * Who is in a Discussion (lab T2-S): the people who can read it, then the agents and how each answers,
 * and what the audience means. Opened from the header's people control; the roster is the Discussion's
 * own grants, never the source Session's readers. A manager changes how an agent answers, opens its
 * session or removes it from each agent's row; the owner's Leave first asks who keeps it.
 */
export const DiscussionParticipantsPopover = React.memo(
  function DiscussionParticipantsPopover(
    props: Readonly<{
      scope: ServerAccountScope;
      accountLifetime?: ServerAccountScopeLifetime;
      discussionId: string;
      discussionTitle: string;
      serverId: string;
      viewerAccountId: string;
      roster: DiscussionParticipantRoster | null;
      /** A roster write landed (an invitation from the search). */
      onChanged?: () => void;
      /** Captured-Home display facts; composition uses the shared Account byline presentation owner. */
      accountActors: ReadonlyMap<string, TranscriptAccountActor>;
      /** Accounts present in the Discussion right now (live presence). */
      presentAccountIds: ReadonlySet<string>;
      resolveAccountLabel: (accountId: string) => string | null;
      onLeave?: () => void;
      /** The participant writes (C's management owner); absent leaves the roster read-only. */
      management?: DiscussionParticipantManagement | null;
      /** Whether this viewer may change who answers here (manage access on an unarchived Discussion). */
      canManage?: boolean;
      /** The owner handed the Discussion over and left. */
      onLeft?: () => void;
      shareRef?: DiscussionShareRef | null;
    }>,
  ) {
    const { shareRef } = props;
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<View>(null);
    const management = props.management ?? null;
    const watchRoster = management?.watchRoster;
    React.useEffect(() => open ? watchRoster?.() : undefined, [open, watchRoster]);
    const resolving = management?.ownerLeave.kind === 'transfer_or_archive';
    const close = React.useCallback(() => {
      management?.cancelLeave();
      setOpen(false);
    }, [management]);
    const viewerIsOwner =
      props.roster !== null &&
      props.roster.ownerAccountId === props.viewerAccountId;
    const subtitle = props.roster && !shareRef
      ? `${props.discussionTitle} · ${formatDiscussionRosterLine(summarizeDiscussionRoster(props.roster, props.viewerAccountId))}`
      : props.discussionTitle;
    return (
      <>
        <View ref={anchorRef} collapsable={false}>
          <IconButton
            testID="discussion-participants-toggle"
            iconName="users"
            variant="plain"
            iconSize={ICON_SIZE.sm}
            size={34}
            accessibilityLabel={t(
              'session.collaboration.discussion.participants.title',
            )}
            tooltip={t('session.collaboration.discussion.participants.title')}
            tooltipHidden={open}
            expanded={open}
            hasPopup="dialog"
            onPress={(event) => {
              if (shareRef?.kind === 'task') showTaskShareSheet({ ...shareRef, anchor: resolvePressTriggerAnchor(event) });
              else if (open) close();
              else setOpen(true);
            }}
          />
        </View>
        {open ? (
          <Popover
            open={open}
            anchorRef={anchorRef}
            placement="bottom"
            gap={6}
            maxHeightCap={720}
            maxWidthCap={480}
            onRequestClose={close}
            backdrop={{ enabled: false }}
            portal={MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS}
          >
            {({ maxHeight }) => (
              <FloatingOverlay
                maxHeight={maxHeight}
                surfaceChrome="theme"
                // The sheet's title and its Leave/Done stay put while a long roster scrolls.
                header={<View style={styles.headerSlot}>
                    <DiscussionSheetHeader
                      icon={resolving ? 'sign-out' : 'users'}
                      title={
                        resolving
                          ? t('session.collaboration.discussion.manage.leaveTitle')
                          : t('session.collaboration.discussion.participants.title')
                      }
                      subtitle={subtitle}
                    />
                </View>}
                footer={<View style={styles.footer}>
                    {resolving ? (
                      <View style={styles.footerEnd}>
                        <RoundButton
                          testID="discussion-participants-cancel-leave"
                          size="small"
                          display="secondary"
                          title={t('common.cancel')}
                          disabled={
                            management?.ownerLeave.kind ===
                              'transfer_or_archive' &&
                            !management.ownerLeave.canCancel
                          }
                          onPress={() => management?.cancelLeave()}
                        />
                      </View>
                    ) : (
                      <>
                        {props.onLeave && props.roster ? (
                          <RoundButton
                            testID="discussion-participants-leave"
                            size="small"
                            display="secondary"
                            title={t(
                              'session.collaboration.discussion.participants.leave',
                            )}
                            onPress={() => {
                              // The owner first chooses who keeps it, here in the same sheet.
                              if (!viewerIsOwner) setOpen(false);
                              props.onLeave?.();
                            }}
                          />
                        ) : null}
                        <View style={styles.footerEnd}>
                          <RoundButton
                            testID="discussion-participants-done"
                            size="small"
                            title={t('common.done')}
                            onPress={close}
                          />
                        </View>
                      </>
                    )}
                  </View>}
              >
                <View
                  testID="discussion-participants-panel"
                  style={styles.body}
                >
                  {resolving && management && props.roster ? (
                    <DiscussionOwnerLeaveResolution
                      management={management}
                      accountActors={props.accountActors}
                      scope={props.scope}
                      resolveAccountLabel={props.resolveAccountLabel}
                      onLeft={() => {
                        setOpen(false);
                        props.onLeft?.();
                      }}
                    />
                  ) : props.roster ? (
                    <DiscussionRosterWithAgents
                      shareRef={shareRef}
                      scope={props.scope}
                      {...(props.accountLifetime ? { accountLifetime: props.accountLifetime } : {})}
                      discussionId={props.discussionId}
                      discussionTitle={props.discussionTitle}
                      serverId={props.serverId}
                      viewerAccountId={props.viewerAccountId}
                      roster={props.roster}
                      presentAccountIds={props.presentAccountIds}
                      management={management}
                      canManage={props.canManage === true && management !== null}
                      {...(props.onChanged ? { onChanged: props.onChanged } : {})}
                      onRequestClose={close}
                    />
                  ) : (
                    <DiscussionRosterPending management={management} />
                  )}
                  {management ? (
                    <DiscussionParticipantOperationLine
                      management={management}
                      serverId={props.serverId}
                    />
                  ) : null}
                </View>
              </FloatingOverlay>
            )}
          </Popover>
        ) : null}
      </>
    );
  },
);

/** The owner's Leave: hand the Discussion to someone already here, or archive it. Cancel keeps all. */
function DiscussionOwnerLeaveResolution(
  props: Readonly<{
    management: DiscussionParticipantManagement;
    accountActors: ReadonlyMap<string, TranscriptAccountActor>;
    scope: ServerAccountScope;
    resolveAccountLabel: (accountId: string) => string | null;
    onLeft: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const { management } = props;
  const resolution = management.ownerLeave;
  if (resolution.kind !== 'transfer_or_archive') return null;
  const busy = management.operation.kind === 'working';
  return (
    <View testID="discussion-owner-leave">
      <Text style={styles.resolutionBody}>
        {t('session.collaboration.discussion.manage.leaveBody')}
      </Text>
      <CollectionListGroupLabel
        title={t('session.collaboration.discussion.manage.transferGroup')}
        presentation="menu"
      />
      {resolution.transferCandidates.length === 0 ? (
        <EmptyState
          layout="line"
          lineDensity="menu"
          title={t('session.collaboration.discussion.manage.noTransferCandidates')}
        />
      ) : (
        resolution.transferCandidates.map((candidate) => {
          const avatar = resolveDiscussionOwnerTransferAvatar(
            props.accountActors.get(candidate.accountId),
            candidate.accountId,
            props.scope,
          );
          return (
            <Item
              key={candidate.accountId}
              testID={`discussion-owner-transfer-${candidate.accountId}`}
              density="compact"
              showChevron={false}
              showDivider={false}
              disabled={busy}
              leftElement={<Avatar id={avatar.id} imageUrl={avatar.imageUrl} size={AVATAR_PX} />}
              title={
                props.resolveAccountLabel(candidate.accountId) ??
                t('session.collaboration.unnamed')
              }
              subtitle={t('session.collaboration.discussion.manage.transferSubtitle')}
              onPress={() => {
                void management
                  .transferAndLeave(candidate.accountId)
                  .then((outcome) => {
                    if (outcome?.kind === 'succeeded') props.onLeft();
                  });
              }}
            />
          );
        })
      )}
      {resolution.canArchive ? (
        <View style={styles.resolutionArchive}>
          <Item
            testID="discussion-owner-archive-instead"
            density="compact"
            showChevron={false}
            showDivider={false}
            disabled={busy}
            leftElement={
              <Icon
                name="archive"
                size={ICON_SIZE.md}
                color={theme.colors.text.secondary}
              />
            }
            title={t('session.collaboration.discussion.manage.archiveInstead')}
            subtitle={t(
              'session.collaboration.discussion.manage.archiveInsteadBody',
            )}
            onPress={() => {
              void management.archiveInsteadOfLeave();
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The roster inside the one share sheet (lab T2-S): the search invites, "Who has access" lists the
 * people with their live presence, then the agents that answer here, each with its answer policy as
 * a pill, then the models started for this Discussion with where their session stands.
 */
/**
 * The roster's agents, as the participants sheet and the Discussion's Agents tab both list them: the
 * Sessions taking part, then the models started here, each with its answer policy menu when the viewer
 * manages the Discussion.
 */
function useDiscussionRosterAgentSections(
  props: Readonly<{
    serverId: string;
    roster: DiscussionParticipantRoster;
    management: DiscussionParticipantManagement | null;
    canManage: boolean;
    accountLifetime?: ServerAccountScopeLifetime;
  }>,
): readonly SelectionListSectionDescriptor[] {
  const { theme } = useUnistyles();
  // A phone and the page's side pane have no room beside the heading for the note.
  const surfaceSize = useSurfaceStateSize();
  const phone = surfaceSize === 'phone' || surfaceSize === 'pane';
  const { roster, management } = props;
  const manager = props.canManage ? management : null;
  const agentSessions = React.useMemo(
    () =>
      roster.participants.map((participant) => ({
        serverId: props.serverId,
        sessionId: discussionParticipantSessionId(participant) ?? '',
      })),
    [props.serverId, roster.participants],
  );
  const agentTitles = useSessionDisplayTitles(agentSessions);
  const agentIds = useSessionDisplayNameProjections(agentSessions, useDiscussionSessionAgentIdProjection());
  const isSessionVisible = useSessionRecordingVisibility();
  const crewGroups = useDiscussionCrewGroups(roster, props.accountLifetime?.scope);
  const namesMachine = roster.participants.some(participant => 'launch' in participant);
  const machines = useMachineListForServer(props.serverId, namesMachine) ?? NO_MACHINES;
  const modelViews = management?.modelParticipants;
  // This Account's own mutes, read once for the roster (CR3); unknown until its owner has read them.
  const mutedScopes = useActivityPersonalSessionMembership().accountDeliveryMutesByServerId?.[props.serverId]?.scopes ?? null;
  const accountLifetime = props.accountLifetime;
  const afterAccess = React.useMemo<readonly SelectionListSectionDescriptor[]>(() => {
    const agents: SelectionListOption[] = [];
    const started: SelectionListOption[] = [];
    const byCrew = new Map<string, SelectionListOption[]>();
    const modelViewBySlotId = modelViews && modelViews.length > 0
      ? new Map(modelViews.map((row) => [row.participantSlotId, row]))
      : null;
    const machineById = machines.length > 0
      ? new Map(machines.map((entry) => [entry.id, entry]))
      : null;
    const presentations = resolveDiscussionParticipantPresentations(roster.participants, props.serverId, agentTitles, isSessionVisible);
    roster.participants.forEach((participant, index) => {
      const testID = `discussion-agent-participant-${index}`;
      const sessionId = agentSessions[index]?.sessionId || null;
      const presentation = presentations[index]!;
      const { label, details, privateSession } = presentation;
      const policy = answerPolicyLabel(participant.answerPolicy);
      if ('sessionId' in participant) {
        const slotId = participant.participant.participantSlotId;
        const view = modelViewBySlotId?.get(slotId) ?? null;
        const launch = 'launch' in participant ? participant.launch : null;
        const machineId = presentation.machineId;
        // Said inside a sentence: a machine still loading reads "this machine", never "Loading…".
        const shownMachine = view?.display.machineLabel;
        const machine = shownMachine && shownMachine !== t('common.loading')
          ? shownMachine
          : machineId ? getMachineSentenceName(machineById?.get(machineId) ?? { id: machineId, absence: 'unlisted' }) : null;
        const birth = sessionId ? 'started' : view?.birth.kind ?? 'unknown';
        const state =
          machine === null ? birth === 'reserved' || (birth === 'unknown' && !sessionId)
            ? t('session.collaboration.discussion.controls.crewNotStarted') : null
            : birth === 'started'
            ? t('session.collaboration.discussion.manage.modelSessionOn', { machine })
            : birth === 'starting'
              ? t('session.collaboration.discussion.manage.modelStartingOn', { machine })
              : birth === 'failed'
                ? t('session.collaboration.discussion.manage.modelFailedOn', { machine })
                : t('session.collaboration.discussion.manage.modelNotStartedOn', { machine });
        const failure = !sessionId && !privateSession && view?.birth.kind === 'failed' ? view.birth : null;
        const failureMessage = failure?.sessionStart
          ? resolveSessionSpawnNewResultFailureMessage(failure.sessionStart)
          : failure && resolveSessionSpawnNewActionFailureMessage({
            ok: false, errorCode: failure.errorCode, error: failure.errorCode,
          });
        // Try again leads only after a failure seen here; an unstarted slot starts again from its menu.
        const canRetry = launch !== null && manager !== null && !sessionId && birth === 'failed' && view?.canRetry === true;
        const retry = () => {
          if (!launch) return;
          void manager?.inviteExecutable(
            { kind: 'model', launch },
            { participantSlotId: slotId, answerPolicy: participant.answerPolicy, startNow: true },
          );
        };
        // Only the person who invited a Crew's member knows its Crew; anybody else reads it with the other agents.
        const crewId = 'launch' in participant && isDiscussionCrewParticipantLaunch(participant.launch) ? participant.launch.crewId : null;
        const group = crewId !== null && crewGroups.has(crewId) ? byCrew.get(crewId) ?? [] : started;
        if (crewId !== null && group !== started) byCrew.set(crewId, group);
        group.push({
          id: `model:${slotId}`,
          testID,
          label,
          subtitle: [...details, privateSession ? null : state, failureMessage, manager ? null : policy].filter(Boolean).join(' · '),
          loading: birth === 'starting',
          icon: () => <ParticipantAgentMark {...presentation} size={ICON_SIZE.md} />,
          ...(manager || sessionId
            ? {
                rightAccessoryOutsidePressable: true,
                rightAccessory: () => (
                  <View style={styles.rowControls}>
                    {canRetry ? (
                      <ShareRowAction useHost={useShareGrantRowPresentation}
                        testID={`${testID}:retry`}
                        label={t('session.collaboration.discussion.retry')}
                        onPress={retry}
                        disabled={manager.operation.kind === 'working'}
                      />
                    ) : null}
                    <DiscussionAgentMenu
                      testID={testID}
                      participant={participant}
                      title={label}
                      sessionId={sessionId}
                      serverId={props.serverId}
                      management={manager}
                      muted={sessionId ? isDiscussionParticipantMuted(mutedScopes, sessionId) : null}
                      {...(accountLifetime ? { accountLifetime } : {})}
                    />
                  </View>
                ),
              }
            : {}),
        });
        return;
      }
      agents.push({
        id: `session:${sessionId ?? index}`,
        testID,
        label,
        subtitle: [...details, manager ? null : policy].filter(Boolean).join(' · '),
        icon: () => <ParticipantAgentMark {...presentation} size={ICON_SIZE.md} />,
        ...(manager || sessionId
          ? {
              rightAccessoryOutsidePressable: true,
              rightAccessory: () => (
                <DiscussionAgentMenu
                  testID={testID}
                  participant={participant}
                  title={label}
                  sessionId={sessionId}
                  serverId={props.serverId}
                  management={manager}
                  muted={sessionId ? isDiscussionParticipantMuted(mutedScopes, sessionId) : null}
                  {...(accountLifetime ? { accountLifetime } : {})}
                />
              ),
            }
          : {}),
      });
    });
    const sections: SelectionListSectionDescriptor[] = [];
    if (agents.length > 0 || (started.length === 0 && byCrew.size === 0))
      sections.push({
        kind: 'static',
        id: 'agents',
        title: t('session.collaboration.discussion.participants.agentsGroup'),
        // A phone has no room beside the heading, so it keeps the count; a desktop shows the note there
        // instead (lab T2-S), since the header already says how many agents.
        ...(agents.length && phone ? { count: agents.length } : {}),
        ...(phone ? {} : { rightAccessory: () => <Text style={styles.groupNote} numberOfLines={1}>{t('session.collaboration.discussion.participants.agentsNote')}</Text> }),
        options: agents,
        ...(agents.length === 0 ? { resultHint: t('session.collaboration.discussion.participants.noAgents') } : {}),
      });
    for (const [crewId, options] of byCrew) {
      const crew = crewGroups.get(crewId)!;
      sections.push({
        kind: 'static',
        id: `crew:${crewId}`,
        title: t('session.collaboration.discussion.controls.crewAgentsGroup', { name: crew.name }),
        titleLeading: crew.mark,
        note: t('session.collaboration.discussion.controls.crewKeeps'),
        options,
      });
    }
    if (started.length > 0)
      sections.push({
        kind: 'static',
        id: 'started',
        title: t('session.collaboration.discussion.manage.startedGroup'),
        options: started,
      });
    return sections;
  }, [accountLifetime, agentIds, agentSessions, agentTitles, crewGroups, isSessionVisible, machines, manager, modelViews, mutedScopes, phone, props.serverId, roster.participants, theme]);
  return afterAccess;
}

type DiscussionRosterProps = Readonly<{
  shareRef?: DiscussionShareRef | null;
  scope: ServerAccountScope;
  accountLifetime?: ServerAccountScopeLifetime;
  discussionId: string;
  discussionTitle: string;
  viewerAccountId: string;
  roster: DiscussionParticipantRoster;
  presentAccountIds: ReadonlySet<string>;
  management: DiscussionParticipantManagement | null;
  onChanged?: () => void;
  onRequestClose: () => void;
  /** A pane's measured height for the roster's own scroll. */
  maxHeight?: number;
}>;

/** The header's open roster includes the agents alongside people and access. */
function DiscussionRosterWithAgents(props: DiscussionRosterProps & Readonly<{ serverId: string; canManage: boolean }>) {
  const afterAccess = useDiscussionRosterAgentSections(props);
  return <DiscussionRoster {...props} management={props.canManage ? props.management : null} afterAccess={afterAccess} />;
}

function readDiscussionAnchorHeader(artifact: Extract<DecryptedArtifact, { isDecrypted: true }>) {
  return artifact;
}

function DiscussionRoster(
  props: DiscussionRosterProps & Readonly<{ afterAccess?: readonly SelectionListSectionDescriptor[]; peopleOnly?: boolean }>,
) {
  const { roster, shareRef, scope } = props;
  const facts = summarizeDiscussionRoster(roster, scope.accountId);
  const artifactId = shareRef?.kind === 'artifact' ? shareRef.artifactId : null;
  const artifactIds = React.useMemo(() => artifactId ? [artifactId] : [], [artifactId]);
  const artifact = useArtifactHeaderProjections(scope, artifactIds, readDiscussionAnchorHeader, true, undefined, props.accountLifetime)[0];
  const afterAccess = React.useMemo<readonly SelectionListSectionDescriptor[]>(() => {
    const sections = props.afterAccess ?? NO_SECTIONS;
    if (!artifactId || artifact?.id !== artifactId) return sections;
    const header = artifact.rawHeader ?? artifact.header;
    const source = {
      artifactId, kind: typeof header?.kind === 'string' ? header.kind : null,
      name: artifact.title || t('artifacts.untitled'), linkPath: artifactViewRoute(artifactId),
      sealed: artifact.storageMode === 'e2ee',
      ...(artifact.bodyVersion === undefined ? {} : {
        revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
      }),
    };
    return [{
      id: 'item-sharing',
      kind: 'static',
      options: [{
        id: 'item-sharing',
        testID: 'discussion-item-sharing',
        label: t('shareSheet.documents.shareTitle', { name: source.name }),
        onSelect: () => showDocumentShareSheet({
          ...source, scope, ...(source.kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? { readDesignAlbum: true } : {}),
        }),
      }],
    }, ...sections];
  }, [artifact, artifactId, props.afterAccess, scope]);
  const note = shareRef?.kind === 'artifact' ? t('shareSheet.documents.summary.commentReaders')
    : shareRef?.kind === 'publicReview' ? t('shareSheet.documents.summary.reviewReaders')
    : t(facts.inherited ? 'session.collaboration.discussion.participants.inheritedNote'
        : 'session.collaboration.discussion.participants.privateNote');
  const principalTags = React.useCallback(
    (principal: SharePrincipalPresentation) =>
      principal.ref.kind === 'account' &&
      principal.ref.accountId !== props.viewerAccountId &&
      props.presentAccountIds.has(principal.ref.accountId)
        ? [t('session.collaboration.discussion.participants.hereNow')]
        : [],
    [props.presentAccountIds, props.viewerAccountId],
  );
  return (
    <DiscussionParticipantsSheet
      scope={props.scope}
      {...(props.accountLifetime ? { accountLifetime: props.accountLifetime } : {})}
      discussionId={props.discussionId}
      discussionTitle={props.discussionTitle}
      roster={roster}
      management={props.management}
      afterAccess={afterAccess}
      principalTags={principalTags}
      notes={[note]}
      {...(props.peopleOnly ? { peopleOnly: true } : {})}
      {...(props.onChanged ? { onChanged: props.onChanged } : {})}
      onRequestClose={props.onRequestClose}
      {...(props.maxHeight === undefined ? {} : { maxHeight: props.maxHeight })}
    />
  );
}

const REMOVE_ID = 'remove';
const OPEN_ID = 'open';
const RESTART_ID = 'restart';
const FOLLOW_ID = 'follow';
const MUTE_ID = 'mute';

/**
 * One agent's row menu (lab T2-S, P2). For whoever manages the Discussion it opens from the answer
 * policy pill and leads with the four policies; for everyone else it is the row's ⋯. Then, in order:
 * Follow… (the shared Follow editor for that Session), Mute its messages (this Account's exact
 * sender mute, with Undo), Open its session, Start it again and Remove. Removing a model started for
 * this Discussion archives that session; removing an existing session only detaches it.
 */
function DiscussionAgentMenu(
  props: Readonly<{
    testID: string;
    participant: RosterParticipant;
    title: string;
    sessionId: string | null;
    serverId: string;
    management: DiscussionParticipantManagement | null;
    /** Whether this Account mutes the Session's messages; null while its mutes are not known. */
    muted: boolean | null;
    accountLifetime?: ServerAccountScopeLifetime;
  }>,
) {
  const { theme } = useUnistyles();
  // A phone row keeps only a short value and its chevron beside the name (lab T2-Sp); a bordered field
  // there squeezed the agent's own subtitle to a few letters.
  const phone = useSurfaceStateSize() === 'phone';
  const navigateToSession = useNavigateToSession();
  const [open, setOpen] = React.useState(false);
  const { participant, management } = props;
  const model = participant.participant.kind === 'model';
  const policy = answerPolicyLabel(participant.answerPolicy);
  const busy = management?.operation.kind === 'working';
  const follow = useAccountSessionFollowEditorHost({
    serverId: props.sessionId ? props.serverId : null,
    sessionId: props.sessionId ?? '',
  });
  // Not read yet shows Mute: muting twice changes nothing.
  const muted = props.muted ?? false;
  const changeMute = React.useCallback(function change(next: boolean) {
    const sessionId = props.sessionId;
    if (!sessionId) return;
    const key = `discussion-participant-mute:${sessionId}`;
    void setDiscussionParticipantMuted({ sessionId, muted: next, ...(props.accountLifetime ? { accountLifetime: props.accountLifetime } : {}) })
      .then((changed) => {
        if (!changed) {
          publishPresentationNotice({ key, severity: 'error', message: t('session.collaboration.discussion.manage.muteFailed') });
          return;
        }
        publishPresentationNotice({
          key,
          severity: 'info',
          message: t(next ? 'session.collaboration.discussion.manage.mutedNotice' : 'session.collaboration.discussion.manage.unmutedNotice', { name: props.title }),
          emphasis: props.title,
          // Undo is the exact inverse: the same sender scope, removed.
          ...(next ? { undo: { label: t('common.undo'), run: () => change(false) } } : {}),
        });
      });
  }, [props.accountLifetime, props.sessionId, props.title]);
  const items = React.useMemo(() => {
    const policies = management ? ANSWER_POLICIES.map((value) => ({
      id: value,
      testID: `${props.testID}:policy:${value}`,
      title: answerPolicyLabel(value),
      subtitle: answerPolicyDescription(value),
      checked: value === participant.answerPolicy,
      category: t('session.collaboration.discussion.manage.answersGroup'),
    })) : [];
    // A model whose session never started keeps its slot; starting again reuses that slot.
    const unstarted = model && !props.sessionId;
    const category = t('session.collaboration.discussion.manage.operationsGroup');
    const iconColor = theme.colors.text.secondary;
    const operations = [
      ...(props.sessionId && follow.enabled
        ? [{
            id: FOLLOW_ID,
            testID: `${props.testID}:follow`,
            title: t('session.collaboration.discussion.manage.followParticipant'),
            icon: <Icon name="bell" size={ICON_SIZE.sm} color={iconColor} />,
            category,
          }]
        : []),
      ...(props.sessionId
        ? [{
            id: MUTE_ID,
            testID: `${props.testID}:mute`,
            title: muted
              ? t('session.collaboration.discussion.manage.unmuteParticipant')
              : t('session.collaboration.discussion.manage.muteParticipant'),
            icon: <Icon name="bell-slash" size={ICON_SIZE.sm} color={iconColor} />,
            category,
          }]
        : []),
      ...(props.sessionId
        ? [{
            id: OPEN_ID,
            testID: `${props.testID}:open`,
            title: t('session.collaboration.discussion.manage.openSession'),
            icon: <Icon name="arrow-square-out" size={ICON_SIZE.sm} color={iconColor} />,
            category,
          }]
        : []),
      ...(management && unstarted && 'sessionId' in participant && canRequestDiscussionModelParticipantStart(participant)
        ? [{
            id: RESTART_ID,
            testID: `${props.testID}:restart`,
            // A Crew's member may never have started: it waits for its first question.
            ...(participant.crewInvitation || ('launch' in participant && isDiscussionCrewParticipantLaunch(participant.launch))
              ? { title: t('session.collaboration.discussion.controls.crewStartNow') }
              : { title: t('session.collaboration.discussion.manage.startAgain'),
                  subtitle: t('session.collaboration.discussion.manage.startAgainBody') }),
            icon: <Icon name="arrow-clockwise" size={ICON_SIZE.sm} color={iconColor} />,
            category,
          }]
        : []),
      ...(management
        ? [{
            id: REMOVE_ID,
            testID: `${props.testID}:remove`,
            // Only a model whose session started has a session to archive.
            title: model && !unstarted
              ? t('session.collaboration.discussion.manage.removeModel')
              : t('session.collaboration.discussion.manage.removeSession'),
            ...(unstarted
              ? {}
              : { subtitle: model
                  ? t('session.collaboration.discussion.manage.removeModelBody')
                  : t('session.collaboration.discussion.manage.removeSessionBody') }),
            destructive: true,
            category,
          }]
        : []),
    ];
    return [...policies, ...operations];
  }, [follow.enabled, management, model, muted, participant, props.sessionId, props.testID, theme.colors.text.secondary]);
  return (
    <View ref={follow.anchorRef} collapsable={false}>
    <DropdownMenu
      testID={`${props.testID}:menu`}
      open={open}
      onOpenChange={setOpen}
      items={items}
      {...(management ? { selectedId: participant.answerPolicy } : {})}
      separateCategories
      placement="bottom"
      popoverAnchorAlign="end"
      gap={4}
      maxWidthCap={360}
      matchTriggerWidth={false}
      popoverAccessibilityLabel={props.title}
      onSelect={(id) => {
        setOpen(false);
        if (id === OPEN_ID) {
          // The agent's own session, on this Discussion's Home.
          if (props.sessionId) void navigateToSession(props.sessionId, { serverId: props.serverId });
          return;
        }
        if (id === FOLLOW_ID) {
          if (props.sessionId) follow.openEditor({ address: { serverId: props.serverId, sessionId: props.sessionId } });
          return;
        }
        if (id === MUTE_ID) {
          changeMute(!muted);
          return;
        }
        if (!management) return;
        if (id === REMOVE_ID) {
          void management.remove(participant.participant);
          return;
        }
        if (id === RESTART_ID) {
          if ('launch' in participant) {
            void management.inviteExecutable(
              { kind: 'model', launch: participant.launch },
              { participantSlotId: participant.participant.participantSlotId, answerPolicy: participant.answerPolicy, startNow: true },
            );
          } else if ('launchUnavailable' in participant && participant.launchUnavailable) {
            publishPresentationNotice({
              key: `discussion-participant-start:${participant.participant.participantSlotId}`,
              severity: 'error',
              message: discussionFailureLabel('discussion_participant_launch_unavailable'),
            });
          }
          return;
        }
        const next = ANSWER_POLICIES.find((value) => value === id);
        if (next && next !== participant.answerPolicy) void management.setPolicy(participant.participant, next);
      }}
      trigger={({ toggle }) => management ? (
        <HappierPressable
          testID={props.testID}
          onPress={toggle}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`${props.title}: ${policy}`}
          accessibilityHint={t('session.collaboration.discussion.manage.rowHint')}
          expanded={open}
          hasPopup="menu"
          style={styles.policyTrigger}
        >
          {renderDropdownItemTriggerRightElement({
            detail: policy,
            open,
            detailColor: theme.colors.text.secondary,
            chevronColor: theme.colors.text.secondary,
            ...(phone ? {} : { field: resolveFieldBoxColors(theme), fieldSpan: 'intrinsic' as const }),
            detailDensity: 'compact',
          })}
        </HappierPressable>
      ) : (
        <IconButton
          testID={`${props.testID}:more`}
          size={28}
          variant="plain"
          icon={<Icon name="dots-three" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
          accessibilityLabel={`${t('common.moreActions')}, ${props.title}`}
          accessibilityHint={t('common.moreActionsHint')}
          onPress={toggle}
        />
      )}
    />
    {follow.editor}
    </View>
  );
}

/** Who is here isn't known yet: being read, or the read failed and says so with its repeat. */
function DiscussionRosterPending(props: Readonly<{ management: Pick<DiscussionParticipantManagement, 'status' | 'refresh'> | null }>) {
  const { management } = props;
  return management?.status === 'error'
    ? <SurfaceStateCard testID="discussion-roster-failed" size="line" kind="error" title={t('session.collaboration.discussion.controls.peopleFailed')}
        action={{ testID: 'discussion-roster-retry', label: t('session.collaboration.discussion.retry'), onPress: () => { void management.refresh(); } }} />
    : <EmptyState layout="line" lineLoading title={t('session.collaboration.discussion.participants.loading')} />;
}

/**
 * The Discussion page's People tab: the same roster sheet as the header's popover, people only
 * (agents have their own tab, Invite is the header's), with Leave at its foot. The owner's Leave resolves here too.
 */
export function DiscussionParticipantsPanel(
  props: Readonly<{
    scope: ServerAccountScope;
    accountLifetime?: ServerAccountScopeLifetime;
    discussionId: string;
    discussionTitle: string;
    viewerAccountId: string;
    roster: DiscussionParticipantRoster | null;
    onChanged?: () => void;
    accountActors: ReadonlyMap<string, TranscriptAccountActor>;
    presentAccountIds: ReadonlySet<string>;
    resolveAccountLabel: (accountId: string) => string | null;
    onLeave?: () => void;
    management?: DiscussionParticipantManagement | null;
    onLeft?: () => void;
    shareRef?: DiscussionShareRef | null;
  }>,
) {
  const management = props.management ?? null;
  const watchRoster = management?.watchRoster;
  React.useEffect(() => watchRoster?.(), [watchRoster]);
  const resolving = management?.ownerLeave.kind === 'transfer_or_archive';
  const phone = useSurfaceStateSize() === 'phone';
  const [bodyHeight, setBodyHeight] = React.useState<number | null>(null);
  return (
    <View testID="discussion-participants-tab" style={styles.panel}>
      <View style={styles.panelBody} onLayout={(event) => {
        // The roster's list owns the scroll; it needs the pane's height to stop at the foot (Leave, phone bar).
        const height = Math.floor(event.nativeEvent.layout.height);
        setBodyHeight(current => current === height ? current : height);
      }}>
        {resolving && management && props.roster ? (
          <DiscussionOwnerLeaveResolution
            management={management}
            accountActors={props.accountActors}
            scope={props.scope}
            resolveAccountLabel={props.resolveAccountLabel}
            onLeft={() => props.onLeft?.()}
          />
        ) : props.shareRef?.kind === 'task' ? (
          <TaskShareSheet {...props.shareRef} presentation="inline" {...(bodyHeight === null ? {} : { maxHeight: bodyHeight })} />
        ) : props.roster ? (
          <DiscussionRoster
            shareRef={props.shareRef}
            scope={props.scope}
            {...(props.accountLifetime ? { accountLifetime: props.accountLifetime } : {})}
            discussionId={props.discussionId}
            discussionTitle={props.discussionTitle}
            viewerAccountId={props.viewerAccountId}
            roster={props.roster}
            presentAccountIds={props.presentAccountIds}
            // Who is in, only: the header's Invite adds people, the Agents tab agents.
            peopleOnly
            management={null}
            {...(props.onChanged ? { onChanged: props.onChanged } : {})}
            onRequestClose={() => undefined}
            {...(bodyHeight === null ? {} : { maxHeight: bodyHeight })}
          />
        ) : (
          <DiscussionRosterPending management={management} />
        )}
      </View>
      {management ? <DiscussionParticipantOperationLine management={management} serverId={props.scope.serverId} /> : null}
      {props.onLeave && props.roster ? (
        <View style={styles.footer}>
          {resolving ? (
            <View style={styles.footerEnd}>
              <RoundButton testID="discussion-participants-cancel-leave" size="small" display="secondary" title={t('common.cancel')}
                disabled={management?.ownerLeave.kind === 'transfer_or_archive' && !management.ownerLeave.canCancel}
                onPress={() => management?.cancelLeave()} />
            </View>
          ) : (
            <RoundButton testID="discussion-participants-leave" size={phone ? 'normal' : 'small'} display="secondary" {...(phone ? { style: styles.footerWide } : {})}
              title={t('session.collaboration.discussion.participants.leave')} onPress={() => props.onLeave?.()} />
          )}
        </View>
      ) : null}
    </View>
  );
}

/**
 * The Discussion page's Agents tab: who answers here (Sessions, then models started here) with each one's
 * answer policy, and, for whoever manages it, the viewer's Sessions and models to add.
 */
export function DiscussionAgentsPanel(
  props: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    serverId: string;
    roster: DiscussionParticipantRoster | null;
    management: DiscussionParticipantManagement | null;
    canManage: boolean;
  }>,
) {
  const watchRoster = props.management?.watchRoster;
  React.useEffect(() => watchRoster?.(), [watchRoster]);
  if (!props.roster) {
    return <View testID="discussion-agents-tab" style={styles.panel}>
      <DiscussionRosterPending management={props.management} />
    </View>;
  }
  return <DiscussionAgentsList {...props} roster={props.roster} />;
}

function DiscussionAgentsList(
  props: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    serverId: string;
    roster: DiscussionParticipantRoster;
    management: DiscussionParticipantManagement | null;
    canManage: boolean;
  }>,
) {
  const manager = props.canManage ? props.management : null;
  const current = useDiscussionRosterAgentSections(props);
  const inviteExecutable = manager?.inviteExecutable;
  const onChoose = React.useCallback((selection: AuthoredExecutableParticipantSelectionV1) => {
    void inviteExecutable?.(selection);
  }, [inviteExecutable]);
  // Who answers here is the roster; who can be added is chosen in the one shared Who picker under it.
  const source = useContextualStartParticipantSource({ accountLifetime: props.accountLifetime, enabled: manager !== null,
    roster: props.roster, busy: manager?.operation.kind === 'working',
    sessionsContext: t('session.collaboration.discussion.manage.sessionCandidate'), onChoose, startAs: DISCUSSION_AGENT_START_AS,
    selected: NO_AGENT_SELECTIONS, onReplace: noAgentChange, question: '', onQuestionChange: noAgentChange,
    showWhere: false, onProject: noAgentChange });
  const picker = useContextualStartComposer({ ...source, question: undefined }, AGENTS_TAB_ADMISSIBLE);
  // The tab's own title already says Agents: its roster group goes untitled here, as one list under it, and the
  // note the roster gives that group's heading (where the heading has room for it) leads the list instead.
  const agentsSection = current.find(section => section.kind === 'static' && section.id === 'agents');
  const rootStep = React.useMemo(() => ({ id: 'root', sections: current.map(section => section.kind === 'static' && section.id === 'agents'
    ? { ...section, title: undefined, rightAccessory: undefined, count: undefined } : section) }), [current]);
  return (
    <View testID="discussion-agents-tab" style={styles.panel}>
      <ScrollView style={styles.panelBody} contentContainerStyle={styles.agentsContent} keyboardShouldPersistTaps="handled">
        {agentsSection?.rightAccessory ? <View style={styles.agentsLeadNote}>{renderSelectionListAccessory(agentsSection.rightAccessory)}</View> : null}
        <SelectionList
          testID="discussion-agents-list"
          rootStep={rootStep}
          listAccessibilityLabel={t('session.collaboration.discussion.participants.agentsGroup')}
          onSelect={() => undefined}
          onRequestClose={() => undefined}
          optionsHostInlineControls
          selectionMark="none"
          surface="none"
          disableTransitions
        />
        {manager ? <View style={styles.agentsPicker}>
          <ContextualStartComposerBody model={picker} form="short" whoLabel={t('session.collaboration.discussion.invite.button')} />
        </View> : null}
      </ScrollView>
      {props.management ? <DiscussionParticipantOperationLine management={props.management} serverId={props.serverId} /> : null}
    </View>
  );
}

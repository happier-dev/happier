import type { ResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { AuthoredExecutableParticipantSelectionV1, ExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import type { SessionMessageAccountActorV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { classifyAccountActorLabelV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';

import { sessionAccessSubjectKey } from '@/components/sessions/access/projectSessionAccessEditorSnapshot';
import { useSessionAccessDirectory } from '@/components/sessions/access/useSessionAccessDirectory';
import { ShareSheet } from '@happier-dev/plugin-ui/components';
import { discussionGrantLevel } from '@/components/sharing/resourceGrantLevels';
import { shareRecipientReadinessLabels } from '@/components/sharing/shareRecipientReadinessLabels';
import { presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { useResourceGrantGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import type {
  ShareGrantRowModel,
  ShareLevelPresentation,
  ShareOperationModel,
  ShareSheetActions,
  ShareSheetAdapter,
  ShareSheetModel,
  ShareUiError,
  ShareUiReason,
} from '@/components/sharing/shareSheetTypes';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import {
  MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
  Popover,
} from '@/components/ui/popover';
import type { SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { ContextualStartComposerBody, presentWhoSectionsAsTiles, useContextualStartComposer, useContextualStartParticipantSource, whoAddAgentOption,
  type ContextualStartAdmissibleSet } from '@/components/sessions/authoring/ContextualStartComposer';
import type { DiscussionInitialParticipantV1 } from '@happier-dev/protocol/discussions/participants';
import type { TranscriptAccountActor } from '@happier-dev/session-core/messages';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DiscussionParticipantManagement } from './DiscussionParticipantsPopover';
import type { SharePrincipalPresentation } from '@/components/sharing/shareSheetTypes';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { IconName } from '@/components/ui/icons/Icon';
import type { DraftDiscussionAgent, QueuedDiscussionAgent, useDraftDiscussionAgents } from './draftDiscussionAgents';
import { useDiscussionCrewInvite } from './useDiscussionCrewInvite';
import { useDiscussionParticipantProfiles } from './useDiscussionParticipantProfiles';
import { missingParticipantsLabel } from './discussionFailureLabel';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t } from '@/text';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveAccountActorAvatar, resolveAccountActorPresentation } from '@/sync/domains/account/accountActorPresentation';

type DiscussionShareLevel = keyof ReturnType<typeof createDiscussionInviteAdapter>['levels'];
type DiscussionShareRow = ShareGrantRowModel<DiscussionShareLevel>;

type Mutation =
  | Readonly<{
      kind: 'set';
      principal: PrincipalRefV1;
      accessLevel: DiscussionShareLevel;
    }>
  | Readonly<{ kind: 'remove'; principal: PrincipalRefV1 }>;

type DiscussionAccessRoster = Omit<DiscussionParticipantRoster, 'participants'>;

type State = Readonly<{
  phase: 'initial' | 'ready' | 'error';
  response: DiscussionAccessRoster | null;
  issue?: ShareUiError;
  operations: Readonly<Record<string, ShareOperationModel>>;
}>;

const IDLE: ShareOperationModel = { kind: 'idle' };
const NO_TEAM_CONTEXTS: readonly [] = [];
const NO_GRANTS: DiscussionAccessRoster['grants'] = [];

/** Discussion relationship facts outrank retained grant display facts. */
export function presentDiscussionAccessPrincipal(input: Readonly<{
  ref: PrincipalRefV1;
  actor?: SessionMessageAccountActorV1 | null;
  display?: Readonly<{ name: string | null; username?: string | null }>;
  scope: ServerAccountScope;
  viewerProfile: ReturnType<typeof useShareViewerProfile>;
}>): SharePrincipalPresentation {
  if (input.ref.kind !== 'account') {
    return presentSharePrincipal({ ref: input.ref, name: input.display?.name, username: input.display?.username });
  }
  if (!input.actor) {
    const principal = presentSharePrincipal({ ref: input.ref, name: input.display?.name, username: input.display?.username,
      viewerAccountId: input.scope.accountId,
      ...(input.ref.accountId === input.scope.accountId ? { profile: input.viewerProfile } : {}) });
    const { id } = resolveAccountActorAvatar({ serverId: input.scope.serverId, accountId: input.ref.accountId }, null, input.scope);
    return { ...principal, avatar: { ...principal.avatar, id } };
  }
  const actor = { ...input.actor, serverId: input.scope.serverId };
  const classification = classifyAccountActorLabelV1(actor, actor.accountId === input.scope.accountId);
  const presentation = resolveAccountActorPresentation(actor, input.scope);
  const profile = classification.kind === 'former' || classification.kind === 'unnamed' ? null : actor.profile;
  const principal = presentSharePrincipal({ ref: input.ref, name: presentation.name,
    username: classification.kind === 'profile' ? actor.profile?.username ?? null : null,
    profile, avatarUrl: presentation.avatar.imageUrl, viewerAccountId: input.scope.accountId });
  return { ...principal, avatar: { ...principal.avatar, id: presentation.avatar.id } };
}

/** One message per Discussion grant refusal; codes stay the Action host's, words stay here. */
function presentDiscussionInviteFailure(code: string, failure?: unknown): ShareUiError {
  switch (code) {
    case 'discussion_manage_denied':
      return {
        code,
        message: t('session.collaboration.discussion.invite.ownerOnly'),
        retryable: false,
      };
    case 'offline':
      return {
        code,
        message: t('session.collaboration.discussion.offline'),
        retryable: true,
      };
    default:
      return {
        code,
        message: resolveActionExecutionErrorMessage(failure ?? { code }, t('session.collaboration.discussion.invite.failed'), { safeToRetry: true }),
        retryable: true,
      };
  }
}

/**
 * Who can read this Discussion, written only through the `discussion.access.grants.*` Actions. The
 * Discussion's grants are the shared resource grant rows, so the one share sheet and the people
 * directory serve them as they serve every other shareable thing; every acknowledged response
 * replaces the roster.
 */
function useDiscussionInviteController(
  input: Readonly<{
    scope: ServerAccountScope;
    discussionId: string;
    /**
     * The Discussion's roster when the page already holds it: it is a superset of the grant list, so
     * the sheet opens on it at once instead of a second read, and follows each roster refresh.
     */
    roster?: DiscussionParticipantRoster | null;
    management?: DiscussionParticipantManagement | null;
    onChanged?: () => void;
  }>,
) {
  const { scope, discussionId, management } = input;
  const roster = management ? management.roster : input.roster;
  const seed = React.useMemo<DiscussionAccessRoster | null>(() => {
    if (!roster || roster.discussionId !== discussionId) return null;
    const { participants: _participants, ...grants } = roster;
    return grants;
  }, [discussionId, roster]);
  const viewerProfile = useShareViewerProfile(scope);
  const client = React.useMemo(
    () => createDiscussionClient({ scope, availability: 'available' }),
    [scope],
  );
  const identity = `${scope.serverId}:${scope.accountId}:${discussionId}`;
  const [state, setState] = React.useState<State>(() => ({
    phase: seed ? 'ready' : 'initial',
    response: seed,
    operations: {},
  }));
  React.useEffect(() => {
    if (seed) setState((previous) => ({ ...previous, phase: 'ready', response: seed, issue: undefined }));
  }, [seed]);
  const seeded = seed !== null;
  const [query, setQuery] = React.useState('');
  const [notice, setNotice] = React.useState<ShareUiReason | undefined>();
  const [revision, setRevision] = React.useState(0);
  const [lastMutationMap] = React.useState(() => new Map<string, Mutation>());
  const lastMutation = React.useRef(lastMutationMap);
  const current = React.useRef<string | null>(identity);
  current.current = identity;
  const onChangedRef = React.useRef(input.onChanged);
  onChangedRef.current = input.onChanged;

  const loadGrants = React.useCallback(async () => {
    const outcome = await client.listGrants(discussionId).catch(() => null);
    if (current.current !== identity) return;
    setState((previous) =>
      outcome?.kind === 'succeeded'
        ? {
            ...previous,
            phase: 'ready',
            response: outcome.value,
            issue: undefined,
          }
        : {
            ...previous,
            phase: 'error',
            issue: presentDiscussionInviteFailure(
              outcome?.kind === 'failed' ? outcome.errorCode : 'failed',
              outcome,
            ),
          },
    );
  }, [client, discussionId, identity]);
  const refreshManagedRoster = management?.refresh;
  React.useEffect(() => {
    if (!refreshManagedRoster && !seeded) void loadGrants();
  }, [loadGrants, refreshManagedRoster, seeded]);
  const refresh = refreshManagedRoster ?? loadGrants;

  const { requestApproval, approvalPending, openApproval } = useActionApprovalContinuation({
    scopeKey: identity,
    serverId: scope.serverId,
    onExecuted: () => { void refresh(); },
  });
  const mutate = React.useCallback(
    async (mutation: Mutation) => {
      const key = sessionAccessSubjectKey(mutation.principal);
      lastMutation.current.set(key, mutation);
      setState((previous) => ({
        ...previous,
        operations: {
          ...previous.operations,
          [key]: { kind: mutation.kind === 'remove' ? 'removing' : 'saving' },
        },
      }));
      const settle = (outcome: Awaited<ReturnType<typeof client.removeGrant>> | null) => {
        if (current.current !== identity) return;
        setState((previous) => {
          const { [key]: _settled, ...operations } = previous.operations;
          if (outcome?.kind === 'succeeded') {
            const { changed: _changed, access, ...response } = outcome.value;
            lastMutation.current.delete(key);
            if (access === null)
              return {
                phase: 'ready',
                response: null,
                operations: {},
                issue: presentDiscussionInviteFailure('discussion_manage_denied'),
              };
            return {
              ...previous,
              phase: 'ready',
              response: { ...response, access },
              operations,
              issue: undefined,
            };
          }
          // Setting a grant still reports its approval status in the sheet.
          if (outcome?.kind === 'approval_request_created')
            return {
              ...previous,
              operations,
              issue: { code: outcome.kind, message: t('approvals.status.open'), retryable: false },
            };
          if (outcome?.kind === 'failed' && outcome.errorCode === 'approval_canceled')
            return { ...previous, operations };
          return {
            ...previous,
            operations: {
              ...operations,
              [key]: {
                kind: 'error',
                error: presentDiscussionInviteFailure(
                  outcome?.kind === 'failed' ? outcome.errorCode : 'failed',
                  outcome,
                ),
              },
            },
          };
        });
        if (outcome?.kind === 'succeeded') onChangedRef.current?.();
        setRevision((value) => value + 1);
      };
      if (mutation.kind === 'set') {
        settle(await client.setGrant({ discussionId, principal: mutation.principal,
            accessLevel: mutation.accessLevel }).catch(() => null));
        return;
      }
      const outcome = await client.removeGrant({ discussionId, principal: mutation.principal }, undefined, {
        onPending: requestApproval,
        onSettled: settle,
      }).catch(() => null);
      if (outcome?.kind !== 'approval_request_created') settle(outcome);
    },
    [client, discussionId, identity, requestApproval],
  );

  const response = state.response;
  const grantRows = response?.grants ?? NO_GRANTS;
  const groupDisplayNames = useResourceGrantGroupDisplayNames({ scope, grants: grantRows });
  const accountActors = React.useMemo(() => new Map((response?.accountActors ?? []).map(actor => [actor.accountId, actor])), [response?.accountActors]);
  const isOwner = response?.access === 'owner';
  const editable = isOwner || response?.access === 'admin';
  const grants = React.useMemo<readonly DiscussionShareRow[]>(
    () =>
      grantRows.map((row) => {
        const display = row.principal.kind === 'group' && row.groupName !== undefined
          ? { ...row.display, name: groupDisplayNames.get(row.principal.groupId) ?? null }
          : row.display;
        const principal = presentDiscussionAccessPrincipal({ ref: row.principal, display, scope, viewerProfile,
          actor: row.principal.kind === 'account' ? accountActors.get(row.principal.accountId) : null });
        return {
          grant: row.principal,
          principal,
          level: {
            kind: 'editable',
            value: row.accessLevel,
            options: isOwner ? ['view', 'edit', 'admin'] : ['view', 'edit'],
          },
          removal: { kind: 'allowed' },
          operation: state.operations[principal.key] ?? IDLE,
        };
      }),
    [
      isOwner,
      accountActors,
      grantRows,
      groupDisplayNames,
      scope.accountId,
      state.operations,
      viewerProfile,
    ],
  );
  const readiness = React.useMemo(
    () => new Map(response?.grants.map(row => [sessionAccessSubjectKey(row.principal), row.readiness])),
    [response?.grants],
  );
  const owner = response
    ? {
        principal: presentDiscussionAccessPrincipal({
          ref: { kind: 'account', accountId: response.ownerAccountId },
          actor: accountActors.get(response.ownerAccountId), scope, viewerProfile,
        }),
      }
    : null;

  const directory = useSessionAccessDirectory({
    scope,
    availability: 'available',
    contextTeams: NO_TEAM_CONTEXTS,
    operations: state.operations,
    revision,
    enabled: editable,
  });

  const actions = React.useMemo<ShareSheetActions<DiscussionShareLevel>>(
    () => ({
      setQuery,
      retryDirectory: directory.retry,
      loadMore: directory.loadMore,
      // An invitation joins the conversation: invited people can post (lab T2-I).
      addPrincipal: (principal) => {
        void mutate({ kind: 'set', principal, accessLevel: 'edit' });
      },
      retryMutation: (grant) => {
        const mutation = lastMutation.current.get(
          sessionAccessSubjectKey(grant),
        );
        if (mutation) void mutate(mutation);
      },
      setAccessLevel: (grant, accessLevel) => {
        void mutate({ kind: 'set', principal: grant, accessLevel });
      },
      requestRemove: (grant) => {
        void mutate({ kind: 'remove', principal: grant });
      },
      confirmRemove: (grant) => {
        void mutate({ kind: 'remove', principal: grant });
      },
      cancelRemove: () => {},
      explain: setNotice,
    }),
    [directory.loadMore, directory.retry, mutate],
  );

  const readStatus = management?.status ?? state.phase;
  const readIssue = management?.status === 'error'
    ? presentDiscussionInviteFailure(management.errorCode ?? 'failed')
    : undefined;
  const model: ShareSheetModel<DiscussionShareRow> = {
    revision,
    editable,
    stale: readStatus === 'error' && response !== null,
    owner,
    grants,
    directory: { query, sections: editable ? directory.sections : [] },
  };
  return {
    model,
    actions,
    operations: state.operations,
    grantRows,
    readiness,
    approvalPending,
    openApproval,
    issue: state.issue ?? readIssue,
    notice,
    loading: response === null && (readStatus === 'initial' || readStatus === 'idle' || readStatus === 'loading'),
    retry: () => {
      void refresh();
    },
  };
}

function createDiscussionInviteAdapter(
  input: Readonly<{
    title: string;
    loading: boolean;
    issue?: ShareUiError;
    notice?: ShareUiReason;
    retry(): void;
    /** Sessions, bots and models that can join and answer (lab T2-I), after the people. */
    agentSections?: readonly SelectionListSectionDescriptor[];
    /** False when no Session, Bot or model can be offered (no Machine): the search then promises people only. */
    offersAgents?: boolean;
    /** Who already answers here (lab T2-S), right under the people who can read it. */
    afterAccess?: readonly SelectionListSectionDescriptor[];
    /** Live words under a person's name ("Here now"). */
    principalTags?: (principal: SharePrincipalPresentation) => readonly string[];
    /** Who can read it, said once under the list; Invite says it in its header instead. */
    notes?: readonly string[];
    namespace?: string;
    peopleOnly?: boolean;
  }>,
): Omit<ShareSheetAdapter, 'levels'> & Readonly<{ levels: Readonly<Record<ResourceAccessLevelV1, ShareLevelPresentation>> }> {
  return {
    namespace: input.namespace ?? 'discussion-invite',
    title: input.title,
    ...(input.principalTags ? { principalTags: input.principalTags } : {}),
    ...(input.peopleOnly ? { rosterOnly: { title: t('session.collaboration.discussion.participants.hereGroup') } } : {}),
    // The participants popover's roster is its content; its search is how to add.
    ...(input.namespace ? { browseOnlyWhileAdding: true } : {}),
    ...(input.agentSections && input.offersAgents !== false
      ? { searchPlaceholder: t('session.collaboration.discussion.manage.invitePlaceholder') }
      : {}),
    // The rules row says what it explains: who can read it and how an agent comes to answer.
    ...(input.agentSections ? { helpLabel: t('session.collaboration.discussion.invite.helpTitle') } : {}),
    levels: {
      view: discussionGrantLevel('view'),
      edit: discussionGrantLevel('edit'),
      admin: discussionGrantLevel('admin'),
    },
    ...(input.notes ? { notes: input.notes } : {}),
    sections: (context) => {
      const notices = [];
      if (input.loading)
        notices.push({
          id: 'loading',
          label: t('common.loading'),
          loading: true,
          disabled: true,
        });
      if (input.issue)
        notices.push({
          id: 'issue',
          label: input.issue.message,
          ...(input.issue.retryable
            ? { onSelect: input.retry, subtitle: t('common.retry') }
            : {}),
        });
      if (input.notice)
        notices.push({
          id: 'notice',
          label: input.notice.message,
          disabled: true,
        });
      // Agents to add appear with the people to add: once someone starts adding.
      const trailing: SelectionListSectionDescriptor[] = [
        ...(context.revealSuggestions !== false ? input.agentSections ?? [] : []),
        ...(notices.length
          ? [{ kind: 'static' as const, id: 'status', options: notices }]
          : []),
      ];
      return {
        ...(input.afterAccess?.length ? { afterAccess: input.afterAccess } : {}),
        ...(trailing.length ? { trailing } : {}),
      };
    },
  };
}

/** What the participants panel adds to the one share sheet: who answers here and live presence. */
type DiscussionRosterComposition = Readonly<{
  afterAccess?: readonly SelectionListSectionDescriptor[];
  notes?: readonly string[];
  /** The page's People panel says who is in; its header's Invite adds. */
  peopleOnly?: boolean;
  principalTags?: (principal: SharePrincipalPresentation) => readonly string[];
}>;

function DiscussionInviteSheet(
  props: Readonly<{
    scope: ServerAccountScope;
    accountLifetime?: ServerAccountScopeLifetime;
    discussionId: string;
    discussionTitle: string;
    roster?: DiscussionParticipantRoster | null;
    management?: DiscussionParticipantManagement | null;
    onChanged?: () => void;
    onRequestClose: () => void;
    /** `compact` is the header's Invite; `inline` is the participants panel, whose search invites. */
    presentation?: 'compact' | 'inline';
    composition?: DiscussionRosterComposition;
    maxHeight?: number;
    onCrewStep?: (crewName: string | null) => void;
    /** The Invite window's own step for who can already read it; otherwise that window lists who can still be invited. */
    showsAccess?: boolean;
  }>,
) {
  const controller = useDiscussionInviteController({
    scope: props.scope,
    discussionId: props.discussionId,
    roster: props.roster ?? null,
    management: props.management ?? null,
    onChanged: props.onChanged,
  });
  const shared = {
    controller,
    discussionTitle: props.discussionTitle,
    onRequestClose: props.onRequestClose,
    presentation: props.presentation ?? 'compact',
    ...(props.composition ? { composition: props.composition } : {}),
    ...(props.maxHeight === undefined ? {} : { maxHeight: props.maxHeight }),
  } as const;
  return (
    <View testID={props.presentation === 'inline' ? 'discussion-participants-sheet' : 'discussion-invite-panel'} style={inviteStyles.panel}>
      {controller.approvalPending ? (
        <ActionApprovalPendingNotice presentation="banner" testID="discussion-remove-access-approval"
          message={t('approvals.waitingForYou')} onOpenApproval={controller.openApproval} />
      ) : null}
      {props.accountLifetime && props.management && props.presentation === 'inline' ? (
        <DiscussionInviteSheetWithAgents
          {...shared}
          accountLifetime={props.accountLifetime}
          management={props.management}
          roster={props.roster ?? null}
        />
      ) : props.accountLifetime && props.management && controller.model.editable && !props.showsAccess ? (
        <DiscussionInviteList
          controller={controller}
          accountLifetime={props.accountLifetime}
          management={props.management}
          roster={props.roster ?? null}
          onCrewStep={props.onCrewStep}
          maxHeight={props.maxHeight}
        />
      ) : (
        // Agents stand in the window's own list; here the rules still say how one joins.
        <DiscussionInviteShareSheet {...shared} {...(props.management ? { agentSections: NO_AGENT_SECTIONS, offersAgents: false } : {})} />
      )}
    </View>
  );
}

const NO_AGENT_SELECTIONS: readonly ExecutableParticipantSelectionV1[] = Object.freeze([]);
const NO_AGENT_SECTIONS: readonly SelectionListSectionDescriptor[] = Object.freeze([]);
const noDraftChange = () => undefined;
const NO_QUEUED_AGENTS: readonly QueuedDiscussionAgent[] = Object.freeze([]);
/** The saved Roles and Presets a Discussion takes, wherever its agents are chosen. */
export const DISCUSSION_AGENT_START_AS = { kinds: ['role', 'preset'], answersOnly: true } as const;

type DiscussionShareSheetShared = Readonly<{
  controller: ReturnType<typeof useDiscussionInviteController>;
  discussionTitle: string;
  onRequestClose: () => void;
  presentation: 'compact' | 'inline';
  composition?: DiscussionRosterComposition;
  /** A popover host's bound: the sheet's list scrolls within it (the surface itself does not scroll). */
  maxHeight?: number;
}>;

function DiscussionInviteSheetWithAgents(
  props: DiscussionShareSheetShared & Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    management: DiscussionParticipantManagement;
    roster: DiscussionParticipantRoster | null;
  }>,
) {
  const { inviteExecutable, operation, crews } = props.management;
  const { theme } = useUnistyles();
  const busy = operation.kind === 'working';
  const onChoose = React.useCallback(
    (selection: AuthoredExecutableParticipantSelectionV1) => { void inviteExecutable(selection); },
    [inviteExecutable],
  );
  const { sections, participants: { who: { addAgent, recipeEditor, offersAgents } } } = useContextualStartParticipantSource({
    accountLifetime: props.accountLifetime,
    roster: props.roster,
    busy,
    sessionsContext: t('session.collaboration.discussion.manage.sessionCandidate'),
    onChoose,
    enabled: props.controller.model.editable,
    startAs: DISCUSSION_AGENT_START_AS,
    query: props.controller.model.directory.query,
    selected: NO_AGENT_SELECTIONS, onReplace: noDraftChange, question: '', onQuestionChange: noDraftChange,
    showWhere: false, onProject: noDraftChange,
  });
  const existing = React.useMemo(() => ({ roster: props.roster }), [props.roster]);
  // Known by the time a Crew is chosen: its step offers the first member as default responder only where nobody is it yet.
  const watchDefaultResponder = crews?.watchDefaultResponder;
  React.useEffect(() => watchDefaultResponder?.(), [watchDefaultResponder]);
  const crewInvite = useDiscussionCrewInvite({ scope: props.accountLifetime.scope, query: props.controller.model.directory.query,
    enabled: props.controller.model.editable && crews !== undefined, existing,
    queuedAgents: crews?.queuedAgents ?? NO_QUEUED_AGENTS, onInvite: (invited, members) => { crews?.inviteCrew(invited, members); },
    ...(crews?.defaultResponder === undefined ? {} : { defaultResponder: crews.defaultResponder }) });
  const crewSection = crewInvite.section;
  // The share sheet's one list draws its agents as the shared picker's tiles, under its one search (F17).
  const agentTiles = React.useMemo(() => presentWhoSectionsAsTiles([...(crewSection ? [crewSection] : []), ...sections.map(({ section }) => section),
    ...(addAgent ? [{ kind: 'static' as const, id: 'who:add', options: [
      whoAddAgentOption({ color: theme.colors.text.secondary, disabled: busy, onSelect: addAgent })] }] : [])]),
  [addAgent, busy, crewSection, sections, theme.colors.text.secondary]);
  const { accountLifetime: _lifetime, management: _management, roster: _roster, ...shared } = props;
  // The sheet's list owns its scroll, so the editor that takes its place brings its own.
  if (!recipeEditor && crewInvite.panel) return <View style={{ maxHeight: props.maxHeight }}>
    {crewInvite.crewName === null ? null : <DiscussionSheetHeader icon="user-plus"
      title={t('session.collaboration.discussion.controls.crewInviteTitle', { name: crewInvite.crewName })}
      subtitle={t('session.collaboration.discussion.controls.crewKeeps')} />}
    {crewInvite.panel}
  </View>;
  return recipeEditor ? <ScrollView style={{ maxHeight: props.maxHeight }} contentContainerStyle={inviteStyles.draftList} keyboardShouldPersistTaps="handled">
    {recipeEditor}
  </ScrollView> : <DiscussionInviteShareSheet {...shared} agentSections={agentTiles} offersAgents={offersAgents} />;
}

function DiscussionInviteShareSheet(
  props: DiscussionShareSheetShared & Readonly<{
    agentSections?: readonly SelectionListSectionDescriptor[];
    offersAgents?: boolean;
  }>,
) {
  const { controller } = props;
  const inline = props.presentation === 'inline';
  const adapter = createDiscussionInviteAdapter({
    title: inline
      ? t(props.composition?.peopleOnly ? 'session.collaboration.discussion.participants.peopleGroup' : 'session.collaboration.discussion.participants.title')
      : t('session.collaboration.discussion.invite.title', { title: props.discussionTitle }),
    loading: controller.loading,
    ...(controller.issue ? { issue: controller.issue } : {}),
    ...(controller.notice ? { notice: controller.notice } : {}),
    retry: controller.retry,
    ...(props.agentSections ? { agentSections: props.agentSections } : {}),
    ...(props.offersAgents === false ? { offersAgents: false } : {}),
    ...(props.composition?.afterAccess ? { afterAccess: props.composition.afterAccess } : {}),
    principalTags: principal => [
      ...(props.composition?.principalTags?.(principal) ?? []),
      ...shareRecipientReadinessLabels(controller.readiness.get(principal.key), principal.ref.kind !== 'account'),
    ],
    ...(props.composition?.notes ? { notes: props.composition.notes } : {}),
    ...(inline ? { namespace: 'discussion-participants' } : {}),
    ...(props.composition?.peopleOnly ? { peopleOnly: true } : {}),
  });
  return (
    <ShareSheet host={SHARE_SHEET_HOST}
      model={controller.model}
      actions={controller.actions}
      adapter={adapter}
      presentation={props.presentation}
      onRequestClose={props.onRequestClose}
      testID={inline ? 'discussion-participants-share' : 'discussion-invite-sheet'}
      {...(props.maxHeight === undefined ? {} : { maxHeight: props.maxHeight })}
    />
  );
}

/** The participants panel's body (lab T2-S): the one share sheet, its search inviting anyone, the roster below. */
export function DiscussionParticipantsSheet(
  props: Readonly<{
    scope: ServerAccountScope;
    accountLifetime?: ServerAccountScopeLifetime;
    discussionId: string;
    discussionTitle: string;
    roster: DiscussionParticipantRoster | null;
    management: DiscussionParticipantManagement | null;
    afterAccess: readonly SelectionListSectionDescriptor[];
    principalTags: (principal: SharePrincipalPresentation) => readonly string[];
    notes: readonly string[];
    peopleOnly?: boolean;
    onChanged?: () => void;
    onRequestClose: () => void;
    /** A pane's measured height: the roster list scrolls within it instead of running past the pane's foot. */
    maxHeight?: number;
  }>,
) {
  const noteKey = props.notes.join('\n');
  const composition = React.useMemo(
    () => ({ afterAccess: props.afterAccess, principalTags: props.principalTags, notes: noteKey.split('\n'),
      ...(props.peopleOnly ? { peopleOnly: true } : {}) }),
    [noteKey, props.afterAccess, props.peopleOnly, props.principalTags],
  );
  return (
    <DiscussionInviteSheet
      scope={props.scope}
      {...(props.accountLifetime ? { accountLifetime: props.accountLifetime } : {})}
      discussionId={props.discussionId}
      discussionTitle={props.discussionTitle}
      roster={props.roster}
      management={props.management}
      {...(props.onChanged ? { onChanged: props.onChanged } : {})}
      onRequestClose={props.onRequestClose}
      presentation="inline"
      composition={composition}
      {...(props.maxHeight === undefined ? {} : { maxHeight: props.maxHeight })}
    />
  );
}

/**
 * The heading of a Discussion's floating sheets (Participants, Invite): a quiet mark, the sheet's
 * title and one line saying which Discussion and who is in it.
 */
export function DiscussionSheetHeader(
  props: Readonly<{ icon: IconName; title: string; subtitle?: string; onBack?: () => void;
    /** Where the line under the title leads, for a window with one more step. */
    link?: Readonly<{ label: string; onPress: () => void; testID: string }> }>,
) {
  const { theme } = useUnistyles();
  return (
    <View style={inviteStyles.sheetHeader}>
      {props.onBack ? <IconButton testID="discussion-sheet-back" iconName="caret-left" variant="plain" iconSize={ICON_SIZE.md} size={ICON_SIZE.md}
        accessibilityLabel={t('common.back')} onPress={props.onBack} />
        : <Icon name={props.icon} size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
      <View style={inviteStyles.sheetHeaderText}>
        <Text style={inviteStyles.sheetTitle} numberOfLines={1}>{props.title}</Text>
        {props.subtitle ? <Text style={inviteStyles.sheetSubtitle} numberOfLines={1}>{props.subtitle}</Text> : null}
        {props.link ? <TextLinkButton testID={props.link.testID} size="meta" trailingIcon="caret-right" label={props.link.label} onPress={props.link.onPress} /> : null}
      </View>
    </View>
  );
}

/**
 * Where a participant change stands, one line under the roster: saving, waiting for an approval
 * (with its request), still checking, or offering Try again after a failure or incomplete Session cleanup.
 */
export function DiscussionParticipantOperationLine(
  props: Readonly<{
    management: DiscussionParticipantManagement;
    serverId: string;
  }>,
) {
  const router = useRouter();
  const { operation, canRetry, retry, accountLifetime } = props.management;
  if (operation.kind === 'failed' && operation.missingAccountIds && accountLifetime) {
    return <DiscussionInviteMissingReaders accountLifetime={accountLifetime} missing={operation.missingAccountIds} retry={retry} />;
  }
  if (operation.kind === 'idle' || (operation.kind === 'succeeded' && !operation.sessionCleanupFailure)) return null;
  if (operation.kind === 'approval_pending') {
    return (
      <ActionApprovalPendingNotice
        presentation="line"
        testID="discussion-participants-approval"
        message={t('approvals.status.open')}
        onOpenApproval={() => router.push(buildApprovalHref(operation.artifactId, props.serverId))}
      />
    );
  }
  if (operation.kind === 'working') {
    return (
      <EmptyState
        testID="discussion-participants-operation"
        layout="line"
        lineDensity="menu"
        lineLoading
        title={t('session.collaboration.discussion.manage.working')}
      />
    );
  }
  const inviteSubjectIneligible = operation.kind === 'failed'
    && operation.action === 'invite' && operation.errorCode === 'discussion_subject_ineligible';
  const title = operation.kind === 'succeeded'
    ? t('session.collaboration.discussion.manage.removeCleanupIncomplete')
    : operation.kind === 'checking'
      ? t('session.collaboration.discussion.manage.checking')
      : inviteSubjectIneligible
        ? t('session.collaboration.discussion.controls.inviteSubjectIneligible')
        : t('session.collaboration.discussion.manage.failed');
  return (
    <EmptyState
      testID="discussion-participants-operation"
      layout="line"
      lineDensity="menu"
      title={title}
      primaryAction={canRetry ? {
        label: t('session.collaboration.discussion.retry'),
        onPress: () => retry(),
        testID: 'discussion-participants-retry',
      } : undefined}
    />
  );
}

function DiscussionInviteMissingReaders(props: Readonly<{
  accountLifetime: ServerAccountScopeLifetime;
  missing: readonly string[];
  retry: DiscussionParticipantManagement['retry'];
}>) {
  const { accounts } = useDiscussionParticipantProfiles({ scope: props.accountLifetime.scope, accountLifetime: props.accountLifetime,
    roster: null, accountIds: props.missing, enabled: true });
  const title = missingParticipantsLabel(props.missing, accountId => {
    const profile = accounts.get(accountId)?.profile;
    return profile ? formatAccountDisplayName(profile) : null;
  });
  return (
    <EmptyState testID="discussion-participants-operation" layout="line" lineDensity="menu" title={title}
      primaryAction={{ label: t('common.share'), onPress: props.retry, testID: 'discussion-participants-retry' }} />
  );
}

const inviteStyles = StyleSheet.create((theme) => ({
  panel: { minWidth: 0, minHeight: 0 },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s10,
    paddingHorizontal: theme.space.s12,
    paddingTop: theme.space.s4,
    paddingBottom: theme.space.s8,
  },
  sheetHeaderText: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  sheetTitle: { ...Typography.variant('heading', 'semiBold'), color: theme.colors.text.primary },
  sheetSubtitle: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
  header: { paddingTop: theme.space.s8 },
  draftList: { paddingHorizontal: theme.space.s12, paddingBottom: theme.space.s12 },
}));

/** Who a New Discussion invites, kept in its creation draft until the create is observed. */
export type DiscussionInviteDraft = Readonly<{
  participants: readonly DiscussionInitialParticipantV1[];
  onChange: (participants: readonly DiscussionInitialParticipantV1[]) => void;
  /** New agents to invite right after the create; until then only this App remembers them. */
  agents: ReturnType<typeof useDraftDiscussionAgents>;
  /** Names the page already resolved for the chosen people. */
  accounts: ReadonlyMap<string, TranscriptAccountActor>;
}>;

export type DiscussionInviteHandle = Readonly<{ open(): void }>;

type DiscussionInviteButtonProps = Readonly<{
  scope: ServerAccountScope;
  accountLifetime?: ServerAccountScopeLifetime;
  /** Lets the page open this same Invite from elsewhere (To, while no agent is here). */
  openRef?: React.Ref<DiscussionInviteHandle>;
}> & (
  | Readonly<{
      draft?: undefined;
      itemReaders?: boolean;
      discussionId: string;
      discussionTitle: string;
      roster?: DiscussionParticipantRoster | null;
      management?: DiscussionParticipantManagement | null;
      onChanged?: () => void;
    }>
  /** New Discussion (lab T2-ST): the same Invite chooses people and agents before the Discussion exists. */
  | Readonly<{ draft: DiscussionInviteDraft; accountLifetime: ServerAccountScopeLifetime }>
);

function participantKey(participant: DiscussionInitialParticipantV1): string {
  return participant.kind === 'account' ? `account:${participant.accountId}` : `session:${participant.sessionId}`;
}

/** What an Invite offers, before the Discussion exists (invited once it does) and in it. */
const INVITE_ADMISSIBLE = {
  who: ['crew', 'role', 'preset', 'newAgent', 'session', 'bot', 'person'], machine: 'fixed', folder: 'fixed',
} as const satisfies ContextualStartAdmissibleSet;
/** Under All, an invitation shows these kinds, in this order (lab story 11); Roles and Presets have their chips. */
const INVITE_OVERVIEW = ['crew', 'person', 'session', 'bot'] as const satisfies ContextualStartAdmissibleSet['who'];
const selectionOf = ({ selection }: DraftDiscussionAgent) => selection;

/** The one shared Who picker as an invitation: Crews, people, the viewer's Sessions, Add an agent, under one search. */
function DiscussionInvitePicker(props: Readonly<{
  source: ReturnType<typeof useContextualStartParticipantSource>;
  crewInvite: ReturnType<typeof useDiscussionCrewInvite>;
}>) {
  const { source, crewInvite } = props;
  const model = useContextualStartComposer({ ...source, question: undefined,
    search: { ...source.search, placeholder: t('session.collaboration.discussion.manage.invitePlaceholder') },
    sections: crewInvite.section ? [{ category: 'crew', section: crewInvite.section }, ...source.sections] : source.sections,
    selectedIds: crewInvite.selectedIds.length > 0 ? new Set([...source.selectedIds, ...crewInvite.selectedIds]) : source.selectedIds,
  }, INVITE_ADMISSIBLE);
  return <ContextualStartComposerBody model={model} overview={INVITE_OVERVIEW} whoLabel={t('session.collaboration.discussion.invite.button')} />;
}

/** Who can still be invited to an existing Discussion. Whoever can read it already stands in the window's access step. */
function DiscussionInviteList(props: Readonly<{
  controller: ReturnType<typeof useDiscussionInviteController>;
  accountLifetime: ServerAccountScopeLifetime;
  management: DiscussionParticipantManagement;
  roster: DiscussionParticipantRoster | null;
  onCrewStep?: (crewName: string | null) => void;
  maxHeight?: number;
}>) {
  const { controller } = props;
  const { actions, grantRows, model: access, operations } = controller;
  // Who is in follows this window's own invitations at once, before the page's roster is read again.
  const roster = React.useMemo(() => props.roster && { ...props.roster, grants: [...grantRows] }, [grantRows, props.roster]);
  const { inviteExecutable, operation, crews } = props.management;
  const [query, setQuery] = React.useState('');
  // People invited while the window is open keep their place, checked; a second press takes the invitation back.
  const [invited, setInvited] = React.useState<readonly SharePrincipalPresentation[]>([]);
  const chosen = React.useMemo(() => {
    const granted = new Set(access.grants.map(grant => grant.principal.key));
    return invited.filter(principal => operations[principal.key]?.kind === 'saving' || granted.has(principal.key));
  }, [access.grants, invited, operations]);
  // The list keeps a person's row between searches, so a press reads where the invitation stands now.
  const latest = React.useRef({ chosen, operations });
  latest.current = { chosen, operations };
  const people = React.useMemo(() => ({
    title: t('session.collaboration.discussion.participants.peopleGroup'),
    chosen,
    onChoose: (ref: PrincipalRefV1, principal: SharePrincipalPresentation) => {
      const kind = latest.current.operations[principal.key]?.kind;
      if (kind === 'saving' || kind === 'removing') return;
      if (latest.current.chosen.some(entry => entry.key === principal.key)) {
        actions.requestRemove(ref);
        return;
      }
      setInvited(current => [...current.filter(entry => entry.key !== principal.key), principal]);
      setQuery('');
      actions.addPrincipal(ref);
    },
  }), [actions, chosen]);
  const onChoose = React.useCallback((selection: AuthoredExecutableParticipantSelectionV1) => { void inviteExecutable(selection); }, [inviteExecutable]);
  const source = useContextualStartParticipantSource({ accountLifetime: props.accountLifetime, enabled: true, roster,
    busy: operation.kind === 'working', sessionsContext: t('session.collaboration.discussion.manage.sessionCandidate'), onChoose, people,
    startAs: DISCUSSION_AGENT_START_AS, query, onQueryChange: setQuery, selected: NO_AGENT_SELECTIONS, onReplace: noDraftChange,
    question: '', onQuestionChange: noDraftChange, showWhere: false, onProject: noDraftChange });
  const existing = React.useMemo(() => ({ roster }), [roster]);
  // Known by the time a Crew is chosen: its step offers the first member as default responder only where nobody is it yet.
  const watchDefaultResponder = crews?.watchDefaultResponder;
  React.useEffect(() => watchDefaultResponder?.(), [watchDefaultResponder]);
  const crewInvite = useDiscussionCrewInvite({ scope: props.accountLifetime.scope, query, enabled: crews !== undefined, existing,
    queuedAgents: crews?.queuedAgents ?? NO_QUEUED_AGENTS, onInvite: (members, drafts) => { crews?.inviteCrew(members, drafts); },
    ...(crews?.defaultResponder === undefined ? {} : { defaultResponder: crews.defaultResponder }), onStep: props.onCrewStep });
  if (crewInvite.panel) return <View style={{ maxHeight: props.maxHeight }}>{crewInvite.panel}</View>;
  // An invitation that didn't go through is no longer checked: it says why here, with its own repeat.
  const failures = invited.flatMap(principal => {
    const failed = operations[principal.key];
    return failed?.kind === 'error' ? [{ principal, error: failed.error }] : [];
  });
  return <ScrollView testID="discussion-invite-list" style={{ maxHeight: props.maxHeight }} contentContainerStyle={inviteStyles.draftList}
    keyboardShouldPersistTaps="handled">
    {controller.issue ? <EmptyState testID="discussion-invite-issue" layout="line" lineDensity="menu" title={controller.issue.message}
      primaryAction={controller.issue.retryable ? { label: t('common.retry'), onPress: controller.retry } : undefined} /> : null}
    {failures.map(({ principal, error }) => <EmptyState key={principal.key} testID={`discussion-invite-failed:${principal.key}`} layout="line"
      lineDensity="menu" title={`${principal.displayName}: ${error.message}`}
      primaryAction={error.retryable ? { label: t('common.retry'), onPress: () => actions.retryMutation(principal.ref) } : undefined} />)}
    <DiscussionInvitePicker source={source} crewInvite={crewInvite} />
  </ScrollView>;
}

/** The pre-create body: the same picker over what the draft keeps; each tile toggles. */
function DiscussionDraftInviteList(props: Readonly<{
  accountLifetime: ServerAccountScopeLifetime;
  draft: DiscussionInviteDraft;
  onCrewStep: (crewName: string | null) => void;
  /** The window's bound for a step that keeps its own buttons in view. */
  maxHeight: number;
}>) {
  const { draft } = props;
  const latest = React.useRef(draft);
  latest.current = draft;
  const toggle = React.useCallback((participant: DiscussionInitialParticipantV1) => {
    const current = latest.current.participants;
    const key = participantKey(participant);
    latest.current.onChange(current.some(entry => participantKey(entry) === key)
      ? current.filter(entry => participantKey(entry) !== key)
      : [...current, participant]);
  }, []);
  const onChoose = React.useCallback((selection: AuthoredExecutableParticipantSelectionV1, facts?: Readonly<{ bot: boolean }>) => {
    if (selection.kind !== 'session') {
      latest.current.agents.toggle(selection);
      return;
    }
    const roomBot = latest.current.participants.find(participant => participant.kind === 'session' && participant.answerPolicy);
    const answerPolicy = roomBot?.kind === 'session' ? roomBot.answerPolicy : 'when_mentioned';
    toggle({ kind: 'session', sessionId: selection.session.sessionId, ...(facts?.bot ? { answerPolicy } : {}) });
  }, [toggle]);
  const { serverId, accountId: viewerAccountId } = props.accountLifetime.scope;
  const people = React.useMemo(() => ({
    title: t('session.collaboration.discussion.participants.peopleGroup'),
    onChoose: toggle,
    chosen: draft.participants.flatMap(participant => participant.kind === 'account'
      ? [presentSharePrincipal({ ref: participant, profile: draft.accounts.get(participant.accountId)?.profile ?? null, viewerAccountId })] : []),
  }), [draft.accounts, draft.participants, toggle, viewerAccountId]);
  const { agents, replace } = draft.agents;
  const selected = React.useMemo(() => [...agents.map(selectionOf), ...draft.participants.flatMap((participant): ExecutableParticipantSelectionV1[] =>
    participant.kind === 'session' ? [{ kind: 'session', session: { serverId, sessionId: participant.sessionId } }] : [])],
  [agents, draft.participants, serverId]);
  const source = useContextualStartParticipantSource({ accountLifetime: props.accountLifetime, enabled: true,
    sessionsContext: t('session.collaboration.discussion.manage.sessionCandidate'), onChoose, people, startAs: DISCUSSION_AGENT_START_AS,
    selected, onReplace: replace, question: '', onQuestionChange: noDraftChange, showWhere: false, onProject: noDraftChange });
  const crewInvite = useDiscussionCrewInvite({ scope: props.accountLifetime.scope, enabled: true, query: source.search.value,
    queuedAgents: draft.agents.queuedAgents, onInvite: draft.agents.setCrewMembers, onStep: props.onCrewStep });
  if (crewInvite.panel) return <View style={{ maxHeight: props.maxHeight }}>{crewInvite.panel}</View>;
  // The picker stands on the sheet's own content edge, as in the Agents tab (`agentsPicker`).
  return <View testID="discussion-new-invite-list" style={inviteStyles.draftList}><DiscussionInvitePicker source={source} crewInvite={crewInvite} /></View>;
}

/**
 * The header's Invite (lab story 11): one list of who can still join, hung from the button, and one step further who
 * has access already, in the one share sheet. Before create it chooses who the new Discussion starts with.
 */
export const DiscussionInviteButton = React.memo(
  function DiscussionInviteButton(props: DiscussionInviteButtonProps) {
    const { theme } = useUnistyles();
    const phone = useSurfaceStateSize() === 'phone';
    const [open, setOpen] = React.useState(false);
    // A chosen Crew's members take the list's place, and the header names that step.
    const [crewStep, setCrewStep] = React.useState<string | null>(null);
    const [accessStep, setAccessStep] = React.useState(false);
    const anchorRef = React.useRef<View>(null);
    const watchRoster = props.draft ? undefined : props.management?.watchRoster;
    React.useEffect(() => open ? watchRoster?.() : undefined, [open, watchRoster]);
    const close = React.useCallback(() => { setOpen(false); setAccessStep(false); }, []);
    const toggle = () => { setOpen(value => !value); setAccessStep(false); };
    React.useImperativeHandle(props.openRef, () => ({ open: () => { setAccessStep(false); setOpen(true); } }), []);
    // A Discussion whose agents can't be managed here opens on who has access at once.
    const listsCandidates = Boolean(props.accountLifetime && !props.draft && props.management);
    // The candidate list owns its scroll (SelectionList contract), so the popover's surface does not
    // scroll; the list gets what the pinned header and operation line leave of the popover's height.
    const [chromeHeights, setChromeHeights] = React.useState({ header: 0, footer: 0 });
    const measureChrome = React.useCallback((part: 'header' | 'footer', height: number) => {
      const rounded = Math.round(height);
      setChromeHeights((current) => current[part] === rounded ? current : { ...current, [part]: rounded });
    }, []);
    return (
      <>
        <View ref={anchorRef} collapsable={false}>
          {/* A phone's band keeps only quiet marks beside the title, so Invite is its glyph there. */}
          {phone ? (
            <IconButton
              testID="session-discussion-invite"
              iconName="user-plus"
              variant="plain"
              iconSize={ICON_SIZE.sm}
              size={34}
              accessibilityLabel={t('session.collaboration.discussion.invite.button')}
              expanded={open}
              hasPopup="dialog"
              onPress={toggle}
            />
          ) : (
            <ToolbarButton
              testID="session-discussion-invite"
              label={t('session.collaboration.discussion.invite.button')}
              icon={
                <Icon
                  name="plus"
                  size={ICON_SIZE.xs}
                  color={theme.colors.text.primary}
                />
              }
              onPress={toggle}
              size="sm"
            />
          )}
        </View>
        {open ? (
          <Popover
            open={open}
            anchorRef={anchorRef}
            placement="bottom"
            gap={6}
            maxHeightCap={640}
            maxWidthCap={440}
            onRequestClose={close}
            backdrop={{ enabled: false }}
            portal={MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS}
            // A phone gets the shared bottom sheet (lab T2-Ip); the invite's own header names it there too.
            phonePresentation="sheet"
            sheetHeader="none"
            accessibilityLabel={props.draft
              ? t('session.collaboration.discussion.newPage.inviteTitle')
              : t('session.collaboration.discussion.invite.title', { title: props.discussionTitle })}
          >
            {({ maxHeight }) => {
              const listMaxHeight = Math.max(0, maxHeight - chromeHeights.header - chromeHeights.footer);
              return (
              <FloatingOverlay
                maxHeight={maxHeight}
                // A Discussion's own lists own their scroll; the draft's tiles scroll with the surface.
                scrollEnabled={Boolean(props.draft)}
                surfaceChrome="theme"
                // Which Discussion this adds to stays in view while the candidates scroll.
                header={<View style={inviteStyles.header} onLayout={(event) => measureChrome('header', event.nativeEvent.layout.height)}>
                  <DiscussionSheetHeader
                    icon="user-plus"
                    title={crewStep !== null ? t('session.collaboration.discussion.controls.crewInviteTitle', { name: crewStep }) : props.draft
                      ? t('session.collaboration.discussion.newPage.inviteTitle')
                      : t('session.collaboration.discussion.invite.title', { title: props.discussionTitle })}
                    subtitle={crewStep !== null ? t('session.collaboration.discussion.controls.crewKeeps')
                      : props.draft || props.itemReaders || (listsCandidates && !accessStep) ? undefined : t('session.collaboration.discussion.manage.inviteSubtitle')}
                    {...(accessStep ? { onBack: () => setAccessStep(false) } : listsCandidates && crewStep === null ? { link: {
                      testID: 'discussion-invite-access', label: t('shareSheet.whoHasAccess'), onPress: () => setAccessStep(true) } } : {})}
                  />
                </View>}
                // Where an agent invitation stands stays visible under any scroll position.
                footer={!props.draft && props.management ? <View onLayout={(event) => measureChrome('footer', event.nativeEvent.layout.height)}>
                  <DiscussionParticipantOperationLine
                    management={props.management}
                    serverId={props.scope.serverId}
                  /></View> : undefined}
              >
                {props.draft ? (
                  <DiscussionDraftInviteList accountLifetime={props.accountLifetime} draft={props.draft} onCrewStep={setCrewStep} maxHeight={listMaxHeight} />
                ) : (
                <DiscussionInviteSheet
                  scope={props.scope}
                  {...(props.accountLifetime ? { accountLifetime: props.accountLifetime } : {})}
                  roster={props.roster ?? null}
                  management={props.management ?? null}
                  discussionId={props.discussionId}
                  discussionTitle={props.discussionTitle}
                  onChanged={props.onChanged}
                  onRequestClose={close}
                  onCrewStep={setCrewStep}
                  showsAccess={accessStep}
                  maxHeight={listMaxHeight}
                />
                )}
              </FloatingOverlay>
              );
            }}
          </Popover>
        ) : null}
      </>
    );
  },
);

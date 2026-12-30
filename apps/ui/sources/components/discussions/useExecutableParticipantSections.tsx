import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { projectDiscussionModelParticipantLaunchV1 } from '@happier-dev/protocol/discussions/participants';
import {
  normalizeExecutableParticipantSelectionV1,
  type AuthoredExecutableParticipantSelectionV1,
  type ExecutableParticipantSelectionV1,
} from '@happier-dev/protocol/discussions/executableParticipants';
import { SessionServerStartSpawnDraftV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ActivitySpinner, iconMatchedSpinnerSize } from '@/components/ui/feedback/ActivitySpinner';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { SelectionListOption, SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import type { SessionReadinessRepairV1, SessionReadinessV1 } from '@happier-dev/protocol/sessions/control/sessionReadinessV1';
import type { MachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import type { ExecutableParticipantPickerOption } from '@/components/sessions/authoring/executableParticipantPicker';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage, useMachineListForServer } from '@/sync/domains/state/storage';
import { resolveMachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolvePreferredLaunchMachineId } from '@/components/settings/pickers/resolvePreferredMachineId';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isMachineVisibleForLaunchSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { resolveMachineActionCandidates } from '@/utils/sessions/resolveMachineActionCandidates';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';
import { useDiscussionInviteCandidates } from './useDiscussionInviteCandidates';
import { SharePrincipalVisual } from '@happier-dev/plugin-ui/components';
import type { SharePrincipalPresentation } from '@/components/sharing/shareSheetTypes';
import { useChosenSharePrincipalPresentations } from '@/components/sharing/useChosenSharePrincipalPresentations';
import { t } from '@/text';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { describeMachineStartUnavailable } from '@/components/machines/page/machineStartAvailability';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { buildMachineAddHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { describeMachineReadinessCause, presentSessionReadiness } from '@/components/sessions/model/sessionReadinessPresentation';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveSessionActionDefaultBackend, resolveSessionActionDefaultTarget } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { participantStartAsKey } from '@/components/sessions/authoring/useParticipantStartAs';
import type { WhoChoiceFacts } from '@/components/sessions/authoring/ContextualStartComposer';
import { SessionServerStartDraftRecipeEditor } from '@/components/sessions/new/SessionServerStartDraftRecipeEditor';
import type { SessionServerStartDraftSeed, SessionServerStartDraftTarget } from '@/components/sessions/new/serverStartDraftComposer';

/**
 * A not-ready choice stays listed and selectable with its one cause in place of the usual hint
 * (C7): an offline Bot or current Machine stays visible, and unknown never reads as ready.
 */
function readinessCause(readiness: ExecutableParticipantSectionOption['readiness']): string | null {
  if (!readiness) return null;
  if ('v' in readiness) {
    const presented = presentSessionReadiness({ readiness, repair: null, demanded: true, loading: false, unavailableReason: null });
    return presented.tone === 'attention' ? (presented.cause ?? presented.title) : null;
  }
  return describeMachineReadinessCause(readiness);
}

function readinessSubtitle(readiness: ExecutableParticipantSectionOption['readiness'], fallback: string): string {
  return readinessCause(readiness) ?? fallback;
}

export type ExecutableParticipantSectionOption = SelectionListOption & WhoChoiceFacts & Readonly<{
  /** A selected launch/Session has full facts; a not-yet-configured model target has Machine facts only. */
  readiness?: SessionReadinessV1 | MachineSpawnReadiness | null;
  repair?: SessionReadinessRepairV1 | null;
}>;
type ExecutableParticipantSection = Omit<Extract<SelectionListSectionDescriptor, { kind: 'static' }>, 'options'> & Readonly<{
  options: readonly ExecutableParticipantSectionOption[];
}>;
const NO_CHOSEN_PEOPLE: readonly SharePrincipalPresentation[] = Object.freeze([]);
const NO_MACHINE_IDS: readonly string[] = Object.freeze([]);

/** The option id of a Session, Role or Preset participant; the same id marks it chosen in a multi-choice list. */
export function executableParticipantOptionId(
  selection: AuthoredExecutableParticipantSelectionV1,
): string | null {
  return selection.kind === 'session'
    ? `session:${selection.session.sessionId}`
    : selection.kind === 'agent' ? participantStartAsKey(selection.choice) : null;
}

/** `ready`: the Machine can start one now, as far as is known. */
export type NewParticipantPlace = Readonly<{ machineId: string; directory?: string; ready: boolean; unavailableReason?: string }>;

/**
 * Where a new participant starts: the Machine the caller names, else New Session's own order for a start whose
 * Machine nobody chose (online before offline), led by the consumer Session's Machine with its folder. Read once
 * when asked; nothing here subscribes to the Session.
 */
export function resolveNewParticipantPlace(input: Readonly<{
  scope: ServerAccountScopeLifetime['scope'];
  launchMachines: readonly Machine[];
  consumerSessionId?: string | null;
  preferredMachineId?: string | null;
  preferredDirectory?: string;
}>): NewParticipantPlace | null {
  const { scope, launchMachines, consumerSessionId, preferredMachineId, preferredDirectory } = input;
  const { serverId } = scope;
  const session = consumerSessionId
    ? selectHomeQualifiedSession(getStorage().getState(), consumerSessionId, serverId, getActiveServerSnapshot().serverId) : null;
  const metadata = session ? readSessionOwnerMetadataView(session) : null;
  const machineId = launchMachines.find(machine => machine.id === preferredMachineId)?.id
    ?? resolvePreferredLaunchMachineId({ scope, machines: launchMachines, preferredMachineId: metadata?.machineId,
      recentMachinePaths: getStorage().getState().authoringMemory.recentMachinePaths })
    ?? launchMachines[0]?.id;
  const machine = launchMachines.find(candidate => candidate.id === machineId);
  if (!machineId || !machine) return null;
  const readiness = resolveMachineSpawnReadiness({ machine, selectedMachineId: machineId, scope });
  const directory = (machineId === preferredMachineId ? preferredDirectory : undefined)
    ?? (metadata?.machineId === machineId ? metadata.path : undefined);
  return { machineId, ready: readiness.status === 'ready' || readiness.status === 'unknown',
    ...(readiness.status === 'roleInactive'
      ? { unavailableReason: describeMachineStartUnavailable(readiness, getMachineSentenceName(machine)) } : {}),
    ...(directory ? { directory } : {}) };
}

/** The Agent the consumer Session already runs on this Machine; the person can still pick another. */
function readConsumerSessionAgentTarget(serverId: string, consumerSessionId: string | null, machineId: string) {
  const session = consumerSessionId
    ? selectHomeQualifiedSession(getStorage().getState(), consumerSessionId, serverId, getActiveServerSnapshot().serverId) : null;
  return session && readSessionOwnerMetadataView(session)?.machineId === machineId
    ? resolveSessionActionDefaultTarget(resolveSessionActionDefaultBackend({ session })) : null;
}

/**
 * The one presenter of who can take part (lab dpRev): existing Sessions, then Bots from the same
 * exact-Home Session inventory, and models already taking part. Nothing new is listed by default:
 * `addAgent` opens the ordinary session setup (the shared authoring chips and the Where chip) on the
 * consumer's Machine, folder and Agent, and its result is chosen like any other row.
 * Mount it only while a participant choice is open: it reads the session listing and machines.
 * Discussion invites and Workflow participant inputs both choose through it.
 */
type ExecutableParticipantSectionsInput = Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    enabled: boolean;
    /** Filters rows when the host owns the search field; omit when the list filters itself. */
    query?: string;
    roster?: DiscussionParticipantRoster | null;
    busy?: boolean;
    readinessSessionId?: string | null;
    onReadinessSessionChange?: (sessionId: string | null) => void;
    modelOptions?: readonly ExecutableParticipantPickerOption[];
    requireWorkspaceWriteDenial?: boolean;
    /** An added agent is there to change files: its recipe starts as any new Session does, not Read only. */
    newAgentChangesFiles?: boolean;
    preferredMachineId?: string | null;
    preferredDirectory?: string;
    /** Where the host already runs its new agents (a Review's Machine and folder); it wins over every guess. */
    place?: Omit<NewParticipantPlace, 'ready'> | null;
    /** The Session this choice is for: an added agent starts on its Machine and folder. */
    consumerSessionId?: string | null;
    /** The launch profile an added agent starts from (the New Session profile intent), still editable in its recipe. */
    seedProfileId?: string | null;
    /** How the viewer's sessions take part here; said once beside the section title, not on every row. */
    sessionsContext: string;
    onChoose: (selection: AuthoredExecutableParticipantSelectionV1, facts?: Readonly<{ bot: boolean }>) => void;
    /** The host also takes saved Presets: an agent saved as one here is chosen as that Preset. */
    takesPresets?: boolean;
    /**
     * New Discussion: people of this Home lead the list (chosen with `onChoosePerson`), and only existing
     * Sessions follow — a model is started only once a Discussion exists to start it in.
     */
    people?: Readonly<{
      /** `principal` is the directory row as it was shown, for a host that names the person elsewhere. */
      onChoose: (participant: Readonly<{ kind: 'account'; accountId: string }>, principal: SharePrincipalPresentation) => void;
      title: string;
      /** Who is already chosen: listed while nothing is typed, so each can be unchosen. */
      chosen: readonly SharePrincipalPresentation[];
      /** A consumer's choice attached to a person, outside the row's selection target. */
      rightAccessory?: (principal: SharePrincipalPresentation) => React.ReactNode;
      /** Serialized row facts that change the accessory, independent of the person's directory identity. */
      rightAccessoryKey?: string;
      /** The people are settled: they stay in sight and can't be changed. */
      fixed?: boolean;
      /** An opinion can invite people and start new reviewers in the same Discussion. */
      includeModels?: boolean;
    }>;
  }>;

/** Shared exact-Home discovery; independent picker selections and recipe editors consume these facts. */
export function useExecutableParticipantDiscovery(input: Pick<ExecutableParticipantSectionsInput,
  'accountLifetime' | 'enabled' | 'roster' | 'readinessSessionId' | 'onReadinessSessionChange' | 'modelOptions'>) {
  const { readinessSessionId, onReadinessSessionChange } = input;
  const serverId = input.accountLifetime.scope.serverId;
  const candidates = useDiscussionInviteCandidates({
    accountLifetime: input.accountLifetime,
    availability: 'available',
    enabled: input.enabled,
    roster: input.roster ?? null,
    readinessSessionId,
    modelOptions: input.modelOptions,
  });
  const machines = useMachineListForServer(serverId, input.enabled, true, 'launch');
  const machinesLoaded = machines != null;
  const machineIds = React.useMemo(
    () => (input.enabled ? (machines ?? []).map(machine => machine.id) : NO_MACHINE_IDS),
    [input.enabled, machines],
  );
  const presence = useMachinePresenceSummaries(serverId, machineIds, input.accountLifetime);
  // Setup remains selectable offline. Start re-admits through the ordinary authoring owner.
  const launchMachines = React.useMemo(() => input.enabled ? resolveMachineActionCandidates(
    input.accountLifetime.scope,
    (machines ?? []).filter(isMachineVisibleForLaunchSelection),
    { onlineOnly: false },
  ) : [], [input.accountLifetime.scope, input.enabled, machines]);
  // The viewer has no Machine and nothing else can join (no Session, Bot or model): agents can't be offered
  // here at all. Decided once: the list says so and how to add a Machine, and the search stops promising them.
  // A Machine list or Session read that has not landed is unknown, not empty.
  const noAgentToOffer = machinesLoaded && launchMachines.length === 0 && candidates.candidates.length === 0
    && candidates.sessions.status === 'ready';
  const [chosenNames, rememberChosen] = useChosenSharePrincipalPresentations(input.accountLifetime.scope, input.accountLifetime);
  return React.useMemo(() => ({ candidates, launchMachines, noAgentToOffer, presence, onReadinessSessionChange,
    chosenNames, rememberChosen }), [candidates, launchMachines, noAgentToOffer, presence, onReadinessSessionChange, chosenNames, rememberChosen]);
}

export type ExecutableParticipantDiscovery = ReturnType<typeof useExecutableParticipantDiscovery>;

export function useExecutableParticipantSections(input: ExecutableParticipantSectionsInput) {
  const discovery = useExecutableParticipantDiscovery(input);
  return useExecutableParticipantSectionsFromDiscovery(input, discovery);
}

/** Each picker owns its query, chosen participants, actions and in-progress recipe. */
export function useExecutableParticipantSectionsFromDiscovery(input: ExecutableParticipantSectionsInput,
  discovery: ExecutableParticipantDiscovery) {
  const { theme } = useUnistyles();
  const serverId = input.accountLifetime.scope.serverId;
  const { candidates, launchMachines, noAgentToOffer, presence, onReadinessSessionChange, chosenNames, rememberChosen } = discovery;
  const { onChoose, sessionsContext } = input;
  const [recipe, setRecipe] = React.useState<Readonly<{
    seed: SessionServerStartDraftSeed;
    target: SessionServerStartDraftTarget;
    onChoose: (selection: AuthoredExecutableParticipantSelectionV1) => void;
  }> | null>(null);
  const editModel = React.useCallback((selection: Extract<ExecutableParticipantSelectionV1, { kind: 'model' }>,
    onReplace: (selection: AuthoredExecutableParticipantSelectionV1) => void) => {
    const existingDraft = SessionServerStartSpawnDraftV1Schema.parse(selection.launch);
    setRecipe({ seed: { existingDraft }, target: existingDraft.executionTarget, onChoose: onReplace });
  }, []);
  const busy = input.busy === true;
  const query = input.query ?? '';
  const router = useRouter();
  const sections = React.useMemo<readonly ExecutableParticipantSection[]>(() => {
    if (!input.enabled) return [];
    // A session leads with its Agent's own mark (identity marks always stay); the catalog decides
    // whether one exists, and a session without a recorded Agent keeps the neutral glyph.
    const sessionMark = (agentId: string | null | undefined, machineId: string | null | undefined) => (
      <SessionAgentCatalogIdentityIcon agentId={agentId ?? ''} machineId={machineId ?? null} serverId={serverId} size={ICON_SIZE.md} />
    );
    const modelMark = (
      <Icon
        name="sparkle"
        size={ICON_SIZE.md}
        color={theme.colors.text.secondary}
      />
    );
    const needle = query.trim().toLocaleLowerCase();
    const matches = (text: string) =>
      needle.length === 0 || text.toLocaleLowerCase().includes(needle);
    const sessions: ExecutableParticipantSectionOption[] = [];
    let listedSessions = 0;
    const readinessByMachineId = new Map(launchMachines.map((machine) => [machine.id,
      resolveMachineSpawnReadiness({ machine, selectedMachineId: machine.id, scope: input.accountLifetime.scope })]));
    const bots: ExecutableParticipantSectionOption[] = [];
    for (const candidate of candidates.candidates) {
      if (candidate.kind !== 'session' || !matches(
        [candidate.label ?? t('session.collaboration.discussion.participants.session'), candidate.contextLabel].filter(Boolean).join(' '),
      )) continue;
      if (!candidate.bot) listedSessions += 1;
      (candidate.bot ? bots : sessions).push({
        id: `session:${candidate.selection.session.sessionId}`,
        testID: `discussion-invite-session-${candidate.selection.session.sessionId}`,
        label: candidate.label ?? t('session.collaboration.discussion.participants.session'),
        // Who it is, then how recently it worked (lab dpRev `two`: "Pi on NLDW4 · 2 m ago").
        subtitle: readinessSubtitle(candidate.readiness, [candidate.contextLabel, candidate.lastActivityAt == null ? null
          : formatRelativeTimeShort(candidate.lastActivityAt, Date.now())].filter(Boolean).join(' · ')),
        icon: sessionMark(candidate.agentId, candidate.machineId),
        ...(candidate.bot ? { titleAccessory: (
          <StatusPill variant="neutral" hideDot labelVariant="phrase" label={t('sessionsList.conditionBot')} />
        ) } : {}),
        disabled: busy,
        readiness: candidate.readiness,
        // A Session's own readiness is read once it is highlighted; until then its Machine says whether it can answer.
        // A Bot runs with its Team's setup.
        pick: readinessCause(candidate.readiness ?? (candidate.bot || !candidate.machineId ? null
          : readinessByMachineId.get(candidate.machineId))) === null,
        ...(candidate.borrowed ? { borrowed: true } : {}),
        repair: candidate.repair,
        onHighlight: () => onReadinessSessionChange?.(candidate.selection.session.sessionId),
        onPressIn: () => onReadinessSessionChange?.(candidate.selection.session.sessionId),
        onSelect: () => onChoose(candidate.selection, { bot: candidate.bot === true }),
      });
    }
    const stateRow = (
      id: string,
      label: string,
      icon: React.ReactElement,
      extra: Partial<ExecutableParticipantSectionOption>,
    ): ExecutableParticipantSectionOption => ({
      id: `sessions:${id}`,
      testID: `discussion-invite-sessions-${id}`,
      label,
      subtitle: '',
      icon,
      command: true,
      onHighlight: () => onReadinessSessionChange?.(null),
      onPressIn: () => onReadinessSessionChange?.(null),
      ...extra,
    });
    const spinner = <ActivitySpinner size={iconMatchedSpinnerSize(ICON_SIZE.md)} color={theme.colors.text.tertiary} />;
    const { status, hasMore, loadingMore, pageFailed } = candidates.sessions;
    const retryRow = (label: string) => stateRow(
      'retry',
      label,
      <Icon name="arrow-clockwise" size={ICON_SIZE.md} color={theme.colors.text.secondary} />,
      { subtitle: t('workflows.conversation.retryLoadingSessions'), onSelect: () => { void candidates.sessions.retry(); } },
    );
    // The query owner's real state, in place: a first read that has not landed is neither empty nor
    // pagination; only a held continuation offers More, and a failed page keeps what was loaded.
    if (status === 'loading') {
      sessions.push(stateRow('loading', t('workflows.conversation.sessionsLoading'), spinner, { disabled: true }));
    } else if (status === 'failed') {
      sessions.push(retryRow(t('workflows.conversation.sessionsFailed')));
    } else if (status === 'ready' && needle.length === 0) {
      if (pageFailed) {
        sessions.push(retryRow(t('session.collaboration.discussion.participants.moreSessionsFailed')));
      } else if (loadingMore) {
        sessions.push(stateRow('more', t('session.collaboration.discussion.secondOpinion.moreSessions'), spinner, { disabled: true }));
      } else if (hasMore) {
        sessions.push(stateRow(
          'more',
          t('session.collaboration.discussion.secondOpinion.moreSessions'),
          <Icon name="dots-three" size={ICON_SIZE.md} color={theme.colors.text.tertiary} />,
          { onSelect: () => { void candidates.sessions.loadMore(); } },
        ));
      }
    }
    const machineById = new Map(launchMachines.map((machine) => [machine.id, machine]));
    const models: ExecutableParticipantSectionOption[] = candidates.candidates.flatMap(candidate => candidate.kind === 'model' && matches(candidate.label)
      ? [{ id: candidate.key, label: candidate.label, subtitle: readinessSubtitle(candidate.readiness, ''), icon: modelMark, disabled: busy,
          readiness: candidate.readiness, pick: readinessCause(candidate.readiness) === null, repair: candidate.repair,
          onHighlight: () => onReadinessSessionChange?.(null), onPressIn: () => onReadinessSessionChange?.(null), onSelect: () => onChoose(candidate.selection) }] : []);
    // Nothing of the viewer's can answer (lab flOpinion:emptyP): every Machine of theirs is not ready and every
    // listed Session of theirs runs on one of them. Said once, leading the list, from the facts the rows already
    // carry; Bots run with their Team's setup and stay choosable. Unknown readiness never counts as not ready.
    // A viewer with no Machine at all and nothing else to choose gets the same line, naming how to add one; a
    // Machine list that has not loaded is unknown, not empty.
    const noMachineToAnswer = needle.length === 0 && noAgentToOffer;
    const nothingCanAnswer = noMachineToAnswer || (needle.length === 0 && status === 'ready' && launchMachines.length > 0
      && [...readinessByMachineId.values()].every((readiness) => readinessCause(readiness) !== null)
      && candidates.candidates.every((candidate) => candidate.kind === 'session'
        ? candidate.bot === true || (candidate.machineId != null && machineById.has(candidate.machineId))
        : candidate.kind !== 'model' || readinessCause(candidate.readiness) !== null));
    if (nothingCanAnswer) {
      const showModels = models.length > 0 && (!input.people || input.people.includeModels);
      (showModels ? models : sessions).unshift(stateRow(
        'unavailable',
        t('session.collaboration.discussion.secondOpinion.nothingCanAnswer'),
        <Icon name="cloud-slash" size={ICON_SIZE.md} color={theme.colors.text.tertiary} />,
        noMachineToAnswer
          ? { subtitle: t('addFlows.addMachineDescription'),
            onSelect: () => router.push(buildMachineAddHref({ serverId }) as never),
            // The next step reads as one, as "Find friends" does for people.
            rightAccessoryOutsidePressable: true,
            rightAccessory: <TextLinkButton testID="discussion-invite-add-machine" tone="strong" size="meta"
              label={t('settings.addMachine')} onPress={() => router.push(buildMachineAddHref({ serverId }) as never)} /> }
          : { subtitle: t('session.collaboration.discussion.secondOpinion.nothingCanAnswerBody'), disabled: true },
      ));
    }
    const sections: ExecutableParticipantSection[] = [];
    if (sessions.length)
      sections.push({
        kind: 'static',
        id: 'agents-sessions',
        title: t('session.collaboration.discussion.manage.sessionsGroup'),
        // How listed Sessions answer; said only over Sessions, never over a status line alone.
        ...(listedSessions > 0 ? { rightAccessory: (
          <Text numberOfLines={1} style={{ ...Typography.variant('meta'), color: theme.colors.text.tertiary }}>
            {sessionsContext}
          </Text>
        ) } : {}),
        options: sessions,
      });
    if (bots.length)
      sections.push({
        kind: 'static',
        id: 'agents-bots',
        title: t('bots.title'),
        options: bots,
      });
    if (models.length && (!input.people || input.people.includeModels))
      sections.push({
        kind: 'static',
        id: 'agents-models',
        title: t('session.collaboration.discussion.manage.modelsGroup'),
        options: models,
      });
    return sections;
  }, [
    busy,
    candidates.candidates,
    candidates.sessions,
    input.accountLifetime.scope,
    input.enabled,
    input.people,
    launchMachines,
    noAgentToOffer,
    router,
    query,
    onChoose,
    onReadinessSessionChange,
    presence,
    serverId,
    sessionsContext,
    theme.colors.text.secondary,
    theme.colors.text.tertiary,
  ]);
  // New Discussion: the Home's people lead, listed at once and narrowed as the person types through the
  // shared directory (its own pagination and cancellation); the viewer is never offered to themselves.
  const people = input.people;
  const viewerAccountId = input.accountLifetime.scope.accountId;
  const chosenPeople = React.useMemo(() => people?.chosen.map(principal => chosenNames[principal.key] ?? principal)
    ?? NO_CHOSEN_PEOPLE, [chosenNames, people?.chosen]);
  const resolvePeople = candidates.people.resolve;
  const peopleSection = React.useMemo<SelectionListSectionDescriptor | null>(() => {
    if (!people || !input.enabled) return null;
    const toOption = (principal: SharePrincipalPresentation): ExecutableParticipantSectionOption[] => {
      const ref = principal.ref;
      if (ref.kind !== 'account' || ref.accountId === viewerAccountId) return [];
      const accessory = people.rightAccessory?.(principal);
      return [{ id: `account:${ref.accountId}`,
        testID: `discussion-invite-person-${ref.accountId}`,
        label: principal.displayName,
        ...(principal.secondaryLabel ? { subtitle: principal.secondaryLabel } : {}),
        accessibilityLabel: principal.accessibilityLabel,
        ...(accessory ? { rightAccessory: accessory, rightAccessoryOutsidePressable: true } : {}),
        icon: () => <SharePrincipalVisual host={SHARE_SHEET_HOST} principal={principal} testID={`discussion-invite-person-visual-${ref.accountId}`} />,
        disabled: busy || people.fixed === true,
        onSelect: () => {
          rememberChosen(principal);
          people.onChoose({ kind: 'account', accountId: ref.accountId }, principal);
        } }];
    };
    return {
      kind: 'dynamic', id: 'people', title: people.title,
      resolverKey: JSON.stringify(['people', candidates.people.resolverKey ?? 'account', busy, people.fixed === true, chosenPeople, people.rightAccessoryKey]),
      resultFiltering: 'provider', resultTransition: 'none', loadingSkeletonRows: 1,
      resolve: async (query, signal) => {
        const found = (await resolvePeople(query, signal)).map(candidate => candidate.principal);
        if (query.trim()) return { options: found.flatMap(toOption) };
        const chosenKeys = new Set(chosenPeople.map(chosen => chosen.key));
        return { options: [...chosenPeople, ...found.filter(principal => !chosenKeys.has(principal.key))].flatMap(toOption) };
      },
    };
  }, [busy, candidates.people.resolverKey, chosenPeople, input.enabled, people, rememberChosen, resolvePeople, viewerAccountId]);
  // Add an agent (lab dpRev `add`) opens its recipe where a new participant starts.
  const consumerSessionId = input.consumerSessionId ?? null;
  const preferredMachineId = input.preferredMachineId ?? null;
  const preferredDirectory = input.preferredDirectory;
  const seedProfileId = input.seedProfileId ?? null;
  const hostMachineId = input.place?.machineId ?? null;
  const hostDirectory = input.place?.directory;
  const newAgentChangesFiles = input.newAgentChangesFiles === true;
  const addAgent = React.useMemo(() => launchMachines.length === 0 ? null : () => {
    const place = hostMachineId ? { machineId: hostMachineId, directory: hostDirectory }
      : resolveNewParticipantPlace({ scope: input.accountLifetime.scope, launchMachines, consumerSessionId, preferredMachineId, preferredDirectory });
    if (!place) return;
    const { machineId, directory } = place;
    const agentTarget = readConsumerSessionAgentTarget(serverId, consumerSessionId, machineId);
    setRecipe({ seed: { ...(newAgentChangesFiles ? {} : { permissionMode: 'read-only' as const }), ...(directory ? { directory } : {}), ...(agentTarget ? { agentTarget } : {}),
      ...(seedProfileId ? { profileId: seedProfileId } : {}) },
      target: { serverId, machineId }, onChoose });
  }, [consumerSessionId, hostDirectory, hostMachineId, input.accountLifetime.scope, launchMachines, newAgentChangesFiles, onChoose, preferredDirectory, preferredMachineId, seedProfileId, serverId]);
  const recipeEditor = input.enabled && recipe ? <SessionServerStartDraftRecipeEditor
    seed={recipe.seed} target={recipe.target} accountLifetime={input.accountLifetime}
    requireWorkspaceWriteDenial={input.requireWorkspaceWriteDenial}
    onResolve={(draft, preset) => {
      setRecipe(null);
      if (!draft || !input.accountLifetime.isCurrent()) return;
      if (preset && input.takesPresets) {
        const { executionTarget, directory, terminal } = draft;
        recipe.onChoose({ kind: 'agent', choice: { kind: 'preset', ...preset },
          placement: { executionTarget, directory, ...(terminal ? { terminal } : {}) } });
        return;
      }
      const selection = normalizeExecutableParticipantSelectionV1({ kind: 'model', launch: projectDiscussionModelParticipantLaunchV1(draft) });
      if (selection) recipe.onChoose(selection);
    }} /> : null;
  // A host that shows the recipe in a popover closes it with the popover; nothing is chosen.
  const closeRecipe = React.useCallback(() => setRecipe(null), []);
  return { sections, peopleSection, sessions: candidates.sessions, recipeEditor, editModel, closeRecipe, addAgent, offersAgents: !noAgentToOffer };
}

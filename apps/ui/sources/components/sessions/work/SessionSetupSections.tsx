import * as React from 'react';
import { SessionApprovalProfileSection } from './SessionApprovalProfileSection';
import { BotTemplateSourceWorkflowNeeds, SessionTemplateSection } from '@/components/sessions/bots/templates/SessionTemplateSection';
import { View } from 'react-native';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';

import { SessionRoleValueRow } from '@/components/roles/session/sessionRole';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SessionTriggerHistoryScope } from '@/components/workflows/triggers/SessionTriggerHistoryScope';
import { SubjectTriggersSection } from '@/components/workflows/triggers/SubjectTriggersSection';
import { SessionWritesHereSection } from '@/components/workflows/triggers/SessionWritesHereSection';
import {
  useResourceAutomationPreview,
  useResourceAutomationsSectionDeferred,
  type ResourceAutomationsSectionDeferredRead,
  type ResourceAutomationsSectionRead,
} from '@/components/workflows/triggers/useResourceAutomationsSection';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { SessionWaitingDates } from '@/components/workflows/run/SessionWaitingDates';
import { parseExactTurnAutomationPrefillRoute } from '@/components/automations/sessionLifecycle/exactTurnAutomationPrefill';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { projectScheduledWorkflowRows } from '@/components/workflows/triggers/scheduledWorkflowRows';
import type { AccountTriggerRow } from '@/components/workflows/triggers/accountTriggerRows';
import { buildReviewHabitTriggerRequest, findReviewHabitRow, readReviewHabitReviewers, readReviewHabitTesting,
  readReviewHabitTestingStep, REVIEW_HABIT_WHEN_KIND, setReviewHabitTesters, setReviewHabitWhenKind,
  type ReviewHabitCadence, type ReviewHabitTesting } from '@/components/reviews/habit/reviewHabit';
import { isSessionLifecycleWhen } from '@/components/workflows/triggers/sessionTriggerForm';
import { ReviewHabitControl, ReviewHabitReviewerSetup, alertReviewHabitWriteFailed } from '@/components/reviews/habit/ReviewHabitSetup';
import { ReviewHabitTesterSetup, ReviewHabitTestingRow } from '@/components/reviews/habit/ReviewHabitTesting';
import { createReviewTryItStep, type ReviewTryItStep } from '@/components/reviews/start/reviewTryItDraft';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionStateFieldFromMetadata } from '@happier-dev/agents';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { WaysToHelpEntry } from '@/components/sessions/ways/WaysToHelpEntry';
import { t } from '@/text';

import { SessionHooksSection } from './hooks/SessionHooksSection';
import { SessionContextSection } from './context/SessionContextSection';
import { SessionContextLayersScope } from './context/SessionContextLayersScope';
import { BotAnswersSection } from '@/components/sessions/channelAnswers/BotAnswersSection';
import { SessionInstructionsSection } from './instructions/SessionInstructionsSection';
import { SessionMemorySection } from './memory/SessionMemorySection';
import { SessionNotesSection } from './roles/SessionNotesSection';
import { SessionBotSettingsSection } from './SessionBotSettingsSection';
import { SessionCrewSetupRow } from './SessionCrewSetupRow';
import { SessionVoiceSection } from './voice/SessionVoiceSection';
import {
  WorkSection,
  WorkSectionPlacementProvider,
  WorkSectionSetupDisclosureProvider,
} from './WorkSection';
import { SessionPaneLazyLoader } from '@/components/sessions/panes/SessionPaneLazyLoader';
import { sessionInfoDisclosuresState, useSessionInfoSectionExpanded } from '@/sync/domains/state/disclosureUiState';
import { useSessionSetupDisclosure } from './useSessionSetupDisclosure';
import { projectComingUp } from './SessionWorkComingUp';
import { useSessionSkillCount } from '@/sync/domains/capabilities/session/useSessionCapabilities';

const loadSessionSkillsPane = async () => (await import('@/components/sessions/capabilities/SessionSkillsPane')).SessionSkillsPane;

/**
 * Skills open in place like every Setup row (owner 11-15 C5), on the same Skills component the rail's Skills
 * panel hosts (one component, two hosts). The rail owns pinning, so the row carries no pin.
 */
function SessionSkillsRow(props: Readonly<{ sessionId: string; serverId: string }>) {
  const count = useSessionSkillCount(props.sessionId, props.serverId);
  return (
    <WorkSection testID="session-setup-skills" nativeID="skills" anatomy="page" icon="lightbulb"
      title={t('capabilities.skills.title')} count={count ?? 0} summary={count === null ? '—' : String(count)}
      setupDefaultExpanded={false}>
      <SessionPaneLazyLoader load={loadSessionSkillsPane} props={{ sessionId: props.sessionId, serverId: props.serverId, presentation: 'embedded' }}
        testID="session-setup-skills-loading" />
    </WorkSection>
  );
}

/** Where `/session/[id]/triggers` brings the person: the Triggers section of the Session's Info page. */
export const SESSION_SETUP_TRIGGERS_ANCHOR_ID = 'session-setup-triggers';

/**
 * How this agent is set up (calm-shell lab csinfo I2, P2 R06): the Session's Info answers it in the
 * order you'd ask — Role · Crew · Instructions · Memory · Context · Voice · Notes, and Automations last: the
 * row that opens what starts from this session and what writes into it ({@link SessionHabitsSection}).
 * The Work pane keeps only what's happening.
 *
 * The sections are the same components the Work pane used to host, moved with their owners; on this
 * page they take the configuration-page section anatomy through `WorkSectionPlacementProvider`.
 */
export const SessionSetupSections = React.memo(function SessionSetupSections(
  props: Readonly<{
    session: Session;
    serverId: string;
    /** Opens the Session's automations; left out where this surface offers none. */
    onOpenAutomations?: () => void;
  }>,
) {
  const { session, serverId } = props;
  // A Bot reads Instructions · Memory · Voice · Triggers (plan 65, D44), so the Context it inherits
  // follows its Triggers; an ordinary Session keeps Context beside the Memory it reads (lab `c-mem O`).
  const isBot = readSessionBotV1(session.metadata?.bot)?.kind === 'bot';
  const context = (
    <SessionContextSection session={session} serverId={serverId} />
  );
  const disclosure = useSessionSetupDisclosure();
  return (
    <>
    {/* The providers stand around the group: every section is a row of its own in it, with that row's hairline. */}
    <SessionContextLayersScope session={session} serverId={serverId}>
    <WorkSectionPlacementProvider value="setup">
    <WorkSectionSetupDisclosureProvider value={disclosure}>
    <ItemGroup
      testID="session-setup"
      title={t('sessionPages.info.setupTitle')}
      description={t('sessionPages.info.setupDescription')}
    >
      {/* The role leads, as one value row that opens its picker. */}
      <SessionRoleValueRow
        sessionId={session.id}
        serverId={serverId}
        testID="session-setup-role-value"
        icon={<Icon name="person" />}
      />
      <SessionCrewSetupRow session={session} serverId={serverId} />
      <SessionApprovalProfileSection session={session} serverId={serverId} />
      <SessionInstructionsSection session={session} serverId={serverId} />
      {isBot ? <BotAnswersSection session={session} serverId={serverId} /> : null}
      <SessionMemorySection session={session} serverId={serverId} />
      <SessionSkillsRow sessionId={session.id} serverId={serverId} />
      <SessionHooksSection session={session} serverId={serverId} />
      {isBot ? null : context}
      <SessionVoiceSection session={session} serverId={serverId} />
      {isBot ? context : null}
      <SessionNotesSection sessionId={session.id} serverId={serverId} />
      {/* A Bot's stands among its automations. */}
      {props.onOpenAutomations && !isBot && isSessionAccessOwner(session.access, session.accessLevel)
        ? <WaysToHelpEntry sessionId={session.id} serverId={serverId} />
        : null}
      {props.onOpenAutomations
        ? <SessionAutomationsRow sessionId={session.id} serverId={serverId} onPress={props.onOpenAutomations} />
        : null}
    </ItemGroup>
    </WorkSectionSetupDisclosureProvider>
    </WorkSectionPlacementProvider>
    </SessionContextLayersScope>
    {isBot ? <SessionBotSettingsSection session={session} serverId={serverId} /> : null}
    {/* Template follows Setup as its own section (r2 Info Template row). */}
    <SessionTemplateSection session={session} serverId={serverId} />
    </>
  );
});

/**
 * Habits (lab csinfo I2): what starts from this session, then what writes into it, as one section,
 * closing on the way to every automation of the session. `?trigger=` deep links land on its anchor.
 */
type SessionHabitsSectionProps = Readonly<{
    sessionId: string;
    serverId: string;
    onOpenAllAutomations?: () => void;
    offlineStatedAbove?: boolean;
    frame?: React.ComponentType<SessionHabitsFrameProps>;
}>;

export type SessionHabitsFrameProps = Readonly<{
    session: Session | null;
    serverId: string;
    sessionId: string;
    title: string;
    automations: ResourceAutomationsSectionDeferredRead | ResourceAutomationsSectionRead;
    children: React.ReactNode;
}>;

/** One Session of one Home: the canonical subject names that Home's portable identity, once its Account is admitted. */
function useSessionAutomationsHomeId(serverId: string): string | null {
  const scope = useActiveServerAccountScope(serverId);
  const homeId = resolvePortableServerIdentityForRoutingId(serverId);
  return scope && homeId && areServerProfileIdentifiersEquivalent(scope.serverId, serverId) ? homeId : null;
}

export const SessionHabitsSection = React.memo(function SessionHabitsSection(props: SessionHabitsSectionProps) {
  const homeId = useSessionAutomationsHomeId(props.serverId);
  return homeId ? <SessionHabitsContent {...props} homeId={homeId} /> : null;
});

/** Setup's last row: how many automations the Session has, and the way to them. */
export function SessionAutomationsRow(props: Readonly<{ sessionId: string; serverId: string; onPress: () => void }>) {
  const homeId = useSessionAutomationsHomeId(props.serverId);
  return homeId ? <SessionAutomationsSummary sessionId={props.sessionId} homeId={homeId} onPress={props.onPress} /> : null;
}

function SessionAutomationsSummary(props: Readonly<{ sessionId: string; homeId: string; onPress: () => void }>) {
  const subject = React.useMemo(() => ({ kind: 'session' as const, serverId: props.homeId, sessionId: props.sessionId }), [props.homeId, props.sessionId]);
  const { selectedRows, status, isComplete } = useResourceAutomationPreview(subject, { readTitles: false, readAllPages: true });
  const { enabledCount, failedCount } = React.useMemo(() => projectComingUp(selectedRows), [selectedRows]);
  const none = selectedRows.length === 0;
  return <><Item testID="session-info-automations-summary" icon={<Icon name="calendar" />}
    title={t('sessionWork.comingUp.automations')}
    detail={status === 'ready' && isComplete ? none ? t('sessionPages.info.automationsNone') : joinHappierFacts(t('sessionWork.comingUp.enabledCount', { count: enabledCount }),
      failedCount > 0 ? t('sessionWork.comingUp.failedCount', { count: failedCount }) : null) : undefined}
    onPress={props.onPress} /><SessionWaitingDates sessionId={props.sessionId} /></>;
}

const NO_SETS: readonly never[] = [];
const NO_RETRY = () => {};

function SessionHabitsContent(props: SessionHabitsSectionProps & Readonly<{ homeId: string }>) {
  const { sessionId } = props;
  const shell = useSessionViewShellSession(sessionId, props.serverId);
  const ownerMetadata = shell && isSessionContentReadable(readSessionContentAvailability(shell))
    ? readSessionOwnerMetadataView(shell)
    : null;
  const templateWorkflowNeeds = ownerMetadata
    ? readSessionStateFieldFromMetadata(ownerMetadata, 'intent.templateInstance')?.sourceWorkflowNeeds
    : undefined;
  const [title] = useSessionDisplayTitles([{ sessionId, serverId: props.serverId }]);
  const subject = React.useMemo(() => ({ kind: 'session' as const, serverId: props.homeId, sessionId }), [props.homeId, sessionId]);
  // W8-FIN-01 / W09: destination runs and Account-wide "Writes here" schedules load only while "Writes here" is expanded.
  const writesHereExpanded = useSessionInfoSectionExpanded('writesHere') ?? false;
  const onWritesHereExpandedChange = React.useCallback((next: boolean) => {
    sessionInfoDisclosuresState.set('writesHere', next);
  }, []);
  // One intake for the section and what writes here: the shared hook owns the Session watcher once.
  const automations = useResourceAutomationsSectionDeferred({
    subject,
    subjectName: title ?? '',
    accountDestinationsDemanded: writesHereExpanded,
  });
  const session = automations.session;
  const sessionSets = session?.sets ?? NO_SETS;
  const destination = useWorkflowRunWindow(`destination:${sessionId}`, {
    enabled: writesHereExpanded,
    demanded: writesHereExpanded,
  });
  // Scheduled work that writes here comes from Account-lifetime sets; a row the section already lists stays there.
  const listed = React.useMemo(() => new Set([...automations.rows, ...automations.also].map(row => row.automationId)),
    [automations.rows, automations.also]);
  const scheduledRows = React.useMemo(() => writesHereExpanded
    ? projectScheduledWorkflowRows(sessionSets, sessionId)
        .filter(row => row.set.scopeSessionId !== sessionId && !listed.has(row.set.automationId))
    : NO_SETS, [writesHereExpanded, sessionSets, sessionId, listed]);
  const sessionStatus = session?.status ?? 'ready';
  const sessionRetry = session?.retry;
  const scheduled = React.useMemo(() => ({
    available: true, rows: scheduledRows, status: sessionStatus, retry: sessionRetry ?? NO_RETRY, serverId: props.serverId,
  }), [scheduledRows, sessionStatus, sessionRetry, props.serverId]);
  const read = automations.read;
  const retry = React.useCallback(() => {
    read.retry();
    sessionRetry?.();
    if (writesHereExpanded) {
      if (destination.loadMoreFailed) destination.loadMore();
      else destination.retry();
    }
  }, [read.retry, sessionRetry, writesHereExpanded, destination.loadMoreFailed, destination.loadMore, destination.retry]);
  const status: typeof read.status = read.status === 'failed' || sessionStatus === 'failed'
    || (writesHereExpanded && (destination.status === 'failed' || destination.loadMoreFailed))
    ? 'failed'
    : read.status;
  // A read that failed while the Machine was away is read again when it returns, without a Retry tap.
  const { machineReachable } = useSessionMachineReachability(sessionId, props.serverId);
  const retryRef = React.useRef({ status, retry });
  retryRef.current = { status, retry };
  React.useEffect(() => {
    if (machineReachable && retryRef.current.status === 'failed') retryRef.current.retry();
  }, [machineReachable]);
  // "Review my changes" is one of this Session's own triggers, drawn as its habit control rather than a row.
  const habitRow = React.useMemo(() => findReviewHabitRow(automations.rows), [automations.rows]);
  const triggerRows = React.useMemo(() => habitRow ? automations.rows.filter(row => row !== habitRow) : automations.rows,
    [automations.rows, habitRow]);
  // The selected trigger read owns placeholders. Secondary reads share failure and retry presentation.
  const combined = React.useMemo(() => ({ ...automations, rows: triggerRows,
    read: { ...read, status, retry, failure: read.failure ?? session?.failure } }),
    [automations, triggerRows, read, status, retry, session?.failure]);
  // Who the habit runs is its own saved trigger's inputs (the Session's lifetime set).
  const habitSet = habitRow ? sessionSets.find(set => set.automationId === habitRow.automationId) ?? null : null;
  const habitReviewers = React.useMemo(() => readReviewHabitReviewers(habitSet), [habitSet]);
  const habitTesting = React.useMemo(() => readReviewHabitTesting(habitSet), [habitSet]);
  const machineId = ownerMetadata?.machineId;
  const directory = ownerMetadata?.path;
  const habitPlace = React.useMemo(() => machineId && directory ? { machineId, directory } : null, [machineId, directory]);
  const habit = useSessionReviewHabit({ sessionId, homeId: props.homeId, serverId: props.serverId, automations, habitRow,
    reviewers: habitReviewers, testing: habitTesting, place: habitPlace, ready: read.status === 'ready' });
  // The standalone Automations route preserves exact-turn prefills and trigger reveals.
  const params = useLocalSearchParams();
  const exactTurn = parseExactTurnAutomationPrefillRoute(params);
  const exactTurnPrefill = exactTurn.kind === 'valid' && exactTurn.prefill.sourceSessionId === sessionId ? exactTurn.prefill : undefined;
  const content = (
    <WorkSectionPlacementProvider value="page">
      <SessionTriggerHistoryScope>
        <View nativeID={SESSION_SETUP_TRIGGERS_ANCHOR_ID} collapsable={false}>
          <SubjectTriggersSection testID="session-automations-editor" subject={subject} subjectName={title ?? ''} automations={combined}
            showFailedRunLinks={Boolean(props.frame)}
            exactTurnPrefill={exactTurnPrefill}
            // Work's "+" › Add a trigger… lands here (`/session/[id]/triggers?addTrigger=<token>`) and opens the builder once.
            {...(typeof params.addTrigger === 'string' ? { openNewToken: params.addTrigger } : {})}
            offlineStatedAbove={props.offlineStatedAbove}
            {...(typeof params.trigger === 'string' ? { revealAutomationId: params.trigger } : {})}
            {...(typeof params.triggerId === 'string' ? { revealTriggerId: params.triggerId } : {})}
            {...(params.view === 'history' && typeof params.triggerId === 'string' ? { revealTriggerIntent: 'history' as const } : {})}
            leading={<>{habit}
              {templateWorkflowNeeds?.length ? (
                <BotTemplateSourceWorkflowNeeds subject={subject} workflows={templateWorkflowNeeds}
                  pullRequestLinks={session?.pullRequestLinks} accountLifetime={automations.accountLifetime} />
              ) : null}
            </>}
            hasRetainedContent={Boolean(templateWorkflowNeeds?.length) || habitRow !== null || scheduledRows.length > 0 || (writesHereExpanded && destination.runIds.length > 0)}>
            {props.onOpenAllAutomations ? (
              <Item
                testID="session-habits-all-automations"
                icon={<Icon name="tree-structure" />}
                title={t('sessionPages.info.allAutomations')}
                onPress={props.onOpenAllAutomations}
              />
            ) : null}
          </SubjectTriggersSection>
          {/* What writes into this Session, under its own quiet label as "Also runs here" is (F1): a schedule and the
              Run it started read as two things that write here, not one workflow listed twice. */}
          <SessionWritesHereSection sessionId={sessionId} serverId={props.serverId}
            scheduled={scheduled} read={destination}
            expanded={writesHereExpanded} onExpandedChange={onWritesHereExpandedChange} />
        </View>
      </SessionTriggerHistoryScope>
    </WorkSectionPlacementProvider>
  );
  const Frame = props.frame;
  return Frame ? <Frame session={shell} sessionId={sessionId} serverId={props.serverId}
    title={title ?? ''} automations={automations}>{content}</Frame> : content;
}

type ReviewHabitTestingDraft = Readonly<{
  sessionId: string;
  /** The person switched testing on or pressed Change: who tries it is being chosen. */
  asking: boolean;
  /** The unsaved choice, kept until it is saved, cancelled or the person leaves. */
  step: ReviewTryItStep | null;
  /** What was switched off here, so switching on again brings it back. */
  switchedOff: ReviewHabitTesting | null;
}>;

/**
 * The Session's review habit switches through the trigger editor. Choosing a cadence for the first time opens
 * who reviews, then writes the trigger through the same editor's writer.
 */
function useSessionReviewHabit(params: Readonly<{
  sessionId: string;
  homeId: string;
  automations: ResourceAutomationsSectionDeferredRead | ResourceAutomationsSectionRead;
  habitRow: AccountTriggerRow | null;
  reviewers: ReturnType<typeof readReviewHabitReviewers>;
  testing: ReviewHabitTesting | null;
  /** Where the Session runs. */
  place: React.ComponentProps<typeof ReviewHabitTesterSetup>['place'];
  serverId: string | null;
  ready: boolean;
}>): React.ReactNode {
  const { sessionId, homeId, habitRow } = params;
  const { editor, accountLifetime } = params.automations;
  const [setup, setSetup] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; cadence: ReviewHabitCadence }> | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [storedDraft, setStoredDraft] = React.useState<ReviewHabitTestingDraft | null>(null);
  const draft = storedDraft?.sessionId === sessionId ? storedDraft : null;
  const patchDraft = React.useCallback((patch: Partial<ReviewHabitTestingDraft>) => setStoredDraft(current => ({
    asking: false, step: null, switchedOff: null, ...(current?.sessionId === sessionId ? current : {}), ...patch, sessionId,
  })), [sessionId]);
  const change = React.useCallback((row: AccountTriggerRow, next: 'off' | ReviewHabitCadence) => {
    if (next === 'off') {
      patchDraft({ asking: false });
      void editor.toggle(row, false);
      return;
    }
    const kind = REVIEW_HABIT_WHEN_KIND[next];
    void editor.toggle(row, true, when => {
      if (!isSessionLifecycleWhen(when)) return null;
      return when.kind === kind ? when : setReviewHabitWhenKind(when, kind);
    });
  }, [editor, patchDraft]);
  const openReviewers = React.useCallback((row: AccountTriggerRow, anchor: React.RefObject<View | null>) => {
    void editor.open(row, anchor);
  }, [editor]);
  const setUp = React.useCallback((cadence: ReviewHabitCadence) => {
    const lifetime = accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : accountLifetime;
    if (lifetime?.isCurrent()) setSetup({ lifetime, cadence });
  }, [accountLifetime]);
  const cancel = React.useCallback(() => {
    setSetup(null);
    patchDraft({ asking: false });
  }, [patchDraft]);
  const choose = React.useCallback(async (reviewer: ReviewReviewerSelectionV1) => {
    setSetup(null);
    if (!setup?.lifetime.isCurrent()) return;
    const { cadence, lifetime } = setup;
    const request = buildReviewHabitTriggerRequest({ kind: 'session', homeId, sessionId }, [reviewer], cadence);
    if (!request) return;
    setSaving(true);
    try {
      await editor.add(request, lifetime);
    } catch (error) {
      alertReviewHabitWriteFailed(error);
      patchDraft({ asking: false });
    } finally {
      setSaving(false);
    }
  }, [editor, homeId, patchDraft, sessionId, setup]);
  const { testing } = params;
  const reviewing = habitRow !== null && !habitRow.off;
  const pending = saving || (habitRow !== null && editor.pending.has(habitRow.automationId));
  const writeTesting = async (row: AccountTriggerRow, next: ReviewHabitTesting | null) =>
    await editor.changeInputs(row, inputs => setReviewHabitTesters(inputs, next));
  const toggleTesting = async (next: boolean) => {
    if (!next) {
      patchDraft({ asking: false, ...(testing ? { switchedOff: testing } : {}) });
      if (habitRow && reviewing && testing) await writeTesting(habitRow, null);
      return;
    }
    // Testers accompany a review, so switching them on turns that on first; who tries it is asked once it is.
    if (!habitRow) {
      setUp('eachTurn');
      patchDraft({ asking: true });
      return;
    }
    if (!reviewing) await editor.toggle(habitRow, true);
    if (testing) return;
    if (reviewing && draft?.switchedOff && !draft.step) await writeTesting(habitRow, draft.switchedOff);
    else patchDraft({ asking: true });
  };
  const step = draft?.step ?? (testing ?? draft?.switchedOff ? readReviewHabitTestingStep((testing ?? draft?.switchedOff)!) : null);
  const [emptyStep] = React.useState(createReviewTryItStep);
  const testersLifetime = draft?.asking && reviewing
    ? accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : accountLifetime : null;
  return (
    <ReviewHabitControl status={params.ready ? 'ready' : 'loading'} row={habitRow}
      reviewers={params.reviewers} serverId={params.serverId}
      pending={pending}
      testing={<ReviewHabitTestingRow on={draft?.asking === true || (reviewing && testing !== null)} testing={testing} serverId={params.serverId}
        disabled={pending || !params.ready} onToggle={next => { void toggleTesting(next); }} onOpenTesters={() => patchDraft({ asking: true })}
        setup={habitRow && testersLifetime ? <ReviewHabitTesterSetup accountLifetime={testersLifetime} consumerSessionId={sessionId}
          place={params.place} step={step ?? emptyStep} saving={pending}
          onStepChange={edit => setStoredDraft(current => current?.sessionId === sessionId
            ? { ...current, step: edit(current.step ?? step ?? emptyStep) } : current)}
          onSave={next => { void writeTesting(habitRow, next).then(saved => { if (saved) patchDraft({ asking: false, step: null, switchedOff: null }); }); }}
          onCancel={() => patchDraft({ asking: false, step: null })} /> : null} />}
      onChange={change} onSetUp={setUp} onOpenReviewers={openReviewers}
      setup={setup ? <ReviewHabitReviewerSetup accountLifetime={setup.lifetime} consumerSessionId={sessionId}
        onChoose={(reviewer) => { void choose(reviewer); }} onCancel={cancel} /> : null} />
  );
}

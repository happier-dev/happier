import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_MENU_ROW_METRICS } from '@happier-dev/plugin-ui/presentation';
import {
  isDiscussionReviewerOnForeignMachineRefusedV1,
  isDiscussionSecondOpinionSourceGrantRepairableV1 as isRepairableSourceGap,
  resolveDiscussionSecondOpinionSourceGrantsV1,
  type DiscussionSecondOpinionSourceV1,
  type DiscussionSecondOpinionPreviewV1,
} from '@happier-dev/protocol/discussions/secondOpinion';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { Item } from '@/components/ui/lists/Item';
import { CollectionListGroupLabel } from '@/components/ui/lists/collection/CollectionList';
import { ContextualStartLabel } from '@/components/sessions/authoring/ContextualStartLabel';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { ReplyQuote } from '@/components/ui/text/ReplyQuote';
import { stripMarkdown } from '@/utils/sessions/messageUtils';
import { DetailsTabHeader } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionCollaborationAvailabilityState } from '@/hooks/session/useSessionCollaborationAvailability';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import {
  createDiscussionSecondOpinionController,
  type DiscussionSecondOpinionSnapshot,
} from './discussionSecondOpinionController';
import { ContextualStartComposerBody, firstReadyWhoOption, useContextualStartComposer, useContextualStartParticipantSource, type ContextualStartAdmissibleSet } from '@/components/sessions/authoring/ContextualStartComposer';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import type { SharePrincipalPresentation } from '@/components/sharing/shareSheetTypes';
import { useChosenSharePrincipalPresentations } from '@/components/sharing/useChosenSharePrincipalPresentations';
import { executableParticipantOptionId } from './useExecutableParticipantSections';
import { useFreshOpinionsMachines } from './useDiscussionWorkflowProject';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { discussionFailureLabel } from './discussionFailureLabel';
import { DiscussionErrorCodeV1Schema } from '@happier-dev/protocol/discussions/api';
import { MachineAccessRefusalCodeV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { SessionAccessErrorCodeV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { presentSessionAccessReason } from '@/components/sessions/access/presentSessionAccessFailure';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { resolveAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { describeInlineMachineAgentStartRefusal, isMachineAgentStartRefusalCode } from '@/components/machines/agents/presentMachineAgentStartRefusal';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { isStartRefusedAfterCreation, readSessionSpawnNewFailure, resolveSessionSpawnNewActionFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { describeMachineLockedReason, getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { useExecutableParticipantLabel } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { useDiscussionParticipantProfiles } from './useDiscussionParticipantProfiles';
import { useOpenDiscussion } from './useOpenDiscussion';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { PhoneDetailsStartContext } from '@/components/appShell/panes/details/PhoneDetailsStartSheet';

/**
 * What outlives a tab switch. `suggested`: who the start chose by itself; `null` once the person chose, so it never
 * chooses again.
 */
export type DiscussionSecondOpinionRetained = { controller?: unknown; suggested?: AuthoredExecutableParticipantSelectionV1 | null };
export type DiscussionSecondOpinionIntent = 'second_opinion' | 'discuss';
const OPINION_ADMISSIBLE: ContextualStartAdmissibleSet = {
  who: ['role', 'preset', 'newAgent', 'session', 'bot', 'person'], machine: 'select', folder: 'select',
};

const OPINION_START_AS = { kinds: ['role', 'preset'], answersOnly: true } as const;

type SheetProps = Readonly<{
  active?: boolean;
  source: Extract<DiscussionSecondOpinionSourceV1, { kind: 'session' }>;
  intent: DiscussionSecondOpinionIntent;
  /** The committed answer as the person read it; the quote leads the sheet before any preview. */
  sourceText: string;
  selectionFormat?: 'code' | 'rendered' | 'markdown';
  onClose: () => void;
  /** Opens the Fresh opinions Run through the host's navigation owner. */
  onNavigate: (href: string) => void;
  sourcePaneScopeId?: string;
  /** Lab T3: beside the transcript the form is a Details pane; a phone (or a host without one) gets the sheet. */
  presentation?: 'dialog' | 'pane';
  /** A pane keeps its controller while its tab is open, so switching tabs keeps the draft and an Ask in flight. */
  retained?: DiscussionSecondOpinionRetained;
  /** A pane turns into the Discussion it started, in place; the dialog opens it beside the source instead. */
  onOpenDiscussion?: (discussionId: string, title: string, messageId: string) => void;
}>;

/** What an entry point hands over: everything but where it is presented and how it closes. */
export type DiscussionSecondOpinionRequest = Omit<SheetProps, 'active' | 'onClose' | 'sourcePaneScopeId' | 'presentation' | 'retained' | 'onOpenDiscussion'>;

/** The pane form of the same sheet (lab T3-A), rendered by the Session's Details pane. */
export function DiscussionSecondOpinionPane(props: Omit<SheetProps, 'presentation'>) {
  return (
    <View style={styles.paneBody}>
      <DiscussionSecondOpinionForm {...props} presentation="pane" />
    </View>
  );
}

function sheetTitle(intent: DiscussionSecondOpinionIntent): string {
  return intent === 'discuss'
    ? t('session.collaboration.discussion.secondOpinion.discussTitle')
    : t('session.collaboration.discussion.secondOpinion.title');
}

function DiscussionSecondOpinionForm(props: SheetProps) {
  const serverId = props.source.message.session.serverId;
  // Renewal withdraws execution authority without replacing the editable form; the shared owner decides how long
  // the withdrawn lifetime stays shown. A different Account gets its own form/controller below.
  const { binding, displayBinding } = useServerCredentialAccountScopeDisplayBinding(serverId);
  if (!displayBinding) {
    return (
      <SheetFrame intent={props.intent} subtitle={null} onClose={props.onClose} presentation={props.presentation}>
        <SurfaceStateCard
          size="line"
          kind="unavailable"
          title={t('session.collaboration.discussion.bindingUnavailable')}
        />
      </SheetFrame>
    );
  }
  return <BoundForm key={JSON.stringify(displayBinding.scope)} {...props} binding={displayBinding}
    credentialsAvailable={binding?.isCurrent() === true} />;
}

function BoundForm(
  props: SheetProps &
    Readonly<{ binding: ServerAccountScopeLifetime; credentialsAvailable: boolean }>,
) {
  const { theme } = useUnistyles();
  const { binding } = props;
  const credentialsAvailable = props.credentialsAvailable && binding.isCurrent();
  const featureAvailability = useSessionCollaborationAvailabilityState(
    binding.scope.serverId,
  );
  const availabilityState = credentialsAvailable ? featureAvailability : 'unavailable';
  // The controller issues actions, so its boundary intentionally fails closed while the sheet presents loading.
  const availability = availabilityState === 'available' ? 'available' : 'unavailable';
  const sourceSession = props.source.message.session;
  const anchor = React.useMemo(() => ({ kind: 'session' as const, sessionId: sourceSession.sessionId,
    messageId: props.source.message.messageId }), [props.source.message.messageId, sourceSession.sessionId]);
  const { openDiscussion } = useOpenDiscussion({ address: binding.scope, anchor, sourceSurface: 'collaboration',
    paneScopeId: props.sourcePaneScopeId });
  const [sourceTitle] = useSessionDisplayTitles(
    React.useMemo(() => [sourceSession], [sourceSession]),
  );
  const discuss = props.intent === 'discuss';
  const [controller] = React.useState(() => {
    const retained = props.retained?.controller as ReturnType<typeof createDiscussionSecondOpinionController> | undefined;
    if (retained?.scope.serverId === binding.scope.serverId && retained.scope.accountId === binding.scope.accountId) return retained;
    const created = createDiscussionSecondOpinionController({
      scope: binding.scope,
      availability,
      source: props.source,
      selectedQuote: props.selectionFormat
        ? { text: props.sourceText, format: props.selectionFormat === 'code' ? 'code' : 'rendered' }
        : undefined,
      draft: {
        title: discuss
          ? t(
              'session.collaboration.discussion.secondOpinion.discussDiscussionTitle',
            )
          // Named by its subject, so the Discussions list says what it is a second opinion on (lab T2-L).
          : sourceTitle
            ? t('session.collaboration.discussion.secondOpinion.discussionTitleOn', { session: sourceTitle })
            : t('session.collaboration.discussion.secondOpinion.discussionTitle'),
        question: discuss
          ? ''
          : t('session.collaboration.discussion.secondOpinion.defaultQuestion'),
        reviewers: [],
      },
    });
    if (props.retained) props.retained.controller = created;
    return created;
  });
  React.useLayoutEffect(() => {
    controller.setAvailability(binding.isCurrent() ? availability : 'unavailable');
    const retirement = binding.onRetire(() => controller.setAvailability('unavailable'));
    return () => { retirement.dispose(); controller.setAvailability('unavailable'); };
  }, [availability, binding, controller]);
  const snapshot = React.useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const { requestApproval } = useActionApprovalContinuation({
    scopeKey: JSON.stringify(binding.scope), serverId: binding.scope.serverId, onExecuted: () => {},
  });
  React.useEffect(() => {
    if (snapshot.approval) requestApproval(snapshot.approval);
  }, [requestApproval, snapshot.approval]);
  const active = props.active !== false;
  const done = snapshot.discussionMessage !== null;
  React.useEffect(() => {
    const message = snapshot.discussionMessage;
    if (!message) return;
    if (props.onOpenDiscussion) props.onOpenDiscussion(message.discussion.discussionId, snapshot.draft.title, message.messageId);
    else { openDiscussion(message.discussion.discussionId, snapshot.draft.title, message.messageId); props.onClose(); }
  }, [snapshot.discussionMessage, snapshot.draft.title, props.onOpenDiscussion, openDiscussion, props.onClose]);
  const detailEnabled = active && credentialsAvailable && !done;
  const question = snapshot.draft.question;
  const setQuestion = React.useCallback((question: string) => {
    controller.updateDraft({ ...controller.getSnapshot().draft, question });
  }, [controller]);
  // Asking several starts Fresh opinions, a Workflow, while a computer can run it. Else the question itself asks each of them.
  const freshOpinionsMachines = useFreshOpinionsMachines(binding, active);
  const canRunFreshOpinions = freshOpinionsMachines?.length !== 0;
  const several = snapshot.draft.reviewers.length > 1;
  const freshOpinions = several && canRunFreshOpinions;
  const [project, setProject] = React.useState<WorkflowProjectTargetV1 | null>(null);
  const [suggestion] = React.useState<DiscussionSecondOpinionRetained>(() => props.retained ?? {});
  // Naming somebody means them, not them and the one the start had chosen by itself.
  const takeOverSuggestion = React.useCallback((next: AuthoredExecutableParticipantSelectionV1 | null) => {
    const { suggested } = suggestion;
    const current = controller.getSnapshot();
    if (current.working || current.submitted) return;
    suggestion.suggested = null;
    if (!suggested || (next && executableParticipantOptionId(next) === executableParticipantOptionId(suggested))) return;
    controller.updateDraft({ ...current.draft, reviewers: current.draft.reviewers.filter(reviewer => reviewer.selection !== suggested) });
  }, [controller, suggestion]);
  const toggleReviewer = React.useCallback((selection: AuthoredExecutableParticipantSelectionV1) => {
    takeOverSuggestion(selection);
    const question = controller.getSnapshot().draft.question || t('session.collaboration.discussion.secondOpinion.defaultQuestion');
    if (controller.toggleReviewer(selection, question) && controller.getSnapshot().draft.reviewers.length > 0) {
      void controller.preview();
    }
  }, [controller, takeOverSuggestion]);
  const [chosenPeople, rememberPerson] = useChosenSharePrincipalPresentations(binding.scope, binding);
  const togglePerson = React.useCallback((participant: Readonly<{ kind: 'account'; accountId: string }>, principal: SharePrincipalPresentation) => {
    rememberPerson(principal);
    takeOverSuggestion(null);
    const current = controller.getSnapshot();
    if (current.working || current.submitted) return;
    const chosen = current.draft.participants ?? [];
    const participants = chosen.some(person => person.accountId === participant.accountId)
      ? chosen.filter(person => person.accountId !== participant.accountId) : [...chosen, participant];
    if (controller.updateDraft({ ...current.draft, participants })) void controller.preview();
  }, [controller, rememberPerson, takeOverSuggestion]);
  const people = React.useMemo(() => ({ includeModels: true, fixed: snapshot.discussion !== null,
    title: t('session.collaboration.discussion.participants.peopleGroup'), onChoose: togglePerson,
    chosen: (snapshot.draft.participants ?? []).map(ref => chosenPeople[sharePrincipalKey(ref)]
      ?? presentSharePrincipal({ ref, viewerAccountId: binding.scope.accountId })),
  }), [binding.scope.accountId, chosenPeople, snapshot.discussion, snapshot.draft.participants, togglePerson]);
  const replaceReviewer = React.useCallback((previous: AuthoredExecutableParticipantSelectionV1, next: AuthoredExecutableParticipantSelectionV1) => {
    if (controller.replaceReviewer(previous, next)) void controller.preview();
  }, [controller]);
  const selectedReviewers = React.useMemo(() => snapshot.draft.reviewers.map(reviewer => reviewer.selection), [snapshot.draft.reviewers]);
  const composerSource = useContextualStartParticipantSource({ accountLifetime: binding, enabled: detailEnabled,
    busy: snapshot.working || snapshot.submitted, sessionsContext: t('session.collaboration.discussion.secondOpinion.yourSession'),
    excludeSessionId: sourceSession.sessionId, consumerSessionId: sourceSession.sessionId, onChoose: toggleReviewer, people, startAs: OPINION_START_AS,
    selected: selectedReviewers, onReplace: replaceReviewer,
    question, onQuestionChange: setQuestion, showWhere: freshOpinions, whereMachines: freshOpinionsMachines, onProject: setProject });
  const composer = useContextualStartComposer(composerSource, OPINION_ADMISSIBLE);

  // A second opinion opens ready to ask (lab T3-A): the first suitable one is chosen, once, until the person chooses.
  const working = snapshot.working;
  React.useEffect(() => {
    if (discuss || working || !detailEnabled || availability !== 'available' || suggestion.suggested !== undefined
      || composerSource.participants.who.addAgent === null) return;
    const option = firstReadyWhoOption(composerSource);
    if (!option?.onSelect) return;
    option.onSelect();
    suggestion.suggested = controller.getSnapshot().draft.reviewers[0]?.selection ?? null;
  }, [availability, composerSource, controller, detailEnabled, discuss, suggestion, working]);

  // Discuss… previews at once; a selected second opinion also recovers when this Home becomes available.
  React.useEffect(() => {
    if (!detailEnabled) return;
    const current = controller.getSnapshot();
    if (current.submitted || (!discuss && (availability !== 'available' || current.draft.reviewers.length === 0 && !current.draft.participants?.length))) return;
    if (!current.working) {
      void controller.preview();
      return;
    }
    // A feature change can arrive during a preview. Finish it before refreshing the same draft once.
    const unsubscribe = controller.subscribe(() => {
      const next = controller.getSnapshot();
      if (next.working) return;
      unsubscribe();
      if (!next.submitted) void controller.preview();
    });
    return unsubscribe;
  }, [controller, detailEnabled, discuss, availability, binding]);
  const ask = async () => {
    const draft = snapshot.draft;
    if (question !== draft.question) controller.updateDraft({ ...draft, question });
    await controller.ask({ project: freshOpinions ? project : null });
  };

  const preview = snapshot.preview?.preview ?? null;
  const sourceGrants = preview ? resolveDiscussionSecondOpinionSourceGrantsV1(preview) : null;
  const needsGrant = sourceGrants?.ok === true && sourceGrants.accountIds.length > 0;
  // A reviewer outside the answer's audience is a gap the person can close by sharing the source
  // (the Ask admits its recipients before granting); any other refusal stays one.
  const asked = snapshot.draft.reviewers.length > 0 || ((snapshot.draft.participants?.length ?? 0) > 0 && question.trim().length > 0);
  // Without a question only an ordinary Discussion starts, and that shares no source.
  const blocked = sourceGrants?.ok === false || (needsGrant && !asked);
  const canAsk =
    active && credentialsAvailable &&
    !snapshot.working &&
    !done &&
    !blocked &&
    preview !== null &&
    ((discuss && snapshot.discussion === null && snapshot.draft.reviewers.length === 0) ||
      ((snapshot.draft.reviewers.length > 0 || (snapshot.draft.participants?.length ?? 0) > 0) &&
        question.trim().length > 0 &&
        (!freshOpinions || project !== null)));

  const subtitle = sourceTitle
    ? t('session.collaboration.discussion.secondOpinion.subtitle', {
        session: sourceTitle,
      })
    : t('session.collaboration.discussion.secondOpinion.subtitleUntitled');
  // Lab flows `pending`: while the Ask waits on approval the choices are locked and Review is the only action.
  const outcome = snapshot.working ? null : snapshot.result?.outcome ?? null;
  const approval = outcome?.kind === 'approval_request_created' ? outcome : null;
  const phoneSheet = React.useContext(PhoneDetailsStartContext) !== null;
  const router = useRouter();
  // The quote reads as the answer did on screen (lab `quote`): words, not the Markdown source the reviewer receives.
  const quoteText = React.useMemo(() => props.selectionFormat ? props.sourceText : stripMarkdown(props.sourceText),
    [props.selectionFormat, props.sourceText]);
  if (availabilityState === 'loading') {
    return <SheetFrame intent={props.intent} subtitle={subtitle} onClose={props.onClose} presentation={props.presentation}>
      <SurfaceStateCard testID="second-opinion-loading" kind="loading" title={t('common.loading')} />
    </SheetFrame>;
  }
  // Wide: Cancel quietly at the start, the one primary at the end. Phone (one large sheet): the close
  // and the drag dismiss it, so the primary takes the full width above the home indicator.
  const footer = done || approval ? null : (
    <>
      {phoneSheet ? null : <RoundButton
        testID="second-opinion.cancel"
        size="small"
        display="inverted"
        title={t('common.cancel')}
        onPress={props.onClose}
      />}
      {phoneSheet ? null : <View style={styles.footerSpacer} />}
      <RoundButton
        testID="second-opinion.ask"
        size={phoneSheet ? 'normal' : 'small'}
        style={phoneSheet ? styles.footerPrimaryWide : undefined}
        disabled={!canAsk}
        loading={snapshot.working && snapshot.submitted}
        title={
          snapshot.stopped
            ? t('session.collaboration.discussion.retry')
            : discuss && !(needsGrant && asked)
            ? t('session.collaboration.discussion.create')
            : needsGrant
              ? t('session.collaboration.discussion.secondOpinion.shareAndAsk')
              : freshOpinions
                ? t('session.collaboration.discussion.secondOpinion.askFreshOpinions', {
                    count: snapshot.draft.reviewers.length,
                  })
                : t('session.collaboration.discussion.secondOpinion.ask')
        }
        action={() =>
          // The same ask again where the question may already stand; otherwise the one shown now.
          snapshot.submitted ? controller.retry().then(() => undefined) : asked ? ask() : controller.discuss().then(() => undefined)
        }
      />
    </>
  );

  return (
    <SheetFrame
      intent={props.intent}
      subtitle={subtitle}
      onClose={props.onClose}
      footer={footer}
      notice={<SecondOpinionNotice result={snapshot.result} working={snapshot.working} reviewers={selectedReviewers} serverId={binding.scope.serverId} />}
      presentation={props.presentation}
      phoneSheet={phoneSheet}
    >
      {approval ? (
        <ActionApprovalPendingNotice
          presentation="banner"
          testID="second-opinion.approval-pending"
          message={t('approvals.waitingForYou')}
          description={t('session.collaboration.discussion.secondOpinion.approvalPendingBody')}
          onOpenApproval={() => router.pushRetainingCurrent(buildApprovalHref(approval.artifactId, binding.scope.serverId))}
        />
      ) : null}
      {props.selectionFormat === 'code' ? (
        <CodeBlockView code={quoteText} showHeaderRow={false} scrollTestID="second-opinion.quote" />
      ) : props.selectionFormat === 'markdown' ? (
        <MarkdownView testID="second-opinion.quote" markdown={quoteText} />
      ) : <ReplyQuote
        testID="second-opinion.quote"
        kind="message"
        form="passage"
        source={{
          state: 'available',
          label:
            sourceTitle ??
            t('session.collaboration.discussion.secondOpinion.answer'),
          text: quoteText,
        }}
      />}
      {done ? null : approval ? (
        <LockedChoices
          reviewers={selectedReviewers}
          people={people.chosen.map(principal => principal.displayName)}
          question={question}
          serverId={binding.scope.serverId}
        />
      ) : (
        <ContextualStartComposerBody model={composer} form="short"
          whoHint={several || !canRunFreshOpinions ? null : t('session.collaboration.discussion.secondOpinion.freshOpinionsHint')} />
      )}
      {active && !done && preview ? (
        <ReadsSheet
          preview={preview}
          people={people.chosen}
          accountLifetime={binding}
          serverId={binding.scope.serverId}
          viewerAccountId={binding.scope.accountId}
          sourceTitle={sourceTitle}
          canAsk={sourceGrants?.ok === true}
        />
      ) : null}
    </SheetFrame>
  );
}

function SheetFrame(
  props: Readonly<{
    intent: DiscussionSecondOpinionIntent;
    subtitle: string | null;
    onClose: () => void;
    footer?: React.ReactNode;
    /** Why the ask stopped, pinned above the buttons where the person has just pressed one. */
    notice?: React.ReactNode;
    children: React.ReactNode;
    presentation?: 'dialog' | 'pane';
    phoneSheet?: boolean;
  }>,
) {
  const pane = props.presentation === 'pane';
  const Footer = pane && !props.phoneSheet ? PaneFooter : View;
  return (
    <View style={pane ? styles.paneForm : styles.form} testID="second-opinion.sheet">
      {pane ? (
        <DetailsTabHeader
          testID="second-opinion.header"
          title={sheetTitle(props.intent)}
          // The source is a sentence ("On an answer in …"), so it reads as the header's body, left-aligned beneath
          // the title; the facts line is for short facts and right-aligns on a phone's large header.
          body={props.subtitle ?? undefined}
        />
      ) : <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.heading} accessibilityRole="header">
            {sheetTitle(props.intent)}
          </Text>
          {props.subtitle ? (
            <Text style={styles.meta} numberOfLines={1}>
              {props.subtitle}
            </Text>
          ) : null}
        </View>
      </View>}
      <ScrollView
        style={pane ? styles.paneScroll : styles.scroll}
        contentContainerStyle={pane ? [styles.body, styles.paneContent] : styles.body}
        keyboardShouldPersistTaps="handled"
      >
        {props.children}
      </ScrollView>
      {props.footer || props.notice ? <Footer style={[pane ? styles.paneFooter : styles.footer, props.phoneSheet ? styles.phoneFooter : null]}>
        {/* On the buttons' own edge, not a list row's inset. */}
        <HappierBodyEdgeContext.Provider value>{props.notice}</HappierBodyEdgeContext.Provider>
        {props.footer ? <View style={styles.footerRow}>{props.footer}</View> : null}
      </Footer> : null}
    </View>
  );
}

function PaneFooter(props: React.ComponentProps<typeof View>) {
  return <PagePinnedBar appearance="embedded" style={props.style}>{props.children}</PagePinnedBar>;
}

/** The chosen reviewers and the question as they were asked; nothing here changes while approval waits. */
function LockedChoices(props: Readonly<{
  reviewers: readonly AuthoredExecutableParticipantSelectionV1[];
  people: readonly string[];
  question: string;
  serverId: string;
}>) {
  return (
    <>
      <View>
        <ContextualStartLabel title={t('agentStart.chips.engineTitle')} />
        <View testID="second-opinion.locked-choices" style={styles.locked}>
          {props.reviewers.map((selection, index) => (
            <LockedChoice key={`r${index}`} selection={selection} serverId={props.serverId} />
          ))}
          {props.people.map((name, index) => <LockedChoiceRow key={`p${index}`} title={name} />)}
        </View>
      </View>
      <View>
        <ContextualStartLabel title={t('session.collaboration.discussion.secondOpinion.question')} />
        <Text style={styles.question}>{props.question}</Text>
      </View>
    </>
  );
}

function LockedChoice(props: Readonly<{ selection: AuthoredExecutableParticipantSelectionV1; serverId: string }>) {
  const label = useExecutableParticipantLabel(props.selection, props.serverId);
  return <LockedChoiceRow title={label ?? t('session.collaboration.discussion.heldParticipant')} />;
}

function LockedChoiceRow(props: Readonly<{ title: string }>) {
  const { theme } = useUnistyles();
  return <Item density="compact" showChevron={false} showDivider={false} title={props.title}
    rightElement={<Icon name="check" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} />;
}

type ReviewerPreview = DiscussionSecondOpinionPreviewV1['reviewers'][number];
type ReadRowModel = Readonly<{ icon: IconName; title: string; body: string; warning?: boolean }>;

/** "What they can read": one line per party, saying what each will be able to open. */
function ReadsSheet(
  props: Readonly<{
    preview: DiscussionSecondOpinionPreviewV1;
    people: readonly SharePrincipalPresentation[];
    accountLifetime: ServerAccountScopeLifetime;
    serverId: string;
    viewerAccountId: string;
    sourceTitle: string | null;
    canAsk: boolean;
  }>,
) {
  const { missingDiscussionSourceAccountIds: missing, canGrantSource, reviewers, additionalDiscussionAccountIds } = props.preview;
  const readers = React.useMemo(() => [...new Set(reviewers.flatMap(reviewer => reviewer.audienceAccountIds))]
    .filter(accountId => accountId !== props.viewerAccountId), [reviewers, props.viewerAccountId]);
  const { accounts } = useDiscussionParticipantProfiles({ scope: props.accountLifetime.scope, accountLifetime: props.accountLifetime,
    roster: null, accountIds: readers, enabled: readers.length > 0 });
  const person = (accountId: string) => props.people.find(principal => principal.ref.kind === 'account' && principal.ref.accountId === accountId)
    ?? presentSharePrincipal({ ref: { kind: 'account', accountId },
      profile: accounts.get(accountId)?.profile, viewerAccountId: props.viewerAccountId });
  const others = props.preview.discussionAudienceAccountIds.filter(
    (id) => id !== props.viewerAccountId,
  ).length;
  const discussionRow: ReadRowModel = props.preview.discussionDisclosure.ok
    ? {
        icon: 'users',
        title: t('session.collaboration.discussion.secondOpinion.discussionTitleRow'),
        body:
          others === 0
            ? t('session.collaboration.discussion.secondOpinion.discussionOnlyYou')
            : t('session.collaboration.discussion.secondOpinion.discussionPeople', { count: others }),
      }
    : canGrantSource && missing.length > 0
      ? sourceGrantRow(joinList(missing.map(accountId => person(accountId).displayName)), props.sourceTitle)
    : {
        icon: 'warning',
        warning: true,
        title: t('session.collaboration.discussion.secondOpinion.discussionTitleRow'),
        body: disclosureReason(props.preview.discussionDisclosure.reason),
      };
  const addedPeople = props.canAsk ? (additionalDiscussionAccountIds ?? []).map(accountId => person(accountId).accessibilityLabel) : [];
  return (
    <View>
      <View style={styles.hang}>
        <CollectionListGroupLabel
          title={t('session.collaboration.discussion.secondOpinion.readsGroup')}
          presentation="menu"
        />
      </View>
      <View style={styles.reads}>
        {reviewers.map((reviewer, index) => <ReviewerReadRow
            key={executableParticipantOptionId(reviewer.selection) + (reviewer.participantSlotId ?? '')}
            reviewer={reviewer}
            runner={reviewer.runtimeAccountId === null || reviewer.runtimeAccountId === props.viewerAccountId ? null : person(reviewer.runtimeAccountId).displayName}
            unreadablePeople={reviewer.missingSourceAccountIds.map(accountId => person(accountId).displayName)}
            divider={index > 0}
            serverId={props.serverId}
            viewerAccountId={props.viewerAccountId}
            accountLifetime={props.accountLifetime}
          />)}
        <ReadRow row={discussionRow} divider={reviewers.length > 0} />
        {addedPeople.length > 0 ? <ReadRow divider row={{
          icon: 'users',
          title: joinList(addedPeople),
          body: t('session.collaboration.discussion.secondOpinion.addPeople'),
        }} /> : null}
      </View>
    </View>
  );
}

/** What sharing the source lets people read. */
function sourceGrantRow(name: string, sourceTitle: string | null): ReadRowModel {
  return {
    icon: 'eye',
    title: t('session.collaboration.discussion.secondOpinion.grantTitle', { name }),
    body: t('session.collaboration.discussion.secondOpinion.grantBody', { name,
      session: sourceTitle ?? t('session.collaboration.discussion.secondOpinion.thisSession') }),
  };
}

/** One reviewer's line, named through the shared participant label owner. */
function ReviewerReadRow(
  props: Readonly<{
    reviewer: ReviewerPreview;
    /** The other person whose computer runs it. */
    runner: string | null;
    unreadablePeople: readonly string[];
    divider: boolean;
    serverId: string;
    viewerAccountId: string;
    accountLifetime: ServerAccountScopeLifetime;
  }>,
) {
  const { reviewer } = props;
  const name =
    useExecutableParticipantLabel(reviewer.selection, props.serverId) ??
    t('session.collaboration.discussion.heldParticipant');
  // A new reviewer of an encrypted Account on another person's computer: that computer gets this Discussion and nothing else.
  const machineId = newReviewerMachineId([reviewer.selection]);
  const machine = useMachineListForServer(props.serverId, machineId !== null, true, 'launch')
    ?.find(candidate => candidate.id === machineId);
  const foreignMachine = useAccountEncryptionMode({ enabled: machine?.isShared === true, binding: props.accountLifetime }) === 'e2ee';
  // The Home's code for a refused start doesn't say why, so the computer is named only here, where the App knows it.
  const refusedStart = isDiscussionReviewerOnForeignMachineRefusedV1(reviewer);
  const ungrantable = !reviewer.disclosure.ok && reviewer.disclosure.reason === 'destination_runtime_not_allowed'
    && props.unreadablePeople.length > 0 && !reviewer.canGrantSource;
  const runnerReads = reviewer.runtimeAccountId === null || !reviewer.missingSourceAccountIds.includes(reviewer.runtimeAccountId);
  const row: ReadRowModel =
    foreignMachine && refusedStart
      ? {
          icon: 'warning',
          warning: true,
          title: t('session.collaboration.discussion.secondOpinion.cannotAskTitle', { name }),
          body: t('errors.pqAccountForeignMachine'),
        }
      : ungrantable
      ? {
          icon: 'warning',
          warning: true,
          title: t('session.collaboration.discussion.secondOpinion.cannotAskTitle', { name }),
          body: t('session.collaboration.discussion.secondOpinion.grantUnavailable', { name: joinList(props.unreadablePeople) }),
        }
      : !runnerReads && isRepairableSourceGap(reviewer)
      ? {
          icon: 'users',
          title: props.runner === null
            ? t('session.collaboration.discussion.secondOpinion.cannotAskTitle', { name })
            : t('session.collaboration.discussion.secondOpinion.runsTitle', { person: props.runner, name }),
          body: t('session.collaboration.discussion.secondOpinion.disclosure.sharePeople', { people: joinList(props.unreadablePeople) }),
        }
      : !reviewer.disclosure.ok && !isRepairableSourceGap(reviewer)
      ? {
          icon: 'warning',
          warning: true,
          title: t('session.collaboration.discussion.secondOpinion.cannotAskTitle', { name }),
          body: disclosureReason(reviewer.disclosure.reason),
        }
      : foreignMachine
      ? {
          icon: 'desktop',
          title: t('session.collaboration.discussion.participantComputerTitle', { name, computer: getMachineSentenceName(machine) }),
          body: t('session.collaboration.discussion.participantComputerBody', { name }),
        }
      // People in the Discussion who can't read the source yet are named on the Discussion's own row.
      : {
          icon: 'eye',
          title:
            reviewer.runtimeAccountId === props.viewerAccountId
              ? t('session.collaboration.discussion.secondOpinion.readsAsYouTitle', { name })
              : t('session.collaboration.discussion.secondOpinion.readsTitle', { name }),
          body: t('session.collaboration.discussion.secondOpinion.readsAsYouBody'),
        };
  return <ReadRow row={row} divider={props.divider} />;
}

function ReadRow(props: Readonly<{ row: ReadRowModel; divider: boolean }>) {
  const { theme } = useUnistyles();
  return (
    <View style={[styles.readRow, props.divider ? styles.readDivider : null]}>
      <Icon
        name={props.row.icon}
        size={ICON_SIZE.sm}
        color={
          props.row.warning
            ? theme.colors.state.warning.foreground
            : theme.colors.text.secondary
        }
      />
      <View style={styles.readText}>
        <Text style={styles.readTitle}>{props.row.title}</Text>
        <Text style={styles.meta}>{props.row.body}</Text>
      </View>
    </View>
  );
}

function disclosureReason(reason: string): string {
  switch (reason) {
    case 'same_session':
      return t(
        'session.collaboration.discussion.secondOpinion.disclosure.sameSession',
      );
    case 'destination_audience_broader':
      return t(
        'session.collaboration.discussion.secondOpinion.disclosure.broader',
      );
    case 'destination_public':
      return t(
        'session.collaboration.discussion.secondOpinion.disclosure.public',
      );
    case 'configurer_not_allowed':
    case 'destination_runtime_not_allowed':
      return t(
        'session.collaboration.discussion.secondOpinion.disclosure.notAllowed',
      );
    default:
      return t(
        'session.collaboration.discussion.secondOpinion.disclosure.unavailable',
      );
  }
}

/** The one computer the chosen new reviewers start on, or none when there are several or no new one. */
function newReviewerMachineId(reviewers: readonly AuthoredExecutableParticipantSelectionV1[]): string | null {
  const machineIds = new Set(reviewers.flatMap(selection => {
    const target = selection.kind === 'agent' ? selection.placement.executionTarget
      : selection.kind === 'model' ? selection.launch.executionTarget : null;
    return target ? [target.machineId] : [];
  }));
  return machineIds.size === 1 ? [...machineIds][0]! : null;
}

/** Why the ask stopped, in its cause's own words and with that cause's existing repair. */
export function SecondOpinionNotice(props: Readonly<{
  result: DiscussionSecondOpinionSnapshot['result'];
  working: boolean;
  reviewers: readonly AuthoredExecutableParticipantSelectionV1[];
  serverId: string;
}>) {
  const outcome = props.working ? undefined : props.result?.outcome;
  const pending = outcome?.kind === 'succeeded' && 'status' in outcome.value && outcome.value.status === 'pending' ? outcome.value : null;
  const failure = pending ? pending.failure ?? { errorCode: pending.errorCode }
    : outcome?.kind === 'failed' ? { ...outcome, details: outcome.sessionStart } : null;
  const machineId = newReviewerMachineId(props.reviewers);
  const machines = useMachineListForServer(props.serverId, failure !== null && machineId !== null, true, 'launch');
  const machine = machines?.find(candidate => candidate.id === machineId);
  const router = useRouter();
  if (!failure) {
    if (outcome?.kind !== 'succeeded' || !('status' in outcome.value) || outcome.value.status !== 'preview_changed') return null;
    return <View testID="second-opinion.notice"><SurfaceStateCard size="line" kind="warning" testID="second-opinion.changed"
      title={t('session.collaboration.discussion.secondOpinion.previewChanged')} /></View>;
  }
  const { errorCode } = failure;
  // The refused Session keeps this place, so only a new choice starts another one.
  const refusedStart = pending?.failure && isStartRefusedAfterCreation(errorCode, pending.failure.failureCause) ? pending.failure : null;
  const accessRefusal = SessionAccessErrorCodeV1Schema.safeParse(errorCode);
  const start = readSessionSpawnNewFailure(failure);
  const agentId = start && 'agentId' in start && typeof start.agentId === 'string' ? start.agentId : null;
  const machineName = getMachineSentenceName(machine);
  const needsAgent = isMachineAgentStartRefusalCode(errorCode) && agentId !== null;
  // The new reviewer's computer can't take them: said as everywhere else that computer refuses.
  const machineWords = machineId === null || !MachineAccessRefusalCodeV1Schema.safeParse(errorCode).success ? null
    : errorCode === 'access_denied' ? t('session.accessWithdrawnBody', { machine: machineName })
    // A removed or replaced computer has left the list; any other one that isn't available is only out of reach.
    : errorCode === 'machine_unavailable' && machines && !machine ? t('session.startFailure.cause.machine_revoked_or_replaced')
    : describeMachineLockedReason(machine, 'page');
  const words = needsAgent
    ? describeInlineMachineAgentStartRefusal({ code: errorCode, failureCause: start && 'launchError' in start ? start.launchError?.failureCause : undefined,
        agentTitle: resolveAgentCatalogProjection(agentId, { enabledAgentIds: [] }).title, machineName })
    // The question may already stand in the Discussion; without a known cause that is what the person needs to hear.
    : machineWords ?? resolveActionExecutionErrorMessage(failure, DiscussionErrorCodeV1Schema.safeParse(errorCode).success ? discussionFailureLabel(errorCode)
        : accessRefusal.success ? presentSessionAccessReason(accessRefusal.data).message
        : refusedStart ? resolveSessionSpawnNewActionFailureMessage(refusedStart, 'details', { displayName: machineName })
        : pending && (pending.stage === 'ask' || pending.stage === 'workflow' || errorCode === 'outcome_unknown')
          ? t('session.collaboration.discussion.secondOpinion.pending') : t('session.collaboration.discussion.secondOpinion.failed'),
      { machine: { displayName: machineName } });
  return (
    <View testID="second-opinion.notice">
      <SurfaceStateCard
        size="line"
        kind={pending ? 'warning' : 'error'}
        testID={pending ? 'second-opinion.pending' : 'second-opinion.failed'}
        title={refusedStart ? `${words} ${t('session.startFailure.reviewerChooseAgain')}` : words}
        diagnosticCode={errorCode}
        action={needsAgent && machine && machine.isShared !== true ? {
          label: errorCode === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT ? t('machineAgents.actionSignIn') : t('machineAgents.setUp'),
          onPress: () => router.push(machinePageHref({ door: 'rail', target: { machineId: machine.id, serverId: props.serverId }, page: 'agents', agentId })),
        } : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  form: {
    paddingVertical: theme.space.s16,
    gap: theme.space.s12,
    flexShrink: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
    paddingHorizontal: theme.space.s16,
  },
  headerText: { flex: 1, minWidth: 0 },
  // The sheet's one anchor, as the Discussion's other sheets title themselves (lab T3-Ap).
  heading: {
    ...Typography.variant('heading', 'semiBold'),
    color: theme.colors.text.primary,
  },
  meta: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
  scroll: { flexShrink: 1 },
  body: { paddingHorizontal: theme.space.s16, gap: theme.space.s12 },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
    paddingRight: HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx,
  },
  // Lab T3-A: every heading, the quote, the fields and the row marks share the form's one edge, so menu rows
  // and their group labels hang their own inset into the gutter and a chosen row's tint reaches past it.
  hang: { marginHorizontal: -HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx },
  groupNote: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    flexShrink: 1,
  },
  reads: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
    borderRadius: theme.borderRadius.md,
  },
  readRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s10,
    padding: theme.space.s12,
  },
  readDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  readText: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  // Read like the reviewer rows above (lab T3-A): the title in the rows' weight, the consequence beneath.
  readTitle: {
    ...Typography.variant('body'),
    color: theme.colors.text.primary,
  },
  footerRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  footer: {
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s4,
  },
  footerSpacer: { flex: 1 },
  footerPrimaryWide: { flex: 1 },
  phoneFooter: { paddingTop: theme.space.s8 },
  locked: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
    borderRadius: theme.borderRadius.md,
    overflow: 'hidden',
  },
  question: { ...Typography.variant('body'), color: theme.colors.text.primary },
  modalBody: {
    width: '100%',
    flexShrink: 1,
  },
  paneBody: { flex: 1, minHeight: 0 },
  // The pane keeps its height while reviewers change; its footer stays pinned to the bottom edge.
  paneForm: { flex: 1, minHeight: 0 },
  paneScroll: { flex: 1 },
  paneContent: { paddingVertical: theme.space.s12 },
  paneFooter: {
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
}));

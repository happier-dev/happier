import * as React from 'react';
import type { SessionId } from '@happier-dev/plugin-sdk/sessions';
import { readTaskTakeRefusalCopyV1, type TriageSourceWorkflowSubjectV1 } from '@happier-dev/triage-protocol/v1';
import {
  Button,
  Icon,
  IconButton,
  List,
  type IconName,
  Row,
  Select,
  Stack,
  Progress,
  Status,
  useListMultiSelectionSnapshot,
  usePluginHostApi,
  usePluginTranslation,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';

import {
  planTriageOfferableActionsV1,
  planTriageOfferedActionsV1,
  hasTriageActionInstructionSourceV1,
  readTriageActionIntentV1,
  readTriageActionTitleKeyV1,
  type TriageActionV1,
} from '../../settings/actions.js';
import { internalTaskRef, readIssueTaskFacts, readPassInternalTaskList, type IssueTaskFacts } from '../../internalTasks/source.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { TriageTaskChoicesNotice } from '../TaskChoicesNotice.js';
import { openTriageLinkedEntry } from '../navigation/openLinkedEntry.js';
import type { TriageNewSessionFailureV1 } from '../header/newSessionSeedCommand.js';
import { describeTriageEntrySessionPhaseV1, describeTriageStoppedTakeV1 } from '../header/sessionStartOutcome.js';
import { useTriagePluralCount } from '../pluralCount.js';
import { useLinkedSessionOpen } from '../detail/useLinkedSessionOpen.js';
import type { TriageBulkSessionDestinationV1 } from './bulkSessionPlan.js';
import { TRIAGE_BULK_UNAVAILABLE_COPY_V1, isTriageTakeOverV1, readTriageOneStartedSessionV1, readTriageOnlyStartedSessionV1, readTriageTaskChoicesV1, summarizeTriageBulkSettlementV1, type TriageBulkSettlementSummaryV1 } from './bulkSessionOutcome.js';
import type {
  TriageBulkSessionsPhaseV1,
  TriageBulkSettledPhaseV1,
  TriageBulkUnavailableReasonV1,
} from './useBulkEntrySessions.js';
import { canRetryTriageBulkSessionsForSelectionV1, isTriageBulkSessionsPhaseRunningV1 } from './useBulkEntrySessions.js';

/**
 * What a bulk selection can be turned into (`PLAN.md` §0a A6).
 *
 * The bar answers two questions and hands both to one owner: WHICH configured
 * action the press applies — its profile, its prompt, its workspace mode and
 * its delivery, resolved once for the whole press — and WHICH of the offered
 * destinations it lands in. It decides nothing else: it starts nothing, mints
 * nothing, and reads no outcome it was not handed.
 *
 * The selected set itself belongs to the shared `List`'s own selection store,
 * which is also what makes this bar appear at all: it renders only while a
 * selection is live, through the public `List.SelectionActionBar`, so the count
 * on screen and the keys a press acts on are one fact rather than two.
 * Pin/Unpin consume that same set through the mounted marks owner, including
 * when none of the configured Session actions apply.
 *
 * **The offered actions ARE filtered by workflow subject**, through the same
 * `planTriageOfferedActionsV1` owner the single-entry controls use. `appliesTo`
 * answers which subjects an action is offered on, and a bulk selection may span
 * several of them, so the bar offers an action when AT LEAST ONE selected entry
 * is offered it and keeps the configured order. It resolves no subject itself:
 * the shell owns the exact admitted source descriptor each selected row was
 * projected from and answers `selectedWorkflowSubjects` from it, so this bar and
 * the press it starts read one fact rather than two.
 *
 * A selection whose subjects cannot be resolved at all — a row retained from a
 * source contribution that is no longer admitted — narrows nothing, because
 * hiding every action behind an absent fact is a guess in the other direction.
 * The press then reports the per-entry `workflowSubjectUnavailable` refusal.
 */

export type TriageBulkActionBarPropsV1 = Readonly<{
  /** The configured catalog, in stored order. Disabled actions are never offered. */
  actions: readonly TriageActionV1[];
  /**
   * The DISTINCT workflow subjects the shell resolved for the live selection,
   * from the exact admitted source contribution each selected row carries. An
   * empty answer means no selected row currently resolves one.
   */
  selectedWorkflowSubjects: (keys: readonly string[]) => readonly TriageSourceWorkflowSubjectV1[];
  /** Reads the press owner's destination compatibility for these exact keys. */
  destinationUnavailableReason: (input: Readonly<{
    action: TriageActionV1;
    destination: TriageBulkSessionDestinationV1;
    keys: readonly string[];
  }>) => TriageBulkUnavailableReasonV1 | null;
  phase: TriageBulkSessionsPhaseV1;
  onRun: (input: Readonly<{
    action: TriageActionV1;
    destination: TriageBulkSessionDestinationV1;
    keys: readonly string[];
  }>) => void;
  /** The reader's pick from the toolbar's Action menu (`TriageBulkActionPicker`); `null` takes the first that says what to do. */
  selectedActionId: string | null;
  retryable: boolean;
  onRetry: () => void;
  /** The one Ready row this bar's result belongs to: a start that made nothing is taken again from here. */
  takeAgain?: Readonly<{ key: string; onPress: () => void }>;
  onCancel: () => void;
  /** Clears the shared selection and retires any settled bulk result. */
  onDismiss: () => void;
  pins: Readonly<{
    busy: boolean;
    unavailableReason: string | null;
    onRun: (pinned: boolean, keys: readonly string[]) => void;
  }>;
}>;

export const TRIAGE_BULK_DESTINATIONS_V1: readonly Readonly<{
  destination: TriageBulkSessionDestinationV1;
  labelKey: string;
  fallback: string;
  glyph: IconName;
  /** How it stands as a card once several entries are chosen; without one it waits under ⋯. */
  card?: Readonly<{ picture: 'oneForAll' | 'oneEach' | 'sorted'; descriptionKey: string; description: string }>;
}>[] = Object.freeze([
  {
    destination: 'oneSessionForAllEntries',
    labelKey: 'plugins.triage.surface.bulk.oneSession',
    fallback: 'One session for all',
    // A phone shows the icons alone, so each launch has its own icon.
    glyph: 'chat',
    card: { picture: 'oneForAll', descriptionKey: 'plugins.triage.surface.bulk.card.oneSession', description: 'One agent, one after the other' },
  },
  {
    destination: 'oneSessionPerEntry',
    labelKey: 'plugins.triage.surface.bulk.sessionPerEntry',
    fallback: 'A session each',
    glyph: 'conversations',
    card: { picture: 'oneEach', descriptionKey: 'plugins.triage.surface.bulk.card.sessionPerEntry', description: '{count} chats, side by side' },
  },
  {
    destination: 'organiseWithAgent',
    labelKey: 'plugins.triage.surface.bulk.organiseWithAgent',
    fallback: 'Let an agent organise it',
    glyph: 'robot',
    card: { picture: 'sorted', descriptionKey: 'plugins.triage.surface.bulk.card.organiseWithAgent', description: 'It puts together what belongs together' },
  },
  {
    destination: 'attachAllToNewSession',
    labelKey: 'plugins.triage.surface.bulk.newSession',
    fallback: 'Attach to New Session',
    glyph: 'add',
  },
]);

function destinationOf(actionId: string): TriageBulkSessionDestinationV1 | null {
  const found = TRIAGE_BULK_DESTINATIONS_V1.find((candidate) => candidate.destination === actionId);
  return found?.destination ?? null;
}

/**
 * The configured actions a live selection is offered, in catalog order: the union across the selected subjects,
 * decided by the ONE offer owner. Both the toolbar's Action menu and the bar read it, so they never disagree.
 */
export function planTriageBulkOfferedActionsV1(
  actions: readonly TriageActionV1[],
  subjects: readonly TriageSourceWorkflowSubjectV1[],
): readonly TriageActionV1[] {
  const offerable = planTriageOfferableActionsV1(actions);
  if (subjects.length === 0) return offerable;
  const applicable = new Set<TriageActionV1>();
  for (const subject of subjects) {
    for (const action of planTriageOfferedActionsV1(actions, subject)) applicable.add(action);
  }
  return offerable.filter((candidate) => applicable.has(candidate));
}

function useTriageBulkOfferedActions(
  actions: readonly TriageActionV1[],
  selectedWorkflowSubjects: TriageBulkActionBarPropsV1['selectedWorkflowSubjects'],
  selectedActionId: string | null,
): Readonly<{ offered: readonly TriageActionV1[]; action: TriageActionV1 | undefined; selectedKeys: readonly string[]; isSelectionMode: boolean }> {
  const snapshot = useListMultiSelectionSnapshot();
  const selectedKeys = React.useMemo(
    () => [...snapshot.selectedKeys],
    [snapshot.selectedKeys],
  );
  // The set's own identity is the dependency: the shared store replaces it only
  // when the selection actually changed, so this resolves once per change
  // rather than on every render of the list around it.
  const subjects = React.useMemo(
    () => selectedWorkflowSubjects(selectedKeys),
    [selectedKeys, selectedWorkflowSubjects],
  );
  const offered = React.useMemo(() => planTriageBulkOfferedActionsV1(actions, subjects), [actions, subjects]);
  // The person's own pick while it still applies; else the first that says what to do: Ask has no words of its own, so
  // it would leave several entries with a single way to begin.
  const action = offered.find(({ actionId }) => actionId === selectedActionId)
    ?? offered.find(candidate => readTriageActionIntentV1(candidate) !== 'ask'
      || hasTriageActionInstructionSourceV1(candidate.target)) ?? offered[0];
  return { offered, action, selectedKeys, isSelectionMode: snapshot.isSelectionMode };
}

/**
 * Which configured action a bulk press applies: one compact menu ("Action · Ask") in the list toolbar beside
 * "Done". The selection keeps the list's space; the destinations stay in the floating bar.
 */
export function TriageBulkActionPicker(props: Readonly<{
  actions: readonly TriageActionV1[];
  selectedWorkflowSubjects: TriageBulkActionBarPropsV1['selectedWorkflowSubjects'];
  selectedActionId: string | null;
  disabled?: boolean;
  onChange: (actionId: string) => void;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const { offered, action, isSelectionMode } = useTriageBulkOfferedActions(props.actions, props.selectedWorkflowSubjects, props.selectedActionId);
  if (!isSelectionMode || action === undefined || offered.length < 2) return null;
  return (
    <Select
      label={text('plugins.triage.surface.bulk.action', 'Action')}
      presentation="menu"
      options={offered.map((candidate) => {
        const titleKey = readTriageActionTitleKeyV1(candidate);
        return {
          value: candidate.actionId,
          label: titleKey === null ? candidate.label : text(titleKey, candidate.label),
        };
      })}
      value={action.actionId}
      disabled={props.disabled === true}
      onChange={(value) => {
        if (typeof value === 'string') props.onChange(value);
      }}
    />
  );
}

export function TriageBulkActionBar(props: TriageBulkActionBarPropsV1): React.ReactElement | null {
  const text = usePluginTranslation();
  const snapshot = useListMultiSelectionSnapshot();
  // Read from the catalog on every change, never kept in state: the bar can't point at an action that is gone.
  const { action, selectedKeys } = useTriageBulkOfferedActions(props.actions, props.selectedWorkflowSubjects, props.selectedActionId);
  const destinations = React.useMemo(() => action === undefined
    ? []
    : TRIAGE_BULK_DESTINATIONS_V1.map((candidate) => ({
      ...candidate,
      reason: props.destinationUnavailableReason({
        action,
        destination: candidate.destination,
        keys: selectedKeys,
      }),
    })), [action, props.destinationUnavailableReason, selectedKeys]);
  const configuredDestinations = destinations.filter(({ destination }) => destination !== 'organiseWithAgent');
  const unavailableDestinationReason = configuredDestinations.find(
    (candidate) => candidate.reason !== null,
  )?.reason ?? null;

  // A Take that is over leaves no row chosen: its result stays readable alone, and is no news for a later selection.
  const takeOver = props.takeAgain !== undefined && isTriageTakeOverV1(props.phase);
  if (!snapshot.isSelectionMode) {
    const settledTake = props.phase.kind === 'settled' && props.phase.results.some(result => result.status === 'settled'
      && (describeTriageStoppedTakeV1(result.outcome.start) !== null
        || result.outcome.entries.some(entry => entry.takeRefusal !== undefined)));
    return takeOver || settledTake ? <TriageBulkPhaseStatus phase={props.phase} onClose={props.onDismiss} /> : null;
  }
  const busy = isTriageBulkSessionsPhaseRunningV1(props.phase);
  const retry = canRetryTriageBulkSessionsForSelectionV1(props, snapshot.selectedKeys) ? props.onRetry
    : props.takeAgain !== undefined && snapshot.selectedKeys.size === 1 && snapshot.selectedKeys.has(props.takeAgain.key)
      && startedNothing(props.phase) ? props.takeAgain.onPress : null;

  // One entry needs no choice of who looks after what: several do.
  const asks = selectedKeys.length > 1 && destinations.some(({ reason, card }) => reason === null && card !== undefined);

  return (
    <Stack gap="small">
      <List.SelectionActionBar
        accessibilityLabel={text('plugins.triage.surface.bulk.label', 'Bulk actions')}
        testID="triage-bulk-action-bar"
        {...(asks ? {
          countLabel: text('plugins.triage.surface.bulk.chosen', '{count} chosen.', { count: String(selectedKeys.length) }),
          question: text('plugins.triage.surface.bulk.question', 'Who should look after them?'),
        } : {})}
        actions={[
          { id: 'pin', label: text('plugins.triage.surface.bulk.pin', 'Pin selected'), glyph: 'pin',
            disabled: busy || props.pins.busy || props.pins.unavailableReason !== null },
          { id: 'unpin', label: text('plugins.triage.surface.bulk.unpin', 'Unpin selected'), glyph: 'close',
            disabled: busy || props.pins.busy || props.pins.unavailableReason !== null },
          ...destinations.filter((candidate) => candidate.reason === null).map((candidate) => ({
          id: candidate.destination,
          label: text(candidate.labelKey, candidate.fallback),
          glyph: candidate.glyph,
          disabled: busy || props.pins.busy,
          testID: `triage-bulk-${candidate.destination}`,
          ...(asks && candidate.card !== undefined ? {
            card: { picture: candidate.card.picture, description: text(candidate.card.descriptionKey, candidate.card.description, { count: String(selectedKeys.length) }) },
            ...(candidate.destination === 'organiseWithAgent' ? { emphasis: 'primary' as const } : {}),
          } : {}),
        }))]}
        status={props.pins.busy ? text('plugins.triage.surface.bulk.updatingPins', 'Updating pins…') : props.pins.unavailableReason}
        // Dismiss may not make live work disappear. While work is active the
        // shared control truthfully says Stop, withdraws the work and leaves
        // the selection (and therefore progress/result reporting) mounted.
        // Once settled, it returns to the shared Clear selection behavior.
        dismissLabel={busy
          ? text('plugins.triage.surface.bulk.cancel', 'Stop')
          : undefined}
        onDismiss={busy ? props.onCancel : props.onDismiss}
        onAction={(actionId, keys) => {
          if (actionId === 'pin' || actionId === 'unpin') {
            props.pins.onRun(actionId === 'pin', keys);
            return;
          }
          const destination = destinationOf(actionId);
          if (destination === null || action === undefined) return;
          props.onRun({ action, destination, keys });
        }}
      />
      {action === undefined ? <Status tone="warning"
        labelKey="plugins.triage.surface.bulk.noApplicableActions"
        label="None of your configured actions can run on the entries you selected." /> : null}
      <Row gap="small" align="center" wrap>
        {props.phase.kind === 'settled' && !takeOver ? (
          <Stack style={RESULT_TEXT_STYLE_V1}><TriageBulkPhaseStatus phase={props.phase} /></Stack>
        ) : props.phase.kind !== 'idle' && !takeOver ? <TriageBulkPhaseStatus phase={props.phase} />
          // What the action can't do is said once the person chose it, or when it leaves no way to start at all.
          : unavailableDestinationReason !== null && (props.selectedActionId === action?.actionId || configuredDestinations.every(({ reason }) => reason !== null))
            ? <TriageBulkUnavailableStatus reason={unavailableDestinationReason} /> : null}
        {retry === null ? null : (
          <Button
            titleKey="plugins.triage.surface.bulk.retry"
            title="Try again"
            variant="secondary"
            size="small"
            onPress={retry}
          />
        )}
      </Row>
    </Stack>
  );
}

/** A start that was refused before any Session existed: the same Task can simply be taken again. */
function startedNothing(phase: TriageBulkSessionsPhaseV1): boolean {
  if (phase.kind === 'unavailable') return phase.reason !== 'handoffOutcomeUnknown';
  return phase.kind === 'settled' && phase.results.length > 0
    && phase.results.every(result => result.status === 'settled' && result.outcome.start.type === 'creationFailed');
}

/** The counts that say something, in one line: a zero is never news. */
export function useTriageBulkCounts(): (counts: Partial<TriageBulkSettlementSummaryV1>) => string {
  const plural = useTriagePluralCount();
  return ({ opened = 0, unknown = 0, notStarted = 0, left = 0 }) => [
    opened === 0 ? null : plural('surface.bulk.settled.started', opened, { one: '{count} started', other: '{count} started' }),
    unknown === 0 ? null : plural('surface.bulk.settled.unconfirmed', unknown, { one: '{count} unconfirmed', other: '{count} unconfirmed' }),
    notStarted === 0 ? null : plural('surface.bulk.settled.notStarted', notStarted, { one: '{count} not started', other: '{count} not started' }),
    left === 0 ? null : plural('surface.bulk.settled.unusable', left, { one: '{count} could not be used', other: '{count} could not be used' }),
  ].filter(part => part !== null).join(', ');
}

/**
 * What the press is doing, and what it did.
 *
 * Every arm is a sentence a reader can act on. A partly-settled run is reported
 * as exactly that — how many Sessions the press opened, how many it could not
 * observe the outcome of, and how many selected rows carried nothing to start
 * from — rather than as one verdict for the whole press, because those are
 * different things to be told and only the first of them is finished.
 */
function TriageBulkPhaseStatus(props: Readonly<{
  phase: TriageBulkSessionsPhaseV1;
  /** Puts away a result that stands alone, without a selection to clear. */
  onClose?: () => void;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const counts = useTriageBulkCounts();
  const phase = props.phase;
  if (phase.kind === 'idle') return null;
  if (phase.kind === 'resolving' || phase.kind === 'choosing') {
    return (
      <Status
        tone="neutral"
        pulsing
        label={text('plugins.triage.surface.bulk.resolving', 'Preparing…')}
      />
    );
  }
  if (phase.kind === 'starting') {
    const label = text('plugins.triage.surface.bulk.starting', 'Starting {started} of {total}…', {
      started: String(phase.started),
      total: String(phase.total),
    });
    // The run's own progress, as a bar, with the same words as its name.
    return (
      <Stack gap="xsmall" style={BULK_PROGRESS_STYLE_V1}>
        <Progress value={phase.total === 0 ? undefined : phase.started / phase.total} label={label} />
        <Status tone="neutral" pulsing label={label} />
      </Stack>
    );
  }
  if (phase.kind === 'seeded') {
    const applied = phase.outcomes.filter((outcome) => outcome.newSessionSeed === 'applied').length;
    const refused = phase.outcomes.length - applied + phase.refusals.length + phase.unavailableKeys.length;
    const seeded = (
      <Status
        tone={refused === 0 ? 'secondary' : 'warning'}
        label={text('plugins.triage.surface.bulk.seeded', '{count} attached to New Session', {
          count: String(applied),
        })}
      />
    );
    if (refused === 0) return seeded;
    return (
      <Stack gap="small">
        {seeded}
        <Status
          tone="warning"
          label={counts({ left: refused })}
        />
      </Stack>
    );
  }
  const started = readTriageOnlyStartedSessionV1(phase);
  if (started !== null) return <TriageStartedSessionNotice {...started} {...(props.onClose === undefined ? {} : { onClose: props.onClose })} />;
  if (phase.kind === 'settled') {
    const summary = summarizeTriageBulkSettlementV1({
      results: phase.results,
      unavailableCount: phase.unavailableKeys.length,
      refusalCount: phase.refusals.length,
    });
    const single = phase.selectionKeys.length === 1;
    const takeNotices = phase.results.flatMap((result) => {
      if (result.status !== 'settled') return [];
      const entries = new Map(result.unit.entries.map(entry => [triageEntryRowKey(entry.entryRef), entry.presentation.label]));
      const notices = result.outcome.entries.flatMap(({ entryRef, takeRefusal, taskReleaseFailure }) => {
        const key = triageEntryRowKey(entryRef);
        const label = entries.get(key);
        if (takeRefusal !== undefined) return [<TriageBulkTakeRefusal key={key} label={label} refusal={takeRefusal} />];
        if (taskReleaseFailure === undefined) return [];
        return [(
          <Stack key={key} gap="xsmall">
            {label === undefined ? null : <Status tone="secondary" label={label} />}
            <TriageBulkFailureLine label={text('plugins.triage.surface.bulk.giveBackFailed', 'Could not give this task back.')} failure={taskReleaseFailure} />
          </Stack>
        )];
      });
      const start = result.outcome.start;
      const title = result.unit.entries.length === 1 ? result.unit.entries[0]?.presentation.label : undefined;
      if (phase.results.length > 1 && title !== undefined && start.type === 'linked'
        && start.disposition === 'existing' && start.delivery === 'notRequested' && start.finalOpen === 'suppressed') {
        notices.push(<TriageStartedSessionNotice key={result.unit.creationKey} sessionId={start.sessionId} title={title} />);
      }
      if (result.unit.entries.length > 1 && start.type === 'openPending' && start.retryDelivery === true && start.delivery === 'rejected') {
        const refusal = describeTriageEntrySessionPhaseV1({ kind: 'settled', result: start });
        if (refusal !== null) notices.unshift(
          <ActionFailureDetails key={result.unit.creationKey} code={refusal.failureCode}
            requestId={start.deliveryFailure?.diagnostic.requestId}
            inline={{ fallback: text(refusal.labelKey, refusal.label), diagnostics: start.deliveryFailure?.diagnostic.codes }} />,
        );
      }
      if (notices.length > 0) return notices;
      const choices = readTriageTaskChoicesV1(start);
      const refusal = describeTriageStoppedTakeV1(start);
      const notice = choices !== null ? <TriageBulkTaskChoicesNotice choices={choices} />
        : refusal === null ? null : <Status tone="warning" labelKey={refusal.labelKey} label={refusal.label} />;
      if (notice === null) return [];
      if (single) return [<React.Fragment key={result.unit.creationKey}>{notice}</React.Fragment>];
      const label = result.unit.entries[0]?.presentation.label;
      return [(
        <Stack key={result.unit.creationKey} gap="xsmall">
          {label === undefined ? null : <Status tone="secondary" label={label} />}
          {notice}
        </Stack>
      )];
    });
    const startedOne = takeNotices.length > 0 ? readTriageOneStartedSessionV1(phase) : null;
    const settlement = single && takeNotices.length > 0 ? null
      : startedOne !== null ? <>
        <TriageStartedSessionNotice {...startedOne} />
        {summary.notStarted > 0 ? <Status tone="warning" label={counts({ ...summary, opened: 0 })} /> : null}
      </>
      : <TriageBulkSettlementLine phase={phase} summary={summary} counts={counts(summary)} />;
    if (takeNotices.length === 0 && phase.retryRefusal === undefined && phase.folder === undefined && props.onClose === undefined) return settlement;
    const result = (
      <Stack gap="xsmall">
        {settlement}
        {phase.folder?.status === 'unavailable' ? <TriageBulkFolderUnavailable failure={phase.folder.failure} /> : null}
        {takeNotices}
        {phase.retryRefusal === undefined ? null : phase.retryRefusal === 'catalogUnavailable'
          ? <Status tone="warning" labelKey="plugins.triage.surface.actions.startUnavailable"
              label="Happier cannot reach your account right now, so this action cannot start. Try again in a moment." />
          : <Status tone="warning" labelKey="plugins.triage.surface.session.handoffUnavailable.configuredActionUnavailable"
              label="This configured action is no longer available." />}
      </Stack>
    );
    return props.onClose === undefined ? result
      : <Row gap="small" align="center"><Stack style={RESULT_TEXT_STYLE_V1}>{result}</Stack><CloseResultButton onClose={props.onClose} /></Row>;
  }
  return <TriageBulkUnavailableStatus reason={phase.reason} failure={phase.failure} />;
}

function TriageBulkFolderUnavailable({ failure }: Readonly<{ failure: TriageNewSessionFailureV1 | undefined }>) {
  const text = usePluginTranslation();
  const fallback = text('plugins.triage.surface.bulk.folderUnavailable', 'The session folder could not be created.');
  return failure === undefined ? <Status tone="warning" label={fallback} />
    : <ActionFailureDetails code={failure.codes[0]} requestId={failure.requestId}
        inline={{ fallback, diagnostics: failure.codes, withReason: reason => `${fallback} ${reason}` }} />;
}

function TriageBulkTakeRefusal({ label, refusal }: Readonly<{
  label: string | undefined;
  refusal: NonNullable<import('./bulkSessionOutcome.js').TriageBulkEntryOutcomeV1['takeRefusal']>;
}>) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const holder = refusal.status === 'task_claimed' ? refusal.holder.sessionId : undefined;
  const [name, setName] = React.useState<{ sessionId: string; title: string }>();
  React.useEffect(() => {
    if (holder === undefined) return;
    const lifetime = new AbortController();
    void host.readSession(holder, { signal: lifetime.signal, includeActivity: false }).catch(() => null).then((session) => {
      if (lifetime.signal.aborted || session?.sessionId !== holder) return;
      const title = session.title?.trim();
      if (title) setName({ sessionId: holder, title });
    });
    return () => lifetime.abort();
  }, [host, holder]);
  if (refusal.status === 'task_choices') return (
    <Stack gap="xsmall">
      {label === undefined ? null : <Status tone="secondary" label={label} />}
      <TriageBulkTaskChoicesNotice choices={refusal.choices} />
    </Stack>
  );
  const words = refusal.status === 'task_claimed' ? readTaskTakeRefusalCopyV1(refusal.status)
    : refusal.status === 'refused' ? readTaskTakeRefusalCopyV1(refusal.reason) : undefined;
  const reason = refusal.status === 'uncertain'
    ? text('plugins.triage.surface.session.handoffUncertain', 'Happier could not confirm this action. Press again to resume the same request.')
    : text('plugins.triage.surface.session.handoffUnavailable', 'This action could not be completed.');
  return (
    <Stack gap="xsmall">
      {label === undefined ? null : <Status tone="secondary" label={label} />}
      {words !== undefined ? <Status tone="warning" labelKey={words.labelKey} label={words.label} />
        : 'reason' in refusal ? <ActionFailureDetails code={refusal.reason}
          message={'message' in refusal ? refusal.message : undefined} inline={{ fallback: reason }} />
          : <Status tone="warning" label={reason} />}
      {name !== undefined && name.sessionId === holder
        ? <Status tone="secondary" label={text('plugins.triage.surface.bulk.takenBy', 'Taken by {session}', { session: name.title })} />
        : null}
    </Stack>
  );
}

function TriageBulkTaskChoicesNotice({ choices }: Readonly<{
  choices: NonNullable<ReturnType<typeof readTriageTaskChoicesV1>>;
}>) {
  const host = usePluginHostApi();
  const viewerAccountId = useSurfaceContext().accountScope?.accountId ?? '';
  const [facts, setFacts] = React.useState<ReadonlyMap<string, IssueTaskFacts>>(() => new Map());
  React.useEffect(() => {
    const lifetime = new AbortController();
    // The refusal names only the Tasks. Unread facts leave each Task with its title, still one press away.
    void readPassInternalTaskList({ signal: lifetime.signal,
      services: { actions: { execute: (action, input, options) => host.executeAction(action, input, options) } },
    }).catch(() => null).then((list) => {
      if (lifetime.signal.aborted || list === null) return;
      setFacts(new Map(list.todos.map((task) => [triageEntryRowKey(
        internalTaskRef(task.id, task.ownerAccountId ?? list.scope.accountId, viewerAccountId)), readIssueTaskFacts(task)])));
    });
    return () => { lifetime.abort(); };
  }, [host, viewerAccountId]);
  return <TriageTaskChoicesNotice tasks={choices.map(({ task, title }) => {
    const address = internalTaskRef(task.taskId, task.ownerAccountId, viewerAccountId);
    const id = triageEntryRowKey(address);
    const read = facts.get(id);
    return { id, title, ...(read === undefined ? {} : { facts: read }), open: () => { void openTriageLinkedEntry(host, address); } };
  })} />;
}

function CloseResultButton({ onClose }: Readonly<{ onClose: () => void }>) {
  const text = usePluginTranslation();
  return <IconButton icon={<Icon name="close" tone="secondary" />}
    accessibilityLabel={text('plugins.triage.surface.close', 'Close')} onPress={onClose} />;
}

/** What a press started, in the words Happier uses after a start from the entry's own page, with the way to it. */
function TriageStartedSessionNotice({ sessionId, title, onClose }: Readonly<{ sessionId: SessionId; title: string; onClose?: () => void }>) {
  const text = usePluginTranslation();
  const { busySessionId, open } = useLinkedSessionOpen();
  return <Status tone="success" presentation="singleLineNotice"
    label={text('plugins.triage.surface.bulk.settled.startedTitled', 'Started · {title}', { title })}
    action={<Row gap="xsmall" align="center">
      <Button titleKey="plugins.triage.surface.peek.open" title="Open" variant="plain" size="small"
        disabled={busySessionId !== null} onPress={() => { void open(sessionId); }} />
      {onClose === undefined ? null : <CloseResultButton onClose={onClose} />}
    </Row>} />;
}

/**
 * One start that made no Session is a sentence, the same one a single press gives. Several are counted. Either way the
 * refusal's reason stands beside it in the host's words, and its codes stay behind Details.
 */
function TriageBulkSettlementLine({ phase, summary, counts }: Readonly<{
  phase: TriageBulkSettledPhaseV1;
  summary: TriageBulkSettlementSummaryV1;
  counts: string;
}>) {
  const text = usePluginTranslation();
  const { opened, unknown, notStarted, left } = summary;
  const candidate = phase.results.length === 1 && opened === 0 && left === 0 ? phase.results[0] : undefined;
  const only = candidate?.status === 'settled' && candidate.outcome.entries.some(entry => entry.takeRefusal !== undefined)
    ? undefined : candidate;
  const refused = only === undefined ? phase.results.find(result => {
    if (result.status !== 'settled') return false;
    const { start } = result.outcome;
    return (start.type === 'creationFailed' && describeTriageStoppedTakeV1(start) === null)
      || (start.type === 'workspacePreparationFailed' && start.failure !== undefined);
  }) : undefined;
  // A start the person stopped has no failure to explain: its count says it.
  const described = only?.status === 'settled' ? only
    : only === undefined && refused?.status === 'settled' ? refused : undefined;
  const notice = described !== undefined
    ? describeTriageEntrySessionPhaseV1({ kind: 'settled', result: described.outcome.start })
    : only?.status === 'unknownOutcome' ? describeTriageEntrySessionPhaseV1({ kind: 'unavailable', reason: 'startOutcomeUnknown' })
      : only !== undefined && phase.failure !== undefined ? describeTriageEntrySessionPhaseV1({ kind: 'unavailable', reason: 'dispatch' }) : null;
  const sentence = only === undefined || notice === null ? null : text(notice.labelKey, notice.label);
  const failure = notice?.failure ?? phase.failure;
  const label = sentence ?? counts;
  if (failure === undefined) {
    return <Status tone={unknown > 0 || left > 0 || notStarted > 0 ? 'warning' : 'secondary'} label={label} />;
  }
  return <ActionFailureDetails code={notice?.failureCode ?? failure.codes[0]} details={notice?.failureDetails} requestId={failure.requestId}
    inline={{ fallback: label, diagnostics: failure.codes, withReason: reason => sentence === null ? `${label}: ${reason}` : `${sentence} ${reason}` }} />;
}

function TriageBulkUnavailableStatus(props: Readonly<{
  reason: TriageBulkUnavailableReasonV1;
  failure?: TriageNewSessionFailureV1;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const copy = TRIAGE_BULK_UNAVAILABLE_COPY_V1[props.reason];
  return props.failure === undefined
    ? <Status tone="warning" labelKey={copy.key} label={copy.fallback} />
    : <TriageBulkFailureLine label={text(copy.key, copy.fallback)} failure={props.failure} />;
}

function TriageBulkFailureLine({ label, failure }: Readonly<{ label: string; failure: TriageNewSessionFailureV1 }>) {
  return <ActionFailureDetails code={failure.codes[0]} requestId={failure.requestId}
    inline={{ fallback: label, diagnostics: failure.codes, withReason: reason => `${label} ${reason}` }} />;
}

const RESULT_TEXT_STYLE_V1 = Object.freeze({ flex: 1, minWidth: 0 });
const BULK_PROGRESS_STYLE_V1 = Object.freeze({ minWidth: 160, flex: 1 });

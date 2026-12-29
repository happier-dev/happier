import * as React from 'react';
import type { TriageSourceWorkflowSubjectV1 } from '@happier-dev/triage-protocol/v1';
import {
  Button,
  List,
  type IconName,
  Row,
  Select,
  Stack,
  Progress,
  Status,
  useListMultiSelectionSnapshot,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';

import {
  planTriageOfferableActionsV1,
  planTriageOfferedActionsV1,
  readTriageActionTitleKeyV1,
  type TriageActionV1,
} from '../../settings/actions.js';
import { ActionFailureDetails } from '../ActionFailureDetails.js';
import type { TriageNewSessionFailureV1 } from '../header/newSessionSeedCommand.js';
import type { TriageBulkSessionDestinationV1 } from './bulkSessionPlan.js';
import { summarizeTriageBulkSettlementV1, wasTriageTaskTakenFirstV1 } from './bulkSessionOutcome.js';
import type {
  TriageBulkSessionsPhaseV1,
  TriageBulkUnavailableReasonV1,
} from './useBulkEntrySessions.js';
import { canRetryTriageBulkSessionsForSelectionV1, isTriageBulkSessionsPhaseRunningV1 } from './useBulkEntrySessions.js';

/**
 * What a bulk selection can be turned into (`PLAN.md` §0a A6).
 *
 * The bar answers two questions and hands both to one owner: WHICH configured
 * action the press applies — its profile, its prompt, its workspace mode and
 * its delivery, resolved once for the whole press — and WHICH of the three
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
  /** The reader's pick from the toolbar's Action menu (`TriageBulkActionPicker`); `null` takes the first offered. */
  selectedActionId: string | null;
  retryable: boolean;
  onRetry: () => void;
  onCancel: () => void;
  /** Clears the shared selection and retires any settled bulk result. */
  onDismiss: () => void;
  pins: Readonly<{
    busy: boolean;
    unavailableReason: string | null;
    onRun: (pinned: boolean, keys: readonly string[]) => void;
  }>;
}>;

const DESTINATIONS: readonly Readonly<{
  destination: TriageBulkSessionDestinationV1;
  labelKey: string;
  fallback: string;
  glyph: IconName;
}>[] = Object.freeze([
  {
    destination: 'oneSessionForAllEntries',
    labelKey: 'plugins.triage.surface.bulk.oneSession',
    fallback: 'One session for all',
    glyph: 'send',
  },
  {
    destination: 'oneSessionPerEntry',
    labelKey: 'plugins.triage.surface.bulk.sessionPerEntry',
    fallback: 'A session each',
    glyph: 'send',
  },
  {
    destination: 'attachAllToNewSession',
    labelKey: 'plugins.triage.surface.bulk.newSession',
    fallback: 'Attach to New Session',
    glyph: 'add',
  },
]);

function destinationOf(actionId: string): TriageBulkSessionDestinationV1 | null {
  const found = DESTINATIONS.find((candidate) => candidate.destination === actionId);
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
): Readonly<{ offered: readonly TriageActionV1[]; selectedKeys: readonly string[]; isSelectionMode: boolean }> {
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
  return { offered, selectedKeys, isSelectionMode: snapshot.isSelectionMode };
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
  const { offered, isSelectionMode } = useTriageBulkOfferedActions(props.actions, props.selectedWorkflowSubjects);
  if (!isSelectionMode || offered.length < 2) return null;
  const action = offered.find((candidate) => candidate.actionId === props.selectedActionId) ?? offered[0]!;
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
  const { offered, selectedKeys } = useTriageBulkOfferedActions(props.actions, props.selectedWorkflowSubjects);
  // The reader's own pick when they made one and it still exists; otherwise the
  // first offered action. Reading it this way rather than syncing state in an
  // effect means a catalog that changes under the bar can never leave it
  // pointing at an action that is gone.
  const action = offered.find((candidate) => candidate.actionId === props.selectedActionId) ?? offered[0];
  const destinations = React.useMemo(() => action === undefined
    ? []
    : DESTINATIONS.map((candidate) => ({
      ...candidate,
      reason: props.destinationUnavailableReason({
        action,
        destination: candidate.destination,
        keys: selectedKeys,
      }),
    })), [action, props.destinationUnavailableReason, selectedKeys]);
  const unavailableDestinationReason = destinations.find(
    (candidate) => candidate.reason !== null,
  )?.reason ?? null;

  if (!snapshot.isSelectionMode) return null;
  const busy = isTriageBulkSessionsPhaseRunningV1(props.phase);

  return (
    <Stack gap="small">
      <List.SelectionActionBar
        accessibilityLabel={text('plugins.triage.surface.bulk.label', 'Bulk actions')}
        testID="triage-bulk-action-bar"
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
      <Row gap="small" align="center">
        {props.phase.kind === 'idle' && unavailableDestinationReason !== null
          ? <TriageBulkUnavailableStatus reason={unavailableDestinationReason} />
          : <TriageBulkPhaseStatus phase={props.phase} />}
        {!canRetryTriageBulkSessionsForSelectionV1(props, snapshot.selectedKeys) ? null : (
          <Button
            titleKey="plugins.triage.surface.bulk.retry"
            title="Try again"
            variant="secondary"
            size="small"
            onPress={props.onRetry}
          />
        )}
      </Row>
    </Stack>
  );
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
}>): React.ReactElement | null {
  const text = usePluginTranslation();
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
          label={text(
            'plugins.triage.surface.bulk.settled',
            '{opened} started, {unknown} unconfirmed, {notStarted} not started, {left} could not be used',
            { opened: '0', unknown: '0', notStarted: '0', left: String(refused) },
          )}
        />
      </Stack>
    );
  }
  if (phase.kind === 'settled' && phase.results.some(result => result.status === 'settled' && wasTriageTaskTakenFirstV1(result.outcome.start))) {
    return <Status tone="warning" labelKey="plugins.triage.tasks.ready.takenFirst"
      label="Somebody changed or took this task first, so nothing was sent to the new session." />;
  }
  if (phase.kind === 'settled') {
    const { opened, unknown, notStarted, left } = summarizeTriageBulkSettlementV1({
      results: phase.results,
      unavailableCount: phase.unavailableKeys.length,
      refusalCount: phase.refusals.length,
    });
    const label = text(
      'plugins.triage.surface.bulk.settled',
      '{opened} started, {unknown} unconfirmed, {notStarted} not started, {left} could not be used',
      { opened: String(opened), unknown: String(unknown), notStarted: String(notStarted), left: String(left) },
    );
    const settlement = phase.failure === undefined
      ? <Status tone={unknown > 0 || left > 0 || notStarted > 0 ? 'warning' : 'secondary'} label={label} />
      : <TriageBulkFailureLine label={label} failure={phase.failure} />;
    if (phase.retryRefusal === undefined) return settlement;
    return (
      <Stack gap="xsmall">
        {settlement}
        {phase.retryRefusal === 'catalogUnavailable'
          ? <Status tone="warning" labelKey="plugins.triage.surface.actions.startUnavailable"
              label="Happier cannot reach your account right now, so this action cannot start. Try again in a moment." />
          : <Status tone="warning" labelKey="plugins.triage.surface.session.handoffUnavailable.configuredActionUnavailable"
              label="This configured action is no longer available." />}
      </Stack>
    );
  }
  return <TriageBulkUnavailableStatus reason={phase.reason} failure={phase.failure} />;
}

function TriageBulkUnavailableStatus(props: Readonly<{
  reason: TriageBulkUnavailableReasonV1;
  failure?: TriageNewSessionFailureV1;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const copy = UNAVAILABLE_COPY[props.reason];
  return props.failure === undefined
    ? <Status tone="warning" labelKey={copy.key} label={copy.fallback} />
    : <TriageBulkFailureLine label={text(copy.key, copy.fallback)} failure={props.failure} />;
}

function TriageBulkFailureLine({ label, failure }: Readonly<{ label: string; failure: TriageNewSessionFailureV1 }>) {
  return <ActionFailureDetails requestId={failure.requestId} inline={{ fallback: label, diagnostics: failure.codes }} />;
}

/**
 * Why nothing was started, in the reader's own language.
 *
 * The keys are literals in a table rather than a template built from the
 * reason, because the catalog's own completeness check reads the SOURCE for
 * key literals: a computed key is invisible to it, ships undefined in every
 * locale, and renders English to everyone with nothing failing.
 */
const UNAVAILABLE_COPY: Readonly<Record<
  TriageBulkUnavailableReasonV1,
  Readonly<{ key: string; fallback: string }>
>> = Object.freeze({
  handoffOutcomeUnknown: {
    key: 'plugins.triage.surface.session.handoffOutcomeUnknown',
    fallback: 'Happier could not confirm this action’s outcome. Check your Sessions for any work already started.',
  },
  newSessionUnsupported: {
    key: 'plugins.triage.surface.bulk.newSessionUnsupported',
    fallback: 'This screen cannot open the New Session surface, so nothing was started.',
  },
  newSessionUnavailable: {
    key: 'plugins.triage.surface.bulk.newSessionUnavailable',
    fallback: 'The New Session surface did not settle on something a session can be started from.',
  },
  checkoutRequiresNewSessionAuthoring: {
    key: 'plugins.triage.surface.bulk.checkoutRequiresNewSessionAuthoring',
    fallback: 'This action needs a new checkout. Use Attach to New Session so you can choose where to create it.',
  },
  sharedPlacementIncompatible: {
    key: 'plugins.triage.surface.bulk.sharedPlacementIncompatible',
    fallback: 'Each pull request needs its own review workspace.',
  },
  preparedWorkspaceUnsupported: {
    key: 'plugins.triage.surface.bulk.preparedWorkspaceUnsupported',
    fallback: 'This action needs a review workspace prepared by the source, so nothing was started.',
  },
  reviewStartUnsupported: {
    key: 'plugins.triage.surface.bulk.reviewStartUnsupported',
    fallback: 'A formal code review cannot be started in bulk from here, so nothing was started.',
  },
  // The four reference refusals. A bulk press resolves the action's profile and
  // prompt ONCE for the whole selection, so a broken reference stops everything
  // before a single Session exists — which is the point of resolving first.
  profileMissing: {
    key: 'plugins.triage.surface.bulk.profileMissing',
    fallback: 'This action\u2019s preset no longer exists, so nothing was started. Pick another one in Configure actions.',
  },
  profileUnavailable: {
    key: 'plugins.triage.surface.bulk.profileUnavailable',
    fallback: 'Happier could not read your presets, so nothing was started. Try again in a moment.',
  },
  promptMissing: {
    key: 'plugins.triage.surface.bulk.promptMissing',
    fallback: 'This action\u2019s prompt no longer exists in your Prompt Library, so nothing was started. Pick another one in Configure actions.',
  },
  promptInvalid: {
    key: 'plugins.triage.surface.bulk.promptInvalid',
    fallback: 'This action\u2019s prompt resolved to no content, so nothing was started. Edit the prompt before trying again.',
  },
  instructionMissing: {
    key: 'plugins.triage.surface.bulk.instructionMissing',
    fallback: 'This action needs an instruction before it can start work. Choose a Prompt Library entry in Configure actions.',
  },
  promptUnavailable: {
    key: 'plugins.triage.surface.bulk.promptUnavailable',
    fallback: 'Happier could not read this action\u2019s prompt, so nothing was started. Try again in a moment.',
  },
  dispatch: {
    key: 'plugins.triage.surface.bulk.dispatch',
    fallback: 'Nothing was started: this screen could not reach the sessions it asked for.',
  },
  noEntriesAvailable: {
    key: 'plugins.triage.surface.bulk.noEntriesAvailable',
    fallback: 'None of the selected entries can be started right now, so nothing was started.',
  },
});

const BULK_PROGRESS_STYLE_V1 = Object.freeze({ minWidth: 160, flex: 1 });

import * as React from 'react';
import { usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import { useHostSessionStartReadiness, useHostSessionStartSetupReadiness, usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import { buildTriageEntryAttachmentPresentation } from '../../../composer/mutationPlan.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../../../internalTasks/contribution.js';
import { projectInternalTaskSessionDisplayV1 } from '../../../internalTasks/source.js';
import { projectTriageEntrySessionLinkDisplay } from '../../../sessions/entrySessionLinks.js';
import type { TriageActionV1 } from '../../../settings/actions.js';
import type { TriageMountedActionsV1 } from '../../actions/useTriageActions.js';
import { describeTriageEntrySessionPhaseV1, describeTriageStoppedTakeV1 } from '../../header/sessionStartOutcome.js';
import { presentTriageMountedUiActionFailure } from '../../mountedActions.js';
import { planTriageBulkOfferedActionsV1, useTriageBulkCounts } from '../../list/BulkActionBar.js';
import { isTriageBulkEntryOutcomeIncompleteV1, TRIAGE_BULK_UNAVAILABLE_COPY_V1 } from '../../list/bulkSessionOutcome.js';
import {
  isTriageBulkSessionsPhaseRunningV1, readTriageBulkDestinationUnavailableReasonV1, readTriageBulkWorkflowSubjectsV1,
  runTriageConfiguredBulkStartV1, useTriageBulkEntrySessions, type TriageBulkSessionsRequestV1,
} from '../../list/useBulkEntrySessions.js';
import { projectTriageSourceWorkflowSubjectV1 } from '../sourceSurface.js';
import type { TriageJobModel, TriageJobPiece } from './jobModel.js';

type JobStartResult = Readonly<{
  status: 'started' | 'takenFirst' | 'unconfirmed' | 'notStarted' | 'incomplete';
  sentence: string;
}>;
type JobStartPress = Readonly<{
  entries: TriageBulkSessionsRequestV1['entries'];
  rootKey: string;
  configuration?: 'preparing' | 'unavailable' | 'missing';
}>;
type JobStartMachine = NonNullable<TriageBulkSessionsRequestV1['selectedMachine']>;
const DESTINATION = 'oneSessionPerEntry';
const NO_READY_TASKS: ReadonlySet<string> = new Set();

export function useTriageJobStart(input: Readonly<{
  model: TriageJobModel | null;
  isPhase?: boolean;
  sourceInstanceId: string;
  canStart: boolean;
  disabledReason?: string | undefined;
  settleDeletion?: () => Promise<unknown> | undefined;
  refreshStartModel?: (() => Promise<TriageJobModel | null>) | undefined;
  configuredActions: Pick<TriageMountedActionsV1, 'actions' | 'resolveForExecution'>;
}>) {
  const { model, sourceInstanceId, canStart, configuredActions, disabledReason, settleDeletion, refreshStartModel } = input;
  const canRefresh = refreshStartModel !== undefined;
  const host = usePluginHostApi();
  const bulk = useTriageBulkEntrySessions();
  const text = usePluginTranslation();
  const counts = useTriageBulkCounts();
  const [press, setPress] = React.useState<JobStartPress | null>(null);
  const [choice, setChoice] = React.useState<Readonly<{ rootKey: string; machine: JobStartMachine }> | null>(null);
  const configuring = React.useRef<JobStartPress | null>(null);
  const entries = React.useMemo<TriageBulkSessionsRequestV1['entries']>(() => {
    if (!canStart || model === null || disabledReason !== undefined) return [];
    return buildStartEntries(model.pieces, sourceInstanceId, canRefresh);
  }, [canStart, model, sourceInstanceId, disabledReason, canRefresh]);
  const entryKeys = React.useMemo(() => new Set(entries.map(entry => entry.key)), [entries]);
  const actions = React.useMemo(() => entries.length === 0 ? []
    : planTriageBulkOfferedActionsV1(configuredActions.actions, readTriageBulkWorkflowSubjectsV1(entries))
      .filter(action => readTriageBulkDestinationUnavailableReasonV1({ action, destination: DESTINATION, entries }) === null),
  [configuredActions.actions, entries]);
  const chosen = choice !== null && choice.rootKey === model?.root.key ? choice.machine : null;
  const profileId = actions[0]?.profileId;
  const startsHere = input.isPhase === true || model?.phases.every(({ task }) => task === null);
  const computer = useHostSessionStartReadiness(profileId === null ? chosen ?? 'page' : null);
  // A job Start shares the action and placement across every eligible internal Task.
  const { active } = usePluginSurfaceActivity();
  const blockers = useHostSessionStartSetupReadiness(active && startsHere && profileId != null ? { profileId, machine: chosen } : null);
  if (!canStart || model === null) return null;

  const { phase } = bulk;
  const current = press?.rootKey === model.root.key ? press : null;
  const running = current?.configuration === 'preparing' || phase.kind === 'resolving' || phase.kind === 'choosing'
    ? { started: 0, total: current?.entries.length ?? 0 }
    : phase.kind === 'starting' ? { started: phase.started, total: phase.total } : null;
  const results: Record<string, JobStartResult> = {};
  if (current?.configuration === 'unavailable' || current?.configuration === 'missing') {
    const sentence = current.configuration === 'missing'
      ? text('plugins.triage.surface.session.handoffUnavailable.configuredActionUnavailable', 'This configured action is no longer available.')
      : text('plugins.triage.surface.actions.startUnavailable',
        'Happier cannot reach your account right now, so this action cannot start. Try again in a moment.');
    for (const entry of current.entries) results[entry.key] = { status: 'notStarted', sentence };
  } else if (current !== null && current.configuration === undefined && phase.kind === 'unavailable') {
    const copy = TRIAGE_BULK_UNAVAILABLE_COPY_V1[phase.reason];
    for (const entry of current.entries) results[entry.key] = { status: 'notStarted', sentence: text(copy.key, copy.fallback) };
  } else if (current !== null && current.configuration === undefined && phase.kind === 'settled') {
    const byKey = new Map(phase.results.flatMap(result => result.unit.entries.map(entry => [entry.key, result] as const)));
    for (const entry of current.entries) {
      const result = byKey.get(entry.key);
      if (result === undefined || result.status === 'notStarted') {
        results[entry.key] = { status: 'notStarted', sentence: counts({ notStarted: 1 }) };
      } else if (result.status === 'unknownOutcome') {
        results[entry.key] = { status: 'unconfirmed', sentence: counts({ unknown: 1 }) };
      } else {
        const { start } = result.outcome;
        const take = describeTriageStoppedTakeV1(start);
        if (take !== null) {
          results[entry.key] = { status: 'takenFirst', sentence: text(take.labelKey, take.label) };
          continue;
        }
        if ((start.type === 'linked' || start.type === 'opened') && !result.outcome.entries.some(isTriageBulkEntryOutcomeIncompleteV1)) {
          results[entry.key] = {
            status: 'started',
            sentence: text('plugins.triage.surface.bulk.settled.startedTitled', 'Started · {title}', { title: entry.presentation.label }),
          };
          continue;
        }
        const notice = describeTriageEntrySessionPhaseV1({ kind: 'settled', result: start });
        const status = start.type === 'creationPending' ? 'unconfirmed'
          : start.type === 'creationFailed' || start.type === 'rejected' || start.type === 'workspacePreparationFailed' ? 'notStarted'
            : 'incomplete';
        results[entry.key] = { status, sentence: notice === null ? counts({ left: 1 })
          : text(notice.labelKey, notice.label, notice.labelParams) };
      }
    }
  }

  /** What the default Action still lacks, as settled by the App's Start owner. */
  const missingSetup = running === null && blockers.length > 0
    ? { blockers, tasks: entries.map(entry => ({ key: entry.key, title: entry.presentation.label })) } : undefined;
  const keyBlock = missingSetup?.blockers.find(({ code, inlineRepair, repair }) =>
    (inlineRepair !== undefined || repair !== undefined)
    && (code === 'secret_requirement_unsatisfied' || code === 'saved_secret_selection_unavailable'));
  const readActionBlock = keyBlock === undefined ? undefined
    : (action: TriageActionV1) => action.profileId === profileId ? keyBlock.reason : undefined;
  const readyKeys = keyBlock === undefined ? entryKeys : NO_READY_TASKS;
  return {
    actions,
    ...(startsHere && actions.length > 0 ? { readyKeys } : {}),
    ...(readActionBlock === undefined ? {} : { readActionBlock }),
    ...(keyBlock === undefined ? {} : { heldCount: entries.length }),
    ...(missingSetup === undefined ? {} : { missingSetup }),
    disabledReason,
    /** The computer the work would run on, while the start window would refuse it. */
    computer: computer === null || computer.status === 'ready' || computer.status === 'unknown' || running !== null ? null : computer,
    /** The host's own computer picker; its choice is the one every start from here uses. */
    chooseComputer: !host.version().methods.includes('selectActionInput') ? null : async () => {
      try {
        const selected = await host.selectActionInput({ hostAction: { action: 'externalActionTarget', projection: 'machineTarget' } });
        if (selected.kind === 'machineTarget') setChoice({ rootKey: model.root.key, machine: selected.target });
      } catch (error) {
        await presentTriageMountedUiActionFailure(host, error, text);
      }
    },
    /** What this person can start now. */
    count: readyKeys.size,
    start(action: TriageActionV1) {
      if (configuring.current !== null || isTriageBulkSessionsPhaseRunningV1(phase)
        || readActionBlock?.(action) !== undefined || !actions.some(offered => offered.actionId === action.actionId)) return;
      const submitted = { rootKey: model.root.key, entries, configuration: 'preparing' } as const;
      configuring.current = submitted;
      setPress(submitted);
      const run = async () => {
        await settleDeletion?.();
        if (configuring.current !== submitted) return 'cancelled';
        let selected = entries;
        if (entries.some(entry => entry.take === undefined)) {
          const fresh = await refreshStartModel?.();
          if (configuring.current !== submitted) return 'cancelled';
          const refreshedPieces = fresh?.pieces.filter(piece => entryKeys.has(piece.key)) ?? [];
          const refreshed = new Map(buildStartEntries(refreshedPieces, sourceInstanceId, false).map(entry => [entry.key, entry]));
          selected = entries.flatMap(entry => {
            const ready = entry.take === undefined ? refreshed.get(entry.key) : entry;
            return ready === undefined ? [] : [ready];
          });
          if (selected.length === 0) return 'unavailable';
        }
        return runTriageConfiguredBulkStartV1({
          configuredActions, bulk, action, destination: DESTINATION,
          subjects: readTriageBulkWorkflowSubjectsV1(selected),
          readSelection: () => configuring.current === submitted
            ? { entries: selected, ...(chosen === null ? {} : { selectedMachine: chosen }) } : null,
        });
      };
      void run().then(status => {
        if (configuring.current !== submitted || status === 'cancelled') return;
        configuring.current = null;
        setPress(status === 'resolved' ? { rootKey: submitted.rootKey, entries } : { ...submitted, configuration: status });
      });
    },
    running,
    results,
    retry: current !== null && current.configuration === undefined && bulk.retryable ? bulk.retry : null,
    cancel() {
      if (configuring.current !== null) {
        configuring.current = null;
        setPress(null);
      }
      return bulk.cancel();
    },
  };
}

export function presentTriageJobStartPiece(piece: TriageJobPiece, readyKeys?: ReadonlySet<string>): TriageJobPiece {
  return piece.group === 'can_start' && readyKeys !== undefined && !readyKeys.has(piece.key)
    ? { ...piece, group: 'waiting' } : piece;
}

export function canStartTriageJobPiece(piece: TriageJobPiece): boolean {
  return piece.group === 'can_start'
    || ((piece.group === 'stopped' || piece.group === 'failed') && piece.access !== 'view' && piece.releasedClaim !== undefined);
}

// A projected Task can still be offered while its deletion rewrite is waiting for a new version.
export function readTriageJobStartPieces(pieces: readonly TriageJobPiece[], allowRewritten: boolean): readonly TriageJobPiece[] {
  const eligible = pieces.filter(piece => piece.access !== 'view' && (piece.version !== undefined || allowRewritten));
  const ready = eligible.filter(canStartTriageJobPiece);
  return ready.length > 0 ? ready : eligible.filter(piece => piece.group === 'backlog' && piece.readiness?.ready === true);
}

function buildStartEntries(pieces: readonly TriageJobPiece[], sourceInstanceId: string, allowRewritten: boolean): TriageBulkSessionsRequestV1['entries'] {
  return readTriageJobStartPieces(pieces, allowRewritten).map(piece => {
    const { ref, title, version, startWorkspaceRefId } = piece;
    const display = projectInternalTaskSessionDisplayV1(ref.entryId, title);
    return {
      key: piece.key,
      entryRef: ref,
      sourceInstance: { source: ref.source, sourceInstanceId },
      display: projectTriageEntrySessionLinkDisplay(display),
      presentation: buildTriageEntryAttachmentPresentation({ ...display.snapshot, entryRef: ref }),
      lastKnownLocator: display.locator,
      workflowSubject: projectTriageSourceWorkflowSubjectV1(INTERNAL_TASK_DESCRIPTOR_V1, ref.kindId),
      ...(version === undefined ? {} : { take: { expectedVersion: version,
        ...(piece.releasedClaim === undefined ? {} : { replaceAttempt: piece.releasedClaim.attemptBinding }) } }),
      ...(startWorkspaceRefId === undefined ? {} : { startWorkspaceRefId }),
    };
  });
}

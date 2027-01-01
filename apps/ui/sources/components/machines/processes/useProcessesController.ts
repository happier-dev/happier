import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  MachineProcessesActionResultV1Schema,
  MachineProcessesCheckResultV1Schema,
  MachineProcessesCleanUpResultV1Schema,
  MachineProcessesStartAgainResultV1Schema,
  type MachineProcessesAnswerV1,
  type MachineProcessTargetV1,
  type MachineProcessesActionResultV1,
} from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import { useLocalServiceEffectReview } from '@/components/sessions/localServices/LocalServiceEffectReviewCard';
import { readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import { publishPresentationNotice, type PresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import {
  executeMachineProcessesActionV1,
  executeMachineProcessesLeftBehindCleanUpV1,
  executeMachineProcessesStartAgainV1,
  type MachineProcessesActionScope,
} from '@/sync/domains/machines/processes/machineProcessesActions';
import { createFrontDoorRuntimeActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { formatMachineDuration } from '@/components/machines/durationWords';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { describeProcessStartAgainFailure } from './describeProcessStartAgainFailure';
import { showLeftBehindReview } from './LeftBehindReview';
import { describeEndedOwner, describeProcessRequester } from './processOwnerIdentity';
import { resolveProcessesOwnerStopTarget } from './resolveProcessesOwnerStopTarget';
import {
  showProcessConfirmDialog,
  type ProcessConfirmContent,
  type ProcessConfirmFact,
  type ProcessRecheck,
} from './ProcessConfirmDialog';
import {
  describeProcessesItemTitle,
  formatProcessCpu,
  formatProcessMemory,
} from './processesCollectionAnatomy';
import { PROCESSES_MOTION, useProcessRowExit } from './processesMotion';
import type {
  ProcessesItem,
  ProcessesLeftBehindItem,
  ProcessesOwnerItem,
} from './processesPresentation';

/** What the memory tile says under its meter: the preview while a Stop is pointed at, then what was freed. */
export type ProcessesMeterNote =
  | Readonly<{ kind: 'preview'; bytes: number }>
  | Readonly<{
      kind: 'freed';
      name: string;
      bytes: number | null;
      unmeasuredLabel: string;
      startAgain: (() => void) | null;
    }>;

export type ProcessesController = Readonly<{
  presentedSessionId?: string;
  /** The tab cannot act (offline, stale, a recipient): menus say why instead. */
  unavailableReason: string | null;
  /** Rows whose confirmed Stop the computer has not answered yet. */
  stopping: ReadonlySet<string>;
  leaving: ReadonlySet<string>;
  hidden: ReadonlySet<string>;
  /** Memory the meter already shows as given back, until the next sample measures it. */
  pendingFreedBytes: number;
  meterNote: ProcessesMeterNote | null;
  startAgainReview: React.ReactElement | null;
  previewStop(bytes: number | null): void;
  canStop(item: ProcessesOwnerItem): boolean;
  stop(item: ProcessesOwnerItem, confirmation?: MachineProcessesActionScope['confirmation']): void;
  killProcess(
    item: Extract<
      ProcessesItem,
      { kind: 'process' | 'leftBehind' | 'appMember' }
    >,
  ): void;
  killTree(item: ProcessesOwnerItem): void;
  cleanUp(items: readonly ProcessesLeftBehindItem[]): void;
  openSession(sessionId: string): void;
  copy(text: string): void;
  /** The row's name as the tree shows it (menus and dialogs name the thing). */
  titleOf(item: ProcessesItem): string;
}>;

export const ProcessesControllerContext =
  React.createContext<ProcessesController | null>(null);

type ControllerInput = Readonly<{
  serverId: string;
  machineId: string;
  machineName: string;
  answer: MachineProcessesAnswerV1 | null;
  titles: ReadonlyMap<string, string>;
  /** The Session this list belongs to: its rows don't offer to open it. */
  presentedSessionId?: string;
  /** The rows are named by their list identity; a confirmation names the same process the same way. */
  listIdentity?: boolean;
  binding: ServerCredentialAccountScopeBinding | null | undefined;
  unavailableReason: string | null;
  /** Move keyboard focus to the row after the one that left (never to the page body). */
  focusAfter(key: string): void;
}>;

function canStop(item: ProcessesOwnerItem): boolean {
  return resolveProcessesOwnerStopTarget(item) !== null;
}

export function canResumeOwnSessionTree(item: ProcessesOwnerItem): boolean {
  return item.rootRef !== null && item.owner.owner.kind === 'session' && !item.owner.requester;
}

/** Count the reported descendants of the selected root, without counting separately rooted owner members. */
function countTreeChildren(item: ProcessesOwnerItem, rootId: string): number {
  const childrenByParent = new Map<string, string[]>();
  for (const member of item.owner.members) {
    if (!member.parentRowId) continue;
    const siblings = childrenByParent.get(member.parentRowId);
    if (siblings) siblings.push(member.rowId);
    else childrenByParent.set(member.parentRowId, [member.rowId]);
  }
  const tree = [rootId];
  for (const id of tree) {
    for (const child of childrenByParent.get(id) ?? []) tree.push(child);
  }
  return tree.length - 1;
}

const PLATFORM_NAMES = {
  darwin: 'macOS',
  linux: 'Linux',
  win32: 'Windows',
} as const;

/** What it uses: a CPU share that isn't measured yet is left out, not drawn as a dash. */
function usingValue(item: Readonly<{ memoryBytes: number | null; cpuPercent: number | null }>): string {
  const memory = formatProcessMemory(item.memoryBytes);
  return item.cpuPercent === null ? memory
    : t('machineProcesses.kill.usingValue', { memory, cpu: formatProcessCpu(item.cpuPercent).replace('%', '') });
}

function durationSince(startedAtMs: number): string {
  return formatMachineDuration(Math.max(0, Date.now() - startedAtMs));
}

/** How long it has run, from its root process. */
function runningFact(item: ProcessesOwnerItem): readonly ProcessConfirmFact[] {
  const root = item.owner.members.find((member) => member.ref === item.rootRef);
  return root ? [{
    label: t('machineProcesses.kill.facts.running'),
    value: t('machineProcesses.kill.runningSince', {
      time: formatAsOfTime(root.startedAtMs),
      duration: durationSince(root.startedAtMs),
    }),
  }] : [];
}

/** What Stop asks when the person's own setting asks first, or the work is somebody else's: what ends, and what that frees. */
function describeStop(item: ProcessesOwnerItem, name: string): ProcessConfirmContent {
  const { requester, owner: { kind } } = item.owner;
  return {
    testID: requester ? 'machine-processes-stop-guest' : 'machine-processes-stop',
    title: t('machineProcesses.stopGuest.title', { name }),
    paragraphs: requester ? [t('machineProcesses.kill.guest', { name: describeProcessRequester(requester) })]
      : kind === 'session' ? [t('machineProcesses.kill.treeGentler')] : [],
    facts: [
      ...(item.memoryBytes ? [{ label: t('resourceProposal.frees'), value: formatProcessMemory(item.memoryBytes) }] : []),
      ...runningFact(item),
    ],
    confirmLabel: t(kind === 'session' ? 'machineProcesses.menu.stopSession'
      : kind === 'service' ? 'machineProcesses.menu.stopService' : 'machineProcesses.stopGuest.confirm'),
  };
}

function readActionResult<T>(
  outcome: Awaited<ReturnType<typeof executeMachineProcessesActionV1>>,
  parse: (value: unknown) => { success: true; data: T } | { success: false },
): Readonly<
  { kind: 'ok'; value: T } | { kind: 'approval' } | { kind: 'declined' } | { kind: 'failed' }
> {
  if (!outcome.ok) return { kind: isActionApprovalDeclinedErrorCode(outcome.errorCode) || outcome.errorCode === 'cancelled' ? 'declined' : 'failed' };
  if (
    ActionApprovalRequestCreatedResultAnswerSchema.safeParse(outcome.result).success
  )
    return { kind: 'approval' };
  const parsed = parse(outcome.result);
  return parsed.success
    ? { kind: 'ok', value: parsed.data }
    : { kind: 'failed' };
}

function publishActionWithoutTarget(
  key: string,
  pendingApproval: boolean,
  outcome: Awaited<ReturnType<typeof executeMachineProcessesActionV1>>,
  refusedMessage: string,
) {
  publishPresentationNotice({
    key,
    severity: pendingApproval ? 'info' : 'warning',
    message: pendingApproval
      ? t('machineProcesses.results.approvalPending')
      : resolveActionExecutionErrorMessage(outcome, refusedMessage),
    ...(!outcome.ok && outcome.errorCode ? { code: outcome.errorCode } : {}),
  });
}

function describeProcessTargetReason(code: string, name: string): string {
  switch (code) {
    case 'missing_topology_proof':
      return t('machineProcesses.results.missingTopologyProof', { name });
    case 'termination_unverified':
      return t('machineProcesses.results.survived', { name });
    case 'terminal_control_serviceability_retirement_failed':
      return t('machineProcesses.results.terminalControlsRemain');
    case 'terminal_attachment_descriptor_retirement_failed':
      return t('machineProcesses.results.terminalAttachmentRemains');
    case 'other_principal':
      return t('machineProcesses.detail.reasons.other_principal');
    default:
      return resolveActionExecutionErrorMessage({ code }, '', { closedCodesOnly: true });
  }
}

function presentProcessTargetOutcome(
  target: MachineProcessesActionResultV1['outcomes'][number],
  name: string,
  endedMessage: string,
  refusedMessage: string,
): Readonly<{ gone: boolean; freedBytes: number | null; notice: Omit<PresentationNotice, 'key'> }> {
  const alreadyGone = target.outcome === 'gone_before';
  const gone = target.outcome === 'ended' || alreadyGone;
  const code = target.reasonCode;
  const reason = code ? describeProcessTargetReason(code, name) : '';
  const completionMessage = alreadyGone ? t('machineProcesses.results.alreadyGone', { name }) : endedMessage;
  return {
    gone,
    freedBytes: target.outcome === 'ended' ? target.freedBytes ?? null : null,
    notice: {
      severity: gone && !code ? 'info' : 'warning',
      message: gone
        ? reason ? `${completionMessage}. ${reason}` : completionMessage
        : reason || (target.outcome === 'survived' ? t('machineProcesses.results.survived', { name }) : refusedMessage),
      ...(code ? { code } : {}),
    },
  };
}

function describeCleanupSkipReason(code: string | undefined): string | undefined {
  switch (code) {
    case 'identity_changed': return t('machineProcesses.results.skipReasons.restarted');
    case 'expectation_changed': return t('machineProcesses.results.skipReasons.changed');
    case 'gone_before': return t('machineProcesses.results.skipReasons.gone');
    case 'ownership_unavailable': return t('machineProcesses.detail.reasons.required_fields_unreadable');
    default: return undefined;
  }
}

/**
 * The tab's one controller for what a person does to rows (plan 30 PROC-18, R16): Stop is gentle and
 * immediate with Start again; Kill asks, and checks one process again while it asks. Every effect is
 * a canonical Process or Session lifecycle Action. Approval belongs to that Action's policy.
 */
export function useProcessesController(
  input: ControllerInput,
): ProcessesController {
  const reducedMotion = useReducedMotionPreference();
  const navigateToSession = useNavigateToSession();
  const writeClipboard = useClipboardWrite(input.serverId);
  const [stopping, setStopping] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [leaving, setLeaving] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [hidden, setHidden] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pendingFreedBytes, setPendingFreed] = React.useState(0);
  const [meterNote, setMeterNote] = React.useState<ProcessesMeterNote | null>(
    null,
  );
  const { request: reviewEffect, card: startAgainReview } = useLocalServiceEffectReview({
    serverId: input.serverId,
    machineId: input.machineId,
    testID: 'machine-processes-start-again',
    scopeKey: JSON.stringify([input.serverId, input.machineId, input.binding?.revision]),
  });
  const latest = React.useRef(input);
  latest.current = input;
  const titleOf = React.useCallback((item: ProcessesItem) =>
    describeProcessesItemTitle(item, latest.current.titles, latest.current.listIdentity), []);

  // A newer answer takes over from the action's reported memory credit.
  const capturedAt = input.answer?.capturedAtMs ?? null;
  const settledAt = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (
      capturedAt !== null &&
      settledAt.current !== null &&
      capturedAt > settledAt.current
    ) {
      settledAt.current = null;
      setPendingFreed(0);
      setHidden(new Set());
    }
  }, [capturedAt]);

  const captureTarget = React.useCallback(() => {
    const { machineId, serverId, binding } = latest.current;
    if (!binding) return null;
    const actionScope = { serverId, expectedAccountId: binding.accountId };
    const isCurrent = () => binding.isCurrent() && latest.current.machineId === machineId
      && latest.current.serverId === serverId;
    return { machineId, actionScope, isCurrent, binding };
  }, []);

  const add = (set: ReadonlySet<string>, key: string) => new Set([...set, key]);
  const remove = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    next.delete(key);
    return next;
  };

  const scheduleExit = useProcessRowExit();

  /** The row lets go: it fades, its height closes, then it is gone; reduced motion removes it at once. */
  const leave = React.useCallback(
    (key: string, delayMs = 0) => {
      latest.current.focusAfter(key);
      if (reducedMotion) {
        setHidden((current) => add(current, key));
        return;
      }
      scheduleExit(delayMs,
        () => setLeaving((current) => add(current, key)),
        () => {
          setHidden((current) => add(current, key));
          setLeaving((current) => remove(current, key));
        },
      );
    },
    [reducedMotion, scheduleExit],
  );

  const previewStop = React.useCallback((bytes: number | null) => {
    setMeterNote((current) =>
      bytes === null || bytes <= 0
        ? current?.kind === 'preview'
          ? null
          : current
        : { kind: 'preview', bytes },
    );
  }, []);

  const startAgain = React.useCallback(
    (ref: string, name: string) => {
      const captured = captureTarget();
      if (!captured) return;
      const { machineId, actionScope, isCurrent, binding } = captured;
      setMeterNote(null);
      fireAndForget(
        (async () => {
          const outcome = await withActionAccountRequestSignal({ accountLifetime: binding }, undefined, signal =>
            executeMachineProcessesStartAgainV1(
              { machineId, ref },
              { ...actionScope, signal },
              { runtimeActionExecute: createFrontDoorRuntimeActionExecutor(), isCurrent, reviewEffect },
            ),
          );
          if (!isCurrent()) return;
          const result = readActionResult(outcome.processAction, (value) =>
            MachineProcessesStartAgainResultV1Schema.safeParse(value),
          );
          if (result.kind === 'declined') return;
          const started = result.kind === 'ok' && result.value.status === 'started';
          const wakes =
            result.kind === 'ok' &&
            result.value.status === 'already_wakes_on_next_message';
          publishPresentationNotice({
            key: `machine-processes:start-again:${ref}`,
            severity: started || wakes ? 'info' : 'error',
            message: started
              ? t('machineProcesses.results.startedAgain', { name })
              : wakes
                ? t('machineProcesses.results.resumesOnMessage')
                : result.kind === 'approval'
                  ? t('machineProcesses.results.approvalPending')
                  : result.kind === 'ok'
                    ? describeProcessStartAgainFailure(result.value, t('machineProcesses.results.startAgainFailed', { name }))
                    : resolveActionExecutionErrorMessage(outcome.processAction, t('machineProcesses.results.startAgainFailed', { name })),
          });
        })(),
        { tag: 'MachineProcesses.startAgain' },
      );
    },
    [captureTarget, reviewEffect],
  );

  const runStop = React.useCallback(
    (item: ProcessesOwnerItem, target: MachineProcessTargetV1,
      { confirmation, defaultUiConfirmation }: Readonly<{ confirmation: NonNullable<MachineProcessesActionScope['confirmation']>; defaultUiConfirmation?: boolean }>) => {
      const captured = captureTarget();
      if (!captured || latest.current.unavailableReason) return;
      const { machineId, actionScope, isCurrent, binding } = captured;
      const accountLifetime = readServerAccountScopeOwnerLifetime(binding);
      const name = titleOf(item);
      setMeterNote(null);
      const showStopping = (on: boolean) => setStopping((current) => on ? add(current, item.key) : remove(current, item.key));
      fireAndForget(
        (async () => {
          const outcome = await executeMachineProcessesActionV1(
            'machines.processes.stop',
            { machineId, targets: [target] },
            // Stopping from the person's yes, or from the request itself where nothing is asked.
            { ...actionScope, defaultUiConfirmation, onTransportIssued: () => showStopping(true), confirmation: async (request) => {
              const confirmed = await confirmation(request);
              if (confirmed) showStopping(true);
              return confirmed;
            } },
          );
          // The notice follows the Account when Stop returns from an owner page to the list.
          if (!accountLifetime.isCurrent()) return;
          const result = readActionResult(outcome, (value) =>
            MachineProcessesActionResultV1Schema.safeParse(value),
          );
          if (result.kind === 'declined') return;
          const targetOutcome = result.kind === 'ok'
            ? result.value.outcomes.find((entry) => entry.ref === target.ref)
            : undefined;
          const refusedMessage = t('machineProcesses.results.failedReason');
          const noticeKey = `machine-processes:stop:${item.key}`;
          if (!targetOutcome) {
            publishActionWithoutTarget(noticeKey, result.kind === 'approval', outcome, refusedMessage);
            return;
          }
          const { gone, freedBytes, notice } = presentProcessTargetOutcome(
            targetOutcome, name, t('machineProcesses.results.ended', { name }), refusedMessage,
          );
          if (gone && isCurrent()) {
            leave(item.key);
            if (freedBytes !== null) setPendingFreed((current) => current + freedBytes);
            settledAt.current = Date.now();
            setMeterNote({
              kind: 'freed',
              name,
              bytes: freedBytes,
              unmeasuredLabel: targetOutcome.outcome === 'gone_before'
                ? notice.message
                : t('machineProcesses.tiles.stopped', { name }),
              startAgain: item.owner.canStartAgain === true
                ? () => startAgain(target.ref, name)
                : null,
            });
          }
          if (!gone || notice.code) publishPresentationNotice({ key: noticeKey, ...notice });
        })().finally(() => showStopping(false)),
        { tag: 'MachineProcesses.stop' },
      );
    },
    [captureTarget, leave, startAgain, titleOf],
  );

  /**
   * Guest identity belongs to the shared policy's confirmation content; a waiver also applies to guest work.
   */
  const stop = React.useCallback(
    (item: ProcessesOwnerItem, confirmation?: MachineProcessesActionScope['confirmation']) => {
      if (latest.current.unavailableReason) return;
      const target = resolveProcessesOwnerStopTarget(item);
      if (!target) return;
      const ask = async () => await showProcessConfirmDialog(describeStop(item, titleOf(item))) === 'confirm';
      if (item.owner.requester) runStop(item, target, { defaultUiConfirmation: true, confirmation: ask });
      else runStop(item, target, { confirmation: confirmation ?? ask });
    },
    [runStop, titleOf],
  );

  const recheck = React.useCallback(
    (ref: string): (() => Promise<ProcessRecheck>) =>
      async () => {
        const captured = captureTarget();
        if (!captured)
          return {
            kind: 'blocked',
            line: t('common.requestFailed'),
          };
        const { machineId, actionScope } = captured;
        const outcome = await executeMachineProcessesActionV1(
          'machines.processes.check',
          { machineId, refs: [ref] },
          actionScope,
        );
        const result = readActionResult(outcome, (value) =>
          MachineProcessesCheckResultV1Schema.safeParse(value),
        );
        const check = result.kind === 'ok' ? result.value.checks.find((entry) => entry.ref === ref) : undefined;
        if (!check) {
          const fallback = t('common.requestFailed');
          return { kind: 'blocked', line: outcome.ok ? fallback : resolveActionExecutionErrorMessage(outcome, fallback) };
        }
        if (!check.present)
          return {
            kind: 'blocked',
            line: t('machineProcesses.kill.recheckedGone'),
          };
        if (!check.identityEqual)
          return {
            kind: 'blocked',
            line: check.reasonCode === 'ownership_unavailable'
              ? t('machineProcesses.detail.reasons.required_fields_unreadable')
              : t('machineProcesses.kill.recheckedChanged'),
          };
        const freshRow = check.row && 'level' in check.row ? check.row : undefined;
        const row = freshRow
          ?? latest.current.answer?.owners.flatMap(owner => owner.members).find(member => member.ref === ref)
          ?? latest.current.answer?.leftBehind.find(member => member.ref === ref);
        const met = freshRow?.evidence?.find(entry => entry.state === 'met');
        const evidence = met ? { title: t(`machineProcesses.detail.evidence.${met.kind}`), detail: t(`machineProcesses.detail.reasons.${met.reason}`) } : null;
        return {
          kind: 'same',
          evidence,
          line: t('machineProcesses.kill.rechecked', {
            time: row ? formatAsOfTime(row.startedAtMs) : '',
          }),
        };
      },
    [captureTarget],
  );

  const runKill = React.useCallback(
    (
      key: string,
      name: string,
      target: MachineProcessTargetV1,
      tree: boolean,
      content: ProcessConfirmContent,
      alternative?: () => void,
    ) => {
      const captured = captureTarget();
      if (!captured) return;
      const { machineId, actionScope, isCurrent } = captured;
      fireAndForget(
        (async () => {
          const outcome = await executeMachineProcessesActionV1(
            'machines.processes.kill',
            { machineId, targets: [target], tree },
            { ...actionScope, confirmation: async () => {
              if (!isCurrent()) return false;
              const check = content.recheck;
              const decision = await showProcessConfirmDialog({ ...content,
                ...(check ? { recheck: async () => isCurrent() ? check()
                  : { kind: 'blocked', line: t('common.requestFailed') } } : {}) });
              if (!isCurrent()) return false;
              if (decision === 'alternative') alternative?.();
              return decision === 'confirm';
            } },
          );
          if (!isCurrent()) return;
          const result = readActionResult(outcome, (value) =>
            MachineProcessesActionResultV1Schema.safeParse(value),
          );
          if (result.kind === 'declined') return;
          const noticeKey = `machine-processes:kill:${key}`;
          const targetOutcome = result.kind === 'ok'
            ? result.value.outcomes.find((entry) => entry.ref === target.ref)
            : undefined;
          const refusedMessage = t('machineProcesses.results.refused', { name });
          if (!targetOutcome) {
            publishActionWithoutTarget(noticeKey, result.kind === 'approval', outcome, refusedMessage);
            return;
          }
          const { gone, freedBytes, notice } = presentProcessTargetOutcome(
            targetOutcome, name, t('machineProcesses.results.ended', { name }), refusedMessage,
          );
          if (gone) {
            leave(key);
            if (freedBytes !== null) setPendingFreed((current) => current + freedBytes);
            settledAt.current = Date.now();
          }
          publishPresentationNotice({ key: noticeKey, ...notice });
        })(),
        { tag: 'MachineProcesses.kill' },
      );
    },
    [captureTarget, leave],
  );

  const killProcess = React.useCallback(
    (
      item: Extract<
        ProcessesItem,
        { kind: 'process' | 'leftBehind' | 'appMember' }
      >,
    ) => {
      if (latest.current.unavailableReason) return;
      const { titles, answer } = latest.current;
      const name = titleOf(item);
      const using: ProcessConfirmFact = {
        label: t('machineProcesses.kill.facts.using'),
        value: usingValue(item),
      };
      if (item.kind === 'appMember') {
        runKill(item.key, name, { ref: item.row.ref, expect: { level: 'not_happier' } }, false, {
            testID: 'machine-processes-kill-not-happier',
            title: t('machineProcesses.kill.processTitle', { name }),
            paragraphs: [
              t('machineProcesses.kill.notHappierBody', {
                app: item.row.appGroup,
              }),
              t('machineProcesses.kill.neverOnItsOwn'),
            ],
            facts: [
              {
                label: t('machineProcesses.kill.facts.app'),
                value: item.row.appGroup,
              },
              using,
            ],
            recheck: recheck(item.row.ref),
            confirmLabel: t('machineProcesses.kill.confirmProcess'),
        });
        return;
      }
      const row = item.row;
      const owner = item.kind === 'process' ? item.owner : null;
      const ownerRef =
        item.kind === 'leftBehind' ? item.row.owner : item.owner.owner;
      const ownerTitle = owner
        ? (titles.get(owner.rowId) ?? '')
        : describeEndedOwner(ownerRef);
      const proven = row.level === 'proven';
      const facts: ProcessConfirmFact[] = [
        ...(row.command
          ? [
              {
                label: t('machineProcesses.kill.facts.command'),
                value: row.command,
                mono: true,
              },
            ]
          : []),
        ...(!proven && row.cwd
          ? [
              {
                label: t('machineProcesses.kill.facts.folder'),
                value: row.cwd,
                mono: true,
              },
            ]
          : []),
        using,
        ...(proven
          ? [
              {
                label: t('machineProcesses.kill.facts.running'),
                value: t('machineProcesses.kill.runningSince', {
                  time: formatAsOfTime(row.startedAtMs),
                  duration: durationSince(row.startedAtMs),
                }),
              },
            ]
          : []),
      ];
      const met = row.evidence?.find((entry) => entry.state === 'met');
      const paragraphs = [
        proven
          // Only a Session keeps working and can start it again.
          ? t(ownerRef?.kind === 'session' ? 'machineProcesses.kill.processBody' : 'machineProcesses.kill.workProcessBody', { owner: ownerTitle })
          : row.level === 'left_behind'
            ? t('machineProcesses.kill.leftBehindBody')
            : t('machineProcesses.kill.likelyBody', {
                owner: ownerTitle,
                platform: PLATFORM_NAMES[answer?.platform ?? 'darwin'],
              }),
        ...(item.kind === 'process' && item.hostedSessionCount
          ? [t('machineProcesses.kill.hostedSessions', { count: item.hostedSessionCount })]
          : []),
        ...(owner?.requester
          ? [
              t('machineProcesses.kill.guest', {
                name: describeProcessRequester(owner.requester),
              }),
            ]
          : []),
      ];
      runKill(item.key, name, { ref: row.ref, expect: { level: row.level, owner: ownerRef } }, false, {
          testID: proven
            ? 'machine-processes-kill-process'
            : 'machine-processes-kill-ask-first',
          title: t('machineProcesses.kill.processTitle', { name }),
          paragraphs,
          facts,
          evidence: met
            ? {
                title: t(`machineProcesses.detail.evidence.${met.kind}`),
                detail: t(`machineProcesses.detail.reasons.${met.reason}`),
              }
            : null,
          // Every kill of one process says it's still the same one (lab r3b `tab-kill`).
          recheck: recheck(row.ref),
          proven,
          confirmLabel: t('machineProcesses.kill.confirmProcess'),
      });
    },
    [recheck, runKill, titleOf],
  );

  const killTree = React.useCallback(
    (item: ProcessesOwnerItem) => {
      if (!item.rootRef || latest.current.unavailableReason) return;
      const name = titleOf(item);
      const session = item.owner.owner.kind === 'session';
      const root = item.owner.members.find((member) => member.ref === item.rootRef);
      const childCount = session ? item.processCount - 1 : countTreeChildren(item, root?.rowId ?? item.rootRef);
      const processCount = session ? item.processCount : childCount + 1;
      runKill(item.key, name, { ref: item.rootRef, expect: { level: item.rootLevel, owner: item.owner.owner } }, true, {
          testID: 'machine-processes-kill-tree',
          title: childCount > 0
            ? t('machineProcesses.kill.treeTitle', { name, count: childCount })
            : t('machineProcesses.kill.processTitle', { name }),
          paragraphs: [
            session
              ? t('machineProcesses.kill.treeBody')
              : t('machineProcesses.kill.workTreeBody', { name: root?.command || root?.name || name, count: childCount }),
            ...(item.owner.requester
              ? [
                  t('machineProcesses.kill.guest', {
                    name: describeProcessRequester(item.owner.requester),
                  }),
                ]
              : []),
          ],
          facts: [
            {
              label: t('machineProcesses.kill.facts.using'),
              value: usingValue(item),
            },
            ...runningFact(item),
            ...(canResumeOwnSessionTree(item)
              ? [
                  {
                    label: t('machineProcesses.kill.facts.gentler'),
                    value: t('machineProcesses.kill.treeGentler'),
                  },
                ]
              : []),
          ],
          ...(session
            ? { alternative: t('machineProcesses.kill.stopInstead') }
            : {}),
          ...(item.rootLevel === 'proven' ? {} : { recheck: recheck(item.rootRef) }),
          confirmLabel: t('machineProcesses.kill.confirmTree', { count: processCount }),
      }, () => stop(item));
    },
    [recheck, runKill, stop, titleOf],
  );

  const cleanUp = React.useCallback(
    (items: readonly ProcessesLeftBehindItem[]) => {
      const captured = captureTarget();
      if (!captured || items.length === 0 || latest.current.unavailableReason) return;
      const { machineId, actionScope, isCurrent } = captured;
      fireAndForget(
        (async () => {
          const rows = items.map((item) => ({
            row: item.row,
            ownerTitle: describeEndedOwner(item.row.owner),
            when: formatRelativeTimeShort(item.row.confirmedAtMs, Date.now()),
          }));
          const selectedRefs = await showLeftBehindReview({
            machineName: latest.current.machineName,
            rows,
          });
          if (!selectedRefs) return;
          const outcome = await executeMachineProcessesLeftBehindCleanUpV1(
            machineId,
            items.map((item) => item.row),
            { selectedRefs },
            actionScope,
          );
          if (!isCurrent()) return;
          const result = readActionResult(outcome, (value) =>
            MachineProcessesCleanUpResultV1Schema.safeParse(value),
          );
          if (result.kind === 'declined') return;
          if (result.kind !== 'ok') {
            publishPresentationNotice({
              key: 'machine-processes:clean-up',
              severity: result.kind === 'approval' ? 'info' : 'warning',
              message:
                result.kind === 'approval'
                  ? t('machineProcesses.results.approvalPending')
                  : resolveActionExecutionErrorMessage(outcome, t('machineProcesses.results.failedReason')),
            });
            return;
          }
          // Rows collapse one by one; the meter eases once, by the measured total.
          result.value.ended.forEach((ended, index) =>
            leave(`l:${ended.ref}`, index * PROCESSES_MOTION.cleanupStaggerMs),
          );
          setPendingFreed(
            (current) =>
              current +
              result.value.ended.reduce(
                (total, ended) => total + ended.freedBytes,
                0,
              ),
          );
          settledAt.current = Date.now();
          const skipped = result.value.skipped;
          const firstSkipReason = skipped[0]?.reason;
          const reason = skipped.every((entry) => entry.reason === firstSkipReason)
            ? describeCleanupSkipReason(firstSkipReason)
            : undefined;
          publishPresentationNotice({
            key: 'machine-processes:clean-up',
            severity: 'info',
            message: [
              t('machineProcesses.results.cleanedUp', {
                count: result.value.ended.length,
              }),
              ...(skipped.length > 0
                ? [
                    t('machineProcesses.results.skipped', {
                      count: skipped.length,
                      reason,
                    }),
                  ]
                : []),
            ].join(' · '),
          });
        })(),
        { tag: 'MachineProcesses.cleanUp' },
      );
    },
    [captureTarget, leave],
  );

  const openSession = React.useCallback(
    (sessionId: string) => {
      fireAndForget(
        navigateToSession(sessionId, { serverId: latest.current.serverId }),
        { tag: 'MachineProcesses.openSession' },
      );
    },
    [navigateToSession],
  );

  const copy = React.useCallback((text: string) => {
    fireAndForget(
      writeClipboard(text).then((copied) => {
        if (copied)
          publishPresentationNotice({
            key: 'machine-processes:copied',
            severity: 'info',
            message: t('machineProcesses.results.copied'),
          });
      }),
      { tag: 'MachineProcesses.copy' },
    );
  }, [writeClipboard]);


  return React.useMemo(
    () => ({
      presentedSessionId: input.presentedSessionId,
      unavailableReason: input.unavailableReason,
      stopping,
      leaving,
      hidden,
      pendingFreedBytes,
      meterNote,
      startAgainReview,
      previewStop,
      canStop,
      stop,
      killProcess,
      killTree,
      cleanUp,
      openSession,
      copy,
    titleOf,
    }),
    [
      cleanUp,
      titleOf,
      copy,
      hidden,
      input.presentedSessionId,
      input.unavailableReason,
      killProcess,
      killTree,
      leaving,
      meterNote,
      startAgainReview,
      openSession,
      pendingFreedBytes,
      previewStop,
      stop,
      stopping,
    ],
  );
}


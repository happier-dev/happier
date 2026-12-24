import * as React from 'react';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { Banner, Button, isPluginActionConfirmationDeclined, projectPluginActionControlExecutionV1, projectPluginActionRejectionV1, usePluginHostApi, usePluginTranslation, type PluginActionExecution } from '@happier-dev/plugin-ui';
import { readTriageSourceOperationOutcomeV1, type SessionPullRequestNativeStatusV1,
  type TriagePreparedMergeMessageV1, type TriagePullRequestOperationOfferV1, type TriagePullRequestOperationsV1,
  type TriageSourceOperationOutcomeV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageDetailPrimaryWriteV1 } from './evidenceDisclosure.js';
import { prepareTriageMergeMessageV1, triageMergeMessageChoiceOfferedV1, triageMergeMessageToggleLabelV1,
  useTriageMergeMessageDraftV1, withTriageMergeMessageChoiceV1 } from './mergeMessageDraft.js';

export type TriagePullRequestPrimaryWriteInputV1 = Readonly<{
  operations: TriagePullRequestOperationsV1 | undefined;
  nativeStatus?: SessionPullRequestNativeStatusV1 | undefined;
  /** Current Resource availability, while its admitted retained facts remain displayable. */
  unavailableReason?: string;
  /** Rechecks the original offered choice against the caller's current admitted Resource. */
  execute(operationId: string, variantId?: string, stripAgentCoAuthorTrailers?: boolean,
    preparedMessage?: TriagePreparedMergeMessageV1): Promise<unknown>;
  signal: AbortSignal;
  /** An explicit native re-read; true only for its current successful observation. */
  refresh?: () => Promise<boolean>;
  /** A separate lazy requirements read, when the source has one. */
  readRequirements?: () => Promise<boolean>;
  /** Source-specific effects after settlement, never another outcome parser or dispatch. */
  onSettled?: (execution: PluginActionExecution<unknown>, outcome: TriageSourceOperationOutcomeV1 | null,
    offer: TriagePullRequestOperationOfferV1) => void;
}>;

export type TriagePullRequestPrimaryWriteControllerV1 = Readonly<{
  primaryWrite: TriageDetailPrimaryWriteV1 | null;
  refresh(): Promise<void>;
}>;

type Feedback = Readonly<{ kind: 'source'; value: TriageSourceOperationOutcomeV1 }>
  | Readonly<{ kind: 'approval' | 'unreadable' }>
  | Readonly<{ kind: 'transport'; value: PluginActionExecution; recoveryHint?: string }>;
type Record = Readonly<{ signal: AbortSignal; pending: boolean; blocked: boolean; feedback: Feedback | null }>;
const actionKey = (offer: TriagePullRequestOperationOfferV1) => JSON.stringify([offer.actionRef.pluginId, offer.actionRef.localId]);

/** One source-independent presenter. Only the public source result reader interprets native outcomes. */
export function useTriagePullRequestPrimaryWriteV1(input: TriagePullRequestPrimaryWriteInputV1): TriagePullRequestPrimaryWriteControllerV1 {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const { strip, choice: mergeMessageChoice } = useTriageMergeMessageDraftV1(input.signal);
  const [records, setRecords] = React.useState<ReadonlyMap<string, Record>>(() => new Map<string, Record>());
  const current = React.useRef(records);
  const [last, setLast] = React.useState<Record | null>(null);
  const latest = React.useRef(last);
  // The current mounted offer retires captured UI choices; the domain executor still owns Action admission.
  const shown = React.useRef(input);
  shown.current = input;
  const mounted = React.useRef(true);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const publish = React.useCallback((key: string, record: Record) => {
    if (!mounted.current || record.signal.aborted || record.signal !== shown.current.signal) return;
    const displayed = shown.current.operations;
    const offers = displayed ? [displayed.primary, ...displayed.alternatives] : [];
    const keys = new Set(offers.map(actionKey));
    const next = new Map([...current.current].filter(([id, item]) => keys.has(id) && item.signal === shown.current.signal));
    next.set(key, record); current.current = next; latest.current = record;
    setRecords(next); setLast(record);
  }, []);
  const review = React.useCallback(async (read: (() => Promise<boolean>) | undefined): Promise<void> => {
    if (!read || input.signal.aborted || shown.current.signal !== input.signal) return;
    const reviewed = current.current; const reviewedLast = latest.current;
    if (!await read() || !mounted.current || input.signal.aborted || shown.current.signal !== input.signal) return;
    const next = new Map(current.current);
    let changed = false;
    for (const [key, item] of next) {
      if (item.blocked && reviewed.get(key) === item) {
        // Keep the existing Action record as the choice-retirement boundary:
        // removing it would revive callbacks captured before the write.
        next.set(key, { ...item, blocked: false, feedback: null });
        changed = true;
      }
    }
    if (changed) { current.current = next; setRecords(next); }
    if (latest.current === reviewedLast && reviewedLast?.blocked) { latest.current = null; setLast(null); }
  }, [input.signal]);
  const refresh = React.useCallback(() => review(input.refresh), [review, input.refresh]);
  const readRequirements = React.useCallback(() => review(input.readRequirements ?? input.refresh),
    [review, input.readRequirements, input.refresh]);
  const primaryWrite = React.useMemo((): TriageDetailPrimaryWriteV1 | null => {
  if (!input.operations) return null;
  const unknown = text('plugins.triage.operation.unknown', 'The outcome is unknown. Re-read before trying again.');
  const offer = (source: TriagePullRequestOperationOfferV1): TriageDetailPrimaryWriteV1 => {
    const key = actionKey(source);
    const record = records.get(key);
    const state = record?.signal === input.signal ? record : undefined;
    const disabledReason = input.signal.aborted ? text('plugins.triage.operation.retired', 'This choice is no longer available.')
      : input.unavailableReason ?? (state?.blocked ? unknown : source.disabledReason === null ? null
        : source.disabledReasonKey === undefined ? source.disabledReason : text(source.disabledReasonKey, source.disabledReason));
    const variant = (id?: string) => {
      const choices = id === undefined ? source.variants.filter(item => source.variants.length === 1 && item.method === undefined)
        : source.variants.filter(item => item.id === id);
      return choices.length === 1 ? choices[0] : undefined;
    };
    const methods = source.variants.flatMap(item => item.method === undefined ? [] : [{ id: item.id,
      title: item.method.titleKey === undefined ? item.method.title : text(item.method.titleKey, item.method.title) }]);
    const choiceOffered = (id?: string) => id === undefined ? source.variants.some(item => triageMergeMessageChoiceOfferedV1(item.input))
      : triageMergeMessageChoiceOfferedV1(variant(id)?.input);
    const stillOffered = () => {
      const displayed = shown.current.operations;
      return shown.current.signal === input.signal && shown.current.unavailableReason === undefined
        && displayed !== undefined && [displayed.primary, ...displayed.alternatives].includes(source);
    };
    const offered = () => current.current.get(key) === record && stillOffered();
    const settle = (execution: PluginActionExecution<unknown>) => {
      const outcome = execution.status === 'success' ? readTriageSourceOperationOutcomeV1(execution.result) : null;
      const feedback: Feedback | null = isPluginActionConfirmationDeclined(execution) ? null
        : execution.status !== 'success' ? { kind: 'transport', value: execution }
        : outcome ? { kind: 'source', value: outcome }
          : isPluginActionApprovalRequestCreated(execution.result) ? { kind: 'approval' } : { kind: 'unreadable' };
      const blocked = feedback?.kind === 'unreadable' || feedback?.kind === 'source' && feedback.value.kind === 'uncertain'
        || feedback?.kind === 'transport' && feedback.value.status === 'outcomeUnknown';
      publish(key, { signal: input.signal,
        pending: feedback?.kind === 'transport' && feedback.value.status === 'pending', blocked, feedback });
      if (mounted.current && !input.signal.aborted && shown.current.signal === input.signal) {
        shown.current.onSettled?.(execution, outcome, source);
      }
    };
    const prepare = async (id?: string, signal = input.signal) => {
      const active = current.current.get(key);
      if (!mounted.current || input.signal.aborted || signal.aborted || !offered() || source.disabledReason !== null
        || active?.signal === input.signal && (active.pending || active.blocked)) return null;
      const choice = variant(id);
      if (!choice) return null;
      const preparing = { signal: input.signal, pending: true, blocked: false, feedback: null };
      publish(key, preparing);
      const stripChoice = triageMergeMessageChoiceOfferedV1(choice.input) ? strip : undefined;
      const belongsToPress = () => current.current.get(key) === preparing;
      const canProceed = () => mounted.current && !signal.aborted && !input.signal.aborted && stillOffered();
      const retire = (feedback: Feedback | null = null) => {
        if (belongsToPress()) publish(key, { ...preparing, pending: false, feedback });
      };
      try {
        const preparation = prepareTriageMergeMessageV1(host, choice, stripChoice, signal);
        const preparedMessage = preparation === undefined ? undefined : await preparation;
        if (!canProceed() || !belongsToPress()) { retire(); return null; }
        return { input: withTriageMergeMessageChoiceV1(choice.input, stripChoice, preparedMessage), stripChoice, preparedMessage };
      } catch (error) {
        if (!canProceed()) { retire(); return null; }
        const failure = projectPluginActionRejectionV1(error, text);
        const value: PluginActionExecution = failure.status === 'outcomeUnknown'
          ? { ...failure, status: 'error', retryable: true, effectAttempted: false,
            message: text('plugins.triage.operation.prepareMergeMessageTimeout', 'Couldn’t read the merge message. Try again.') }
          : failure;
        retire({ kind: 'transport', value, recoveryHint: text('happier.triage.operation.mergeWithoutPreview',
          "Turn off “{switchLabel}” to merge with GitHub's default message. The agent co-author credits stay in it.", { switchLabel: triageMergeMessageToggleLabelV1(text) }) });
        return null;
      }
    };
    return { id: source.id, title: source.titleKey === undefined ? source.title : text(source.titleKey, source.title),
      disabledReason, pending: state?.pending ?? false, actionRef: source.actionRef, signal: input.signal,
      controllerFor: id => ({ prepare: async ({ signal }) => {
        const prepared = await prepare(id, signal);
        return prepared === null ? null : { input: prepared.input };
      },
        onSettled: execution => settle(projectPluginActionControlExecutionV1(execution, text)) }),
      ...(methods.length ? { methods } : {}),
      ...(choiceOffered() ? { mergeMessageChoice: (id?: string) => disabledReason === null && choiceOffered(id)
        ? mergeMessageChoice(state?.pending ?? false) : null } : {}),
      inputFor: id => disabledReason !== null || input.signal.aborted || !offered()
        || current.current.get(key)?.signal === input.signal && current.current.get(key)?.blocked ? null : variant(id)?.input ?? null,
      execute: async id => {
        const prepared = await prepare(id);
        if (!prepared) return;
        let execution: PluginActionExecution<unknown>;
        try {
          const result = prepared.preparedMessage !== undefined ? await input.execute(source.id, id, prepared.stripChoice, prepared.preparedMessage)
            : prepared.stripChoice === undefined ? await input.execute(source.id, id) : await input.execute(source.id, id, prepared.stripChoice);
          execution = { status: 'success', result };
        }
        catch (error) { execution = projectPluginActionRejectionV1(error, text); }
        settle(execution);
      } };
  };
  const primary = offer(input.operations.primary);
  const settled = last?.signal === input.signal ? last : null;
  const blocked = [...records.values()].find(item => item.signal === input.signal && item.blocked);
  const recent = settled?.feedback;
  const feedback = recent && (recent.kind !== 'transport' || recent.value.status === 'error' || recent.value.status === 'outcomeUnknown')
    ? recent : blocked?.feedback;
  let node: React.ReactNode;
  const recovery = blocked && input.refresh ? <Button title="Re-read" titleKey="plugins.triage.operation.reread" variant="plain" size="small" onPress={refresh} /> : undefined;
  if (feedback?.kind === 'source') node = <Banner title={feedback.value.presentation.title}
    description={feedback.value.presentation.description} tone={feedback.value.presentation.tone}
    {...(feedback.value.presentation.titleKey === undefined ? {} : { titleKey: feedback.value.presentation.titleKey })}
    {...(feedback.value.presentation.descriptionKey === undefined ? {} : { descriptionKey: feedback.value.presentation.descriptionKey })}
    {...(feedback.value.kind === 'refused' && feedback.value.unmetRequirements !== undefined
      ? { points: feedback.value.unmetRequirements.map(item => [item.label]) } : {})}
    {...(recovery ? { action: recovery } : {})} />;
  else if (feedback?.kind === 'unreadable') node = <Banner title="Outcome unknown" titleKey="plugins.triage.operation.outcomeUnknown" description={unknown} tone="warning" {...(recovery ? { action: recovery } : {})} />;
  else if (feedback?.kind === 'approval') node = <Banner title="Approval requested" titleKey="plugins.triage.operation.approvalRequested"
    description="The host is waiting for approval." descriptionKey="plugins.triage.operation.approvalWaiting" tone="neutral"
    {...(recovery ? { action: recovery } : {})} />;
  else if (feedback?.kind === 'transport' && (feedback.value.status === 'error' || feedback.value.status === 'outcomeUnknown')) {
    node = <Banner title={feedback.value.status === 'outcomeUnknown' ? 'Outcome unknown' : 'Change not completed'}
      titleKey={feedback.value.status === 'outcomeUnknown' ? 'plugins.triage.operation.outcomeUnknown' : 'plugins.triage.operation.notCompleted'}
      description={feedback.value.message} tone="warning"
      {...(feedback.recoveryHint ? { points: [[feedback.recoveryHint]] } : {})}
      {...(recovery ? { action: recovery } : {})} />;
  }
  return { ...primary, alternatives: input.operations.alternatives.map(offer),
    unmetRequirements: input.operations.unmetRequirements,
    ...(input.nativeStatus === undefined ? {} : { nativeStatus: input.nativeStatus }),
    ...(input.refresh === undefined && input.readRequirements === undefined ? {} : { readRequirements }),
    readiness: { label: input.operations.readiness === 'ready' ? text('plugins.triage.operation.readiness.ready', 'Ready to merge')
      : input.operations.readiness === 'blocked' ? text('plugins.triage.operation.readiness.blocked', 'Merge requirements unmet')
        : text('plugins.triage.operation.readiness.unknown', 'Merge requirements unknown'),
      enabled: primary.disabledReason === null, reason: primary.disabledReason },
    ...(node === undefined ? {} : { feedback: node }),
  };
  }, [input.operations, input.nativeStatus, input.unavailableReason, input.execute, input.signal,
    input.refresh, input.readRequirements, host, text, records, last, publish, refresh, readRequirements, strip, mergeMessageChoice]);
  return React.useMemo(() => ({ primaryWrite, refresh }), [primaryWrite, refresh]);
}

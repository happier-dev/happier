import * as React from 'react';
import type { TriageTaskWriteResultV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageIssueCommentAttemptV1, TriageIssueCommentOfferV1, TriageSourceWriteSettlementV1 } from '@happier-dev/triage-sources/ui';

type IssueRead = 'open' | 'closed' | 'unknown';
type CommentRefusal = Exclude<TriageSourceWriteSettlementV1, { kind: 'applied' | 'uncertain' | 'approval' }>;
type CommentUncertainty = Extract<TriageSourceWriteSettlementV1, { kind: 'uncertain' }>;
type CloseFailure = Exclude<TriageTaskWriteResultV1, { kind: 'applied' }>;

export type TriageStoryCloseV1 = Readonly<{
  label: string;
  moveTo?: string;
  disabled: boolean;
  close(signal: AbortSignal, checkFirst: boolean): Promise<TriageTaskWriteResultV1 | undefined>;
}>;

type StoryOutcome =
  | { kind: 'draft' }
  | { kind: 'posting' | 'checking' | 'waitingApproval' }
  | { kind: 'closing'; commentPosted: boolean }
  | { kind: 'commentRefused'; reason: CommentRefusal }
  | { kind: 'commentUnknown'; previous: TriageIssueCommentAttemptV1; reason?: CommentUncertainty }
  | { kind: 'closeIncomplete'; commentPosted: boolean; reason?: CloseFailure }
  | { kind: 'leftOpen'; commentPosted: boolean }
  | { kind: 'leftUnknown'; commentPosted: boolean }
  | { kind: 'done' };

export type TriageIssueCompletionModelV1 = Readonly<{
  sourceName: string;
  issue?: string;
  sourceUrl?: string;
  draft: string;
  outcome: Exclude<StoryOutcome, { kind: 'commentUnknown' }> | { kind: 'commentUnknown'; reason?: CommentUncertainty };
  closeLabel: string;
  moveTo?: string;
  disabled: boolean;
  edit(body: string): void;
  submit(): Promise<void>;
  tryAgain(): Promise<void>;
  leave(): void;
  closeAfterAll(): Promise<void>;
}>;

const IssueCompletion = React.createContext<TriageIssueCompletionModelV1 | null>(null);
export function useTriageIssueCompletion(): TriageIssueCompletionModelV1 | null {
  return React.useContext(IssueCompletion);
}

/** A keyed issue detail owns this draft and the continuation of the person's press. */
export function TriageIssueCompletionScope(props: Readonly<{
  suggested: boolean;
  draft?: string;
  issue?: string;
  sourceUrl?: string;
  sourceName: string;
  comment: TriageIssueCommentOfferV1 | null;
  transition?: TriageStoryCloseV1;
  readIssue(signal: AbortSignal): Promise<IssueRead>;
  children: React.ReactNode;
}>): React.ReactElement {
  const { transition, comment } = props;
  const [edit, setEdit] = React.useState<string>();
  const [outcome, setOutcome] = React.useState<StoryOutcome>({ kind: 'draft' });
  const active = React.useRef<AbortController | null>(null);
  const draft = edit ?? props.draft ?? '';
  React.useEffect(() => () => active.current?.abort(), []);
  const available = comment !== null && transition !== undefined;
  const show = (available && props.suggested) || outcome.kind !== 'draft';
  const busy = outcome.kind === 'posting' || outcome.kind === 'checking' || outcome.kind === 'closing'
    || outcome.kind === 'waitingApproval';
  const disabled = busy || transition?.disabled !== false;
  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (active.current !== null) return;
    const controller = new AbortController();
    active.current = controller;
    try {
      await operation(controller.signal);
    } finally {
      if (active.current === controller) active.current = null;
    }
  };
  const publish = (signal: AbortSignal, next: StoryOutcome) => {
    if (!signal.aborted) setOutcome(next);
  };
  const close = async (signal: AbortSignal, commentPosted: boolean, checkFirst = false, previous?: CloseFailure) => {
    if (signal.aborted) return;
    const incomplete = { kind: 'closeIncomplete' as const, commentPosted, reason: previous };
    if (transition === undefined) return publish(signal, incomplete);
    publish(signal, { kind: 'closing', commentPosted });
    const result = await transition.close(signal, checkFirst);
    publish(signal, result?.kind === 'applied' ? { kind: 'done' }
      : { ...incomplete, reason: result ?? previous });
  };
  const readIssue = (signal: AbortSignal) => props.readIssue(signal).catch(() => 'unknown' as const);
  const post = async (signal: AbortSignal, attempt: TriageIssueCommentAttemptV1, issue: 'open' | 'closed') => {
    if (signal.aborted) return;
    publish(signal, { kind: 'posting' });
    const result = await attempt.post(signal);
    if (result === null) return publish(signal, { kind: 'draft' });
    switch (result.kind) {
      case 'approval':
        publish(signal, { kind: 'waitingApproval' });
        return;
      case 'applied':
        if (issue === 'open') await close(signal, true);
        else publish(signal, { kind: 'done' });
        return;
      case 'uncertain':
        publish(signal, { kind: 'commentUnknown', previous: attempt, reason: result });
        return;
      default:
        publish(signal, { kind: 'commentRefused', reason: result });
    }
  };
  const look = async (signal: AbortSignal, pending: Extract<StoryOutcome, { kind: 'commentUnknown' }>) => {
    publish(signal, { kind: 'checking' });
    const [issue, found] = await Promise.all([
      readIssue(signal), pending.previous.find(signal).catch(() => 'unknown' as const),
    ]);
    if (signal.aborted) return;
    // After an unconfirmed post, Linear may show our comment with different text.
    if (issue === 'unknown' || found === 'unknown' || (found === 'unmatchedOwn' && pending.reason !== undefined)) {
      return publish(signal, pending);
    }
    if (found !== 'present') return post(signal, pending.previous, issue);
    if (issue === 'open') return close(signal, true);
    publish(signal, { kind: 'done' });
  };
  const model: TriageIssueCompletionModelV1 | null = !show ? null : {
    issue: props.issue,
    sourceUrl: props.sourceUrl,
    sourceName: comment?.sourceName ?? props.sourceName,
    closeLabel: transition?.label ?? '',
    moveTo: transition?.moveTo,
    draft,
    outcome: outcome.kind === 'commentUnknown' ? { kind: outcome.kind, reason: outcome.reason } : outcome,
    disabled,
    edit: body => {
      if (active.current === null && (outcome.kind === 'draft' || outcome.kind === 'commentRefused')) setEdit(body);
    },
    submit: () => run(async signal => {
      if (disabled || !props.suggested || !comment || (outcome.kind !== 'draft' && outcome.kind !== 'commentRefused')) return;
      if (draft.trim().length === 0) return close(signal, false);
      setEdit(draft);
      const attempt = comment.prepare(draft);
      if (attempt === null) return publish(signal, { kind: 'commentRefused', reason: { kind: 'refused' } });
      await look(signal, { kind: 'commentUnknown', previous: attempt });
    }),
    tryAgain: () => run(async signal => {
      if (outcome.kind === 'commentUnknown') return look(signal, outcome);
      if (outcome.kind !== 'closeIncomplete') return;
      if (outcome.reason?.kind !== 'uncertain') return close(signal, outcome.commentPosted);
      publish(signal, { kind: 'checking' });
      const issue = await readIssue(signal);
      if (issue === 'closed') return publish(signal, { kind: 'done' });
      if (issue === 'unknown') return publish(signal, outcome);
      await close(signal, outcome.commentPosted, true, outcome.reason);
    }),
    leave: () => {
      if (active.current !== null) return;
      if (outcome.kind === 'commentUnknown') setOutcome({ kind: 'leftUnknown', commentPosted: false });
      if (outcome.kind === 'draft' || outcome.kind === 'commentRefused') setOutcome({ kind: 'leftOpen', commentPosted: false });
      if (outcome.kind === 'closeIncomplete') {
        setOutcome({ kind: outcome.reason?.kind === 'uncertain' || transition === undefined ? 'leftUnknown' : 'leftOpen', commentPosted: outcome.commentPosted });
      }
    },
    closeAfterAll: () => run(async signal => {
      if (outcome.kind === 'leftOpen') await close(signal, outcome.commentPosted);
    }),
  };
  return <IssueCompletion.Provider value={model}>{props.children}</IssueCompletion.Provider>;
}

export type WorkflowStepInputIdentity = Readonly<{ localInputId: string }>;
export type WorkflowStepWithdrawalResult = 'withdrawn' | 'dispatched';

/** FIN supplies the report transport; this owner holds only process-local dispatch answers. */
export function createWorkflowStepWithdrawal(ports: Readonly<{
  reportWithdrawn: (input: WorkflowStepInputIdentity) => Promise<void>;
}>) {
  const answers = new Map<string, WorkflowStepWithdrawalResult | Promise<WorkflowStepWithdrawalResult>>();
  const reported = new Set<string>();
  const reporting = new Map<string, Promise<void>>();
  const withdrawWorkflowStepInput = (input: WorkflowStepInputIdentity): WorkflowStepWithdrawalResult | Promise<WorkflowStepWithdrawalResult> => {
    const current = answers.get(input.localInputId);
    if (typeof current === 'object') {
      return current.then(answer => answer === 'withdrawn' ? withdrawWorkflowStepInput(input) : answer);
    }
    const answer = current ?? 'withdrawn';
    answers.set(input.localInputId, answer);
    return answer;
  };
  return {
    withdrawWorkflowStepInput,
    /** A fresh canonical offer can reuse a withdrawn physical invocation after Resume. */
    async offerWorkflowStepInput({ localInputId }: WorkflowStepInputIdentity): Promise<void> {
      await reporting.get(localInputId);
      if (answers.get(localInputId) !== 'withdrawn') return;
      answers.delete(localInputId);
      reported.delete(localInputId);
    },
    /** Restored only from an exact persisted host-input commitment, never absence. */
    observeWorkflowStepDispatched({ localInputId }: WorkflowStepInputIdentity): void {
      answers.set(localInputId, 'dispatched');
    },
    isWithdrawn: ({ localInputId }: WorkflowStepInputIdentity) => answers.get(localInputId) === 'withdrawn',
    /** Hold the dispatch claim until the journal accepts the marker. */
    async claimDispatch({ localInputId }: WorkflowStepInputIdentity, commit: () => Promise<void>): Promise<boolean> {
      if (answers.has(localInputId)) return false;
      const publication = Promise.resolve().then(commit);
      const answer = publication.then(() => {
        if (answers.get(localInputId) === answer) answers.set(localInputId, 'dispatched');
        return 'dispatched' as const;
      }, () => {
        if (answers.get(localInputId) === answer) answers.delete(localInputId);
        return 'withdrawn' as const;
      });
      answers.set(localInputId, answer);
      await publication;
      return true;
    },
    async reportWorkflowStepWithdrawn(input: WorkflowStepInputIdentity): Promise<void> {
      const withdrawal = withdrawWorkflowStepInput(input);
      const answer = typeof withdrawal === 'string' ? withdrawal : await withdrawal;
      if (answer !== 'withdrawn' || reported.has(input.localInputId)) return;
      const current = reporting.get(input.localInputId);
      if (current) return await current;
      const report = Promise.resolve().then(async () => {
        await ports.reportWithdrawn(input);
        reported.add(input.localInputId);
      });
      reporting.set(input.localInputId, report);
      try {
        await report;
      } finally {
        reporting.delete(input.localInputId);
      }
    },
  };
}

export type WorkflowStepWithdrawal = ReturnType<typeof createWorkflowStepWithdrawal>;

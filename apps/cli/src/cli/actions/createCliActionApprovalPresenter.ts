import { REVIEW_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ApprovalActionReference } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { appendTeamCredentialSourceSummary, readTeamCredentialApprovalSources } from '@happier-dev/protocol/actions/specs/teamCredentialApproval';
import { readRepositoryWorkflowReviewFilesV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { readNonEmptyString, readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import type { SessionControlJsonEnvelope } from '@/cli/output/jsonEnvelope';
import { terminalText } from '@/cli/output/terminalText';
import type { CliApprovalRequestedHandler } from '@/session/actions/approvals/deferredResult';

export type CliActionApprovalPresenterOptions = Readonly<{
  actionId: string;
  json: boolean;
  envelopeKind: string;
  approve?: boolean;
  appOnly?: boolean;
  pendingMessage?: string;
  credentialToken?: string;
  getInput?: () => unknown;
  readTargetName?: (reference: ApprovalActionReference) => Promise<string | undefined>;
}>;

export { terminalText };

/** A pending child notice is synchronous. Interactive presentation loads on an Ask. */
export function createCliActionApprovalPresenter(options: CliActionApprovalPresenterOptions): CliApprovalRequestedHandler {
  const present: CliApprovalRequestedHandler = async (...args) => {
    const { presentCliActionApproval } = await import('./approvalPrompt');
    return await presentCliActionApproval(options, ...args);
  };
  return Object.assign(present, {
    // A Review can start its Workflow from this terminal, whose question then belongs here too.
    ...(options.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 || options.actionId === REVIEW_START_ACTION_ID_V1 ? {
      presentPreparedWorkflowStart: async ({ actionId, input, preview, context }: Parameters<NonNullable<CliApprovalRequestedHandler['presentPreparedWorkflowStart']>>[0]) => {
        const disclosure = readRecord(readRecord(preview).requesterCredentialDisclosure);
        const custodian = readRecord(disclosure.custodian);
        const runId = readNonEmptyString(readRecord(input).runId);
        const machineId = readNonEmptyString(disclosure.machineId);
        const custodianId = readNonEmptyString(custodian.accountId);
        if (actionId !== WORKFLOW_RUN_START_ACTION_ID_V1 || !runId || !machineId || !custodianId || typeof disclosure.fullSignIn !== 'boolean') {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' });
        }
        if (context.signal?.aborted) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
        }
        const files = readRepositoryWorkflowReviewFilesV1(preview);
        if (files && options.approve === true) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'action_interactive_review_required',
            error: 'Review the Workflow files in an interactive terminal by running this command again without --yes.',
            effectAttempted: false });
        }
        const prompt = options.approve === true ? null : await import('@/terminal/prompts/promptInput');
        if (prompt && !prompt.isInteractiveTerminal('stderr')) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'action_interactive_review_required',
            error: files ? 'Review the Workflow files by running this command in an interactive terminal.'
              : 'Confirm this Workflow Run in an interactive terminal, or run the command again with --yes.' });
        }
        const label = readNonEmptyString(custodian.displayName) ?? custodianId;
        console.error(`Workflow Run ${terminalText(runId)} will use ${disclosure.fullSignIn ? 'your full sign-in' : 'a sign-in limited to this Run'} on Machine ${terminalText(machineId)}, operated by ${terminalText(label)}. Its operator can inspect the local process.`);
        if (!prompt) return true;
        const teamSources = readTeamCredentialApprovalSources(preview);
        if (teamSources.length) console.error(terminalText(appendTeamCredentialSourceSummary('', teamSources).trim()));
        for (const { path, yaml } of files ?? []) {
          console.error(terminalText(path));
          console.error(terminalText(yaml, { preserveLineBreaks: true }));
        }
        const { promptConfirmYesNo } = await import('@/terminal/prompts/promptConfirmYesNo');
        try {
          return await promptConfirmYesNo('Start this reviewed Workflow Run?', { default: 'no', signal: context.signal, output: 'stderr' });
        } catch (error) {
          if (context.signal?.aborted || error instanceof Error && error.name === 'AbortError') {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
          }
          throw error;
        }
      },
    } : {}),
    presentPendingChild: (approval: { actionId: string; artifactId: string }, requestId: string) => {
    if (options.json) console.error(JSON.stringify({ v: 1, ok: true, kind: options.envelopeKind,
      data: { kind: 'approval_pending', actionId: approval.actionId, artifactId: approval.artifactId, requestId, approveIn: 'app' },
    } satisfies SessionControlJsonEnvelope));
    else console.error(`Waiting for ${terminalText(approval.actionId)} approval ${terminalText(approval.artifactId)}. Approve it in the app Inbox to continue.`);
  } });
}

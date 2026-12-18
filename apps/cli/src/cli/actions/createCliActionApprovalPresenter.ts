import { stripVTControlCharacters } from 'node:util';

import type { SessionControlJsonEnvelope } from '@/cli/output/jsonEnvelope';
import type { CliApprovalRequestedHandler } from '@/session/actions/approvals/deferredResult';

export type CliActionApprovalPresenterOptions = Readonly<{
  actionId: string;
  json: boolean;
  envelopeKind: string;
  approve?: boolean;
  appOnly?: boolean;
  credentialToken?: string;
  getInput?: () => unknown;
}>;

export const terminalText = (value: string) => stripVTControlCharacters(value).replace(/\p{Cc}/gu, ' ');

/** A pending child notice is synchronous. Interactive presentation loads on an Ask. */
export function createCliActionApprovalPresenter(options: CliActionApprovalPresenterOptions): CliApprovalRequestedHandler {
  const present: CliApprovalRequestedHandler = async (...args) => {
    const { presentCliActionApproval } = await import('./approvalPrompt');
    return await presentCliActionApproval(options, ...args);
  };
  return Object.assign(present, { presentPendingChild: (approval: { actionId: string; artifactId: string }, requestId: string) => {
    if (options.json) console.error(JSON.stringify({ v: 1, ok: true, kind: options.envelopeKind,
      data: { kind: 'approval_pending', actionId: approval.actionId, artifactId: approval.artifactId, requestId, approveIn: 'app' },
    } satisfies SessionControlJsonEnvelope));
    else console.error(`Waiting for ${terminalText(approval.actionId)} approval ${terminalText(approval.artifactId)}. Approve it in the app Inbox to continue.`);
  } });
}

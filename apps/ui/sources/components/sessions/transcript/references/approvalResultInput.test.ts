import { describe, expect, it } from 'vitest';

import { t } from '@/text';
import { resolveActionTitle } from '@/text/actionTitles';
import { presentAutomaticCheckReason } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { readApprovalResultReceiptText } from './approvalResultInput';

function receipt(payload: Record<string, unknown>) {
  return {
    localId: 'approval-result:artifact-1',
    text: JSON.stringify({ actionId: 'browser.workspace.open', ...payload }),
    meta: {
      happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' },
    },
  };
}

describe('readApprovalResultReceipt', () => {
  const action = resolveActionTitle('browser.workspace.open', null);

  it('reads an approved Action that ran as approved', () => {
    expect(
      readApprovalResultReceiptText(
        receipt({
          status: 'approved',
          execution: { executedAtMs: 2, ok: true },
        }),
        presentAutomaticCheckReason, undefined,
      ),
    ).toBe(t('message.approvalResult', { action }));
  });

  it('never reads an approved Action whose run failed as a success; its cause stays on the card', () => {
    const text = readApprovalResultReceiptText(
      receipt({
        status: 'approved',
        execution: {
          executedAtMs: 2,
          ok: false,
          errorCode: 'runtime_action_disabled',
        },
      }),
      presentAutomaticCheckReason, undefined,
    );
    expect(text).toBe([t('approvals.status.failed'), action].join(' · '));
  });

  it('never reads a Session start nobody confirmed as approved, and says why', () => {
    const start = (result: Record<string, unknown>) => readApprovalResultReceiptText(receipt({
      actionId: 'session.spawn_new', status: 'executed', execution: { executedAtMs: 2, ok: true, result },
    }), presentAutomaticCheckReason, undefined);
    const title = resolveActionTitle('session.spawn_new', null);
    expect(start({ type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }))
      .toBe([t('automations.detail.runMeta.dispatchState.outcomeUnknown'), title, t('newSession.launchStillPendingBody')].join(' · '));
    // A start the computer accepted is under way.
    expect(start({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }))
      .toBe(t('message.approvalResult', { action: title }));
  });

  it('says why a check declined an Action in words, never as a code', () => {
    const declined = (message: string) => readApprovalResultReceiptText(receipt({
      status: 'rejected',
      execution: {
        executedAtMs: 2,
        ok: false,
        errorCode: 'action_interception_rejected',
        details: { message },
      },
    }), presentAutomaticCheckReason, undefined);
    expect(declined('command_failed')).toBe([t('approvals.status.rejected'), action, t('workflows.problem.commandFailed')].join(' · '));
    expect(declined('workflow_unheard_of')).toBe([t('approvals.status.rejected'), action].join(' · '));
    expect(declined('The kitchen is closed.')).toBe([t('approvals.status.rejected'), action, 'The kitchen is closed.'].join(' · '));
  });
});

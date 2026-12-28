import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { BulkSessionChangeRow } from '@/components/sessions/authoring/bulk/executeBulkSessionChanges';
import { BulkSessionResults } from './BulkSessionResults';
import { t } from '@/text';
import { act } from 'react-test-renderer';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';

// A named row asks its Home for the title; the title's own suites cover that read.
vi.mock('@/sync/sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/sync')>()), sync: { hydrateSessionListRows: async () => {} } }));

afterEach(standardCleanup);

const row = (
  sessionId: string,
  state: BulkSessionChangeRow['state'],
  reason?: string,
): BulkSessionChangeRow => ({
  target: { serverId: 'home', sessionId },
  actionId: 'session.message.send',
  state,
  ...(reason ? { reason, code: reason } : {}),
});

async function render(
  rows: readonly BulkSessionChangeRow[],
  onRetry = vi.fn(),
  onRetryFailed = vi.fn(),
  text: string | null = 'Rebase and rerun the tests.',
) {
  const screen = await renderScreen(
    <BulkSessionResults
      rows={rows}
      text={text}
      submitting={false}
      compact={false}
      onRetry={onRetry}
      onRetryFailed={onRetryFailed}
      onDone={() => {}}
      onOpenSession={() => {}}
    />,
  );
  return { screen, onRetry, onRetryFailed };
}

describe('BulkSessionResults', () => {
  it('shows Waking for the exact managed Start awaiting approval and Sent after delivery', async () => {
    const pending = { ...row('a', 'applying'), sendRequest: { requestId: 'send-a', accountId: 'requester' } };
    const element = (result: BulkSessionChangeRow) => <BulkSessionResults rows={[result]} text="Hello"
      submitting={result.state === 'applying'} compact={false} onRetry={() => {}} onRetryFailed={() => {}}
      onDone={() => {}} onOpenSession={() => {}} />;
    const screen = await renderScreen(element(pending));
    const snapshot = { version: 1 as const, operationId: 'managed-start', requestId: 'send-a',
      actionId: 'machines.managed.power.set' as const, state: 'running' as const, revision: 1,
      scope: { machineId: 'controller', accountId: 'requester' }, title: 'Start machine', createdAt: 1, startedAt: 2,
      cancellation: 'supported' as const,
      progress: { kind: 'phase' as const, phase: 'waiting_for_approval', label: 'Waiting for approval' },
      domainRef: { kind: 'managedMachine' as const, id: 'guest' } };
    const waking = t('session.participants.bulk.stateWaking');
    try {
      await act(async () => actionOperationStore.mergeSnapshots({ serverId: 'other-home', snapshots: [snapshot] }));
      expect(screen.getTextContent()).toContain(t('session.participants.bulk.stateInProgress'));
      await act(async () => actionOperationStore.mergeSnapshots({ serverId: 'home', snapshots: [snapshot] }));
      expect(screen.getTextContent()).toContain(waking);
      await screen.update(element(row('a', 'sent')));
      expect(screen.getTextContent()).toContain(t('session.participants.bulk.stateSent'));
      expect(screen.getTextContent()).not.toContain(waking);
    } finally {
      await act(async () => actionOperationStore.reset());
    }
  });

  it('offers a per-row Retry and Retry failed only once two or more sessions failed', async () => {
    const { screen, onRetry, onRetryFailed } = await render([
      row('a', 'failed', 'nl3 stopped answering'),
      row('b', 'failed'),
      row('c', 'sent'),
    ]);
    screen.pressByTestId('bulk-compose-retry:a');
    expect(onRetry).toHaveBeenCalledWith({ serverId: 'home', sessionId: 'a' });
    screen.pressByTestId('bulk-compose-retry-failed');
    expect(onRetryFailed).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('bulk-compose-retry:c')).toBeFalsy();
    expect(screen.getTextContent()).toContain('nl3 stopped answering');
  });

  it('says a refused send in words, never as its code', async () => {
    const refused = (sessionId: string, errorCode: string): BulkSessionChangeRow => ({
      target: { serverId: 'home', sessionId }, actionId: 'session.message.send', state: 'failed',
      code: errorCode, reason: errorCode, result: { ok: false, errorCode, error: errorCode } });
    const { screen } = await render([refused('a', 'target_unavailable'), refused('b', 'content_unavailable')]);
    expect(screen.getTextContent()).toContain(t('session.participants.bulk.reasonUnavailable'));
    expect(screen.getTextContent()).toContain(t('common.requestFailed'));
    expect(screen.getTextContent()).not.toMatch(/(target|content)_unavailable/);
  });

  it('keeps one failure to its own row and lists skipped sessions in their own group', async () => {
    const { screen } = await render([
      row('a', 'failed'),
      row('b', 'sent'),
      row('z', 'skipped', 'archived'),
    ]);
    expect(screen.findByTestId('bulk-compose-retry-failed')).toBeFalsy();
    expect(screen.findByTestId('bulk-compose-retry:a')).toBeTruthy();
    expect(screen.findByTestId('bulk-compose-results-skipped')).toBeTruthy();
    expect(screen.findByTestId('bulk-compose-retry:z')).toBeFalsy();
  });

  it('describes an entirely failed send without claiming either message was sent', async () => {
    const { screen } = await render([row('a', 'failed'), row('b', 'failed')]);
    expect(screen.findByTestId('bulk-compose-results-summary')?.props.children)
      .toBe(t('session.participants.bulk.summaryNotSent', { count: 2 }));
  });

  it('uses each row outcome in the headline even when the composer carried a message', async () => {
    const { screen } = await render([row('a', 'sent'), row('b', 'applied'), row('c', 'failed')]);
    expect(screen.getTextContent()).toContain([
      t('session.participants.bulk.summaryNotSent', { count: 1 }),
      t('session.participants.bulk.summarySent', { count: 1 }),
      t('session.participants.bulk.summaryChanged', { count: 1 }),
    ].join(' · '));
  });

  it('keeps the agent switch in the reason line of a row whose message followed it', async () => {
    const { screen } = await render([{ ...row('a', 'sent'), switchedFrom: 'happier.agent.gemini/gemini',
      switchedTo: 'happier.agent.claude/claude' }]);
    expect(screen.getTextContent()).toMatch(/Gemini.*Claude/);
  });

  it('names a contributed Agent in a switch reason by the catalog title the To rows use', async () => {
    const screen = await renderScreen(
      <BulkSessionResults
        rows={[{ ...row('a', 'sent'), switchedFrom: 'happier.agent.claude/claude', switchedTo: 'acme.coder/codex' }]}
        text="Rebase." submitting={false} compact={false} onRetry={() => {}} onRetryFailed={() => {}}
        onDone={() => {}} onOpenSession={() => {}}
        agentTitles={new Map([['acme.coder/codex', 'Acme Coder']])}
      />,
    );
    expect(screen.getTextContent()).toMatch(/Claude.*Acme Coder/);
  });

  it('says why a send was refused when the target gave only a typed code', async () => {
    const { screen } = await render([{ ...row('a', 'failed'), code: 'session_input_target_update_required' }]);
    expect(screen.getTextContent()).toContain(t('session.pendingMessages.admissionRejected.targetUpdateRequired'));
  });

  it('explains that the source Agent is still working when a switch is refused', async () => {
    const { screen } = await render([{
      ...row('a', 'failed'), actionId: 'session.agent.transition', code: 'source_not_idle',
    }]);
    expect(screen.getTextContent()).toContain('still working');
    expect(screen.getTextContent()).toContain(t('session.participants.bulk.stateNotSent'));
  });

  it('offers Review for a session whose send waits for an approval', async () => {
    const { screen } = await render([
      row('w', 'approval_pending'),
      row('b', 'sent'),
    ]);
    expect(screen.findByTestId('bulk-compose-review:w')).toBeTruthy();
  });

  it('rules only rows with a reason line, and never after the last row (owner 2026-11-17 23:52Z)', async () => {
    const rules = (screen: Awaited<ReturnType<typeof render>>['screen']) =>
      screen.findAllByTestId('happier-list-row-rule').length;
    const twoLine = await render([
      row('a', 'failed', 'nl3 stopped answering'),
      row('b', 'failed', 'ci-runner is offline'),
    ]);
    expect(rules(twoLine.screen)).toBe(1);
    const oneLine = await render([row('c', 'sent'), row('d', 'sent')]);
    expect(rules(oneLine.screen)).toBe(0);
  });
});

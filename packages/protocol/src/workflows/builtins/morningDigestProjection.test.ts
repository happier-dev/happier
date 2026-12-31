import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor, type ActionExecutorDeps } from '../../actions/actionExecutor.js';
import { hasMatchingPresentUserActionConfirmationV1 } from '../../actions/executor/approvalReview.js';
import { buildSessionAwarenessListResultV1 } from '../../sessions/awareness/action.js';
import { MORNING_DIGEST_DECISIONS, MORNING_DIGEST_LEAD_READS, MORNING_DIGEST_RETURNED } from './morningDigest.js';
import { projectMorningDigestV1, sendMorningDigestV1 } from './morningDigestProjection.js';

const leadAddress = (sessionId: string) => ({ serverId: 'digest-home', sessionId });

describe('the retained Morning digest', () => {
  it('keeps older pending decisions while limiting changes to the brief span across Projects', () => {
    const projectOne = 'project-one-lead';
    const projectTwo = 'project-two-lead';
    const excluded = 'unselected-private-lead';
    const helpers = buildSessionAwarenessListResultV1({ sessions: [], nextCursor: null, hasNext: false });
    const recap = { view: 'recap', sessionId: projectOne, status: 'ready',
      recap: { source: 'synopsis', text: 'Design proposal recorded', atMs: 300 } };
    const digest = projectMorningDigestV1({ runId: 'original-brief', at: 400, since: 280,
      acceptedInputs: { leads: [leadAddress(projectOne), leadAddress(projectTwo)] }, reads: [
        { blockId: MORNING_DIGEST_LEAD_READS, result: [
          { index: 0, results: { recap, helpers } },
          { index: 1, results: { recap: { view: 'recap', sessionId: projectTwo, status: 'empty', recap: null }, helpers } },
        ] },
        { blockId: MORNING_DIGEST_DECISIONS, result: { status: 'decisions', sources: [
          { sessionId: projectOne, status: 'read', rows: [
            { sessionId: projectOne, requestId: 'needs-person', at: 250, kind: 'question', status: 'pending' },
            { sessionId: projectOne, requestId: 'complete-undated', at: null, kind: 'question', status: 'approved' },
          ] },
          { sessionId: projectTwo, status: 'partial', reason: 'shared_projection', rows: [
            { sessionId: projectTwo, requestId: 'older', at: 275, kind: 'approval', status: 'denied' },
            { sessionId: projectTwo, requestId: 'settled', at: 280, kind: 'approval', status: 'denied' },
            { sessionId: projectTwo, requestId: 'undated', at: null, kind: 'approval', status: 'denied' },
          ] },
          { sessionId: excluded, status: 'read', rows: [
            { sessionId: excluded, requestId: 'private-question', at: 350, kind: 'question', status: 'pending' },
          ] },
        ] } },
      ],
    });
    expect(digest?.since).toBe(280);
    expect(digest?.needsYou.map(row => row.link)).toEqual([
      { kind: 'session', sessionId: projectOne, requestId: 'needs-person' },
    ]);
    expect(digest?.changes.map(row => [row.at, row.link])).toEqual([
      [300, { kind: 'session', sessionId: projectOne }],
      [280, { kind: 'session', sessionId: projectTwo, requestId: 'settled' }],
    ]);
    expect(digest?.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ read: 'decisions', reason: 'shared_projection', source: { sessionId: projectTwo } }),
      expect.objectContaining({ at: null, read: 'decisions', reason: 'missing_time',
        link: { kind: 'session', sessionId: projectTwo, requestId: 'undated' } }),
    ]));
    expect(digest?.gaps).not.toContainEqual(expect.objectContaining({ read: 'recap' }));
    expect(digest?.gaps).not.toContainEqual(expect.objectContaining({
      link: { kind: 'session', sessionId: projectOne, requestId: 'complete-undated' },
    }));
    expect(digest?.leads.map(lead => lead.source.sessionId)).toEqual([projectOne, projectTwo]);
  });

  it('keeps only results returned for its selected lead and opens the returned version', () => {
    const lead = 'selected-lead';
    const item = (artifactId: string, by: { kind: string; id: string; sessionId?: string }, at = 20) => ({
      artifactId, access: 'owner', headerVersion: 1, bodyVersion: 7, seq: 1, createdAt: 10, updatedAt: 30,
      header: { returned: { v: 1, by, at, bodyVersion: 3 } },
    });
    const digest = projectMorningDigestV1({ runId: 'original-brief', at: 40, since: 19,
      acceptedInputs: { leads: [leadAddress(lead)] }, reads: [{ blockId: MORNING_DIGEST_RETURNED, result: { items: [
        item('returned-by-lead', { kind: 'session', id: lead }),
        item('returned-before-the-span', { kind: 'session', id: lead }, 18),
        item('account-posted', { kind: 'account', id: 'account', sessionId: lead }),
        item('returned-by-private-session', { kind: 'session', id: 'unselected-lead' }),
      ] } }] });
    expect(digest?.usefulResults).toEqual([
      { at: 20, source: { sessionId: lead }, link: { kind: 'artifact', artifactId: 'returned-by-lead', bodyVersion: 3 } },
    ]);
  });

  it('reviews a retry separately and only invokes delivery for the already retained Run', async () => {
    const notify = vi.fn<NonNullable<ActionExecutorDeps['notificationsNotifyMe']>>()
      .mockResolvedValueOnce({ attemptedChannels: 1, deliveredChannels: 0,
        notReached: [{ channelId: 'example.email/mail', reason: 'unavailable' }] })
      .mockResolvedValueOnce({ attemptedChannels: 1, deliveredChannels: 1 });
    const executor = createActionExecutor({ notificationsNotifyMe: notify });
    const destination = { channelId: 'example.email/mail' };
    const review = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const execute = vi.fn<typeof executor.execute>(async (actionId, input, context) => {
      expect(context && hasMatchingPresentUserActionConfirmationV1(actionId, input, context)).toBe(true);
      return executor.execute(actionId, input, context);
    });
    const send = (actionRequestId: string) => sendMorningDigestV1({
      brief: { runId: 'retained-brief' }, destination, message: 'A reviewed summary',
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        runtimeAccountId: 'brief-owner', serverId: 'brief-home', actionRequestId },
      review, execute,
    });
    await expect(send('declined')).resolves.toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(notify).not.toHaveBeenCalled();
    await expect(send('first-delivery')).resolves.toMatchObject({ ok: true, result: { deliveredChannels: 0 } });
    await expect(send('retry-delivery')).resolves.toMatchObject({ ok: true, result: { deliveredChannels: 1 } });
    expect(notify.mock.calls.map(([input, caller]) => [input.open, input.channelDestinations, caller.actionRequestId]))
      .toEqual(['first-delivery', 'retry-delivery'].map(requestId =>
        [{ kind: 'workflow_run', runId: 'retained-brief' }, [destination], requestId]));
  });
});

import { expect, it, vi } from 'vitest';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';

import { openSession, startRun } from './host';
import { withPiEngine } from './pi';

it.each([
  { name: 'Session', open: openSession, errorPrefix: '' },
  { name: 'kept Run', open: startRun, errorPrefix: 'execution_run_provider_state_missing: ' },
])('explains a missing Pi conversation when reopening a $name', ({ open, errorPrefix }) => withPiEngine(async engine => {
  const conversation = await open(engine, 'First prompt');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.say('First answer.');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });

    const nativeSessionId = engine.vendor.prompts[0]!.conversation;
    if ('reopenAfterHostExit' in conversation) {
      const runId = conversation.readRun()!.runId;
      await conversation.dispose();
      expect(await readRetainedExecutionRunRecord(runId)).toMatchObject({
        ownerPid: null,
        state: { resumeHandle: { providerSessionId: nativeSessionId } },
      });
    }

    engine.vendor.refuseStart(`No session found matching '${nativeSessionId}'`);
    const reopen = 'reopenAfterHostExit' in conversation ? conversation.reopenAfterHostExit : conversation.reopen;
    const message = readSessionStartupFailurePreview('AGENT_RESUME_PROVIDER_STATE_MISSING');
    await expect(reopen('Next prompt')).rejects.toMatchObject({
      message: errorPrefix + message,
      ...(!errorPrefix ? { code: 'AGENT_RESUME_PROVIDER_STATE_MISSING' } : {}),
    });
    expect(engine.vendor.prompts).toHaveLength(1);
  } finally { await conversation.dispose(); }
}));

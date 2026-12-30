import { expect, it, vi } from 'vitest';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { withOpenCodeEngine } from './opencode';

it('keeps a queued attached Run open after an OpenCode output cutoff', () => withOpenCodeEngine(async engine => {
  await withAdmittedSessionRun({
    parentRuntime: true,
    directOwner: true,
    resume: true,
    verifiedRunPendingSender: 'authenticatedAccount',
    async run({ bridge, credentials, nativeOpen, requesterWorkAttributionV1, serverHttpBaseUrl, session, start }) {
      if (!bridge) throw new Error('Attached Run host is unavailable');
      nativeOpen.mockImplementation(async (request, context) => engine.runtime.sessions.open({
        ...request, cwd: engine.cwd,
        launchEnvironment: { ...request.launchEnvironment, values: { ...engine.env } },
      }, { ...context, services: { ...context.services, ...engine.services } }));
      const unsubscribe = session.subscribeExecutionRunPendingTarget(id => bridge.reconcilePendingExecutionRunTarget(id));
      const { runId } = await start({ instructions: '', runClass: 'long_lived', retentionPolicy: 'resumable' });
      const send = async (text: string) => {
        const response = await fetch(`${serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${runId}/pending`, {
          method: 'POST',
          headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            v: 1, localId: text, targetMachineId: requesterWorkAttributionV1.machineId,
            requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
              meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }),
            } },
          }),
        });
        expect(response.status).toBe(200);
      };
      try {
        await send('First prompt');
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
        const now = Date.now();
        await engine.vendor.replay!([
          { type: 'message.part.updated', properties: { part: { id: 'text-part', sessionID: '$conversation',
            messageID: '$assistant', type: 'text', text: 'Partial answer.', time: { start: 1, end: 2 } } } },
          { type: 'message.updated', properties: { info: {
            id: '$assistant', sessionID: '$conversation', role: 'assistant', parentID: '$user',
            mode: 'build', agent: 'build', path: { cwd: '$workspace', root: '$workspace' },
            providerID: 'anthropic', modelID: 'claude-opus-5-5', cost: 0,
            tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: 'length', time: { created: now, completed: now + 1 },
          } } },
          { type: 'session.status', properties: { sessionID: '$conversation', status: { type: 'idle' } } },
          { type: 'session.idle', properties: { sessionID: '$conversation' } },
        ]);
        await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({
          status: 'running',
          turnInFlight: false,
          inputTurns: { last: { state: 'completed', result: { kind: 'text', value: 'Partial answer.' },
            error: { message: 'The agent stopped at its output limit.' },
          } },
        }), { timeout: 15_000 });
        await send('Next prompt');
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
        await engine.vendor.say('Complete answer.');
        await engine.vendor.finishTurn();
        await vi.waitFor(() => expect(bridge.getPublic(runId)?.inputTurns?.last).toMatchObject({
          state: 'completed', inputIds: ['Next prompt'],
        }), { timeout: 15_000 });
      } finally {
        unsubscribe();
        await bridge.stop(runId);
      }
    },
  });
}), 60_000);

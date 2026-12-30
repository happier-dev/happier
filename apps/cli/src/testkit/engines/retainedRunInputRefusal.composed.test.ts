import { expect, it, vi } from 'vitest';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { runtimeFailureDiagnosticLocalId } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SessionTranscriptObservationInputSchema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import { withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { startRun } from './host';
import { withPiEngine } from './pi';

vi.mock('node:fs', async importOriginal => {
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>());
});

const REFUSAL = 'This model does not take pictures.';
const WAIT = { timeout: 15_000 };

it.each([false, true])('a background Run answers after a refused follow-up (process exited: %s)', exited =>
  withPiEngine(async engine => {
    const { vendor } = engine;
    const run = await startRun(engine, 'First input');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), WAIT);
      await vendor.say('First answer.');
      await vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => expect(run.readRun()?.turnInFlight).toBe(false), WAIT);
      if (exited) {
        vendor.exitStdout();
        await vi.waitFor(() => expect(run.readRun()).toMatchObject({
          status: 'running', lifecycle: { state: 'recoverable' },
        }), WAIT);
      }

      vendor.refuseNextMessage(REFUSAL);
      expect(await run.sendAppRun('Refused follow-up')).toMatchObject({ ok: false, error: expect.stringContaining(REFUSAL) });
      expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false, inputTurns: { last: { state: 'completed' } } });
      expect(await run.sendAppRun('Next input')).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(vendor.prompts[1]?.text).toContain('Next input'), WAIT);
      expect(vendor.prompts[1]?.conversation).toBe(vendor.prompts[0]?.conversation);
      await vendor.say('Next answer.');
      await vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      expect(run.shown()).toContain('Next answer.');
    } finally { await run.dispose(); }
  }), 60_000);

it.each([false, true])('a Session Run answers after a refused queued follow-up (process exited: %s)', exited =>
  withPiEngine(async engine => {
    const { vendor } = engine;
    const observedRows = new Map<string, unknown>();
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, resume: true,
      observeTranscriptObservation: payload => {
        const row = SessionTranscriptObservationInputSchema.parse(payload);
        observedRows.set(row.localId, row.content);
      },
      verifiedRunPendingSender: 'authenticatedAccount', async run(fixture) {
        const { bridge, credentials, nativeOpen, requesterWorkAttributionV1, serverHttpBaseUrl, session, start } = fixture;
        if (!bridge) throw new Error('Expected the Session Run owner');
        nativeOpen.mockImplementation((request, context) => engine.runtime.sessions.open({
          ...request, cwd: engine.cwd, launchEnvironment: { ...request.launchEnvironment, values: { ...engine.env } },
        }, { ...context, services: { ...context.services, ...engine.services } }));

        const unsubscribe = session.subscribeExecutionRunPendingTarget(id => bridge.reconcilePendingExecutionRunTarget(id));
        try {
          const { runId } = await start({ instructions: '', runClass: 'long_lived', retentionPolicy: 'resumable' });
          const url = `${serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${runId}/pending`;
          const send = async (text: string) => {
            const response = await fetch(url, {
              method: 'POST',
              headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' },
              body: JSON.stringify({ v: 1, localId: text, targetMachineId: requesterWorkAttributionV1.machineId,
                requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'plain', v: {
                  role: 'user', content: { type: 'text', text },
                  meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }),
                } },
              }),
            });
            expect(response.status, await response.text()).toBe(200);
          };
          const finishAnswer = async (index: number, input: string, answer: string) => {
            await vi.waitFor(() => expect(vendor.prompts[index]?.text).toContain(input), WAIT);
            await vendor.say(answer);
            await vendor.finishTurn();
            await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({
              status: 'running', turnInFlight: false,
              inputTurns: { last: { state: 'completed', inputIds: [input] } },
            }), WAIT);
          };

          await send('First input');
          await finishAnswer(0, 'First input', 'First answer.');
          if (exited) {
            vendor.exitStdout();
            await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({
              status: 'running', lifecycle: { state: 'recoverable' },
            }), WAIT);
          }

          vendor.refuseNextMessage(REFUSAL);
          const refused = 'Refused follow-up';
          await send(refused);
          await vi.waitFor(async () => expect(await session.listExecutionRunPendingDeliveryStatuses(runId)).toEqual(
            expect.arrayContaining([expect.objectContaining({ localId: refused, deliveryStatus: expect.objectContaining({
              status: 'blocked', reason: 'provider_rejected_before_acceptance',
              runtimeIssueV1: expect.objectContaining({ code: 'pi_provider_session_error' }),
            }) })]),
          ), WAIT);
          await vi.waitFor(() => expect(JSON.stringify(observedRows.get(runtimeFailureDiagnosticLocalId(refused))) ?? '').toContain(REFUSAL), WAIT);
          await send('Next input');
          await finishAnswer(1, 'Next input', 'Next answer.');
          expect(vendor.prompts[1]?.conversation).toBe(vendor.prompts[0]?.conversation);
          await bridge.stop(runId);
        } finally { unsubscribe(); }
      },
    });
  }), 60_000);

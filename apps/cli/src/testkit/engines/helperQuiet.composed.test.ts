import { expect, it, vi } from 'vitest';

import { redactSessionMessageContentSecrets } from '@happier-dev/agent-session-host/transcriptContentProtection';
import { readOpenedSessionFollowOriginalV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowOriginalV1';
import { readAccountChangeRefusalV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { requireTranscriptMessageAppendProvenance } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { resolveAcpSessionMessageRole } from '@/api/session/messageRole';
import { createTurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withKiloEngine } from './acp';
import { withClaudeEngine } from './claude';
import { createRunParentSession, openSession, startRun } from './host';

const admittedQuietMetadata = (path: string, interval: number) => ({ ...createTestMetadata({ path, flavor: 'claude',
  claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a' }), tellLeadWhenQuietAfterMs: interval });

it('wakes a lead once per silent stretch and carries the helper’s requester after a colleague writes', async () => {
  const interval = 2_000;
  for (const behavior of ['command', 'no output', 'waiting for answer', 'never'] as const) {
    await withClaudeEngine(async engine => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const lead = createRunParentSession(engine, undefined, `quiet-${behavior.replaceAll(' ', '-')}`);
      if (behavior === 'no output') engine.vendor.withholdNextPromptIdentity?.();
      const requesterAccountId = 'fixture-account';
      const requester = {
        requestRef: 'start-helper',
        requester: { serverId: 'home', accountId: requesterAccountId },
        persona: { serverId: 'home', sessionId: lead.session.sessionId },
        origin: null,
      };
      try {
        const run = await startRun(engine, 'Work on the draft', {
          attached: lead, delegate: true, delegatedByParent: true, requestedBy: requester,
          tellLeadWhenQuietAfterMs: behavior === 'never' ? null : interval,
        });
        try {
          const { vendor } = engine;
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
          const takeWake = async () => {
            const awaited = await run.takeParentWorkerUpdate();
            if (!awaited) throw new Error(`The active helper owed a quiet wake for ${behavior}`);
            expect(awaited.update).toMatchObject({ workerKind: 'execution_run', ownerState: 'running', wake: 'quiet' });
            expect(awaited.update.workerId).toBe(run.readRun()?.runId);
            awaited.acknowledgeAccepted();
            return awaited;
          };
          const ask = () => {
            void vendor.askQuestions([{ header: 'Where', question: 'Where should it go?', multiSelect: false,
              options: [{ label: 'Preview', description: 'For the team' }, { label: 'Production', description: 'For everybody' }],
            }]).catch(() => undefined);
          };
          if (behavior === 'waiting for answer') {
            ask();
            await vi.waitFor(() => expect(run.openAsks).toBe(1));
            await vi.advanceTimersByTimeAsync(interval * 2);
            expect(await run.takeParentWorkerUpdate()).toBeNull();
            return;
          }
          if (behavior === 'never') {
            await vi.advanceTimersByTimeAsync(20 * 60_000);
            expect(await run.takeParentWorkerUpdate()).toBeNull();
            return;
          }
          if (behavior === 'command') {
            await vendor.say('The draft is open');
            await vendor.replay!([{
              type: 'assistant', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
              message: { id: '$id', role: 'assistant', type: 'message', content: [
                { type: 'tool_use', id: 'toolu_command', name: 'Bash', input: { command: 'npm test "customer-private-path"' } },
              ] },
            }]);
            await vi.waitFor(() => expect(JSON.stringify(run.readAppTranscriptSources().rows)).toContain('npm test'));
          }
          const turnRequester = createTurnRequester(createMutableApiSessionClientFixture({
            sessionId: lead.session.sessionId, metadata: createTestMetadata({}),
            overrides: { ownAccountId: 'fixture-account', createdHere: true, getServerIdentityId: () => 'home' },
          }));
          turnRequester.observe({
            role: 'user', localId: 'colleague-wrote', content: { type: 'text', text: 'My message' },
            actionRequestAttributionV1: { ...requester, requestRef: 'colleague-wrote',
              requester: { serverId: 'home', accountId: 'colleague' } },
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'colleague', sessionRelationship: 'sharedEditor' },
          });
          await vi.advanceTimersByTimeAsync(interval);
          const received = await vi.waitFor(takeWake);
          expect(received.update).toHaveProperty('quietV1', behavior === 'command'
            ? { elapsedMs: interval, command: { name: 'npm test', elapsedMs: interval } }
            : { elapsedMs: interval });
          if (behavior === 'command') {
            expect(received.update.result).toMatch(/npm test.*still running.*2 seconds/u);
            expect(received.update.result).not.toContain('customer-private-path');
          }
          const attributed = await turnRequester.resolve({
            text: '', localId: received.localId, hostContextOnly: received, actionRequestAttributionV1: received.actionRequestAttributionV1,
          });
          expect(attributed?.requester).toEqual(requester.requester);
          expect(readAccountChangeRefusalV1({ actionRequestAttributionV1: attributed, runtimeAccountId: requesterAccountId })).toBeNull();
          await vi.advanceTimersByTimeAsync(interval * 2);
          expect(await run.takeParentWorkerUpdate()).toBeNull();
          expect(run.readRun()?.status).toBe('running');

          if (behavior === 'no output') return;
          await vendor.replay!([{
            type: 'user', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
            message: { role: 'user', content: [
              { type: 'tool_result', tool_use_id: 'toolu_command', content: 'Command finished.' },
            ] },
          }]);
          await vi.waitFor(() => expect(JSON.stringify(run.readAppTranscriptSources().rows)).toContain('Command finished.'));
          await vi.advanceTimersByTimeAsync(interval);
          const next = await vi.waitFor(takeWake);
          expect(next.localId).not.toBe(received.localId);
          expect(next.update.result).not.toContain('still running');
          await vendor.say('I need one decision');
          ask();
          await vi.waitFor(() => expect(run.openAsks).toBe(1));
          await vi.advanceTimersByTimeAsync(interval * 2);
          expect(await run.takeParentWorkerUpdate()).toBeNull();
        } finally {
          await run.dispose();
        }
      } finally {
        vi.useRealTimers();
      }
    });
  }
}, 30_000);

it('protects quiet command content in both stored transcript envelopes', () => {
  const quietV1 = { elapsedMs: 300_000, command: { name: 'npm test --token=credential', elapsedMs: 720_000 } };
  const mask = (text: string) => text.replace('credential', '[masked]');
  const maskedFacts = { ...quietV1, command: { ...quietV1.command, name: 'npm test --token=[masked]' } };
  const body = {
    type: 'helper-quiet-v1', summary: 'Summary with credential', quietV1, permissionCeiling: 'default',
    requester: { requestRef: 'credential', requester: null, persona: null, origin: null },
  } as const;
  const envelope = buildAcpAgentMessageEnvelope({ provider: 'happier', body });
  const worker = {
    v: 1, workerKind: 'execution_run', workerId: 'credential', ownerState: 'running', wake: 'quiet',
    headline: 'Helper is quiet', result: 'No material progress for 300 seconds.', canInspect: false, quietV1,
  };
  const event = { role: 'agent', content: { type: 'event', id: 'notice', data: { type: 'worker-update', update: worker } } };
  expect.soft(redactSessionMessageContentSecrets(envelope, mask)).toEqual(buildAcpAgentMessageEnvelope({
    provider: 'happier', body: { ...body, summary: 'Summary with [masked]', quietV1: maskedFacts },
  }));
  expect(redactSessionMessageContentSecrets(event, mask)).toEqual({
    ...event, content: { ...event.content, data: { ...event.content.data, update: { ...worker, quietV1: maskedFacts } } },
  });
});

it('reopens a managed Session with its admitted quiet interval', async () => {
  const interval = 2_000;
  await withClaudeEngine(async engine => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      let session = await openSession({ ...engine, managedSession: true }, 'Draft the outline', admittedQuietMetadata(engine.cwd, interval));
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        const countNotices = () => session.shown().match(/"type":"helper-quiet-v1"/gu)?.length ?? 0;
        await vi.advanceTimersByTimeAsync(interval);
        await vi.waitFor(() => expect(countNotices()).toBe(1));
        const retained: unknown[] = JSON.parse(session.shown());
        const originalRow = retained.find(row => Array.isArray(row) && row[1]?.type === 'helper-quiet-v1');
        if (!Array.isArray(originalRow)) throw new Error('The active Session owed a committed Follow original');
        expect(originalRow[1]).toHaveProperty('quietV1', { elapsedMs: interval });
        const envelope = buildAcpAgentMessageEnvelope({ provider: 'happier', body: originalRow[1] });
        expect(requireTranscriptMessageAppendProvenance(originalRow[2].provenance)).toEqual({
          kind: 'non_dependent', source: 'background',
        });
        const opened = redactSessionMessageContentSecrets(envelope, () => '[masked]');
        expect(opened).toEqual(buildAcpAgentMessageEnvelope({ provider: 'happier',
          body: { ...originalRow[1], summary: '[masked]' } }));
        const source = { sourceSessionId: 'engine-session', serverId: 'saved-home-profile', ownerAccountId: 'engine-account', origin: null };
        const row = { id: 'quiet-original', localId: originalRow[2].localId, seq: 1, createdAt: 1, updatedAt: 1,
          messageRole: resolveAcpSessionMessageRole(originalRow[1]), content: { t: 'plain', v: opened } };
        expect(readOpenedSessionFollowOriginalV1({ ...source, row, opened })).toMatchObject({
          status: 'occurrence', occurrence: { evidence: { event: { kind: 'helper_quiet' } } },
        });
        for (const messageRole of ['user', 'event', 'agent'] as const) {
          expect(readOpenedSessionFollowOriginalV1({ ...source, row: { ...row, messageRole }, opened }).status)
            .not.toBe('occurrence');
        }
        await vi.advanceTimersByTimeAsync(interval * 2);
        expect(countNotices()).toBe(1);
        await engine.vendor.say('The outline is open');
        await vi.waitFor(() => expect(session.shown()).toContain('The outline is open'));
        await vi.advanceTimersByTimeAsync(interval);
        await vi.waitFor(() => expect(countNotices()).toBe(2));
        await engine.vendor.finishTurn();
        await session.outcome();
        session = await session.reopen('Continue the same outline');
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
        await vi.advanceTimersByTimeAsync(interval);
        await vi.waitFor(() => expect(countNotices()).toBe(1));
        expect(session.shown()).toContain(`"quietV1":{"elapsedMs":${interval}}`);
      } finally {
        await session.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });
}, 30_000);

it('uses Kilo ACP text as progress for a monitored Session', async () => {
  const interval = 2_000;
  await withKiloEngine(async engine => {
    const session = await openSession({ ...engine, managedSession: true }, 'Draft an outline', {
      ...createTestMetadata({ path: engine.cwd, flavor: 'kilo', kiloSessionId: 'native-1' }),
      tellLeadWhenQuietAfterMs: interval,
    });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      const countNotices = () => session.shown().match(/"type":"helper-quiet-v1"/gu)?.length ?? 0;
      const sendProgress = async (messageId: string, text: string) => {
        await engine.vendor.replay!([{
          method: 'session/update',
          params: {
            sessionId: '$conversation',
            update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } },
          },
        }]);
        await vi.waitFor(() => expect(JSON.stringify(session.readAppTranscriptSources().rows)).toContain(text));
      };
      await vi.waitFor(() => expect(countNotices()).toBe(1), { timeout: 5_000 });
      await sendProgress('outline-message', 'The outline is open');
      expect(countNotices()).toBe(1);
      await vi.waitFor(() => expect(countNotices()).toBe(2), { timeout: 5_000 });
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      await session.dispose();
    }
  });
}, 30_000);

it('starts quiet reporting on the next turn after a lead takes on an existing Session', async () => {
  const interval = 2_000;
  await withClaudeEngine(async engine => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      let managed = false;
      const session = await openSession({ ...engine, managedSession: true, hasSessionManager: () => managed },
        'Draft an outline', admittedQuietMetadata(engine.cwd, interval));
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await vi.advanceTimersByTimeAsync(interval);
        expect(session.shown()).not.toContain('helper-quiet-v1');
        await engine.vendor.finishTurn();
        await session.outcome();
        managed = true;
        await session.send('Expand the outline');
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
        await vi.advanceTimersByTimeAsync(interval);
        await vi.waitFor(() => expect(session.shown()).toContain('helper-quiet-v1'));
      } finally {
        await session.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });
}, 20_000);

import { expect, it, vi } from 'vitest';
import { applyPermissionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';

import { bindHostedSessionId, readHostedSessionScope, runAddedHostedSession, saveHostedSessionForHandover, type HostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { handOverSessionHolderClients, pauseSessionHolderDelivery, SESSION_HOLDER_ADOPT_ENV_KEY } from '@/subprocess/supervision/sessionHolder';
import { withGeminiEngine, withGrokEngine, withKiloEngine, withQwenModeOptionEngine } from './acp';
import { openSession } from './host';
import { encodeBase64, encrypt } from '@/api/encryption';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { extractSemanticTranscriptItem } from '@/session/services/transcript/extractSemanticTranscriptItem';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { fetchCommittedTranscriptLocalIdBaseline } from '@/api/session/transcriptQueries';
import { getSessionCommittedTranscriptLocalIds } from '@happier-dev/agent-session-host/committedTranscriptLocalIdBaseline';
import { resolveCommittedAcpTranscriptTimestamps } from '@happier-dev/agent-session-host/transcriptPort';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';

type HeldAgent = Readonly<{ socketPath: string; holderPid: number; agentPid: number }>;
// The runner tells the daemon which Agent it holds (the control API is the boundary).
const reports = vi.hoisted(() => [] as Array<Readonly<{ heldAgentsV1: readonly HeldAgent[] }>>);
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  notifyDaemonSessionHolder: async (report: (typeof reports)[number]) => { reports.push(report); },
}));

// Home's boundary: it keeps the last version of each row, and the next host reads there what is already saved.
const saved = vi.hoisted(() => new Map<string, Readonly<{ body: ACPMessageData; meta: Readonly<Record<string, unknown>> | undefined; seq: number; sourceCreatedAt: number }>>());
const home = vi.hoisted(() => ({ encrypted: false, key: new Uint8Array(32).fill(5) }));
vi.mock('@/session/replay/fetchEncryptedTranscriptMessages', async importOriginal => {
  const actual = await importOriginal<typeof import('@/session/replay/fetchEncryptedTranscriptMessages')>();
  return { ...actual, fetchEncryptedTranscriptMessagesPage: async () => ({
    messages: [...saved.entries()].map(([localId, { body, meta, seq, sourceCreatedAt }]) => {
      const payload = buildAcpAgentMessageEnvelope({ provider: 'grok', body, meta });
      return { id: localId, localId, seq, sidechainId: null, createdAt: seq,
        sourceCreatedAt,
        content: home.encrypted
          ? { t: 'encrypted', c: encodeBase64(encrypt(home.key, 'dataKey', payload)) }
          : { t: 'plain', v: payload },
      };
    }),
    hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
  }) };
});
const holdNextFixture = vi.hoisted(() => ({ write: undefined as ((body: unknown) => Promise<void>) | undefined }));
vi.mock('@/testkit/backends/sessionFixtures', async importOriginal => {
  const actual = await importOriginal<typeof import('@/testkit/backends/sessionFixtures')>();
  return { ...actual, createMutableApiSessionClientFixture: (input: Parameters<typeof actual.createMutableApiSessionClientFixture>[0]) => {
    const session = actual.createMutableApiSessionClientFixture(input);
    const commit = session.enqueueAgentMessageCommitted.bind(session);
    const holdWrite = holdNextFixture.write;
    holdNextFixture.write = undefined;
    session.enqueueAgentMessageCommitted = (async (...row: Parameters<typeof commit>) => {
      if (holdWrite) await holdWrite(row[1]);
      const id = row[2]?.localId ?? `row-${saved.size}`;
      const previous = saved.get(id);
      const { createdAt: sourceCreatedAt } = resolveCommittedAcpTranscriptTimestamps(row[2]);
      if (previous && sourceCreatedAt !== previous.sourceCreatedAt) return { persisted: false, delivered: false };
      const receipt = await commit(...row);
      saved.set(id, { body: row[1], meta: row[2]?.meta, seq: previous?.seq ?? saved.size + 1, sourceCreatedAt });
      getSessionCommittedTranscriptLocalIds(session).add(id);
      return receipt;
    }) as typeof session.enqueueAgentMessageCommitted;
    session.flushDurableMutationDelivery = async () => undefined as never;
    session.fetchCommittedTranscriptLocalIdBaseline = opts => fetchCommittedTranscriptLocalIdBaseline({
      sessionId: session.sessionId, token: 'test',
      ...(home.encrypted
        ? { encryptionMode: 'e2ee', encryptionKey: home.key, encryptionVariant: 'dataKey' }
        : { encryptionMode: 'plain' }),
      localIds: getSessionCommittedTranscriptLocalIds(session), ...opts,
    });
    return session;
  } };
});

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

it('hands a working Agent to the next host: it stays, and everything it says is written once', () =>
  withGeminiEngine(async engine => {
    const { vendor } = engine;
    const environment = { ...readHostedSessionScope()!.environment };
    let scope: HostedSessionScope | undefined;
    const first = await runAddedHostedSession({ environment, workingDirectory: engine.cwd, end() {} }, () => {
      scope = readHostedSessionScope()!;
      bindHostedSessionId('engine-session');
      return openSession(engine, 'First message');
    });
    let second: Awaited<ReturnType<typeof openSession>> | undefined;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 30_000 });
      await vi.waitFor(() => expect(reports).not.toHaveLength(0), { timeout: 15_000 });
      const held = reports.at(-1)!.heldAgentsV1[0]!;
      await vendor.say('Before the handover. ');
      await vi.waitFor(() => expect(first.working).toBe(true), { timeout: 15_000 });

      // The steps of a session host that gives way to a newer one.
      pauseSessionHolderDelivery();
      await vendor.say('During the handover. ');
      await saveHostedSessionForHandover(scope!);
      await handOverSessionHolderClients();
      const { turnId } = (JSON.parse(first.shown()) as { action?: string; turnId?: string }[]).find(row => row.action === 'begin')!;
      await vendor.say('While nobody listens. ');
      expect({ holder: isRunning(held.holderPid), agent: isRunning(held.agentPid), vendor: vendor.running }).toEqual({ holder: true, agent: true, vendor: 1 });

      second = await runAddedHostedSession({ environment: { ...environment, [SESSION_HOLDER_ADOPT_ENV_KEY]: JSON.stringify({ ...held, turnId }) },
        workingDirectory: engine.cwd, end() {} }, () => {
        bindHostedSessionId('engine-session');
        return openSession(engine, null, first.readMetadata()!);
      });
      await vendor.say('After the handover.');
      await vendor.finishTurn();
      expect(await second.outcome()).toEqual({ status: 'completed', reason: '' });
      expect({ holder: isRunning(held.holderPid), agent: isRunning(held.agentPid), vendor: vendor.running }).toEqual({ holder: true, agent: true, vendor: 1 });
      const written = JSON.stringify([...saved.values()].map(row => row.body));
      expect(['Before the handover.', 'During the handover.', 'While nobody listens.', 'After the handover.']
        .map(sentence => [sentence, written.split(sentence).length - 1])).toEqual([
        ['Before the handover.', 1], ['During the handover.', 1], ['While nobody listens.', 1], ['After the handover.', 1]]);
    } finally {
      await second?.dispose();
      await first.dispose();
    }
  }), 120_000);

it.each([
  { reported: 'default', admitted: 'read-only', savedPermission: 'default', recorded: false, mode: 'default', requests: ['default'] },
  { reported: 'default', admitted: 'read-only', savedPermission: 'yolo', recorded: false, mode: 'yolo', requests: ['yolo'] },
  { reported: 'default', admitted: 'default', savedPermission: 'read-only', recorded: false, mode: 'plan', requests: ['plan'] },
  { reported: 'plan', admitted: 'read-only', savedPermission: 'read-only', recorded: false, mode: 'plan', requests: ['plan'] },
  { reported: 'default', admitted: 'read-only', savedPermission: 'yolo', recorded: true, mode: 'plan', requests: ['yolo', 'plan'] },
] as const)('adopts Qwen reporting $reported with saved $savedPermission (recorded Plan: $recorded)', ({ reported, admitted, savedPermission, recorded, mode, requests }) =>
  withQwenModeOptionEngine(async engine => {
    const { vendor } = engine;
    const environment = { ...readHostedSessionScope()!.environment };
    const open = (env: typeof environment, metadata: Parameters<typeof openSession>[2], permission: typeof savedPermission) =>
      runAddedHostedSession({ environment: env, workingDirectory: engine.cwd, end() {} }, () => {
        bindHostedSessionId('engine-session');
        return openSession(engine, null, metadata, undefined, undefined, permission);
      });
    const created = await openSession(engine, 'Start the conversation');
    let first: Awaited<ReturnType<typeof open>> | undefined;
    let second: Awaited<ReturnType<typeof open>> | undefined;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      expect(await created.outcome()).toMatchObject({ status: 'completed' });
      await created.dispose();

      reports.length = 0;
      const load = vendor.holdNextLoad();
      const reopening = open(environment, created.readMetadata()!, reported === 'plan' ? 'read-only' : 'default');
      void reopening.catch(() => undefined);
      (await load).finish(reported);
      first = await reopening;
      if (admitted === 'read-only') await first.choosePermission('read-only');
      if (recorded) await first.chooseMode('plan');
      await first.send('Continue the conversation', admitted);
      await vi.waitFor(() => {
        expect(vendor.prompts[1]?.mode).toBe(admitted === 'read-only' ? 'plan' : 'default');
        expect(reports.at(-1)?.heldAgentsV1).toHaveLength(1);
      });

      const held = reports.at(-1)!.heldAgentsV1[0]!;
      const { turnId } = (JSON.parse(first.shown()) as { action?: string; turnId?: string }[]).find(row => row.action === 'begin')!;
      await handOverSessionHolderClients();
      const metadata = first.readMetadata()!;
      const stored = applyPermissionModeIntentSessionMetadata(metadata, {
        v: 1, permissionMode: savedPermission, updatedAt: Math.max(Date.now(), (metadata.permissionModeUpdatedAt ?? 0) + 1),
      });
      const beforeAdoption = vendor.modeRequests.length;
      second = await open({ ...environment, [SESSION_HOLDER_ADOPT_ENV_KEY]: JSON.stringify({ ...held, turnId }) }, stored, savedPermission);

      expect(vendor.modeRequests.slice(beforeAdoption)).toEqual(requests);
      expect(vendor.modeOptionSelections).toEqual([]);
      expect(vendor.prompts).toHaveLength(2);
      await vendor.say('The adopted prompt continued.');
      await vendor.finishTurn();
      expect(await second.outcome()).toMatchObject({ status: 'completed' });
      const resumed = second;

      await resumed.send('Edit after handover', savedPermission);
      await vi.waitFor(() => expect(vendor.prompts[2]?.mode).toBe(mode));
      const edit = () => vendor.askForFileEdit({ path: 'made.txt', oldText: 'draft', newText: 'revision' });
      if (mode === 'plan') {
        await expect(edit()).resolves.toBe('refused');
        expect(resumed.openAsks).toBe(0);
      } else if (mode === 'default') {
        const answer = edit();
        await expect(Promise.race([answer, vi.waitFor(() => expect(resumed.openAsks).toBe(1)).then(() => 'asked')]))
          .resolves.toBe('asked');
        await resumed.answer('approved');
        await expect(answer).resolves.toBe('allowed');
      }
      await vendor.finishTurn();
      expect(await resumed.outcome()).toMatchObject({ status: 'completed' });
      expect(vendor.modeRequests.slice(beforeAdoption)).toEqual(requests);
      expect(resumed.readMetadata()?.sessionModeOverrideV1?.modeId ?? null).toBe(recorded ? 'plan' : null);
      if (!recorded) expect(resumed.readMetadataWrites().some(update =>
        update?.sessionModesV2?.currentModeId === 'plan' || update?.sessionModeOverrideV1?.modeId === 'plan',
      )).toBe(false);
    } finally {
      await second?.dispose();
      await first?.dispose();
      if (!first) await created.dispose();
    }
  }, undefined, ['default', 'plan', 'yolo']), 120_000);

it('settles an unanswered Grok plan review when its Session host is lost', () =>
  withGrokEngine(async engine => {
    const { vendor } = engine;
    const environment = { ...readHostedSessionScope()!.environment };
    const plan = '# Plan\n\n1. Write made.txt.';
    const open = (env: typeof environment, text: string | null, metadata?: Parameters<typeof openSession>[2]) =>
      runAddedHostedSession({ environment: env, workingDirectory: engine.cwd, end() {} }, () => {
        bindHostedSessionId('engine-session');
        return openSession({ ...engine, acpSessionModeId: 'plan' }, text, metadata);
      });
    reports.length = 0;
    saved.clear();
    const first = await open(environment, 'Make a plan');
    let second: Awaited<ReturnType<typeof open>> | undefined;
    try {
      await vi.waitFor(() => {
        expect(vendor.prompts).toHaveLength(1);
        expect(reports.at(-1)?.heldAgentsV1).toHaveLength(1);
      }, { timeout: 15_000 });
      const held = reports.at(-1)!.heldAgentsV1[0]!;
      const { turnId } = (JSON.parse(first.shown()) as { action?: string; turnId?: string }[]).find(row => row.action === 'begin')!;
      let reply: unknown;
      const reviewing = vendor.requestAcpExtension!('cursor/create_plan', { name: 'Plan', plan }).then(result => { reply = result; });
      const review = expect.objectContaining({ tool: 'ExitPlanMode', arguments: { plan } });
      await expect(Promise.race([
        reviewing.then(() => ({ reply })),
        vi.waitFor(() => expect(Object.values(first.pendingAsks)).toEqual([review])).then(() => 'waiting'),
      ])).resolves.toBe('waiting');

      // A scheduled handover waits for the review. Disconnect without draining to exercise host loss.
      await handOverSessionHolderClients();
      second = await open({ ...environment, [SESSION_HOLDER_ADOPT_ENV_KEY]: JSON.stringify({ ...held, turnId }) },
        null, first.readMetadata()!);
      // The held request reaches the replacement, which lacks the previous host's admission witness.
      await vi.waitFor(() => expect(reply).toEqual({
        outcome: { outcome: 'rejected', reason: 'causal_permission_authority_invalid' },
      }));
      expect(second.pendingAsks).toEqual({});
      expect(second.readMetadata()?.sessionModeOverrideV1?.modeId).toBe('plan');
      expect(vendor.prompts).toHaveLength(1);
    } finally {
      await second?.dispose();
      await first.dispose();
    }
  }, undefined, ['default', 'plan', 'ask']), 120_000);

it('replays a tool call and result to the next primary until Home durably stores them', () =>
  withGeminiEngine(async engine => {
    const { vendor } = engine;
    const environment = { ...readHostedSessionScope()!.environment };
    const toolCallId = 'uncommitted-tool';
    const isToolRow = (body: unknown): body is { type: 'tool-call' | 'tool-result'; callId: string } =>
      typeof body === 'object' && body !== null && 'callId' in body && body.callId === toolCallId
      && 'type' in body && (body.type === 'tool-call' || body.type === 'tool-result');
    const writeStarted = Promise.withResolvers<void>();
    const abandonedWrite = Promise.withResolvers<void>();
    holdNextFixture.write = async body => {
      if (!isToolRow(body)) return;
      writeStarted.resolve();
      await abandonedWrite.promise;
      throw new Error('The previous primary lost its connection to Home');
    };
    reports.length = 0;
    saved.clear();
    const open = (env: typeof environment, text: string | null, metadata?: Parameters<typeof openSession>[2]) =>
      runAddedHostedSession({ environment: env, workingDirectory: engine.cwd, end() {} }, async () => {
        const scope = readHostedSessionScope()!;
        bindHostedSessionId('engine-session');
        return { ...await openSession(engine, text, metadata), scope };
      });
    const first = await open(environment, 'Run a tool');
    let second: Awaited<ReturnType<typeof openSession>> | undefined;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 30_000 });
      await vi.waitFor(() => expect(reports.at(-1)?.heldAgentsV1).toHaveLength(1), { timeout: 15_000 });
      const held = reports.at(-1)!.heldAgentsV1[0]!;
      const { turnId } = (JSON.parse(first.shown()) as { action?: string; turnId?: string }[]).find(row => row.action === 'begin')!;
      vendor.acp!.notify('session/update', {
        sessionUpdate: 'tool_call', toolCallId, status: 'in_progress', title: 'Build', kind: 'execute', rawInput: { command: 'build' },
      });
      vendor.acp!.notify('session/update', {
        sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', rawOutput: { stdout: 'built' },
      });
      await writeStarted.promise;
      expect([...saved.values()].map(row => row.body).filter(isToolRow)).toEqual([]);

      // Disconnect the first primary without draining its transcript writes. The next primary adopts the same holder.
      await handOverSessionHolderClients();
      second = await open({ ...environment, [SESSION_HOLDER_ADOPT_ENV_KEY]: JSON.stringify({ ...held, turnId }) },
        null, first.readMetadata()!);
      await vendor.say('The adopted turn is still running.');
      await vendor.finishTurn();
      expect(await second.outcome()).toMatchObject({ status: 'completed' });
      const rows = [...saved.values()].filter(row => isToolRow(row.body));
      expect(rows.map(row => row.body)).toEqual([
        expect.objectContaining({ type: 'tool-call', callId: toolCallId }),
        expect.objectContaining({ type: 'tool-result', callId: toolCallId }),
      ]);
      for (const row of rows) expect(row.meta).toHaveProperty('happierHolderReplayV1');
      expect(vendor.prompts).toHaveLength(1);
    } finally {
      abandonedWrite.resolve();
      await second?.dispose();
      await first.dispose();
    }
  }), 120_000);

it.each([
  { suffix: 'one entry.', encrypted: false, handover: 'none' },
  { suffix: 'one entry.', encrypted: false, handover: 'abrupt' },
  { suffix: 'one entry.', encrypted: true, handover: 'planned' },
  { suffix: '', encrypted: false, handover: 'planned' },
])('finishes a named background reply ($suffix, encrypted: $encrypted, handover: $handover)', ({ suffix, encrypted, handover }) =>
  withGrokEngine(async engine => {
    const { vendor } = engine;
    const environment = { ...readHostedSessionScope()!.environment };
    const messageId = 'task-completed-2';
    const prefix = 'The report contains ';
    const chunk = (text: string) => ({
      method: 'session/update',
      params: { sessionId: '$conversation', _meta: { promptId: messageId, turnStartMs: 1000 },
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
    });
    const open = (env: typeof environment, text: string | null, metadata?: Parameters<typeof openSession>[2]) =>
      runAddedHostedSession({ environment: env, workingDirectory: engine.cwd, end() {} }, async () => {
        const scope = readHostedSessionScope()!;
        bindHostedSessionId('engine-session');
        return { ...await openSession(engine, text, metadata), scope };
      });
    saved.clear();
    reports.length = 0;
    home.encrypted = encrypted;
    const first = await open(environment, 'Check the report');
    let second: Awaited<ReturnType<typeof openSession>> | undefined;
    try {
      await vi.waitFor(() => {
        expect(vendor.prompts).toHaveLength(1);
        expect(reports.at(-1)?.heldAgentsV1).toHaveLength(1);
      }, { timeout: 15_000 });
      const held = reports.at(-1)!.heldAgentsV1[0]!;
      const { turnId } = (JSON.parse(first.shown()) as { action?: string; turnId?: string }[]).find(row => row.action === 'begin')!;
      await vendor.replay!([chunk(prefix)]);
      await vi.waitFor(() => expect(saved.get(messageId)).toMatchObject({
        body: { message: prefix },
        meta: { happierStreamSegmentV1: { segmentState: 'streaming', startedAtMs: expect.any(Number) } },
      }), { timeout: 15_000 });
      const original = saved.get(messageId)!;
      const startedAtMs = original.sourceCreatedAt;

      if (handover === 'planned') {
        pauseSessionHolderDelivery();
        await saveHostedSessionForHandover(first.scope);
        expect(saved.get(messageId)?.meta).toMatchObject({ happierStreamSegmentV1: { segmentState: 'streaming' } });
      }
      if (handover !== 'none') {
        await handOverSessionHolderClients();
        second = await open({ ...environment, [SESSION_HOLDER_ADOPT_ENV_KEY]: JSON.stringify({ ...held, turnId }) },
          null, first.readMetadata()!);
      }
      await vendor.replay!([
        ...(suffix ? [chunk(suffix)] : []),
        { method: '_x.ai/session_notification', params: { sessionId: '$conversation', update: {
          sessionUpdate: 'turn_completed', prompt_id: messageId, stop_reason: 'end_turn',
          usage: { inputTokens: 34928, outputTokens: 219, cachedReadTokens: 34688, cacheCreationTokens: 0 }, elapsed_ms: 4520,
        } } },
        { id: '$prompt', result: { stopReason: 'end_turn' } },
      ]);
      await vi.waitFor(() => expect(saved.get(messageId)).toMatchObject({
        body: { message: prefix + suffix },
        seq: original.seq,
        meta: { happierStreamSegmentV1: { segmentState: 'complete', startedAtMs } },
      }), { timeout: 5_000 });
      const replyRows = [...saved.values()].filter(row => typeof row.body === 'object' && row.body !== null
        && 'message' in row.body && typeof row.body.message === 'string'
        && (row.body.message.includes(prefix) || (suffix && row.body.message.includes(suffix))));
      expect(replyRows).toEqual([saved.get(messageId)]);
      const reopened = await fetchEncryptedTranscriptMessagesPage({ token: 'test', sessionId: 'engine-session', limit: 500 });
      const row = reopened.messages.find(candidate => candidate.localId === messageId)!;
      expect(row).toMatchObject({ seq: original.seq, sourceCreatedAt: startedAtMs });
      const { item } = extractSemanticTranscriptItem({ row, index: 0,
        ctx: encrypted ? { encryptionKey: home.key, encryptionVariant: 'dataKey' } : null,
        options: { mode: 'transcript' },
      });
      expect(item).toMatchObject({ role: 'assistant', text: (prefix + suffix).trim() });
    } finally {
      await second?.dispose();
      await first.dispose();
      home.encrypted = false;
    }
  }), 120_000);

it('completes a Kilo background reply at planned handover without a native end notice', () =>
  withKiloEngine(async engine => {
    const { vendor } = engine;
    const environment = { ...readHostedSessionScope()!.environment };
    const messageId = 'msg_2bb7d0d52001NIZXcZV6f6J64A';
    const text = 'SAYMAIN2.';
    const chunk = (id: string, value: string) => ({
      method: 'session/update', params: { sessionId: '$conversation',
        update: { sessionUpdate: 'agent_message_chunk', messageId: id, content: { type: 'text', text: value } } },
    });
    saved.clear();
    reports.length = 0;
    const first = await runAddedHostedSession({ environment, workingDirectory: engine.cwd, end() {} }, async () => {
      const scope = readHostedSessionScope()!;
      bindHostedSessionId('engine-session');
      return { ...await openSession(engine, 'Launch a background helper'), scope };
    });
    try {
      await vi.waitFor(() => {
        expect(vendor.prompts).toHaveLength(1);
        expect(reports.at(-1)?.heldAgentsV1).toHaveLength(1);
      }, { timeout: 15_000 });
      await vendor.replay!([
        chunk('msg_2bb7ce9d60010btqPYPGbkYZbP', 'SAYMAIN1.'),
        { id: '$prompt', result: { stopReason: 'end_turn' } },
        chunk(messageId, text),
      ]);
      expect(await first.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => expect(saved.get(messageId)).toMatchObject({
        body: { message: text },
        meta: { runtimeTurnId: null, happierHolderReplayV1: expect.any(Object),
          happierStreamSegmentV1: { segmentState: 'streaming' } },
      }), { timeout: 15_000 });
      const original = saved.get(messageId)!;
      await saveHostedSessionForHandover(first.scope);
      expect(saved.get(messageId)).toMatchObject({
        body: { message: text }, seq: original.seq, sourceCreatedAt: original.sourceCreatedAt,
        meta: { happierStreamSegmentV1: { segmentState: 'complete' } },
      });
    } finally {
      await first.dispose();
    }
  }), 120_000);

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import native from '../../../../../../../packages/plugins/grok/src/agent/externalSessions/__fixtures__/grok-build-2.0.15.json';
import { createGrokExternalSessionsContribution } from '../../../../../../../packages/plugins/grok/src/agent/externalSessions/contribution';
import { createGrokAgentRuntime } from '../../../../../../../packages/plugins/grok/src/agent/runtime/factory';
import { PLUGIN_MANIFEST as GROK_MANIFEST } from '../../../../../../../packages/plugins/grok/src/manifest';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { waitForCondition } from '@/testkit/async/waitFor';
import { createExternalSessionsInvocationFixture } from '@/testkit/backends/externalSessionFixtures';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

async function writeNativeDatabase(directory: string, fixture: Readonly<{
  meta: Readonly<{ latestRootBlobIdHex: string }>;
  rootHex: string;
  messages: Readonly<Record<string, string>>;
}>): Promise<void> {
  await mkdir(directory, { recursive: true });
  const db = openSqliteDatabaseSync(join(directory, 'session.sqlite'));
  try {
    db.exec('CREATE TABLE cursorDiskKV (key TEXT UNIQUE, value BLOB)');
    const put = db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)');
    for (const [hash, value] of Object.entries(fixture.messages)) {
      put.run('agentKv:blob:' + hash, Buffer.from(value));
    }
    put.run('agentKv:blob:' + fixture.meta.latestRootBlobIdHex, Buffer.from(fixture.rootHex, 'hex'));
  } finally {
    db.close();
  }
  await writeFile(join(directory, 'meta.json'), JSON.stringify(fixture.meta));
}

function grokHost(cwd: string, script: string, sessionId: string, signal: AbortSignal) {
  const unavailable = async () => { throw new Error('Unexpected service invocation'); };
  const publications = createNativeAgentSessionPublications({ agentId: 'grok', session: null,
    signal, isCurrent: () => true, supportsInFlightSteer: false });
  const dependencies: PublicAcpComposerDependencies = {
    pluginId: GROK_MANIFEST.id, agentId: 'grok', signal, isCurrent: () => true,
    systemTools: { resolve: async () => ({ toolId: 'grok-cli', launch: {
      kind: 'binary', executablePath: process.execPath, args: [script],
    } }) }, interactions: { request: unavailable }, media: { registerSourceRoot: unavailable },
    models: publications.services.models, modes: publications.services.modes,
  };
  const agent = PluginAgentContributionV2Schema.parse(GROK_MANIFEST.contributes.agents?.find(value => value.id === 'grok'));
  const host = createAcpSessionRuntimeContextFixture({ agent, pluginId: GROK_MANIFEST.id, sessionId,
    directory: cwd, signal, publications, protocols: { acp: {
      open: (request, options) => createPublicAcpSession(request, options, dependencies),
      openExecutionRunConversationV1: unavailable,
    } } });
  return { context: host.context, async dispose() {
    try { await host.dispose(); } finally { publications.dispose(); }
  } };
}

it('reopens the Grok database selected at ACP New even when the daemon has a same-ID database', async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'grok-retained-')));
  const selectedHome = join(cwd, 'isolated');
  const daemonHome = join(cwd, 'ambient');
  const nativeId = native.first.meta.sessionId;
  const selected = join(selectedHome, 'agent-host', 'sessions', nativeId);
  const decoy = join(daemonHome, 'agent-host', 'sessions', nativeId);
  const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'grok.mjs', source: `
    import { renameSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    if (process.env.GROK_HOME !== ${JSON.stringify(selectedHome)}) throw new Error('Wrong native home');
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      let result = {};
      if (request.method === 'initialize') result = { protocolVersion: 1, agentCapabilities: {},
        authMethods: [{ id: 'xai.api_key', name: 'API key' }] };
      if (request.method === 'session/new') {
        renameSync(${JSON.stringify(join(cwd, 'native-database'))}, ${JSON.stringify(selected)});
        result = { sessionId: ${JSON.stringify(nativeId)} };
      }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
    }
  ` });
  const signal = new AbortController().signal;
  const sessionId = 'retained';
  const host = grokHost(cwd, script, sessionId, signal);
  let session: AgentSessionRuntime | undefined;
  try {
    await mkdir(join(selectedHome, 'agent-host', 'sessions'), { recursive: true });
    await writeNativeDatabase(join(cwd, 'native-database'), native.first);
    await writeNativeDatabase(decoy, native.second);
    const runtime = await createGrokAgentRuntime({ plugin: { id: GROK_MANIFEST.id, version: GROK_MANIFEST.version },
      agent: { id: 'grok' }, signal });
    session = await runtime.sessions!.open({ kind: 'create', sessionId, cwd,
      launchEnvironment: { values: { GROK_HOME: selectedHome, XAI_API_KEY: 'loopback-fixture' }, unset: [] },
    }, host.context);
    expect(session.getProviderSessionId?.()).toBe(nativeId);
    const source = session.describeExternalTranscriptSource?.({ providerSessionId: nativeId, nativeSessionLogPath: null });
    expect(source).toEqual({ kind: 'grokHome', agentHostHome: selectedHome });
    if (!source) throw new Error('Grok did not describe its native transcript');

    const reader = createGrokExternalSessionsContribution(() => ({ GROK_HOME: daemonHome }));
    const request = { ...createExternalSessionsInvocationFixture(signal), source, remoteSessionId: nativeId,
      recordedNativeSource: true as const, maxSerializedBytes: 64 * 1024 };
    const identity = await reader.resolveLinkIdentity(request);
    expect(identity).toMatchObject({ ok: true, value: { source, remoteSessionId: nativeId } });
    if (!identity.ok) throw new Error('Native identity did not resolve');
    const read = { ...request, source: identity.value.source, maxItems: 10 };
    const page = await reader.pageTranscript({ ...read, direction: 'older' });
    expect(page).toMatchObject({ ok: true, value: { hasMore: false, items: [
      { raw: { role: 'user', content: { text: 'Reply with requested marker. EXTERNAL_READER_CAPTURE_FIRST' } } },
      { raw: { role: 'agent', content: { data: { message: 'EXTERNAL_READER_REPLY_FIRST' } } } },
    ] } });
    if (!page.ok || !page.value.tailCursor) throw new Error('Missing native transcript tail');
    await expect(reader.readAfterTranscript({ ...read, cursor: page.value.tailCursor })).resolves.toMatchObject({
      ok: true, value: { outcome: 'already_current' },
    });
    await rm(selected, { recursive: true });
    expect(await reader.resolveLinkIdentity(request)).toMatchObject({ ok: false, code: 'candidate_not_found' });
  } finally {
    try { await session?.dispose(); } finally {
      try { await host.dispose(); } finally { await rm(cwd, { recursive: true, force: true }); }
    }
  }
});

it('continues exact and latest Grok children after reopening and retains the parent rewind across reopen', async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'grok-history-')));
  // Only the native process is substituted. A new process reloads the same fixture store,
  // so a child opens with its own retained history, not with the caller's expected answer.
  const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'grok-history.mjs', source: `
    import { readFileSync, writeFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const file = ${JSON.stringify(join(cwd, 'native-history.json'))};
    const send = payload => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\\n');
    let active;
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      const ok = result => send({ id, result });
      const reject = () => send({ id, error: { code: -32602, message: 'Unknown native Session or boundary' } });
      const update = update => send({ method: 'session/update', params: { sessionId: active, update } });
      const sessions = JSON.parse(readFileSync(file, 'utf8'));
      const save = () => writeFileSync(file, JSON.stringify(sessions));
      switch (method) {
        case 'initialize':
          ok({ protocolVersion: 1, agentCapabilities: { loadSession: true },
            authMethods: [{ id: 'xai.api_key', name: 'API key' }] });
          break;
        case 'authenticate':
        case 'session/close':
          ok({});
          break;
        case 'session/new':
          active = 'native-parent';
          if (sessions[active]) { reject(); break; }
          sessions[active] = { cwd: params.cwd, turns: [] };
          save();
          ok({ sessionId: active });
          break;
        case 'session/load':
          if (sessions[params.sessionId]?.cwd !== params.cwd) { reject(); break; }
          active = params.sessionId;
          ok({});
          break;
        case 'session/prompt': {
          if (params.sessionId !== active || !sessions[active]) { reject(); break; }
          const text = params.prompt.find(block => block.type === 'text')?.text;
          const turns = sessions[active].turns;
          const answer = turns.map(turn => turn.text).join(', ') || 'empty';
          const promptIndex = turns.length ? turns[turns.length - 1].promptIndex + 35 : 7;
          turns.push({ promptIndex, text });
          save();
          update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, _meta: { promptIndex } });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } });
          ok({ stopReason: 'end_turn' });
          break;
        }
        case 'x.ai/session/fork': {
          const parent = sessions[params.sourceSessionId];
          if (!parent || params.sourceCwd !== parent.cwd) { reject(); break; }
          const exact = Object.hasOwn(params, 'targetPromptIndex');
          const end = exact ? parent.turns.findIndex(turn => turn.promptIndex === params.targetPromptIndex) : parent.turns.length - 1;
          if (end < 0) { reject(); break; }
          const newSessionId = exact ? 'native-exact-child' : 'native-latest-child';
          sessions[newSessionId] = { cwd: params.newCwd, turns: parent.turns.slice(0, end + 1) };
          save();
          ok({ newSessionId });
          break;
        }
        case 'x.ai/rewind/points':
          if (params.sessionId !== active) { reject(); break; }
          ok({});
          break;
        case 'x.ai/rewind/execute': {
          const turns = sessions[active].turns;
          const target = turns.findIndex(turn => turn.promptIndex === params.targetPromptIndex);
          if (params.sessionId !== active || params.mode !== 'conversation_only' || params.force !== true || target < 0) {
            ok({ success: false });
            break;
          }
          turns.splice(target);
          save();
          ok({ success: true });
          break;
        }
        default:
          send({ id, error: { code: -32601, message: 'Method not found' } });
      }
    }
  ` });
  const signal = new AbortController().signal;
  const runtime = await createGrokAgentRuntime({ plugin: { id: GROK_MANIFEST.id, version: GROK_MANIFEST.version },
    agent: { id: 'grok' }, signal });
  async function withSession<T>(request: AgentSessionOpenRequest, use: (
    session: AgentSessionRuntime, events: AgentSessionRuntimeEvent[],
  ) => Promise<T>): Promise<T> {
    const host = grokHost(cwd, script, request.sessionId, signal);
    try {
      const session = await runtime.sessions!.open({ ...request,
        launchEnvironment: { values: { GROK_HOME: cwd, XAI_API_KEY: 'loopback-fixture' }, unset: [] },
      }, host.context);
      const events: AgentSessionRuntimeEvent[] = [];
      const watch = session.watch(event => events.push(event));
      try { return await use(session, events); } finally {
        watch.dispose();
        await session.dispose();
      }
    } finally { await host.dispose(); }
  }
  async function sendTurn(session: AgentSessionRuntime, events: AgentSessionRuntimeEvent[], turnId: string, text: string) {
    await expect(session.send({ inputIds: [turnId], input: { text }, delivery: { kind: 'newTurn', turnId } }))
      .resolves.toMatchObject({ status: 'admitted' });
    await waitForCondition(() => events.some(event => event.kind === 'turn-complete' && event.turnId === turnId),
      { timeoutMs: 5_000, intervalMs: 10, label: 'Grok turn ' + turnId });
    const boundary = events.find(event => event.kind === 'turn-rollback-boundary' && event.turnId === turnId);
    if (boundary?.kind !== 'turn-rollback-boundary' || boundary.providerCheckpoint === undefined) {
      throw new Error('Missing completed Grok turn boundary: ' + turnId);
    }
    return { turnId, providerCheckpoint: boundary.providerCheckpoint };
  }
  try {
    await writeFile(join(cwd, 'native-history.json'), '{}');
    const parent = await withSession({ kind: 'create', sessionId: 'parent', cwd }, async (session, events) => {
      const first = await sendTurn(session, events, 'first', 'earlier memory');
      const second = await sendTurn(session, events, 'second', 'later memory');
      const providerSessionId = session.getProviderSessionId?.();
      if (!providerSessionId) throw new Error('Missing native parent identity');
      return { providerSessionId, first, second };
    });
    for (const [mode, retained] of [['exact', 'earlier memory'], ['latest', 'earlier memory, later memory']] as const) {
      const sessionId = 'host-' + mode;
      const providerSessionId = await withSession({ kind: 'fork', sessionId, cwd, source: {
        sessionId: 'parent', cwd, providerSessionId: parent.providerSessionId,
        ...(mode === 'exact' ? { target: parent.first } : {}),
      } }, async (session, events) => {
        await waitForCondition(() => events.some(event => event.kind === 'provider-session-id'),
          { timeoutMs: 5_000, intervalMs: 10, label: 'Grok child identity publication' });
        const identity = events.find(event => event.kind === 'provider-session-id');
        expect(identity).toMatchObject({ providerSessionId: 'native-' + mode + '-child' });
        expect(session.getProviderSessionId?.()).toBe(identity?.providerSessionId);
        return identity!.providerSessionId;
      });
      await withSession({ kind: 'resume', sessionId, cwd, providerSessionId }, async (session, events) => {
        await sendTurn(session, events, 'inspect-child', 'Recall your earlier turns');
        expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', channel: 'assistant', text: retained }));
      });
    }
    const resumeParent = { kind: 'resume', sessionId: 'parent', cwd, providerSessionId: parent.providerSessionId } as const;
    await withSession(resumeParent, async session => {
      const rollback = session.conversationRollback!;
      expect(rollback.supportedModes).toEqual(['conversation_only']);
      const request = {
        operationId: 'before-second', providerSessionId: parent.providerSessionId, runtimeIncarnationId: 'parent-resumed',
        target: { kind: 'beforeTurn', turnId: parent.second.turnId }, affectedTurns: [parent.second],
      } as const;
      await expect(rollback.rollback({ ...request, mode: 'workspace_only' })).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'native_conversation_rollback_mode_unsupported' },
      });
      await expect(rollback.rollback(request)).resolves.toEqual({ status: 'applied' });
      await expect(rollback.rollback({ ...request, operationId: 'stale-boundary' })).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'acp_rollback_rejected' },
      });
    });
    await withSession(resumeParent, async (session, events) => {
      await sendTurn(session, events, 'inspect-parent', 'Recall your earlier turns');
      expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', channel: 'assistant', text: 'earlier memory' }));
    });
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

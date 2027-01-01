import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentAcpRuntimeOptions, AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createAntigravityAgentRuntime } from '../../../../../../../packages/plugins/antigravity/src/agent/runtime/factory';
import { createAntigravityExternalSessionsContribution } from '../../../../../../../packages/plugins/antigravity/src/agent/cliPrint/externalSessions';
import { PLUGIN_MANIFEST as ANTIGRAVITY_MANIFEST } from '../../../../../../../packages/plugins/antigravity/src/manifest';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { createExternalSessionsInvocationFixture } from '@/testkit/backends/externalSessionFixtures';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

async function openAntigravityRuntime(script: string, signal: AbortSignal) {
  const unavailable = async () => { throw new Error('Unexpected service invocation'); };
  const dependencies: PublicAcpComposerDependencies = {
    pluginId: ANTIGRAVITY_MANIFEST.id, agentId: 'antigravity', signal, isCurrent: () => true,
    systemTools: { resolve: async () => ({ toolId: 'antigravity-cli', launch: {
      kind: 'binary', executablePath: process.execPath, args: [script],
    } }) }, interactions: { request: unavailable }, media: { registerSourceRoot: unavailable },
    models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
  };
  const context = {
    services: { exec: {}, logger: { warn() {} } },
    protocols: { acp: { open: (request: Parameters<typeof createPublicAcpSession>[0], options: AgentAcpRuntimeOptions) =>
      createPublicAcpSession(request, options, dependencies) } },
  } as unknown as AgentSessionRuntimeContext;
  const runtime = await createAntigravityAgentRuntime({ plugin: { id: ANTIGRAVITY_MANIFEST.id, version: ANTIGRAVITY_MANIFEST.version },
    agent: { id: 'antigravity' }, signal });
  return (request: Parameters<NonNullable<typeof runtime.sessions>['open']>[0]) => runtime.sessions!.open(request, context);
}

it('uses the selected isolated profile for conversation history and native error evidence', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'antigravity-retained-'));
  const profile = join(await realpath(cwd), 'isolated');
  const nativeId = 'c3424f60-c173-4a2b-9011-5df2e911e44f';
  const warning = 'Individual quota reached. Resets in 2h.';
  const warningChunk = `\n⚠ ${warning}\n`;
  const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'agy.mjs', source: `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { createInterface } from 'node:readline';
    const profile = process.argv[process.argv.indexOf('--gemini-dir') + 1];
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      let result = {};
      if (request.method === 'initialize') result = { protocolVersion: 1, agentCapabilities: {} };
      if (request.method === 'session/new') {
        result = { sessionId: ${JSON.stringify(nativeId)} };
        const logs = join(profile, 'antigravity-cli', 'brain', result.sessionId, '.system_generated', 'logs');
        mkdirSync(logs, { recursive: true });
        const rows = [
          { id: 'a', type: 'USER_INPUT', text: 'Isolated input' },
          { id: 'b', type: 'PLANNER_RESPONSE', text: 'Isolated reply' },
        ];
        writeFileSync(join(logs, 'transcript_full.jsonl'), rows.map(row => JSON.stringify(row) + '\\n').join(''));
      }
      if (request.method === 'session/prompt') {
        const sessionId = request.params.sessionId;
        const conversations = join(profile, 'antigravity-cli', 'conversations');
        mkdirSync(conversations, { recursive: true });
        writeFileSync(join(conversations, sessionId + '.db'), 'invalid sqlite database');
        for (const text of ['Partial response.', ${JSON.stringify(warningChunk)}]) {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0', method: 'session/update', params: {
              sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
            },
          }) + '\\n');
        }
        result = { stopReason: 'end_turn' };
      }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
    }
  ` });
  const signal = new AbortController().signal;
  let session: AgentSessionRuntime | undefined;
  try {
    const open = await openAntigravityRuntime(script, signal);
    session = await open({ kind: 'create', sessionId: 'retained', cwd,
      launchEnvironment: { values: { GEMINI_HOME: profile }, unset: [] },
    });
    const providerSessionId = session.getProviderSessionId?.();
    expect(providerSessionId).toBe(nativeId);
    const source = session.describeExternalTranscriptSource?.({ providerSessionId: nativeId, nativeSessionLogPath: null });
    const brainDir = join(profile, 'antigravity-cli', 'brain');
    expect(source).toMatchObject({ kind: 'antigravityCliPrint', brainDir });
    if (!source) throw new Error('Antigravity did not describe its native transcript');

    const reader = createAntigravityExternalSessionsContribution({ env: { HOME: cwd } });
    const request = { ...createExternalSessionsInvocationFixture(signal), source, remoteSessionId: nativeId,
      recordedNativeSource: true as const, maxSerializedBytes: 64 * 1024 };
    const identity = await reader.resolveLinkIdentity(request);
    expect(identity).toMatchObject({ ok: true, value: { remoteSessionId: nativeId } });
    if (!identity.ok) throw new Error('Native identity did not resolve');
    expect(await reader.pageTranscript({ ...request, source: identity.value.source, direction: 'older', maxItems: 10 }))
      .toMatchObject({ ok: true, value: { hasMore: false, items: [
        { raw: { role: 'user', content: { text: 'Isolated input' } } },
        { raw: { role: 'agent', content: { data: { message: 'Isolated reply' } } } },
      ] } });
    await rm(join(brainDir, nativeId, '.system_generated', 'logs', 'transcript_full.jsonl'));
    expect(await reader.resolveLinkIdentity(request)).toMatchObject({ ok: false, code: 'candidate_not_found' });

    const events: AgentSessionRuntimeEvent[] = [];
    const watch = session.watch(event => { events.push(event); });
    try {
      await session.send({ inputIds: ['prompt'], input: { text: 'Reply' }, delivery: { kind: 'newTurn', turnId: 'turn' } });
      await expect.poll(() => events.some(event => event.kind === 'turn-failed' || event.kind === 'turn-complete')).toBe(true);
      const failure = events.find(event => event.kind === 'turn-failed');
      expect(failure?.diagnostic).toMatchObject({ code: 'acp_turn_failed', message: warning });
      const issue = classifyPrimarySessionRuntimeIssue({ provider: 'antigravity', cause: 'session_error', error: failure?.diagnostic });
      expect(issue).toMatchObject({ source: 'agent_session_error', sanitizedPreview: warning });
      expect(issue).not.toHaveProperty('usageLimit');
    } finally { watch.dispose(); }
  } finally {
    try { await session?.dispose(); } finally { await rm(cwd, { recursive: true, force: true }); }
  }
});

it('reads the negotiated fork in the isolated Antigravity profile after a cold resume', async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'antigravity-retained-fork-')));
  const profile = join(cwd, 'isolated');
  const signal = new AbortController().signal;
  const launchEnvironment = { values: { GEMINI_HOME: profile }, unset: [] };
  const sessionId = 'happier-child';
  // agy ACP Sessions docs: session/fork activates the child without history replay; session/resume reattaches without replay.
  const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'agy-fork.mjs', source: `
    import { copyFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
    import { dirname, join } from 'node:path';
    import { createInterface } from 'node:readline';
    const profile = process.argv[process.argv.indexOf('--gemini-dir') + 1];
    const pathFor = id => join(profile, 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
    const send = body => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\\n');
    let active;
    let openedBy;
    let turn = 0;
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      let result;
      if (method === 'initialize') result = { protocolVersion: 1, agentInfo: { name: 'Antigravity', version: '1.6.4' },
        agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, resume: {} } } };
      if (method === 'session/new') {
        active = 'c3424f60-c173-4a2b-9011-5df2e911e44f';
        openedBy = method;
        result = { sessionId: active };
      }
      if (method === 'session/fork' && existsSync(pathFor(params.sessionId))) {
        active = '211b8411-00fb-47d2-8b73-fc4583af04bf';
        openedBy = method;
        mkdirSync(dirname(pathFor(active)), { recursive: true });
        copyFileSync(pathFor(params.sessionId), pathFor(active));
        result = { sessionId: active };
      }
      if ((method === 'session/resume' || method === 'session/load') && existsSync(pathFor(params.sessionId))) {
        active = params.sessionId;
        openedBy = method;
        result = {};
      }
      if (method === 'session/prompt' && params.sessionId === active) {
        const reply = 'Reply via ' + openedBy;
        mkdirSync(dirname(pathFor(active)), { recursive: true });
        appendFileSync(pathFor(active), [
          { id: openedBy + '-' + turn + '-user', type: 'USER_INPUT', text: params.prompt[0].text },
          { id: openedBy + '-' + turn++ + '-agent', type: 'PLANNER_RESPONSE', text: reply },
        ].map(row => JSON.stringify(row) + '\\n').join(''));
        send({ method: 'session/update', params: { sessionId: active,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } });
        result = { stopReason: 'end_turn' };
      }
      send(result === undefined ? { id, error: { code: -32601, message: 'Unexpected request: ' + method } } : { id, result });
    }
  ` });

  const exchange = async (session: AgentSessionRuntime, text: string, expectedMethod: string) => {
    const events: AgentSessionRuntimeEvent[] = [];
    const watch = session.watch(event => events.push(event));
    try {
      await session.send({ inputIds: [expectedMethod], input: { text }, delivery: { kind: 'newTurn', turnId: expectedMethod } });
      await expect.poll(() => events.some(event => event.kind === 'turn-failed' || event.kind === 'turn-complete')).toBe(true);
      expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: expectedMethod }));
      expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', text: `Reply via ${expectedMethod}` }));
      const providerSessionId = session.getProviderSessionId?.();
      if (!providerSessionId) throw new Error('Missing Antigravity native Session identity');
      const source = session.describeExternalTranscriptSource?.({ providerSessionId, nativeSessionLogPath: null });
      if (!source) throw new Error('Antigravity did not describe its native transcript');
      return { providerSessionId, source };
    } finally { watch.dispose(); await session.dispose(); }
  };

  try {
    const open = await openAntigravityRuntime(script, signal);
    const parentId = 'happier-parent';
    const parent = await exchange(await open({ kind: 'create', sessionId: parentId, cwd, launchEnvironment }), 'Parent prompt', 'session/new');
    const forked = await exchange(await open({ kind: 'fork', sessionId, cwd, launchEnvironment,
      source: { sessionId: parentId, providerSessionId: parent.providerSessionId, cwd },
    }), 'Child prompt', 'session/fork');
    expect(forked.providerSessionId).not.toBe(parent.providerSessionId);
    const reopen = await openAntigravityRuntime(script, signal);
    const reopened = await exchange(await reopen({ kind: 'resume', sessionId, cwd, launchEnvironment,
      providerSessionId: forked.providerSessionId,
    }), 'Reopened child prompt', 'session/resume');
    expect(reopened).toEqual(forked);

    const reader = createAntigravityExternalSessionsContribution({ env: { HOME: cwd } });
    const page = async ({ providerSessionId, source }: typeof reopened) => {
      const request = { ...createExternalSessionsInvocationFixture(signal), source, remoteSessionId: providerSessionId,
        recordedNativeSource: true as const, maxSerializedBytes: 64 * 1024 };
      const identity = await reader.resolveLinkIdentity(request);
      if (!identity.ok) throw new Error('Native identity did not resolve: ' + identity.code);
      expect(identity.value.remoteSessionId).toBe(providerSessionId);
      return reader.pageTranscript({ ...request, source: identity.value.source, direction: 'older', maxItems: 10 });
    };
    const pair = (text: string, method: string) => [
      { raw: { role: 'user', content: { text } } },
      { raw: { role: 'agent', content: { data: { message: `Reply via ${method}` } } } },
    ];
    const parentItems = pair('Parent prompt', 'session/new');
    expect(await page(parent)).toMatchObject({ ok: true, value: { hasMore: false, items: parentItems } });
    expect(await page(reopened)).toMatchObject({ ok: true, value: { hasMore: false, items: [
      ...parentItems, ...pair('Child prompt', 'session/fork'), ...pair('Reopened child prompt', 'session/resume'),
    ] } });
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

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
  const unavailable = async () => { throw new Error('Unexpected service invocation'); };
  const signal = new AbortController().signal;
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
  let session: AgentSessionRuntime | undefined;
  try {
    const runtime = await createAntigravityAgentRuntime({ plugin: { id: ANTIGRAVITY_MANIFEST.id, version: ANTIGRAVITY_MANIFEST.version },
      agent: { id: 'antigravity' }, signal });
    session = await runtime.sessions!.open({ kind: 'create', sessionId: 'retained', cwd,
      launchEnvironment: { values: { GEMINI_HOME: profile }, unset: [] },
    }, context);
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

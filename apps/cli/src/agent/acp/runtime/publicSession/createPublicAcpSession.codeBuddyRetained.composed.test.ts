import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentSessionRuntime, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createCodeBuddyExternalSessionsContribution } from '../../../../../../../packages/plugins/codebuddy/src/agent/externalSessions/contribution';
import { createCodeBuddyAgentRuntime } from '../../../../../../../packages/plugins/codebuddy/src/agent/runtime/factory';
import { PLUGIN_MANIFEST as CODEBUDDY_MANIFEST } from '../../../../../../../packages/plugins/codebuddy/src/manifest';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createExternalSessionsInvocationFixture } from '@/testkit/backends/externalSessionFixtures';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

it('reopens the transcript created by CodeBuddy in the isolated ACP project', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebuddy-retained-')));
  const cwd = join(root, 'project . + copy');
  const homeDir = join(root, 'isolated');
  const nativeId = '01a26b82-45a7-76a6-a3f8-ffc9b073bc5c';
  const project = cwd.split(/[/\\:]+/u).filter(Boolean).join('-');
  const sessionFile = join(homeDir, 'projects', project, `${nativeId}.jsonl`);
  const decoy = join(homeDir, 'projects', 'different-project', `${nativeId}.jsonl`);
  const script = writeAcpTestAgentScript({ dir: root, fileName: 'codebuddy.mjs', source: `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { dirname } from 'node:path';
    import { createInterface } from 'node:readline';
    if (process.env.CODEBUDDY_CONFIG_DIR !== ${JSON.stringify(homeDir)}) throw new Error('Wrong native config');
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      let result = {};
      if (request.method === 'initialize') result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
      if (request.method === 'session/new') {
        result = { sessionId: ${JSON.stringify(nativeId)} };
        const selected = ${JSON.stringify(sessionFile)};
        const decoy = ${JSON.stringify(decoy)};
        const rows = [
          { type: 'session-meta', id: 'm', sessionId: result.sessionId, timestamp: 1788851508700, meta: {} },
          { type: 'message', id: 'u', role: 'user', content: [{ type: 'input_text', text: 'Isolated input' }], timestamp: 1788851508705 },
          { type: 'message', id: 'a', parentId: 'u', role: 'assistant', content: [{ type: 'output_text', text: 'Isolated reply' }], timestamp: 1788851508805 },
        ];
        mkdirSync(dirname(selected), { recursive: true });
        writeFileSync(selected, rows.map(row => JSON.stringify(row) + '\\n').join(''));
        mkdirSync(dirname(decoy), { recursive: true });
        writeFileSync(decoy, JSON.stringify(rows[0]) + '\\n');
      }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
    }
  ` });
  const unavailable = async () => { throw new Error('Unexpected service invocation'); };
  const signal = new AbortController().signal;
  const dependencies: PublicAcpComposerDependencies = {
    pluginId: CODEBUDDY_MANIFEST.id, agentId: 'codebuddy', signal, isCurrent: () => true,
    systemTools: { resolve: async () => ({ toolId: 'codebuddy-cli', launch: {
      kind: 'binary', executablePath: process.execPath, args: [script],
    } }) }, interactions: { request: unavailable }, media: { registerSourceRoot: unavailable },
    models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
  };
  const context = {
    services: { connectedAccounts: { getBinding: async () => null }, logger: { warn() {} } },
    protocols: { acp: { open: (request: Parameters<typeof createPublicAcpSession>[0], options: Parameters<typeof createPublicAcpSession>[1]) =>
      createPublicAcpSession(request, options, dependencies) } },
  } as unknown as AgentSessionRuntimeContext;
  let session: AgentSessionRuntime | undefined;
  try {
    await mkdir(cwd);
    const runtime = await createCodeBuddyAgentRuntime({ plugin: { id: CODEBUDDY_MANIFEST.id, version: CODEBUDDY_MANIFEST.version },
      agent: { id: 'codebuddy' }, signal });
    session = await runtime.sessions!.open({ kind: 'create', sessionId: 'retained', cwd,
      launchEnvironment: { values: { CODEBUDDY_CONFIG_DIR: homeDir }, unset: [] },
    }, context);
    expect(session.getProviderSessionId?.()).toBe(nativeId);
    const source = session.describeExternalTranscriptSource?.({ providerSessionId: nativeId, nativeSessionLogPath: null });
    expect(source).toEqual({ kind: 'codebuddyHome', homeDir, sessionFile });
    if (!source) throw new Error('CodeBuddy did not describe its native transcript');

    const reader = createCodeBuddyExternalSessionsContribution({ CODEBUDDY_CONFIG_DIR: join(root, 'ambient') });
    const request = { ...createExternalSessionsInvocationFixture(signal), source, remoteSessionId: nativeId,
      recordedNativeSource: true as const, maxSerializedBytes: 64 * 1024 };
    const identity = await reader.resolveLinkIdentity(request);
    expect(identity).toMatchObject({ ok: true, value: { source, remoteSessionId: nativeId } });
    if (!identity.ok) throw new Error('Native identity did not resolve');
    expect(await reader.pageTranscript({ ...request, source: identity.value.source, direction: 'older', maxItems: 10 }))
      .toMatchObject({ ok: true, value: { hasMore: false, items: [{ id: 'u' }, { id: 'a' }] } });
    await rm(sessionFile);
    expect(await reader.resolveLinkIdentity(request)).toMatchObject({ ok: false, code: 'unavailable' });
  } finally {
    try { await session?.dispose(); } finally { await rm(root, { recursive: true, force: true }); }
  }
});

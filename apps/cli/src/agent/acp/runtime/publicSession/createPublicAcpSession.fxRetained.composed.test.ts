import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ExternalSessionsSourceSchema } from '@happier-dev/protocol';
import type { AgentAcpRuntimeOptions, AgentSessionRuntime, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createFxAgentRuntime } from '../../../../../../../packages/plugins/fx/src/agent/runtime/factory';
import { createFxExternalSessionsContribution } from '../../../../../../../packages/plugins/fx/src/agent/externalSessions/contribution';
import { PLUGIN_MANIFEST as FX_MANIFEST } from '../../../../../../../packages/plugins/fx/src/manifest';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createExternalSessionsInvocationFixture } from '@/testkit/backends/externalSessionFixtures';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

it('reopens the exact FX journal that its isolated ACP peer creates on the first turn', async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'fx-retained-')));
  const profile = join(cwd, 'isolated');
  const nativeId = 'w59GjpYn-yqg';
  const fixtures = new URL('../../../../../../../packages/plugins/fx/src/agent/externalSessions/__fixtures__/', import.meta.url);
  const storageRoot = join(profile, 'sessions');
  const journalDirectory = join(storageRoot, 'v2', nativeId);
  const transcriptPath = join(journalDirectory, 'log.jsonl');
  const nativeFixture = new URL('fx-0.0.19-initial.jsonl', fixtures);
  const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'fx.mjs', source: `
    import { copyFile, mkdir } from 'node:fs/promises';
    import { createInterface } from 'node:readline';
    if (process.env.FX_HOME !== ${JSON.stringify(profile)}) throw new Error('Wrong native home');
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      let result = {};
      if (request.method === 'initialize') result = { protocolVersion: 1, agentCapabilities: {},
        agentInfo: { name: 'fx', version: '0.0.19' } };
      if (request.method === 'session/new') result = { sessionId: ${JSON.stringify(nativeId)} };
      if (request.method === 'session/prompt') {
        if (request.params.sessionId !== ${JSON.stringify(nativeId)}) throw new Error('Wrong native Session');
        await mkdir(${JSON.stringify(journalDirectory)}, { recursive: true });
        await copyFile(new URL(${JSON.stringify(nativeFixture.href)}), ${JSON.stringify(transcriptPath)});
        result = { stopReason: 'end_turn' };
      }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
    }
  ` });
  const unavailable = async () => { throw new Error('Unexpected service invocation'); };
  const signal = new AbortController().signal;
  const dependencies: PublicAcpComposerDependencies = {
    pluginId: FX_MANIFEST.id, agentId: 'fx', signal, isCurrent: () => true,
    systemTools: { resolve: async () => ({ toolId: 'fx-cli', launch: {
      kind: 'binary', executablePath: process.execPath, args: [script],
    } }) }, interactions: { request: unavailable }, media: { registerSourceRoot: unavailable },
    models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
  };
  const context = {
    services: { logger: { warn() {} } },
    protocols: { acp: { open: (request: Parameters<typeof createPublicAcpSession>[0], options: AgentAcpRuntimeOptions) =>
      createPublicAcpSession(request, options, dependencies) } },
  } as unknown as AgentSessionRuntimeContext;
  let session: AgentSessionRuntime | undefined;
  try {
    const runtime = await createFxAgentRuntime({ plugin: { id: FX_MANIFEST.id, version: FX_MANIFEST.version },
      agent: { id: 'fx' }, signal });
    session = await runtime.sessions!.open({ kind: 'create', sessionId: 'retained', cwd,
      launchEnvironment: { values: { FX_HOME: profile }, unset: [] },
    }, context);
    expect(session.getProviderSessionId?.()).toBe(nativeId);
    const source = ExternalSessionsSourceSchema.parse(
      session.describeExternalTranscriptSource?.({ providerSessionId: nativeId, nativeSessionLogPath: null }),
    );
    expect(source).toEqual({ kind: 'fxHome', storageRoot, transcriptPath });

    let turnComplete = false;
    const subscription = session.watch(event => {
      if (event.kind === 'turn-complete' && event.turnId === 'first-turn') turnComplete = true;
    });
    try {
      await expect(session.send({ inputIds: ['first-input'], input: { text: 'Start the native transcript' },
        delivery: { kind: 'newTurn', turnId: 'first-turn' } })).resolves.toEqual({ status: 'admitted' });
      await expect.poll(() => turnComplete).toBe(true);
    } finally {
      subscription.dispose();
    }

    const legacyDirectory = join(storageRoot, nativeId);
    await mkdir(legacyDirectory, { recursive: true });
    await cp(new URL('fx-v0.0.14-events.jsonl', fixtures), join(legacyDirectory, 'events.jsonl'));
    await writeFile(join(legacyDirectory, 'session.json'), JSON.stringify({ schema_version: 4, id: nativeId,
      workspace_root: '/legacy-decoy', created_at_ms: 1792490400000, updated_at_ms: 1792490400010, subagent_child: false }));

    const reader = createFxExternalSessionsContribution(() => ({ HOME: cwd, USERPROFILE: cwd }));
    const request = { ...createExternalSessionsInvocationFixture(signal), source, remoteSessionId: nativeId,
      recordedNativeSource: true as const, maxSerializedBytes: 64 * 1024 };
    const identity = await reader.resolveLinkIdentity(request);
    expect(identity).toMatchObject({ ok: true, value: { remoteSessionId: nativeId } });
    if (!identity.ok) throw new Error('Native identity did not resolve');
    const page = await reader.pageTranscript({ ...request, source: identity.value.source, direction: 'older', maxItems: 10 });
    expect(page).toMatchObject({ ok: true, value: { hasMore: false, items: [{ messageRole: 'user' }, { messageRole: 'agent' }] } });
    expect(JSON.stringify(page)).toContain('EXTERNAL_READER_REPLY_FIRST');
    await rm(journalDirectory, { recursive: true });
    expect(await reader.resolveLinkIdentity(request)).toMatchObject({ ok: false, code: 'candidate_not_found' });
  } finally {
    try { await session?.dispose(); } finally { await rm(cwd, { recursive: true, force: true }); }
  }
});

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import native from '../../../../../../../packages/plugins/grok/src/agent/externalSessions/__fixtures__/grok-build-2.0.15.json';
import { createGrokExternalSessionsContribution } from '../../../../../../../packages/plugins/grok/src/agent/externalSessions/contribution';
import { createGrokAgentRuntime } from '../../../../../../../packages/plugins/grok/src/agent/runtime/factory';
import { PLUGIN_MANIFEST as GROK_MANIFEST } from '../../../../../../../packages/plugins/grok/src/manifest';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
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
  const unavailable = async () => { throw new Error('Unexpected service invocation'); };
  const signal = new AbortController().signal;
  const sessionId = 'retained';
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
      try { await host.dispose(); } finally {
        publications.dispose();
        await rm(cwd, { recursive: true, force: true });
      }
    }
  }
});

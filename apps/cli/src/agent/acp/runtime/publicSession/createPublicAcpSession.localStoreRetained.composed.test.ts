import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentRuntimeFactory, AgentSessionConfigurationSnapshot, AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentExternalSessionsContribution } from '@happier-dev/plugin-sdk/sessions/external';
import { createAuggieAgentRuntime } from '../../../../../../../packages/plugins/auggie/src/agent/runtime/factory';
import { createAuggieExternalSessionsContribution } from '../../../../../../../packages/plugins/auggie/src/agent/surfaces/sessions/external/contribution';
import { buildAuggieNativeSession } from '../../../../../../../packages/plugins/auggie/src/agent/surfaces/sessions/external/__fixtures__/nativeSession.test-support';
import { openCursorConversation } from '../../../../../../../packages/plugins/cursor/src/agent/acp/connection';
import { cursorExternalSessionsContribution } from '../../../../../../../packages/plugins/cursor/src/agent/externalSessions/contribution';
import { writeCursorCliStore } from '../../../../../../../packages/plugins/cursor/src/agent/externalSessions/__fixtures__/cliStore.test-support';
import { createDroidAgentRuntime } from '../../../../../../../packages/plugins/droid/src/agent/runtime/factory';
import { createDroidExternalSessionsContribution } from '../../../../../../../packages/plugins/droid/src/agent/externalSessions/contribution';
import { createOhMyPiAgentRuntime } from '../../../../../../../packages/plugins/ohmypi/src/agent/runtime/engine';
import { createOhMyPiExternalSessionsContribution } from '../../../../../../../packages/plugins/ohmypi/src/agent/surfaces/sessions/external/contribution';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionWorkStateService } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionWorkState';
import { createExternalSessionsInvocationFixture } from '@/testkit/backends/externalSessionFixtures';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

const plugins = new URL('../../../../../../../packages/plugins/', import.meta.url);
const configuration: AgentSessionConfigurationSnapshot = {
  permissionIntent: { value: 'default', updatedAtMs: 0 },
  mode: { value: null, updatedAtMs: 0 },
  model: { value: null, updatedAtMs: 0 },
  options: {},
};
const fromFactory = (create: AgentRuntimeFactory, id: string) => async (
  request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext, signal: AbortSignal,
) => (await create({ plugin: { id, version: '0.0.0' }, agent: { id }, signal })).sessions!.open(request, context);

type StoreCase = Readonly<{
  id: string;
  providerSessionId: string;
  open: (request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext, signal: AbortSignal) => Promise<AgentSessionRuntime>;
  /** The Machine reader runs in the daemon's environment, which can differ from the Session's. */
  reader: (home: string, ambient: string) => AgentExternalSessionsContribution;
  /** Write the native conversation and return the address expected on the Session. */
  write: (home: string, cwd: string) => Promise<Readonly<{ source: Record<string, string>; remove: string }>>;
  env?: (home: string) => Record<string, string>;
}>;

const cases: readonly StoreCase[] = [{
  id: 'auggie', providerSessionId: 'native-session',
  open: fromFactory(createAuggieAgentRuntime, 'auggie'),
  reader: (_home, ambient) => createAuggieExternalSessionsContribution({ HOME: ambient, USERPROFILE: ambient }),
  async write(home) {
    const file = join(home, '.augment', 'sessions', 'native-session.json');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(buildAuggieNativeSession(['Native question'])));
    return { source: { kind: 'auggieHome', augmentHome: join(home, '.augment') }, remove: file };
  },
}, {
  id: 'cursor', providerSessionId: '6c1f0f0e-7d0b-4d59-9d0a-4f1f5e6a7b8c',
  open: (request, context) => openCursorConversation(request, context),
  reader: () => cursorExternalSessionsContribution,
  async write(home) {
    const dir = join(home, '.cursor', 'acp-sessions', '6c1f0f0e-7d0b-4d59-9d0a-4f1f5e6a7b8c');
    await writeCursorCliStore(dir, { id: '6c1f0f0e-7d0b-4d59-9d0a-4f1f5e6a7b8c' });
    return { source: { kind: 'cursorHome', homeDir: join(home, '.cursor') }, remove: dir };
  },
}, {
  id: 'droid', providerSessionId: 'd0710955-8a29-499d-a48f-aaf311cc6bad',
  open: fromFactory(createDroidAgentRuntime, 'droid'),
  // Droid's reader only admits the Machine's own Factory home.
  reader: home => createDroidExternalSessionsContribution({ env: { HOME: home, USERPROFILE: home } }),
  async write(home) {
    const file = join(home, '.factory', 'sessions', '-workspace', 'd0710955-8a29-499d-a48f-aaf311cc6bad.jsonl');
    await mkdir(dirname(file), { recursive: true });
    await copyFile(new URL('droid/src/agent/externalSessions/__fixtures__/droid-1.30.0-initial.jsonl', plugins), file);
    return { source: { kind: 'droidFactoryDir', factoryDir: join(home, '.factory') }, remove: file };
  },
}, {
  id: 'ohmypi', providerSessionId: 'd703a1a9-1b7b-4fb1-b512-c9738b1fe617',
  open: fromFactory(createOhMyPiAgentRuntime, 'ohmypi'),
  reader: (_home, ambient) => createOhMyPiExternalSessionsContribution({ env: { HOME: ambient, USERPROFILE: ambient } }),
  env: home => ({ PI_CODING_AGENT_DIR: join(home, 'isolated-agent') }),
  async write(home) {
    const file = join(home, 'isolated-agent', 'sessions', '-repo', '2025-11-20T23-33-50-805Z_d703a1a9-1b7b-4fb1-b512-c9738b1fe617.jsonl');
    await mkdir(dirname(file), { recursive: true });
    await copyFile(new URL('ohmypi/src/agent/surfaces/sessions/external/__fixtures__/native-session-prefix.jsonl', plugins), file);
    return { source: { kind: 'ohMyPiAgentDir', agentDir: join(home, 'isolated-agent') }, remove: file };
  },
}];

it.each(cases)('reopens the $id conversation from the home its Session used', async testCase => {
  const root = await realpath(await mkdtemp(join(tmpdir(), `${testCase.id}-retained-`)));
  const [home, ambient, cwd] = [join(root, 'session-home'), join(root, 'daemon-home'), join(root, 'project')];
  const script = writeAcpTestAgentScript({ dir: root, fileName: 'agent.mjs', source: `
    import { createInterface } from 'node:readline';
    const modes = ${JSON.stringify(testCase.id === 'droid' ? { modes: { currentModeId: 'auto-medium', availableModes: [{ id: 'normal', name: 'Normal' }, { id: 'auto-medium', name: 'Auto (Medium)' }] } } : {})};
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      const result = request.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: { loadSession: true },
        authMethods: [{ id: 'cursor_login', name: 'Cursor login' }] }
        : request.method === 'session/new' ? { sessionId: ${JSON.stringify(testCase.providerSessionId)}, ...modes }
        : request.method === 'session/load' ? modes : {};
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
    }
  ` });
  const unavailable = async () => { throw new Error('Unexpected service invocation'); };
  const signal = new AbortController().signal;
  const dependencies: PublicAcpComposerDependencies = {
    pluginId: testCase.id, agentId: testCase.id, signal, isCurrent: () => true,
    systemTools: { resolve: async request => ({ toolId: request.toolId, launch: {
      kind: 'binary', executablePath: process.execPath, args: [script],
    } }) }, interactions: { request: unavailable }, media: { registerSourceRoot: unavailable },
    models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
  };
  const hostSession = createMutableApiSessionClientFixture({ sessionId: 'retained' });
  // No Connected Account and default plugin settings: only the native process and its store are simulated.
  const context = {
    signal,
    workState: createNativeAgentSessionWorkStateService({ session: hostSession, pluginId: testCase.id, contributionId: testCase.id,
      agentId: testCase.id, occurrenceId: 'retained', declarations: [], isCurrent: () => true }),
    services: {
      connectedAccounts: { getBinding: async () => null, watch: (_purpose: string, observe: (event: { authorityChanged: boolean }) => void) => {
        queueMicrotask(() => observe({ authorityChanged: false }));
        return { dispose() {} };
      } },
      settings: { forScope: () => ({ get: async () => undefined }) },
      logger: { debug() {}, warn() {} },
    },
    protocols: { acp: { open: (request: Parameters<typeof createPublicAcpSession>[0], options: Parameters<typeof createPublicAcpSession>[1]) =>
      createPublicAcpSession(request, options, dependencies) } },
  } as unknown as AgentSessionRuntimeContext;
  let session: AgentSessionRuntime | undefined;
  try {
    await Promise.all([home, ambient, cwd].map(path => mkdir(path)));
    const native = await testCase.write(home, cwd);
    session = await testCase.open({ kind: 'create', sessionId: 'retained', cwd, configuration,
      launchEnvironment: { values: { HOME: home, USERPROFILE: home, ...testCase.env?.(home) }, unset: [] },
    }, context, signal);
    const source = session.describeExternalTranscriptSource?.({
      providerSessionId: testCase.providerSessionId, nativeSessionLogPath: null });
    expect(source).toEqual(native.source);
    if (!source) throw new Error('The Agent did not describe its native transcript');

    const reader = testCase.reader(home, ambient);
    const request = { ...createExternalSessionsInvocationFixture(signal), source, remoteSessionId: testCase.providerSessionId,
      recordedNativeSource: true as const, maxSerializedBytes: 256 * 1024 };
    const identity = await reader.resolveLinkIdentity(request);
    expect(identity).toMatchObject({ ok: true, value: { source: native.source, remoteSessionId: testCase.providerSessionId } });
    if (!identity.ok) throw new Error('Native identity did not resolve');
    const page = await reader.pageTranscript({ ...request, source: identity.value.source, direction: 'older', maxItems: 20 });
    expect(page.ok && page.value.items.length).toBeGreaterThan(0);
    await rm(native.remove, { recursive: true });
    expect(await reader.resolveLinkIdentity(request)).toMatchObject({ ok: false });
  } finally {
    try { await session?.dispose(); } finally { await hostSession.close(); await rm(root, { recursive: true, force: true }); }
  }
});

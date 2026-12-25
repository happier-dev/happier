import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

import { SESSION_MCP_CONTEXT_FILE_ENV, supportsSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalTransport';
import { startHappyServer } from '@/mcp/startHappyServer';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createExternalMcpServer } from './createExternalMcpServer';

const daemon = vi.hoisted(() => ({ execute: vi.fn(async () => ({ ok: true as const, result: { ok: true, rows: [], diagnostics: [], nextCursor: null } })) }));
// Daemon IPC is outside this process. Both MCP servers, the Session's socket and the Action road are real.
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  readDaemonPluginCatalog: async () => ({ kind: 'available', plugins: [], tools: [] }),
  requestDaemonPluginActionExecution: async () => ({ matched: false }),
  requestDaemonSignedRootActionExecution: daemon.execute,
}));

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it.skipIf(!supportsSessionMcpLocalTransport())("a standalone MCP server that an Agent keeps running acts as the owner only in the owner's turns", async () => {
  const sessionId = 'c777777777777777777777793';
  let asker = 'account-owner';
  const directory = await mkdtemp(join(tmpdir(), 'happier-agent-mcp-'));
  const session = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata() });
  const host = await startHappyServer(Object.assign(session, { ownAccountId: 'account-owner', getWorkDepth: () => 0,
    getActiveTurnAdmissionWitness: () => ({ turnId: `turn-${asker}`, inputId: `input-${asker}`, userMessageSeq: 1, userMessageSeqs: [1], callerPermissionMode: 'yolo' as const,
      agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const },
      actionRequestAttributionV1: { requestRef: `input-${asker}`, requester: { serverId: 'home', accountId: asker }, persona: { serverId: 'home', sessionId }, origin: null } }) }),
  { localTransport: { agentUid: process.getuid!() }, sessionCredentials: { token: 'session-fixture', encryption: null }, accountSettings: accountSettingsParse({}) });
  // One server and one client for all turns: the Agent's MCP list starts it once.
  const standalone = createExternalMcpServer({ machineId: 'this-computer', credentials: { encryption: null, credentialProvenance: 'stored_session',
    token: `header.${Buffer.from(JSON.stringify({ sub: 'account-owner' })).toString('base64url')}.signature` } });
  const client = new Client({ name: 'agent', version: '1' });
  try {
    const contextFile = join(directory, 'context.json');
    await writeFile(contextFile, JSON.stringify(host.localContext), { mode: 0o600 });
    vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextFile);
    const [near, far] = InMemoryTransport.createLinkedPair();
    await Promise.all([standalone.mcp.connect(far), client.connect(near)]);
    const act = async (actionId = 'plugins.sessionHooks.status.get',
      input: Record<string, unknown> = { intent: 'passive_inventory', machineId: 'this-computer' }) => {
      const before = daemon.execute.mock.calls.length;
      const answer = JSON.stringify(await client.callTool({ name: 'action_execute', arguments: { actionId, input } }));
      return { acted: daemon.execute.mock.calls.length > before, refused: answer.includes('access_denied') };
    };
    expect(await act()).toEqual({ acted: true, refused: false });
    // What a connected assistant does without a question still asks for an Agent: its own Session takes the call.
    const rename = ['machines.metadata.update', { machineId: 'this-computer', patch: { displayName: 'Studio' } }] as const;
    expect(await act(...rename)).toEqual({ acted: false, refused: false });
    asker = 'account-guest';
    expect(await act()).toEqual({ acted: false, refused: true });
    asker = 'account-owner';
    expect(await act()).toEqual({ acted: true, refused: false });
    // Another person's own Session: the turn is theirs, this computer's sign-in isn't.
    asker = 'account-guest';
    Object.assign(session, { ownAccountId: 'account-guest' });
    expect(await act()).toEqual({ acted: false, refused: true });
    // Outside a Session, for example in the person's own editor, nobody is asked.
    vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, '');
    expect(await act()).toEqual({ acted: true, refused: false });
    expect(await act(...rename)).toEqual({ acted: true, refused: false });
    // The Session is gone but its name is still there.
    vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextFile);
    await host.stop();
    expect(await act()).toEqual({ acted: false, refused: true });
  } finally {
    await client.close();
    await standalone.mcp.close();
    await host.stop();
    await session.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

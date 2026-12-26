import { serializeNativeForkSourceV1 } from '@/session/shared/spawnSessionContract';
import type { Metadata } from '@/api/types';
import { once } from 'node:events';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { SESSION_MCP_CONTEXT_FILE_ENV, supportsSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalTransport';
import { startHappyServer, type HappyMcpSessionClient } from '@/mcp/startHappyServer';
import * as persistence from '@/persistence';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { startHappyHeadlessInTmux } from '@/integrations/tmux/startHeadlessSession';
import { handleAttachCommand } from './commands/attach';
import { handleToolsCommand } from './commands/tools';
import { runBackendSessionCliCommand } from './runBackendSessionCliCommand';

// Daemon IPC is outside the Session process. The Session's own server, its socket and the commands are real.
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  readDaemonPluginCatalog: async () => ({ kind: 'available', plugins: [], tools: [] }),
  requestDaemonPluginActionExecution: async () => ({ matched: false }),
}));

// tmux is another program. A window it opens has left the Agent's process tree, so the question comes before it.
vi.mock('@/integrations/tmux', async importOriginal => ({
  ...await importOriginal<typeof import('@/integrations/tmux')>(),
  isTmuxAvailable: async () => { if (!tmux.available) throw new Error(REACHED_SIGN_IN); return true; },
  TmuxUtilities: class {
    static readonly DEFAULT_SESSION_NAME = 'happy';
    executeTmuxCommand = async () => ({ stdout: '' });
    spawnInTmux = async (_command: string[], _options: unknown, environment: Record<string, string>) => {
      tmux.environments.push(environment);
      return { success: true };
    };
  },
}));

const SESSION_ID = 'c777777777777777777777791';
const OTHER_SESSION_ID = 'c777777777777777777777792';
/** The command got as far as this computer's stored sign-in, the first thing it needs to start anything. */
const REACHED_SIGN_IN = vi.hoisted(() => 'reached the stored sign-in');

const tmux = vi.hoisted(() => ({ available: false, environments: [] as Record<string, string>[] }));

type Asker = 'owner' | 'guest' | 'nobody';
let asker: Asker;
let directory: string;
let server: Awaited<ReturnType<typeof startHappyServer>>;
let session: ReturnType<typeof createMutableApiSessionClientFixture<Metadata>>;

function readWitness(): ReturnType<NonNullable<HappyMcpSessionClient['getActiveTurnAdmissionWitness']>> {
  if (asker === 'nobody') return null;
  return { turnId: `turn-${asker}`, inputId: `input-${asker}`, userMessageSeq: 1, userMessageSeqs: [1], callerPermissionMode: 'yolo',
    agentStartCaller: { kind: 'session', sessionId: SESSION_ID, starterDepth: 0, turnDepth: 0 },
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
    actionRequestAttributionV1: { requestRef: `input-${asker}`, requester: { serverId: 'home', accountId: `account-${asker}` },
      persona: { serverId: 'home', sessionId: SESSION_ID }, origin: null } };
}

async function start(...args: string[]): Promise<string> {
  const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await runAddedHostedSession({ environment: {}, workingDirectory: directory, end: () => {} }, () => runBackendSessionCliCommand({
      context: { args: ['claude', ...args], rawArgv: [], terminalRuntime: null },
      backendIdForSessionRuntime: 'claude', agentIdForAccountSettings: 'claude', resolveSessionRuntimePreferences: null,
    }));
    return printed.mock.calls.flat().join('\n');
  } finally { printed.mockRestore(); }
}

const signIn = (accountId: string) => ({ token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
  encryption: null, credentialProvenance: 'stored_session' as const });

const attach = () => handleAttachCommand([OTHER_SESSION_ID]).then(() => 'attached', (error: Error) => error.message);

const COMMANDS = [
  ['a new Agent', () => start('--yolo')],
  ['an earlier conversation', () => start('--resume', 'native-conversation')],
  ['a copy of a conversation', () => start('--native-fork-source-v1', serializeNativeForkSourceV1({
    sessionId: SESSION_ID, providerSessionId: 'native-conversation', cwd: directory,
    target: { turnId: 'source-turn', providerCheckpoint: { providerCursor: 'source-checkpoint' } },
  }))],
  ['an existing Session', () => start('--existing-session', OTHER_SESSION_ID)],
  ['a start that calls itself the daemon\'s', () => start('--started-by', 'daemon')],
  ['a new Agent in a tmux window', () => startHappyHeadlessInTmux(['claude'], { output: 'silent' }).then(() => 'started', (error: Error) => error.message)],
  ['attach', attach],
] as const;

describe.skipIf(!supportsSessionMcpLocalTransport())("a command in the Agent's shell that opens an Agent", () => {
  beforeEach(async () => {
    tmux.available = false;
    tmux.environments.length = 0;
    directory = await mkdtemp(join(tmpdir(), 'happier-agent-start-'));
    session = createMutableApiSessionClientFixture({ sessionId: SESSION_ID, metadata: createTestMetadata() });
    server = await startHappyServer(Object.assign(session, { ownAccountId: 'account-owner', getWorkDepth: () => 0, getActiveTurnAdmissionWitness: readWitness }),
      { localTransport: { agentUid: process.getuid!() }, sessionCredentials: { token: 'session-fixture', encryption: null }, accountSettings: accountSettingsParse({}) });
    // This process is outside the Agent's process tree, so it calls as the holder of the bearer.
    const contextFile = join(directory, 'context.json');
    await writeFile(contextFile, JSON.stringify(server.localContext), { mode: 0o600 });
    vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextFile);
    vi.spyOn(persistence, 'readStoredCredentials').mockRejectedValue(new Error(REACHED_SIGN_IN));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await server.stop();
    await session.close();
    await rm(directory, { recursive: true, force: true });
  });

  it.each(COMMANDS)("refuses %s in a guest's turn before it reads the sign-in", async (_name, run) => {
    asker = 'guest';
    const answer = await run();
    expect(answer).toContain('session.spawn_new');
    expect(answer).not.toContain(REACHED_SIGN_IN);
    expect(persistence.readStoredCredentials).not.toHaveBeenCalled();
  }, 60_000);

  it.each(COMMANDS)("leaves %s alone in the owner's turn of the same Session", async (_name, run) => {
    asker = 'owner';
    expect(await run()).toContain(REACHED_SIGN_IN);
  }, 60_000);

  it('answers for the turn that runs now', async () => {
    const answers: boolean[] = [];
    for (const next of ['guest', 'owner', 'guest', 'nobody'] as const) {
      asker = next;
      answers.push((await start()).includes(REACHED_SIGN_IN));
    }
    expect(answers).toEqual([false, true, false, true]);
  }, 60_000);

  it("leaves the person's own terminal alone while a guest's turn runs", async () => {
    asker = 'guest';
    vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, '');
    expect(await start('--yolo')).toContain(REACHED_SIGN_IN);
    expect(await attach()).toContain(REACHED_SIGN_IN);
  }, 60_000);

  it.each(COMMANDS)("refuses %s in another person's own Session: the sign-in here isn't theirs", async (_name, run) => {
    asker = 'guest';
    Object.assign(session, { ownAccountId: 'account-guest' });
    vi.mocked(persistence.readStoredCredentials).mockResolvedValueOnce(signIn('account-owner'));
    const answer = await run();
    expect(answer).toContain('session.spawn_new');
    expect(answer).not.toContain(REACHED_SIGN_IN);
  }, 60_000);

  it("leaves a Session alone whose own Account is the sign-in here", async () => {
    asker = 'owner';
    vi.mocked(persistence.readStoredCredentials).mockResolvedValueOnce(signIn('account-owner'));
    expect(await start()).toContain(REACHED_SIGN_IN);
  }, 60_000);

  it.each(COMMANDS)("refuses %s when the Session no longer answers", async (_name, run) => {
    asker = 'owner';
    await server.stop();
    const answer = await run();
    expect(answer).toContain("doesn't answer");
    expect(persistence.readStoredCredentials).not.toHaveBeenCalled();
  }, 60_000);

  it.each([
    ['list', ['list', '--session-id', OTHER_SESSION_ID, '--json']],
    ['call', ['call', '--session-id', OTHER_SESSION_ID, '--source', 'notes', '--tool', 'read', '--args-json', '{}', '--json']],
  ])("opens the owner's own MCP servers with tools %s only in the owner's turn", async (_name, args) => {
    // The person's settings and saved keys come next; this Home is the network.
    const openHome = vi.fn(async () => { throw new Error(REACHED_SIGN_IN); });
    const run = async (credentials: ReturnType<typeof signIn> | Readonly<{ token: string; encryption: null; credentialProvenance: 'api_token' }>) => {
      const output = captureStdoutJsonOutput();
      const previousExitCode = process.exitCode;
      try {
        await handleToolsCommand([...args], { readCredentials: async () => credentials, initializeBackendApiContext: openHome });
        return JSON.stringify(output.json());
      } finally { output.restore(); process.exitCode = previousExitCode; }
    };
    asker = 'guest';
    expect(await run(signIn('account-owner'))).toContain('A guest asked for this turn');
    expect(openHome).not.toHaveBeenCalled();
    asker = 'owner';
    await run(signIn('account-owner'));
    expect(openHome).toHaveBeenCalledTimes(1);
    // An API token somebody named is a caller of its own.
    asker = 'guest';
    await run({ token: 'hap_v1_named', encryption: null, credentialProvenance: 'api_token' });
    expect(openHome).toHaveBeenCalledTimes(2);
  }, 60_000);

  it('refuses when a sandbox blocks the way to the Session and leaves 127.0.0.1 open', async () => {
    asker = 'owner';
    const socket = 'socketPath' in server.localContext! ? server.localContext.socketPath : '';
    const loopback = createServer(connection => connection.end('open')).listen(0, '127.0.0.1');
    await once(loopback, 'listening');
    // The file system says what the sandbox would say: no access to the socket.
    await chmod(socket, 0o000);
    try {
      const probe = connect((loopback.address() as AddressInfo).port, '127.0.0.1');
      expect(String((await once(probe, 'data'))[0])).toBe('open');
      expect(await start('--yolo')).toContain("doesn't answer");
    } finally {
      await chmod(socket, 0o600);
      loopback.close();
    }
  }, 60_000);

  it("leaves a tmux window without the name: its process has left the Agent's tree", async () => {
    asker = 'owner';
    tmux.available = true;
    vi.mocked(persistence.readStoredCredentials).mockResolvedValue(signIn('account-owner'));
    expect(await COMMANDS[5][1]()).toBe('started');
    expect(tmux.environments).toHaveLength(1);
    expect(tmux.environments[0]).not.toHaveProperty(SESSION_MCP_CONTEXT_FILE_ENV);
  }, 60_000);
});

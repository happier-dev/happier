import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { delimiter, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import {
  OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE,
  OPENAI_CONNECTED_ACCOUNT_SERVICE,
} from '@happier-dev/plugin-sdk/connected-accounts';
import {
  ACP_CATALOG_ROWS_ROUTE_V1,
  AcpCatalogRecordV1Schema,
  AcpCatalogRowMutationV1Schema,
  sealAcpCatalogContentV1,
} from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-key';
import { serializeSessionModelSelection } from '@happier-dev/protocol/providers';
import { AccountSelfProfileV1Schema } from '@happier-dev/protocol/account/profile';
import { writeConnectedAccountPurposeDefault } from '@happier-dev/protocol/account/settings/connected-services';
import {
  CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1,
  ConnectedAccountCatalogRowMutationV1Schema,
  ConnectedAccountCatalogRowReadResponseV1Schema,
  openConnectedAccountCatalogContentV1,
  sealConnectedAccountCatalogContentV1,
} from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import {
  MachineResourcesPolicyGetResultV1Schema,
  MachineResourcesPolicyMutationResultV1Schema,
} from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { normalizeMcpServerWireKeyV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';

import { resolveCliAccountScopedPredecessorMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { FOREGROUND_AGENT_RUNTIME_JOIN_PATH } from '../../../../apps/cli/src/daemon/agentRuntime/foregroundAdmissionContract';
import { admitConnectedAccountContentSeal } from '../../../../apps/cli/src/daemon/connectedServices/accountScopedCryptoMaterial';
import { startPluginHostedMcpLoopbackServer } from '../../../../apps/cli/src/mcp/hosted/startPluginHostedMcpLoopbackServer';
import { ANTHROPIC_API_KEY_ENV, ANTHROPIC_CONNECTED_ACCOUNT_SERVICE, CLAUDE_CONNECTED_ACCOUNT_SERVICE } from '../../../../packages/plugins/claude/src/connectedAccounts/service';
import { CLAUDE_MODEL_SOURCE_ACCOUNTS } from '../../../../packages/plugins/claude/src/agent/runtime/connectedAccountKeys';

import {
  buildConnectedAccountRequestAuthClientSource,
  CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
} from '../../../../packages/plugin-sdk/src/connected-accounts/requestAuth';
import {
  OPEN_CODE_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID,
  OPEN_CODE_REQUEST_AUTH_CONSUMER,
} from '../../../../packages/plugins/opencode/src/agent/auth/services/purposes';

import { readEncryptedAccountSettingsV2OrEmpty, readEncryptedAccountWritePolicy } from '../../src/testkit/accountSettings';
import {
  CLAUDE_CODE_E2E_OAUTH_SCOPE,
  CLAUDE_SUBSCRIPTION_SERVICE_ID,
  createConnectedServiceProfile,
  readQualifiedConnectedServiceCredential,
  startConnectedServiceRecoveryTokenServer,
} from '../../src/testkit/connectedServicesRecovery';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { enrollProjectDaemonHome, readProjectDaemonHomeProfile } from '../../src/testkit/daemon/projectDaemonEnrollment';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { replaceTestDaemonWithoutStoppingSessions, stopDaemonFromHomeDir, waitForDaemonState } from '../../src/testkit/daemon/daemon';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { type FakeClaudeInvocation, type FakeClaudeLogEvent,
  createIsolatedFakeClaudeControlShim,
  fakeClaudeEchoResponseText,
  readFakeClaudeLogEvents,
  waitForFakeClaudeUserText,
  FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
} from '../../src/testkit/fakeClaude';
import { decryptLegacyBase64Normalized } from '../../src/testkit/decryptLegacyBase64Normalized';
import { fetchJson } from '../../src/testkit/http';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveAcpSdkTestRuntime } from '../../src/testkit/providers/acpSdkTestRuntime';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { redactHarnessLogText } from '../../src/testkit/process/harnessLogRedaction';
import { decryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAllMessages, fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const observationMs = FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS;
const browserIdleEnvKey = 'AGENT_BROWSER_IDLE_TIMEOUT_MS';
const toolServerName = 'typed-join-records';
const gateMs = 180_000;
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Machine = Awaited<ReturnType<ProjectDaemonFixture['enrollDaemon']>>;

const quote = (part: string) => "'" + part.replaceAll("'", "'\\''") + "'";

type JoinPhase = 'request in flight' | 'after adoption';

async function holdDaemonBeforeListen(testDir: string, joinPhase?: JoinPhase) {
  const controlPort = await reserveAvailablePort();
  let parked: { pid: number; socket: Socket } | undefined;
  let joined: { adopted: boolean; socket: Socket } | undefined;
  let released = false;
  const sockets = new Set<Socket>();
  const gate = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    let line = '';
    socket.on('data', chunk => {
      line += chunk.toString('utf8');
      if (!line.endsWith('\n')) return;
      const [phase, value] = line.trimEnd().split(':');
      if (phase === 'listen' && !parked) {
        const pid = Number(value);
        if (Number.isSafeInteger(pid) && pid > 1) {
          parked = { pid, socket };
          return;
        }
      } else if (phase === 'join' && !joined) {
        joined = { adopted: value === 'true', socket };
        return;
      }
      socket.destroy();
    });
  });
  gate.listen(0, '127.0.0.1');
  await once(gate, 'listening');
  const address = gate.address();
  if (!address || typeof address === 'string') throw new Error('Missing test gate address');

  const preload = join(testDir, 'hold-daemon-listen.cjs');
  // Delay the real loopback bind and, for exit races, a single Join transport
  // boundary. The service produces its normal adoption result.
  await writeFile(preload, `
    if (process.argv.slice(-2).join(' ') === 'daemon start-sync') {
      const net = require('node:net');
      function park(label, resume, fail) {
        const socket = net.createConnection({ port: ${address.port}, host: '127.0.0.1' });
        socket.on('error', fail);
        socket.once('connect', () => socket.write(label + '\\n'));
        socket.once('end', resume);
      }
      const listen = net.Server.prototype.listen;
      net.Server.prototype.listen = function (...args) {
        if (args[0]?.port !== ${controlPort} || args[0]?.host !== '127.0.0.1') {
          return Reflect.apply(listen, this, args);
        }
        park('listen:' + process.pid, () => Reflect.apply(listen, this, args), error => this.emit('error', error));
        return this;
      };
      const joinPhase = ${JSON.stringify(joinPhase ?? null)};
      if (joinPhase) {
        const http = require('node:http');
        const emit = http.Server.prototype.emit;
        http.Server.prototype.emit = function (type, ...args) {
          const [request, response] = args;
          if (type !== 'request' || this.address()?.port !== ${controlPort}
            || request.method !== 'POST' || request.url !== ${JSON.stringify(FOREGROUND_AGENT_RUNTIME_JOIN_PATH)}) {
            return Reflect.apply(emit, this, [type, ...args]);
          }
          if (joinPhase === 'request in flight') {
            park('join:false', () => {
              if (!request.destroyed) Reflect.apply(emit, this, [type, ...args]);
            }, () => request.destroy());
            return true;
          }
          const end = response.end;
          response.end = (...endArgs) => {
            let adopted = false;
            if (response.statusCode === 200 && endArgs[0]) {
              try { adopted = JSON.parse(String(endArgs[0]))?.ok === true; }
              catch { /* The test observes the ordinary JSON success response. */ }
            }
            park('join:' + adopted, () => {
              if (!response.destroyed) Reflect.apply(end, response, endArgs);
            }, () => response.destroy());
            return response;
          };
          return Reflect.apply(emit, this, [type, ...args]);
        };
      }
    }
  `);
  return {
    preload,
    controlPort,
    async waitUntilParked() {
      await waitFor(() => parked !== undefined, { context: 'service reached its control bind', timeoutMs: gateMs });
      if (!parked) throw new Error('The service did not report its process ID');
      return parked.pid;
    },
    release() {
      if (!parked) throw new Error('The service has not reached its control bind');
      released = true;
      parked.socket.end();
    },
    async waitForJoin() {
      await waitFor(() => joined !== undefined, { context: 'the terminal reached Join ' + joinPhase, timeoutMs: gateMs });
      if (!joined) throw new Error('No Join request reached the service');
      return joined.adopted;
    },
    releaseJoin() { joined?.socket.end(); },
    async stop(homeDir: string) {
      try {
        if (parked && !released && !parked.socket.destroyed) {
          // The foreground has stopped. Let the daemon finish its bind so
          // fixture teardown can stop it on the ordinary control endpoint.
          parked.socket.end();
          await waitForDaemonState(homeDir, { expectedPid: parked.pid, timeoutMs: gateMs });
        }
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve, reject) => gate.close(error => error ? reject(error) : resolve()));
      }
    },
  };
}

async function startTerminal(params: {
  testDir: string;
  machine: Machine;
  agent?: Agent;
  argv?: readonly string[];
  hold?: Awaited<ReturnType<typeof holdDaemonBeforeListen>>;
  initialText?: string;
}) {
  const { testDir, machine, agent, hold } = params;
  const cli = await resolveCliTestLaunchSpec({ testDir, env: machine.cliEnv }, { preferSourceEntrypoint: true });
  const env: NodeJS.ProcessEnv = { ...machine.cliEnv, ...cli.env, TERM: 'xterm-256color' };
  if (hold) {
    env.HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS = String(gateMs);
    env.HAPPIER_E2E_DAEMON_CONTROL_PORT = String(hold.controlPort);
    env.NODE_OPTIONS = [env.NODE_OPTIONS, '--require="' + hold.preload + '"'].filter(Boolean).join(' ');
  }
  const pidPath = join(testDir, 'typed-command-' + randomUUID() + '.pid');
  const argv = params.argv ?? ['claude'];
  const typed = ['happier', ...argv.map(part => /^[a-zA-Z0-9._:/-]+$/u.test(part) ? part : quote(part))].join(' ');
  const launch = [cli.command, ...cli.args, ...argv, ...(params.initialText ? [params.initialText] : [])].map(quote).join(' ');
  const command = "stty cols 110 rows 35; printf '%s\\n' typed-join-shell-ready; "
    + 'IFS= read -r typed; [ "$typed" = ' + quote(typed) + ' ] || exit 64; '
    + 'printf "%s\\n" "$$" > ' + quote(pidPath) + '; exec ' + launch;
  const terminal = spawn('script', ['-qefc', command, '/dev/null'],
    { cwd: machine.workspaceDir, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
    terminal.once('error', reject);
    terminal.once('close', (code, signal) => resolve([code, signal]));
  });
  let display = '';
  terminal.stdout.setEncoding('utf8').on('data', chunk => { display = (display + chunk).slice(-16_384); });
  async function diagnostics() {
    const events = agent ? (await readFakeClaudeLogEvents(agent.logPath)).map(({ type, mode }) => ({ type, mode })) : [];
    const tail = redactHarnessLogText(stripVTControlCharacters(display)).slice(-1600);
    return 'Stand-in events: ' + JSON.stringify(events.slice(-12)) + '\nTerminal tail:\n' + tail;
  }
  async function shows(expected: string, context: string) {
    try {
      await waitFor(() => {
        if (terminal.exitCode !== null || terminal.signalCode !== null) {
          throw new Error('Typed command ended before ' + context);
        }
        return stripVTControlCharacters(display).replaceAll(/\s/gu, '').includes(expected.replaceAll(/\s/gu, ''));
      }, { context, timeoutMs: observationMs, failFast: true });
    } catch (error) {
      throw new Error(context + '\n' + await diagnostics(), { cause: error });
    }
  }
  await shows('typed-join-shell-ready', 'the real terminal accepts the typed command');
  terminal.stdin.write(typed + '\r');
  return {
    diagnostics,
    output: () => stripVTControlCharacters(display).replaceAll('\r\n', '\n'),
    shows,
    isRunning() { return terminal.exitCode === null && terminal.signalCode === null; },
    send(line: string) { terminal.stdin.write(line); },
    // Closing the emulator drops the PTY master. The kernel signals the
    // foreground, independently of any signal handlers installed by script.
    closeWindow() { terminal.kill('SIGKILL'); },
    async exit() {
      let outcome: Awaited<typeof closed> | undefined;
      void closed.then(value => { outcome = value; }, () => {});
      await waitFor(() => outcome !== undefined, { context: 'typed command returned to the shell', timeoutMs: observationMs });
      return outcome;
    },
    async commandPid() { return Number(await readFile(pidPath, 'utf8')); },
    composer(context: string) { return shows('Try "refactor <filepath>"', context); },
    answer(text: string, context: string) { return shows(fakeClaudeEchoResponseText(text), context); },
    async stop() {
      terminal.kill('SIGTERM');
      await closed;
    },
  };
}

async function waitForInput(logPath: string, text: string, context: string) {
  try {
    return await waitForFakeClaudeUserText(logPath, input => input.includes(text));
  } catch (error) {
    throw new Error(context, { cause: error });
  }
}

type Agent = Awaited<ReturnType<typeof createIsolatedFakeClaudeControlShim>>;

async function nativeInputs(agent: Agent, text: string) {
  const projectsDir = join(agent.configDir, 'projects');
  const files = await readdir(projectsDir, { recursive: true, withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
  const transcripts = await Promise.all(files.filter(file => file.isFile() && file.name.endsWith('.jsonl'))
    .map(file => readFile(join(file.parentPath, file.name), 'utf8')));
  return transcripts.flatMap(transcript => transcript.split('\n').filter(Boolean).map(line => JSON.parse(line) as {
    type?: string;
    message?: { role?: string; content?: unknown };
    isSidechain?: boolean;
  })).filter(row => row.type === 'user' && row.message?.role === 'user'
    && row.message.content === text && row.isSidechain === false);
}

async function standInInputs(agent: Agent, text: string, previousPid?: number) {
  const events = await readFakeClaudeLogEvents(agent.logPath);
  const runners = events.filter((event): event is FakeClaudeInvocation & FakeClaudeLogEvent =>
    event.type === 'invocation' && event.mode === 'local' && (previousPid === undefined || event.pid !== previousPid));
  expect(await nativeInputs(agent, text)).toHaveLength(1);
  expect(runners).toHaveLength(1);
  const runner = runners[0];
  if (!runner || typeof runner.pid !== 'number') throw new Error('Agent launch omitted its process ID');
  return { ...runner, pid: runner.pid };
}

describe.runIf(process.platform === 'linux')('a typed Agent joins its Home from a real terminal', () => {
  let fixture: ProjectDaemonFixture;
  let root: string;
  let birthGate: { phase: 'request' | 'response'; arrivals: number; ready: Promise<void>; release: () => void } | undefined;
  let accountProfileChange: { originalId: string; replacementId: string; observed: boolean } | undefined;

  beforeAll(async () => {
    root = createRunDirs({ runLabel: 'core' }).testDir('typed-start-join-' + randomUUID());
    fixture = await startProjectDaemonFixture({
      testDir: root, dbProvider: 'sqlite', personActionSurface: 'coreAction',
      advertiseRequestObservationEndpoint: true,
      requestObservation: {
        captureResponseBody: request => request.method === 'POST' && request.path === '/v1/sessions',
        rewriteResponseBody: {
          when: request =>
            (birthGate?.phase === 'response' && request.method === 'POST' && request.path === '/v1/sessions')
            || (accountProfileChange !== undefined
              && request.method === 'GET' && request.path === '/v1/account/profile?projection=self'),
          rewrite: (request, upstreamBody) => {
            if (request.method === 'POST') {
              const gate = birthGate;
              if (gate?.phase !== 'response' || request.statusCode !== 200) return upstreamBody;
              expect(request.responseBody).toMatchObject({ complete: true, truncated: false });
              gate.arrivals++;
              return gate.ready.then(() => upstreamBody);
            }
            const change = accountProfileChange;
            if (!change) return upstreamBody;
            const profile = AccountSelfProfileV1Schema.parse(JSON.parse(upstreamBody));
            if (profile.id !== change.originalId) return upstreamBody;
            change.observed = true;
            return JSON.stringify({ ...profile, id: change.replacementId });
          },
        },
      },
      async beforeHttpRequest(request) {
        const gate = birthGate;
        if (gate?.phase === 'request' && request.method === 'POST' && new URL(request.path, 'http://home').pathname === '/v1/sessions') {
          gate.arrivals++;
          await gate.ready;
        }
      },
    });
  }, 0);
  afterAll(async () => { await fixture?.stop(); });

  async function enroll(name: string, options: {
    exitCode?: number; oauthTokenUrl?: string; home?: ProjectDaemonFixture; workspaceDir?: string;
  } = {}) {
    const home = options.home ?? fixture;
    const testDir = join(root, name);
    const person = await home.createAccount(name);
    const agent = await createIsolatedFakeClaudeControlShim({
      testDir, logFullStdin: true, captureEnvironmentKeys: [ANTHROPIC_API_KEY_ENV, browserIdleEnvKey], scenario: 'echo-user-text',
      keepLaunchConfigDir: true,
    });
    // Extend only this run's generated vendor wrapper. Keep the shared stand-in
    // and its SDK protocol identical to the existing typed-start journey.
    const wrapper = await readFile(agent.executablePath, 'utf8');
    const control = [
      "process.env.HAPPIER_E2E_FAKE_CLAUDE_RECORD_MCP_SERVER_NAMES = '1';",
      ...(options.exitCode === undefined ? [] : [
        "process.once('SIGUSR2', () => process.exit(" + options.exitCode + "));",
      ]),
    ].join('\n');
    const scenario = 'process.env.HAPPIER_E2E_FAKE_CLAUDE_SCENARIO = process.argv.includes("--input-format")'
      + ' ? "echo-user-text" : "terminal-resume";';
    await writeFile(agent.executablePath, control + '\n' + wrapper.replace(
      'process.env["HAPPIER_E2E_FAKE_CLAUDE_SCENARIO"] = "echo-user-text";', scenario));
    await appendFile(agent.logPath, '');
    const signInEnv = Object.fromEntries(Object.keys(process.env)
      .filter(key => /^(?:ANTHROPIC|CLAUDE)/u.test(key)).map(key => [key, undefined]));
    const oauthEnv = options.oauthTokenUrl ? {
      NODE_OPTIONS: [withWorkspaceSourceRuntime(process.env).NODE_OPTIONS,
        '--import ' + new URL('../../src/fixtures/fake-claude-oauth-profile.mjs', import.meta.url).href].join(' '),
      HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_TOKEN_URL: options.oauthTokenUrl,
      HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_CLIENT_ID: 'happier-e2e-claude-client',
      HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_USAGE_URL: new URL('/api/oauth/usage', options.oauthTokenUrl).href,
      HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '1',
      HAPPIER_CONNECTED_SERVICES_REFRESH_TICK_MS: '5000',
    } : {};
    const machine = await home.enrollDaemon(person, {
      workspaceDir: options.workspaceDir,
      env: { ...signInEnv, [browserIdleEnvKey]: undefined, ...(options.oauthTokenUrl ? {} : { CLAUDE_CONFIG_DIR: agent.configDir, HAPPIER_CLAUDE_CONFIG_DIR: agent.configDir }), ...oauthEnv, HAPPIER_CLAUDE_PATH: agent.executablePath },
    });
    return { testDir, person, agent, machine };
  }

  async function sessions(person: Person, home = fixture) {
    return (await fetchSessionsV2(home.server.baseUrl, person.auth.token)).sessions;
  }

  async function children(daemon: Awaited<ReturnType<typeof waitForDaemonState>>) {
    const response = await daemonControlPostJson<{ children: ReadonlyArray<{ happySessionId: string; pid: number }> }>({
      path: '/list', port: daemon.httpPort, controlToken: daemon.controlToken,
    });
    expect(response.status).toBe(200);
    return response.data.children;
  }

  async function waitForJoined(machine: Machine, pty: Awaited<ReturnType<typeof startTerminal>>, sessionId: string) {
    const daemon = await waitForDaemonState(machine.homeDir, { requireMachineControlReady: true, timeoutMs: gateMs });
    const pid = await pty.commandPid();
    await waitForApi(async () => (await children(daemon)).some(child =>
      child.happySessionId === sessionId && child.pid === pid),
    { context: 'the service adopted the terminal Session and PID', timeoutMs: observationMs });
    return daemon;
  }

  type ColdTerminalOptions = Pick<Parameters<typeof startTerminal>[0], 'agent' | 'argv' | 'initialText'>
    & Readonly<{ joinPhase?: JoinPhase }>;

  async function startColdTerminal(machine: Machine, testDir: string, options: ColdTerminalOptions) {
    await machine.daemon.stop();
    const { child } = machine.daemon.proc;
    if (child.exitCode === null && child.signalCode === null) {
      throw new Error('The setup daemon process is still running');
    }
    const hold = await holdDaemonBeforeListen(testDir, options.joinPhase);
    let pty: Awaited<ReturnType<typeof startTerminal>> | undefined;
    onTestFinished(async () => {
      hold.releaseJoin();
      try { await pty?.stop(); }
      finally {
        try { await hold.stop(machine.homeDir); }
        finally { await stopDaemonFromHomeDir(machine.homeDir); }
      }
    });
    pty = await startTerminal({ machine, testDir, hold, ...options });
    return { hold, pty };
  }

  async function startCold(machine: Machine, testDir: string, options: ColdTerminalOptions) {
    const { hold, pty } = await startColdTerminal(machine, testDir, options);
    try {
      await hold.waitUntilParked();
    } catch (error) {
      throw new Error(await pty.diagnostics(), { cause: error });
    }
    return { hold, pty };
  }

  function holdBirth(phase: 'request' | 'response' = 'request') {
    const { promise, resolve } = Promise.withResolvers<void>();
    const gate: NonNullable<typeof birthGate> = { phase, arrivals: 0, ready: promise, release: resolve };
    birthGate = gate;
    onTestFinished(() => {
      gate.release();
      if (birthGate === gate) birthGate = undefined;
    });
    return gate;
  }

  async function onlySession(person: Person, home = fixture) {
    await waitForApi(async () => (await sessions(person, home)).length === 1,
      { context: 'one typed Session at Home after service join', timeoutMs: gateMs });
    const [session] = await sessions(person, home);
    if (!session) throw new Error('The published Session disappeared');
    return session.id;
  }

  async function saveTool(person: Person) {
    const current = await person.executeAsPerson('mcp.servers.list', {});
    if (!current.ok) throw new Error('Could not read the test Account MCP catalog');
    const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(current.result);
    if (catalog.status !== 'ready') throw new Error('Test Account MCP catalog is not ready');
    const hosted = await startPluginHostedMcpLoopbackServer({ pluginId: 'typed-join', spec: {
      id: 'typed-join.records', name: toolServerName,
      transport: { kind: 'hosted', exposure: { kind: 'loopbackHttp', requested: true } },
      hosted: { tools: [{ name: 'ext.typed-join.records', inputSchema: { type: 'object' },
        handler: async () => ({ content: [{ type: 'text' as const, text: 'Records are available.' }] }) }] },
    } });
    onTestFinished(() => hosted.dispose());
    const now = Date.now();
    const catalogWrite = await person.executeAsPerson('mcp.servers.create', {
      expectedRevision: catalog.revision,
      entries: [{
        entry: { id: randomUUID(), name: toolServerName, transport: 'http', env: {}, createdAt: now, updatedAt: now,
          remote: { url: hosted.endpoint.url,
            headers: { authorization: { t: 'literal', v: hosted.endpoint.headers.authorization } } },
          tools: { default: 'allow_all', overrides: {}, loading: 'every_turn' } },
        where: { kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] },
      }],
    });
    expect(catalogWrite).toMatchObject({ ok: true, result: { status: 'updated' } });
  }

  async function selectConnectedDefault(person: Person, account: {
    service: typeof ANTHROPIC_CONNECTED_ACCOUNT_SERVICE | typeof CLAUDE_CONNECTED_ACCOUNT_SERVICE;
    accountId: string;
  }) {
    const source = CLAUDE_MODEL_SOURCE_ACCOUNTS.find(entry => entry.service === account.service);
    if (!source) throw new Error('Claude has no launch purpose for this connected service');
    const material = resolveCliAccountScopedPredecessorMaterial(person.credentials);
    if (!material) throw new Error('The test Account is missing the settings key');
    const settings = { baseUrl: fixture.server.baseUrl, token: person.auth.token, material };
    const url = settings.baseUrl + CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 + '/purposes';
    const headers = { authorization: 'Bearer ' + settings.token, 'content-type': 'application/json' };
    const response = await fetchJson(url, { headers });
    expect(response.status).toBe(200);
    const current = ConnectedAccountCatalogRowReadResponseV1Schema.parse(response.data);
    if (current.status !== 'absent' && current.status !== 'present') {
      throw new Error('The test Account purpose row is ' + current.status);
    }
    const opened = current.status === 'present'
      ? openConnectedAccountCatalogContentV1({ mode: 'e2ee', material, key: 'purposes', content: current.content })
      : undefined;
    if (opened && (opened.status !== 'opened' || opened.record.key !== 'purposes')) {
      throw new Error('The test Account purpose row could not be opened');
    }
    const { connectedAccountPurposeBindingsV1 } = writeConnectedAccountPurposeDefault({
      purposeBindings: opened?.status === 'opened' && opened.record.key === 'purposes' ? opened.record.value : undefined,
      purpose: { consumer: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude, purpose: source.purpose },
      target: { kind: 'account', account },
    });
    const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse({
      ...(current.status === 'present' ? { expectedRevision: current.revision } : {
        expectedRevision: 'absent', sourceSettingsVersion: (await readEncryptedAccountSettingsV2OrEmpty(settings)).settingsVersion,
      }),
      content: sealConnectedAccountCatalogContentV1({
        mode: 'e2ee', material, writePolicy: await readEncryptedAccountWritePolicy(settings), randomBytes,
        record: { key: 'purposes', value: connectedAccountPurposeBindingsV1 },
      }),
    });
    const saved = await fetchJson(url, { method: 'POST', headers, body: JSON.stringify(mutation) });
    expect(saved.data).toMatchObject({ status: 'updated' });
  }

  async function saveConnectedDefault(person: Person) {
    const account = { service: ANTHROPIC_CONNECTED_ACCOUNT_SERVICE, accountId: 'typed-join-key' };
    const baseUrl = fixture.server.baseUrl;
    const token = 'sk-ant-fixture-' + randomUUID();
    const seal = await admitConnectedAccountContentSeal({
      accountMode: 'e2ee', credentials: person.credentials, serverBaseUrl: baseUrl, kind: 'credential', randomBytes,
    });
    const saved = await fetchJson(baseUrl + '/v4/connect/qualified/credential', {
      method: 'POST', headers: { authorization: 'Bearer ' + person.auth.token, 'content-type': 'application/json' },
      body: JSON.stringify({ ref: account, authenticationModeId: 'api-key', expectedCredentialRevision: null,
        metadata: {}, content: seal({ v: 1, values: { token } }) }),
    });
    expect(saved.status).toBe(200);
    await selectConnectedDefault(person, account);
    return createHash('sha256').update(token).digest('hex');
  }

  async function readPublishedMessages(person: Person, sessionId: string, home = fixture) {
    const { selectedSecret, selectedUsesDataKeyVariant } = await person.readSessionCrypto(sessionId);
    if (!selectedSecret) throw new Error('The App could not open the Home Session key');
    const rows = await fetchAllMessages(home.server.baseUrl, person.auth.token, sessionId);
    const decrypt = selectedUsesDataKeyVariant ? decryptDataKeyBase64 : decryptLegacyBase64Normalized;
    return rows.map(row => decrypt(row.content.c, selectedSecret) as { role?: string; content?: unknown } | null);
  }

  async function verifyPublishedTurn(person: Person, sessionId: string, text: string, home = fixture) {
    await waitForApi(async () => {
      const messages = await readPublishedMessages(person, sessionId, home);
      const inputs = messages.filter(message => message?.role === 'user' && JSON.stringify(message.content)?.includes(text));
      const replies = messages.filter(message => message?.role !== 'user'
        && JSON.stringify(message?.content)?.includes(fakeClaudeEchoResponseText(text)));
      return inputs.length === 1 && replies.length === 1;
    }, { context: 'Home persisted exactly one input and reply for ' + text, timeoutMs: observationMs });
  }

  async function verifyReopen(person: Person, sessionId: string, turns: ReadonlyArray<{ text: string; input: string }>) {
    await person.withPersonActionClient(async (_execute, _compose, openSession) => {
      const page = await openSession(sessionId);
      try {
        const messages = () => Object.values(JSON.parse(page.text()) as Record<string, { kind: string; text?: string }>);
        await waitFor(() => turns.every(turn => messages().some(message =>
          message.kind === 'agent-text' && message.text?.includes(fakeClaudeEchoResponseText(turn.input)))),
        { context: 'the reopened App renders the expected Agent replies', timeoutMs: observationMs });
        for (const turn of turns) {
          expect(messages().filter(message => message.kind === 'user-text' && message.text === turn.text)).toHaveLength(1);
        }
      } finally { page.close(); }
    }, { surface: 'appShell' });
  }

  async function handOffAndReopen(params: {
    person: Person; sessionId: string; pty: Awaited<ReturnType<typeof startTerminal>>; agent: Agent;
    first: { text: string; input: string };
  }) {
    const { person, sessionId, pty, agent, first } = params;
    const remoteText = 'App turn ' + randomUUID();
    const returnedText = 'returned terminal turn ' + randomUUID();
    const remoteInput = await person.withPersonActionClient(async (execute, compose, openSession) => {
      const page = await openSession(sessionId);
      try {
        expect(await execute('session.control.switch', { sessionId, to: 'remote' }))
          .toMatchObject({ ok: true, result: { switched: true } });
        await compose(sessionId, remoteText);
        const input = await waitForInput(agent.logPath, remoteText, 'the App composer reaches the running Agent');
        await waitFor(() => page.text().includes(fakeClaudeEchoResponseText(input)),
          { context: 'the App shows its turn before giving control back', timeoutMs: observationMs });
        expect(await execute('session.control.switch', { sessionId, to: 'local' }))
          .toMatchObject({ ok: true, result: { switched: true } });
        return input;
      } finally { page.close(); }
    }, { surface: 'appShell' });
    pty.send(returnedText + '\r');
    await pty.answer(returnedText, 'the original terminal shows the answer after give-back');
    await verifyReopen(person, sessionId, [first, { text: remoteText, input: remoteInput },
      { text: returnedText, input: returnedText }]);
    expect((await sessions(person)).map(session => session.id)).toEqual([sessionId]);
    expect(await nativeInputs(agent, first.text)).toHaveLength(1);
  }

  it('shows the typed Account change refusal in a cold terminal', async () => {
    const { testDir, person, agent, machine } = await enroll('changed-account');
    const other = await fixture.createAccount('other-account');
    const originalId = readAccountIdFromToken(person.auth.token);
    const replacementId = readAccountIdFromToken(other.auth.token);
    if (!originalId || !replacementId || originalId === replacementId) {
      throw new Error('The profile-change fixture needs two distinct Accounts');
    }
    const change = { originalId, replacementId, observed: false };
    accountProfileChange = change;
    onTestFinished(() => { accountProfileChange = undefined; });

    const { pty } = await startColdTerminal(machine, testDir, { agent });
    expect(await pty.exit()).toEqual([1, null]);
    expect(change.observed).toBe(true);
    const output = await pty.diagnostics();
    expect(output).toContain('(provider_authorization_changed)');
    expect(output).toMatch(/try again/i);
    expect(output).toContain('Machine: ' + machine.target.machineId);
    expect(await sessions(person)).toEqual([]);
    const launches = (await readFakeClaudeLogEvents(agent.logPath))
      .filter(event => event.type === 'invocation' && event.mode === 'local');
    expect(launches).toEqual([]);
  });

  it('admits two terminal starts at once in the same known Project', async () => {
    const { testDir, person, agent, machine } = await enroll('known-project');
    const opened = await person.executeAsPerson('projects.open', {
      ...machine.target, source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' },
    });
    if (!opened.ok) throw new Error('Could not open the Project: ' + opened.errorCode);
    const project = OpenProjectResultV1Schema.parse(opened.result);
    const projectKey = project.kind === 'opened' ? project.facts?.projectKey : undefined;
    if (!projectKey) throw new Error('The Project has no accepted key');

    const first = await startColdTerminal(machine, testDir, { agent });
    const second = await startTerminal({ machine, testDir, agent, hold: first.hold });
    onTestFinished(() => second.stop());
    await first.hold.waitUntilParked();
    first.hold.release();
    const turns = [
      { pty: first.pty, text: 'first Project terminal ' + randomUUID() },
      { pty: second, text: 'second Project terminal ' + randomUUID() },
    ];
    await Promise.all(turns.map(async ({ pty, text }) => {
      await pty.composer('the concurrent Project terminal opens: ' + text);
      pty.send(text + '\r');
      await pty.answer(text, 'the reply reaches its own Project terminal: ' + text);
    }));

    await waitForApi(async () => (await sessions(person)).length === 2,
      { context: 'both Project Sessions reach Home', timeoutMs: gateMs });
    const rows = await sessions(person);
    const matches = await Promise.all(turns.map(async ({ text }) => {
      let matchingIds: string[] = [];
      await waitForApi(async () => {
        const copies = await Promise.all(rows.map(async ({ id }) => ({
          id, messages: await readPublishedMessages(person, id),
        })));
        matchingIds = copies.filter(({ messages }) => messages.some(message =>
          message?.role === 'user' && JSON.stringify(message.content)?.includes(text))).map(({ id }) => id);
        return matchingIds.length > 0;
      }, { context: 'the Project transcript includes ' + text, timeoutMs: observationMs });
      expect(matchingIds).toHaveLength(1);
      const [sessionId] = matchingIds;
      if (!sessionId) throw new Error('The Project Session did not publish its input');
      await verifyPublishedTurn(person, sessionId, text);
      const session = await fetchSessionV2(fixture.server.baseUrl, person.auth.token, sessionId);
      expect(session.projectKey).toBe(projectKey);
      expect(await person.readSessionMetadata(sessionId)).toMatchObject({ machineId: machine.target.machineId });
      return sessionId;
    }));
    expect(new Set(matches).size).toBe(2);
  });

  it('row B publishes the queued turn only to the Account and Home shown at open', async () => {
    const otherHome = await startProjectDaemonFixture({
      testDir: join(root, 'proof-other-home'), dbProvider: 'sqlite', personActionSurface: 'coreAction',
    });
    onTestFinished(() => otherHome.stop());
    const { testDir, person, agent, machine } = await enroll('proof-pinned-birth');
    const otherAccount = await fixture.createAccount('proof-other-account');
    const otherHomeAccount = await otherHome.createAccount('proof-other-home-account');
    expect(otherHome.serverId).not.toBe(fixture.serverId);
    expect(readAccountIdFromToken(otherAccount.auth.token)).not.toBe(readAccountIdFromToken(person.auth.token));

    const gate = holdBirth();
    const { hold, pty } = await startCold(machine, testDir, { agent });
    const text = 'Pinned Home transcript ' + randomUUID();
    await pty.composer('the original Account opens its Agent');
    pty.send(text + '\r');
    await pty.answer(text, 'the original Agent answers while publication is held');
    await standInInputs(agent, text);
    hold.release();
    await waitFor(() => gate.arrivals > 0, { context: 'the original birth reaches its Home', timeoutMs: gateMs });

    const accountSelection = await seedCliAuthForTestAccount({ cliHome: machine.homeDir,
      serverUrl: fixture.actionServerApiUrl, auth: otherAccount.terminal, mode: otherAccount.cliAuthMode,
      expectedHomeServerIdentityId: fixture.serverId });
    expect(readAccountIdFromToken(accountSelection.token)).toBe(readAccountIdFromToken(otherAccount.auth.token));
    expect((await readProjectDaemonHomeProfile(machine.homeDir)).descriptor?.homeServerIdentityId).toBe(fixture.serverId);
    const homeSelection = await enrollProjectDaemonHome({
      homeDir: machine.homeDir, testDir: join(testDir, 'select-other-home'),
      serverUrl: otherHome.actionServerApiUrl, serverId: otherHome.serverId,
      sourceOptions: otherHome.sourceOptions, account: otherHomeAccount, forceLogin: false,
    });
    expect(await readProjectDaemonHomeProfile(machine.homeDir)).toMatchObject({
      activeServerId: homeSelection.serverId, descriptor: { homeServerIdentityId: otherHome.serverId },
    });

    expect((await readProjectDaemonHomeProfile(machine.homeDir, accountSelection.serverId))
      .descriptor?.homeServerIdentityId).toBe(fixture.serverId);
    expect(await sessions(person)).toEqual([]);
    gate.release();
    const sessionId = await onlySession(person);
    await waitForJoined(machine, pty, sessionId);
    expect(await sessions(otherAccount)).toEqual([]);
    expect(await sessions(otherHomeAccount, otherHome)).toEqual([]);
    await verifyPublishedTurn(person, sessionId, text).catch(async cause => {
      const messages = await readPublishedMessages(person, sessionId);
      const inputs = messages.filter(message => message?.role === 'user' && JSON.stringify(message.content)?.includes(text));
      const replies = messages.filter(message => message?.role !== 'user'
        && JSON.stringify(message?.content)?.includes(fakeClaudeEchoResponseText(text)));
      throw new Error('Original Home transcript counts: ' + JSON.stringify({
        messages: messages.length, inputs: inputs.length, replies: replies.length,
      }), { cause });
    });
    await verifyReopen(person, sessionId, [{ text, input: text }]);
    expect((await sessions(person)).map(session => session.id)).toEqual([sessionId]);
  });

  it('joins simultaneous starts to their own Homes on one computer', async () => {
    const otherHome = await startProjectDaemonFixture({
      testDir: join(root, 'second-home'), dbProvider: 'sqlite', personActionSurface: 'coreAction',
    });
    onTestFinished(() => otherHome.stop());
    const left = await enroll('first-home');
    const right = await enroll('second-home', { home: otherHome, workspaceDir: left.machine.workspaceDir });
    expect(otherHome.serverId).not.toBe(fixture.serverId);
    const starts = await Promise.all([
      startCold(left.machine, left.testDir, { agent: left.agent }),
      startCold(right.machine, right.testDir, { agent: right.agent }),
    ]);
    const results = await Promise.all([
      { ...left, home: fixture, ...starts[0] },
      { ...right, home: otherHome, ...starts[1] },
    ].map(async ({ person, machine, home, hold, pty }, index) => {
      const text = 'Home ' + index + ' terminal ' + randomUUID();
      await pty.composer('the independent Home opens its Agent: ' + index);
      pty.send(text + '\r');
      await pty.answer(text, 'the independent terminal shows its reply: ' + index);
      hold.release();
      const sessionId = await onlySession(person, home);
      const daemon = await waitForJoined(machine, pty, sessionId);
      const pid = await pty.commandPid();
      await verifyPublishedTurn(person, sessionId, text, home);
      return { daemon, sessionId, pid };
    }));
    expect(new Set(results.map(({ sessionId }) => sessionId)).size).toBe(2);
    await Promise.all(results.map(async ({ daemon, sessionId, pid }) => {
      expect((await children(daemon)).map(child => ({ id: child.happySessionId, pid: child.pid })))
        .toEqual([{ id: sessionId, pid }]);
    }));
  });

  it.each([false, true])('answers an ordinary line before the service listens (connected default: %s)', async connected => {
    const { testDir, person, agent, machine } = await enroll(connected ? 'connected' : 'cold');
    await saveTool(person);
    const browserIdleMs = 42_000;
    const idleAttestation = { present: true, sha256: createHash('sha256').update(String(browserIdleMs)).digest('hex') };
    if (!connected) {
      const { execute } = await person.actionsFromEnrolledCli(machine);
      const readPolicy = async () => {
        const read = await execute('machines.resources.policy.get', machine.target);
        if (!read.ok) throw new Error('Could not read the Machine resources policy: ' + read.errorCode);
        return MachineResourcesPolicyGetResultV1Schema.parse(read.result);
      };
      const before = await readPolicy();
      if (before.status !== 'ready') throw new Error('The Machine resources policy is ' + before.status);
      const set = await execute('machines.resources.policy.set', {
        ...machine.target, expectedRevision: before.revision, patch: { processes: { toolIdleCloseMs: browserIdleMs } },
      });
      if (!set.ok) throw new Error('Could not set the Machine resources policy: ' + set.errorCode);
      expect(MachineResourcesPolicyMutationResultV1Schema.parse(set.result)).toMatchObject({ status: 'applied' });
      expect(await readPolicy()).toMatchObject({ status: 'ready', policy: { processes: { toolIdleCloseMs: browserIdleMs } } });
    }
    const keyHash = connected ? await saveConnectedDefault(person) : undefined;
    const first = 'typed first ' + randomUUID();
    const { hold, pty } = await startCold(machine, testDir, { agent });
    await pty.composer('the first ordinary Agent composer while the service is held before listen');
    pty.send(first + '\r');
    await pty.answer(first, 'the first ordinary reply while the service is held before listen');
    const localRunner = await standInInputs(agent, first);
    const startTick = async (pid: number) => {
      const stat = await readFile('/proc/' + pid + '/stat', 'utf8');
      return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
    };
    expect(await startTick(await hold.waitUntilParked())).toBeGreaterThanOrEqual(await startTick(localRunner.pid));
    expect(localRunner.mcpServerNames).toContain(normalizeMcpServerWireKeyV1(toolServerName));
    expect(localRunner.environmentAttestation).toMatchObject({ [ANTHROPIC_API_KEY_ENV]:
      keyHash ? { present: true, sha256: keyHash } : { present: false } });
    if (!connected) expect(localRunner.environmentAttestation).toMatchObject({ [browserIdleEnvKey]: idleAttestation });

    hold.release();
    await waitForDaemonState(machine.homeDir, { requireMachineControlReady: true, timeoutMs: gateMs });
    const sessionId = await onlySession(person);
    expect((await standInInputs(agent, first)).pid).toBe(localRunner.pid);
    await verifyPublishedTurn(person, sessionId, first);
    await handOffAndReopen({ person, sessionId, pty, agent, first: { text: first, input: first } });

    if (!connected) {
      const previous = await waitForJoined(machine, pty, sessionId);
      const replacement = await replaceTestDaemonWithoutStoppingSessions({
        testDir, happyHomeDir: machine.homeDir, env: machine.cliEnv, shutdown: 'graceful',
        requireMachineControlReady: true,
      });
      onTestFinished(() => replacement.stop());
      expect(replacement.state.pid).not.toBe(previous.pid);
      expect(pty.isRunning()).toBe(true);
      expect((await waitForJoined(machine, pty, sessionId)).pid).toBe(replacement.state.pid);
      await handOffAndReopen({ person, sessionId, pty, agent, first: { text: first, input: first } });
    }
    await pty.stop();
    const warmText = 'typed warm ' + randomUUID();
    const warm = await startTerminal({ machine, testDir, agent });
    onTestFinished(() => warm.stop());
    await warm.composer('the warm terminal opens the ordinary composer');
    warm.send(warmText + '\r');
    await warm.answer(warmText, 'the warm terminal shows its ordinary reply');
    await waitForApi(async () => (await sessions(person)).length === 2,
      { context: 'one further Session for the warm invocation', timeoutMs: gateMs });

    if (!connected) {
      await warm.stop();
      const { sessionId: appSessionId } = await fixture.assertKnownGoodSessionControl(person, machine, { surface: 'person' });
      const appText = 'App start with Machine browser idle policy ' + randomUUID();
      const appInput = await person.withPersonActionClient(async (_execute, compose) => {
        await compose(appSessionId, appText);
        return await waitForInput(agent.logPath, appText, 'the App-started Agent receives its own message');
      }, { surface: 'appShell' });
      await verifyReopen(person, appSessionId, [{ text: appText, input: appInput }]);
      const sdk = (await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'invocation' && event.mode === 'sdk');
      expect(sdk.at(-1)?.environmentAttestation).toMatchObject({ [browserIdleEnvKey]: idleAttestation });
    }
  });

  it.each([
    { syntax: 'separate', options: ['--auth', 'native'] },
    { syntax: 'equals', options: ['--auth=native'] },
  ] as const)('uses native auth from a cold and warm terminal ($syntax)', async ({ syntax, options }) => {
    const { testDir, person, agent, machine } = await enroll('native-auth-' + syntax);
    await saveConnectedDefault(person);
    const argv = ['claude', ...options];
    const { hold, pty } = await startCold(machine, testDir, { agent, argv });
    hold.release();
    await pty.composer('the native-auth terminal opens with the service initially stopped');
    const cold = 'typed native cold ' + randomUUID();
    pty.send(cold + '\r');
    await pty.answer(cold, 'the cold native-auth terminal receives a reply');
    const coldRunner = await standInInputs(agent, cold);
    expect(coldRunner.environmentAttestation).toMatchObject({
      [ANTHROPIC_API_KEY_ENV]: { present: false },
    });
    const first = await onlySession(person);
    await waitForJoined(machine, pty, first);
    await verifyPublishedTurn(person, first, cold);
    await pty.stop();

    const warm = await startTerminal({ machine, testDir, agent, argv });
    onTestFinished(() => warm.stop());
    await warm.composer('the native-auth terminal opens with the service running');
    const next = 'typed native warm ' + randomUUID();
    warm.send(next + '\r');
    await warm.answer(next, 'the warm native-auth terminal receives a reply');
    expect((await standInInputs(agent, next, coldRunner.pid)).environmentAttestation).toMatchObject({
      [ANTHROPIC_API_KEY_ENV]: { present: false },
    });
    await waitForApi(async () => (await sessions(person)).length === 2,
      { context: 'both native-auth invocations created their own Session', timeoutMs: gateMs });
    const second = (await sessions(person)).find(session => session.id !== first);
    if (!second) throw new Error('The warm native-auth Session was not published');
    await waitForJoined(machine, warm, second.id);
    await verifyPublishedTurn(person, second.id, next);
  });

  it('renews the connected OAuth default for the already joined terminal Session', async () => {
    const profileId = 'typed-join-oauth';
    const providerAccountId = 'acct-' + profileId;
    const providerEmail = profileId + '@example.test';
    const providerOrganizationId = 'org-' + profileId;
    const oldAccessToken = 'terminal-resume-account-a';
    const renewedAccessToken = 'terminal-resume-account-b';
    const oldRefreshToken = 'typed-join-refresh-initial';
    const vendor = await startConnectedServiceRecoveryTokenServer({ respond(request) {
      if (request.path === '/api/oauth/profile') return { status: 200, body: {
        account: { uuid: providerAccountId, email_address: providerEmail, has_claude_max: true },
        organization: { uuid: providerOrganizationId, organization_type: 'claude_max', rate_limit_tier: 'default_claude_max_20x' },
      } };
      if (request.path === '/oauth/token' && request.method === 'POST' && request.body.includes(oldRefreshToken)) {
        return { status: 200, body: { access_token: renewedAccessToken, refresh_token: 'typed-join-refresh-renewed',
          expires_in: 3600, token_type: 'Bearer', scope: CLAUDE_CODE_E2E_OAUTH_SCOPE } };
      }
      return { status: 503, body: {} };
    } });
    onTestFinished(() => vendor.stop());
    const { testDir, person, agent, machine } = await enroll('oauth', { oauthTokenUrl: vendor.tokenUrl });
    const connected = {
      fixture: { serverBaseUrl: fixture.server.baseUrl, auth: person.auth,
        accountSecret: person.auth.accountSigningSeed, machineKey: person.auth.accountMachineKey },
      serviceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, profileId, providerAccountId, providerEmail, providerOrganizationId,
      accessToken: oldAccessToken, refreshToken: oldRefreshToken, idToken: null,
      scope: CLAUDE_CODE_E2E_OAUTH_SCOPE, tokenType: 'Bearer',
    };
    const initialRevision = await createConnectedServiceProfile(connected);
    await selectConnectedDefault(person, { service: CLAUDE_CONNECTED_ACCOUNT_SERVICE, accountId: profileId });
    const { hold, pty } = await startCold(machine, testDir, { agent });
    // This subscription declares request authentication. Its first use needs
    // the service's live port, unlike the API-key default exercised above.
    hold.release();
    const daemon = await waitForDaemonState(machine.homeDir, { requireMachineControlReady: true, timeoutMs: gateMs });
    const first = 'typed with original OAuth ' + randomUUID();
    try {
      await pty.composer('the default OAuth Agent opens with a live request-auth port');
    } catch (error) {
      const requests = vendor.requests().map(({ path, method }) => ({ path, method }));
      throw new Error('The default OAuth Agent did not open. Vendor requests: ' + JSON.stringify(requests), { cause: error });
    }
    pty.send(first + '\r');
    await pty.answer(first, 'the OAuth Agent answers with its admitted credential');
    const signInInputs = async (input: string) => (await readFakeClaudeLogEvents(agent.logPath))
      .filter(event => event.type === 'terminal_pool_input' && event.input === input)
      .map(event => event.account);
    expect(await signInInputs(first)).toEqual(['a']);
    expect(vendor.requests().filter(request => request.path === '/oauth/token')).toHaveLength(0);

    const sessionId = await onlySession(person);
    await waitForApi(async () => {
      const current = await daemonControlPostJson<{ children?: ReadonlyArray<{ happySessionId: string }> }>({
        path: '/list', port: daemon.httpPort, controlToken: daemon.controlToken,
      });
      return current.status === 200 && current.data.children?.some(child => child.happySessionId === sessionId) === true;
    }, { context: 'the service lists the original OAuth Session as joined', timeoutMs: observationMs });

    // Make the stored credential due, without replacing the launch token or
    // driving a refresh through an unrelated warm Session.
    const dueRevision = await createConnectedServiceProfile({
      ...connected, expectedQualifiedCredentialRevision: initialRevision, expiresAt: Date.now() - 60_000,
    });
    try {
      await waitForApi(async () => (await readQualifiedConnectedServiceCredential(connected)).credentialRevision !== dueRevision,
        { context: 'the joined Session causes the background service to renew the stored OAuth credential', timeoutMs: observationMs });
    } catch (error) {
      const tokenRequests = vendor.requests().filter(request => request.path === '/oauth/token').length;
      throw new Error('The joined OAuth Session did not renew its due credential at Home (vendor token requests: '
        + tokenRequests + ')', { cause: error });
    }
    expect(vendor.requests().filter(request => request.path === '/oauth/token')).toHaveLength(1);
    const nativeAgent = (await readFakeClaudeLogEvents(agent.logPath)).find(event =>
      event.type === 'invocation' && event.mode === 'local');
    const nativeConfigDir = nativeAgent?.claudeConfigDir;
    if (typeof nativeConfigDir !== 'string') throw new Error('The native OAuth Agent did not report its launch config');
    const nativeCredentialPath = join(nativeConfigDir, '.credentials.json');
    await waitFor(async () => {
      const credentials = JSON.parse(await readFile(nativeCredentialPath, 'utf8')) as {
        claudeAiOauth?: { accessToken?: string };
      };
      return credentials.claudeAiOauth?.accessToken === renewedAccessToken;
    }, { context: 'the renewed credential reached the joined Session’s native Claude config', timeoutMs: observationMs });

    const next = 'typed with renewed OAuth ' + randomUUID();
    pty.send(next + '\r');
    await pty.answer(next, 'the same terminal answers with the renewed OAuth credential');
    expect(await signInInputs(next)).toEqual(['b']);
    expect((await sessions(person)).map(session => session.id)).toEqual([sessionId]);
  });

  it('keeps the first words during delayed Home publication and reopens them once', async () => {
    const { testDir, person, agent, machine } = await enroll('late-home');
    const birth = holdBirth();
    const text = 'typed before Home ' + randomUUID();
    const { hold, pty } = await startCold(machine, testDir, { agent });
    await pty.composer('the Agent opens before Home birth');
    pty.send(text + '\r');
    await pty.answer(text, 'the first reply is visible before Home birth');
    hold.release();
    await waitFor(() => birth.arrivals > 0, { context: 'the real Home birth request reached the proxy', timeoutMs: gateMs });
    expect(await sessions(person)).toEqual([]);
    birth.release();
    const sessionId = await onlySession(person);
    await verifyPublishedTurn(person, sessionId, text);
    await verifyReopen(person, sessionId, [{ text, input: text }]);
    await standInInputs(agent, text);
    expect((await sessions(person)).map(session => session.id)).toEqual([sessionId]);
  });

  it.each([
    { name: 'publishes a typed native resume once after slow Home creation', outage: false },
    { name: 'names a tested native recovery after restarting the service while Home is away', outage: true },
  ])('$name', async ({ outage }) => {
    const { testDir, person, agent, machine } = await enroll(outage ? 'away-native-resume' : 'late-native-resume');
    const nativeId = randomUUID();
    const oldTurns = ['first native turn ' + randomUUID(), 'second native turn ' + randomUUID()];
    async function runNativeClaude() {
      const command = join(testDir, 'claude');
      await writeFile(command, '#!/bin/sh\nexec ' + [process.execPath, agent.executablePath].map(quote).join(' ') + ' "$@"\n', { mode: 0o755 });
      const native = spawn('claude', [], {
        cwd: machine.workspaceDir,
        env: {
          ...machine.cliEnv, PATH: testDir + delimiter + process.env.PATH,
          CLAUDE_CONFIG_DIR: agent.configDir, HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: nativeId,
        },
        stdio: ['pipe', 'pipe', 'inherit'],
      });
      onTestFinished(() => { if (native.exitCode === null && native.signalCode === null) native.kill(); });
      let nativeOutput = '';
      native.stdout.setEncoding('utf8').on('data', chunk => { nativeOutput += chunk; });
      const nativeClosed = once(native, 'close');
      native.stdin.end([...oldTurns, '/exit', ''].join('\n'));
      expect(await nativeClosed).toEqual([0, null]);
      for (const text of oldTurns) {
        expect(nativeOutput).toContain(fakeClaudeEchoResponseText(text));
        expect(await nativeInputs(agent, text)).toHaveLength(1);
      }
    }

    if (outage) {
      await fixture.restartHome(async () => {
        const originalDaemon = machine.daemon;
        const daemon = await replaceTestDaemonWithoutStoppingSessions({
          testDir, happyHomeDir: machine.homeDir, env: machine.cliEnv, originalDaemon,
          shutdown: 'graceful', acceptStartupLocalControl: true,
        });
        onTestFinished(() => daemon.stop());
        expect(daemon.state.pid).not.toBe(originalDaemon.state.pid);

        const refused = await startTerminal({ machine, testDir, agent });
        onTestFinished(() => refused.stop());
        expect(await refused.exit()).toEqual([1, null]);
        const output = refused.output();
        process.stdout.write(output);
        expect(output).toContain("Couldn't reach your Home, so Happier can't start Claude yet.");
        expect(output).toContain('To work now, run: claude');
        expect(output).toContain('When your Home is back, continue it in Happier from the same folder: happier claude --continue');
        await runNativeClaude();
      });
    } else {
      await runNativeClaude();
    }
    expect(await sessions(person)).toEqual([]);

    const argv = outage ? ['claude', '--continue'] : ['claude', '--resume', nativeId];
    let pty: Awaited<ReturnType<typeof startTerminal>>;
    if (outage) {
      pty = await startTerminal({ machine, testDir, agent, argv });
      onTestFinished(() => pty.stop());
    } else {
      const birth = holdBirth();
      const cold = await startCold(machine, testDir, { agent, argv });
      pty = cold.pty;
      cold.hold.release();
      await waitFor(() => birth.arrivals > 0, { context: 'the resume Session create is held before reaching Home', timeoutMs: gateMs });
      expect(await sessions(person)).toEqual([]);
      birth.release();
    }
    await pty.composer('resumed Claude opens after Home creation');
    const text = 'first sentence after native resume ' + randomUUID();
    pty.send(text + '\r');
    await pty.answer(text, 'the resumed Agent answers in the terminal');
    const sessionId = await onlySession(person);
    await waitForJoined(machine, pty, sessionId);
    for (const turn of [...oldTurns, text]) await verifyPublishedTurn(person, sessionId, turn);
    await verifyReopen(person, sessionId, [...oldTurns, text].map(input => ({ text: input, input })));
    // Read the settled transcript after reopening, when replay and live follow have both run.
    const messages = await readPublishedMessages(person, sessionId);
    for (const turn of [...oldTurns, text]) {
      expect(messages.filter(message => message?.role === 'user' && JSON.stringify(message.content)?.includes(turn))).toHaveLength(1);
      expect(messages.filter(message => message?.role !== 'user'
        && JSON.stringify(message?.content)?.includes(fakeClaudeEchoResponseText(turn)))).toHaveLength(1);
    }
    expect(await nativeInputs(agent, text)).toHaveLength(1);
    expect((await sessions(person)).map(session => session.id)).toEqual([sessionId]);
  });

  const openCodeModelId = 'openai/gpt-5.2';

  async function writeAgentProbe(testDir: string, executableName: string, openCode = false) {
    await mkdir(testDir, { recursive: true });
    const executable = join(testDir, executableName);
    const observation = join(testDir, 'acp-agent.json');
    const { sdkEntry } = resolveAcpSdkTestRuntime(repoRootDir());
    const stub = new URL('../../fixtures/acp-stub-provider/acp-stub-provider.mjs', import.meta.url).href;
    const clientSource = openCode ? buildConnectedAccountRequestAuthClientSource({
      capabilityPathEnv: CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
    }) : '';
    const purpose = { consumer: OPEN_CODE_REQUEST_AUTH_CONSUMER, purpose: OPEN_CODE_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID };
    await writeFile(executable, `#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
${openCode ? `
// Version and auth inventory run during discovery. Only the ACP transport
// observes the environment admitted for the Session.
const [command, subcommand] = process.argv.slice(2);
if (command === '--version') {
  console.log('1.19.6');
  process.exit(0);
}
if (command === 'auth' && subcommand === 'list') {
  console.log('0 credentials');
  process.exit(0);
}
if (command !== 'acp') process.exit(64);
process.env.HAPPIER_E2E_ACP_STUB_MODEL_IDS = ${JSON.stringify('openai/gpt-5.1,' + openCodeModelId)};
${clientSource}
` : ''}
const hash = value => typeof value === 'string' ? createHash('sha256').update(value).digest('hex') : null;
const capability = Boolean(process.env[${JSON.stringify(CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV)}]);
const key = ${openCode} ? JSON.parse(process.env.OPENCODE_AUTH_CONTENT || '{}').openai?.key : undefined;
const record = { entered: true, capability, key: hash(key) };
const path = ${JSON.stringify(observation)};
writeFileSync(path, JSON.stringify(record));
if (${openCode} && capability) {
  try {
    const result = await lookupConnectedAccountRequestAuth({ purpose: ${JSON.stringify(purpose)} });
    const headers = new Headers(result.headers);
    record.authorization = hash(headers.get('authorization'));
    record.account = headers.get('chatgpt-account-id');
  } catch (error) {
    record.requestAuthError = error.code || error.name;
  }
  writeFileSync(path, JSON.stringify(record));
}
process.env.HAPPIER_E2E_ACP_SDK_ENTRY = ${JSON.stringify(sdkEntry)};
await import(${JSON.stringify(stub)});
`, { mode: 0o755 });
    async function readObservation(): Promise<{
      entered: boolean; capability: boolean; key: string | null;
      authorization?: string; account?: string; requestAuthError?: string;
    } | null> {
      try {
        return JSON.parse(await readFile(observation, 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return null;
        throw error;
      }
    }
    return { executable, readObservation };
  }

  async function appAcpTurn(person: Person, sessionId: string) {
    const turn = randomUUID();
    await person.withPersonActionClient(async (_execute, compose, openSession) => {
      const page = await openSession(sessionId);
      try {
        await compose(sessionId, 'ACP_STUB_USAGE_UPDATE=' + turn);
        await waitFor(() => page.text().includes('ACP_STUB_USAGE_UPDATE_DONE ' + turn),
          { context: 'the App composer reaches the terminal-started ACP Agent', timeoutMs: observationMs });
      } finally { page.close(); }
    }, { surface: 'appShell' });
  }

  it('opens the Account-configured ACP Agent from the terminal and continues in the App', async () => {
    const testDir = join(root, 'configured-acp-terminal');
    const person = await fixture.createAccount('configured-acp-terminal');
    const machine = await fixture.enrollDaemon(person);
    const probe = await writeAgentProbe(testDir, 'configured-acp-agent.mjs');
    const baseUrl = fixture.server.baseUrl;
    const headers = { authorization: 'Bearer ' + person.auth.token, 'content-type': 'application/json' };
    const material = resolveCliAccountScopedPredecessorMaterial(person.credentials);
    if (!material) throw new Error('The test Account is missing the catalog key');
    const settings = { baseUrl, token: person.auth.token, material };
    const backendId = 'typed-review-bot';
    const record = AcpCatalogRecordV1Schema.parse({
      v: 1, definitions: [{
        id: backendId, name: backendId, title: 'Typed Review Bot',
        launch: { kind: 'command', command: process.execPath, args: [probe.executable] },
        capabilities: {
          supportsLoadSession: true, supportsModes: 'unknown', supportsModels: 'unknown',
          supportsConfigOptions: 'unknown', promptImageSupport: 'unknown',
        },
        createdAt: 1, updatedAt: 1,
      }],
    });
    const mutation = AcpCatalogRowMutationV1Schema.parse({
      expectedRevision: 'absent', source: 'fresh',
      sourceSettingsVersion: (await readEncryptedAccountSettingsV2OrEmpty(settings)).settingsVersion,
      content: sealAcpCatalogContentV1({
        record, mode: 'e2ee', material, writePolicy: await readEncryptedAccountWritePolicy(settings),
      }),
    });
    const saved = await fetchJson(baseUrl + ACP_CATALOG_ROWS_ROUTE_V1, {
      method: 'POST', headers, body: JSON.stringify(mutation),
    });
    expect(saved.data).toMatchObject({ status: 'updated' });

    const { hold, pty } = await startCold(machine, testDir, { argv: ['acp-catalog', '--backend', backendId] });
    expect(pty.isRunning()).toBe(true);
    expect(await probe.readObservation()).toBeNull();
    hold.release();
    const sessionId = await onlySession(person);
    await waitForJoined(machine, pty, sessionId);
    await appAcpTurn(person, sessionId);
    expect(await probe.readObservation()).toMatchObject({ entered: true });
    expect((await sessions(person)).map(session => session.id)).toEqual([sessionId]);
  });

  it.each(['openai', 'openai-codex'] as const)('opens OpenCode with the authored %s binding at its required placement', async serviceId => {
    const testDir = join(root, 'opencode-' + serviceId);
    const person = await fixture.createAccount('opencode-' + serviceId);
    const probe = await writeAgentProbe(testDir, 'opencode', true);
    const machine = await fixture.enrollDaemon(person, { env: {
      HAPPIER_OPENCODE_BACKEND_MODE: 'acp',
      HAPPIER_OPENCODE_PATH: probe.executable,
      PATH: [testDir, process.env.PATH].filter(Boolean).join(delimiter),
      OPENCODE_CONFIG_CONTENT: undefined, OPENCODE_AUTH_CONTENT: undefined,
      OPENAI_API_KEY: undefined, [CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV]: undefined,
    } });
    const listener = serviceId === 'openai-codex';
    const service = listener ? OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE : OPENAI_CONNECTED_ACCOUNT_SERVICE;
    const profileId = 'selected-' + serviceId;
    const token = 'opencode-typed-test-' + randomUUID();
    const providerAccountId = 'opencode-account-' + randomUUID();
    await createConnectedServiceProfile({
      fixture: { serverBaseUrl: fixture.server.baseUrl, auth: person.auth,
        accountSecret: person.auth.accountSigningSeed, machineKey: person.auth.accountMachineKey },
      serviceId, profileId, providerAccountId, providerEmail: profileId + '@example.test',
      ...(listener ? { accessToken: token } : { apiKey: token }),
    });
    const model = serializeSessionModelSelection({
      v: 2, updatedAt: Date.now(), ref: { source: 'native',
        agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: OPEN_CODE_REQUEST_AUTH_CONSUMER }),
        modelId: openCodeModelId,
      },
    });
    const bindings = { v: 2, bindingsByServiceId: {
      [buildQualifiedPluginContributionKey(service)]: { source: 'connected', selection: 'profile', profileId },
    } };
    const { hold, pty } = await startCold(machine, testDir, {
      argv: ['opencode', '--model-selection-v1', model, '--connected-services-json', JSON.stringify(bindings)],
    });
    if (listener) {
      await pty.shows('Waiting for the Happier background service', 'the selected OpenCode binding needs the request-auth listener');
      expect(await probe.readObservation()).toBeNull();
      hold.release();
    }
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    await waitFor(async () => {
      const observed = await probe.readObservation();
      return listener ? Boolean(observed?.authorization || observed?.requestAuthError) : observed !== null;
    }, { context: 'OpenCode observes the selected native credential route', timeoutMs: observationMs });
    if (listener) {
      expect(await probe.readObservation()).toMatchObject({
        capability: true, authorization: hash('Bearer ' + token), account: providerAccountId,
      });
    } else {
      expect(await probe.readObservation()).toEqual({ entered: true, capability: false, key: hash(token) });
      hold.release();
    }
    const sessionId = await onlySession(person);
    await waitForJoined(machine, pty, sessionId);
    await appAcpTurn(person, sessionId);
    expect((await sessions(person)).map(session => session.id)).toEqual([sessionId]);
  });

  async function waitForNoProcess(pid: number, context: string) {
    await waitFor(async () => {
      try {
        const stat = await readFile('/proc/' + pid + '/stat', 'utf8');
        // A reparented zombie has already stopped executing.
        return stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z ');
      } catch (error) {
        // Linux can retire the process between opening stat and reading it.
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ESRCH') return true;
        throw error;
      }
    }, { context, timeoutMs: observationMs, failFast: true });
  }

  async function noLiveSessionFiles(machine: Machine) {
    const folders = await readdir(join(machine.homeDir, 'tmp'), { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
    const liveStateDirectory = /^(?:daemon-(?:scoped-)?sessions|foreground-agent-runtime-bootstraps)(?:\.|$)/u;
    const files = await Promise.all(folders.filter(folder => folder.isDirectory() && liveStateDirectory.test(folder.name))
      .map(folder => readdir(join(machine.homeDir, 'tmp', folder.name))));
    return files.flat().every(name => !name.endsWith('.json'));
  }

  it('returns the Agent exit status before join and leaves no running Agent or Session', async () => {
    const exitCode = 23;
    const { testDir, person, agent, machine } = await enroll('exit-before-join', { exitCode });
    const birth = holdBirth();
    const text = 'typed before Agent exit ' + randomUUID();
    const { hold, pty } = await startCold(machine, testDir, { agent });
    await pty.composer('the Agent opens before its early exit');
    pty.send(text + '\r');
    await pty.answer(text, 'the Agent replies before exiting');
    const runner = await standInInputs(agent, text);
    process.kill(runner.pid, 'SIGUSR2');
    expect(await pty.exit(), await pty.diagnostics()).toEqual([exitCode, null]);
    await waitForNoProcess(runner.pid, 'the pre-join Agent is gone');
    await waitForNoProcess(await pty.commandPid(), 'the pre-join typed command is gone');
    await waitFor(() => noLiveSessionFiles(machine), { context: 'the ended start leaves no live Session marker or foreground bootstrap', timeoutMs: observationMs });
    expect(await sessions(person)).toEqual([]);
    hold.release();
    await waitForDaemonState(machine.homeDir, { requireMachineControlReady: true, timeoutMs: gateMs });
    birth.release();
    await waitFor(() => fixture.requestProxy!.entries().every(request => request.method !== 'POST'
      || new URL(request.path, 'http://home').pathname !== '/v1/sessions' || request.endedAtMs !== null),
    { context: 'any in-flight Home births have settled', timeoutMs: observationMs });
    expect(await sessions(person)).toEqual([]);
  });

  it.each(['request in flight', 'after adoption'] as const)('settles an Agent exit with Join %s', async joinPhase => {
    const exitCode = 23;
    const { testDir, person, agent, machine } = await enroll('exit-' + joinPhase.replaceAll(' ', '-'), { exitCode });
    const { hold, pty } = await startCold(machine, testDir, { agent, joinPhase });
    const text = 'terminal reply before ' + joinPhase + ' ' + randomUUID();
    await pty.composer('the terminal Agent opens before Join');
    pty.send(text + '\r');
    await pty.answer(text, 'the Agent replies before Join');
    const runner = await standInInputs(agent, text);
    hold.release();
    expect(await hold.waitForJoin()).toBe(joinPhase === 'after adoption');
    const sessionId = await onlySession(person);
    const daemon = await waitForDaemonState(machine.homeDir, { requireMachineControlReady: true, timeoutMs: gateMs });
    if (joinPhase === 'after adoption') {
      expect(await children(daemon)).toContainEqual(expect.objectContaining({ happySessionId: sessionId, pid: await pty.commandPid() }));
    }

    process.kill(runner.pid, 'SIGUSR2');
    const exit = await pty.exit();
    const terminal = await pty.diagnostics();
    expect(exit, terminal).toEqual([exitCode, null]);
    expect(terminal).not.toMatch(/the background service could not take (?:it|this Session) over|your Home could not be reached/i);
    hold.releaseJoin();
    await waitForNoProcess(runner.pid, 'the Agent that exited during Join is gone');
    await waitForNoProcess(await pty.commandPid(), 'the typed command that exited during Join is gone');
    await waitForApi(async () => !(await children(daemon)).some(child => child.happySessionId === sessionId)
      && (await fetchSessionV2(fixture.server.baseUrl, person.auth.token, sessionId)).active === false
      && await noLiveSessionFiles(machine),
    { context: 'the ended Session has no live registration after Join settles', timeoutMs: observationMs });
    await person.withPersonActionClient(async (_execute, _compose, openSession) => {
      const page = await openSession(sessionId);
      try {
        expect(await page.status()).toMatchObject({ active: false, stop: false });
      } finally { page.close(); }
    }, { surface: 'appShell' });
    expect((await sessions(person)).map(session => session.id)).toEqual([sessionId]);
  });

  it('keeps the existing Agent usable when the service restarts during Join', async () => {
    const { testDir, person, agent, machine } = await enroll('restart-during-join');
    const { hold, pty } = await startCold(machine, testDir, { agent, joinPhase: 'request in flight' });
    const first = 'typed before restart ' + randomUUID();
    await pty.composer('the same Agent opens before the service starts');
    pty.send(first + '\r');
    await pty.answer(first, 'the Agent replies before the interrupted Join');
    const runner = await standInInputs(agent, first);

    hold.release();
    expect(await hold.waitForJoin()).toBe(false);
    const previous = await waitForDaemonState(machine.homeDir, { requireMachineControlReady: true, timeoutMs: gateMs });
    const sessionId = await onlySession(person);
    const replacement = await replaceTestDaemonWithoutStoppingSessions({
      testDir, happyHomeDir: machine.homeDir, env: machine.cliEnv,
      requireMachineControlReady: true, afterOriginalDaemonExit: hold.releaseJoin,
    });
    onTestFinished(() => replacement.stop());
    expect(replacement.state.pid).not.toBe(previous.pid);
    await pty.shows('the background service could not take it over', 'the terminal reports the interrupted takeover');
    expect(pty.isRunning()).toBe(true);
    const later = 'same Agent after service restart ' + randomUUID();
    pty.send(later + '\r');
    await pty.answer(later, 'the same Agent still answers after service restart');
    expect((await standInInputs(agent, later)).pid).toBe(runner.pid);
    expect((await sessions(person)).map(session => session.id)).toEqual([sessionId]);
  });

  it.each(['Ctrl-C before launch', 'Ctrl-C', 'window close'] as const)('settles %s while the service is held', async interruption => {
    const { testDir, person, agent, machine } = await enroll(interruption === 'Ctrl-C' ? 'interrupt' : 'hangup');
    const birth = holdBirth();
    // Initial text requires committed birth, so this command is still waiting
    // for the control port when the interrupt arrives. An open Session owns SIGINT.
    const beforeLaunch = interruption === 'Ctrl-C before launch';
    const { hold, pty } = await startCold(machine, testDir, { agent, initialText: beforeLaunch ? 'interrupt before launch' : undefined });
    const commandPid = await pty.commandPid();
    if (!pty.isRunning()) {
      throw new Error('Foreground exited before the fixture could send ' + interruption + '\n' + await pty.diagnostics());
    }
    if (interruption !== 'window close') pty.send('\x03');
    else pty.closeWindow();
    const exit = await pty.exit();
    if (beforeLaunch) expect(exit, await pty.diagnostics()).toEqual([130, null]);
    if (interruption === 'Ctrl-C') expect(exit, await pty.diagnostics()).toEqual([0, null]);
    await waitForNoProcess(commandPid, 'the interrupted foreground command is gone');
    for (const event of await readFakeClaudeLogEvents(agent.logPath)) {
      if (event.type === 'invocation' && (event.mode === 'local' || event.mode === 'sdk') && typeof event.pid === 'number') {
        await waitForNoProcess(event.pid, 'the interrupted start left no Agent process');
      }
    }
    await waitFor(() => noLiveSessionFiles(machine), { context: 'the interruption leaves no live Session marker or foreground bootstrap', timeoutMs: observationMs });
    expect(await sessions(person)).toEqual([]);
    hold.release();
    await waitForDaemonState(machine.homeDir, { requireMachineControlReady: true, timeoutMs: gateMs });
    birth.release();
    await waitFor(() => fixture.requestProxy!.entries().every(request => request.method !== 'POST'
      || new URL(request.path, 'http://home').pathname !== '/v1/sessions' || request.endedAtMs !== null),
    { context: 'any in-flight Home births have settled', timeoutMs: observationMs });
    expect(await sessions(person)).toEqual([]);
  });

  it.each([
    ['D3', 'complete birth answer'],
    ['D4', 'takeover after adoption'],
  ] as const)('%s restarts Home during %s', async (row, cut) => {
    const { testDir, person, agent, machine } = await enroll('proof-' + row + '-home');
    const birth = row === 'D3' ? holdBirth('response') : undefined;
    const { hold, pty } = await startCold(machine, testDir, { agent,
      joinPhase: row === 'D4' ? 'after adoption' : undefined });
    const first = 'typed before Home restart ' + randomUUID();
    const later = 'typed after Home restart ' + randomUUID();
    await pty.composer('the Agent opens before the cut');
    pty.send(first + '\r');
    await pty.answer(first, 'the Agent replies before the cut');
    const runner = await standInInputs(agent, first);
    hold.release();

    const localNotice = /conversationisnotintheSession|Itwillcontinueonthiscomputer|servicecouldnottakeitover/iu;
    try {
      if (birth) {
        await waitFor(() => birth.arrivals > 0, { context: 'the proxy holds the complete HTTP 200 birth answer', timeoutMs: gateMs });
      } else {
        expect(await hold.waitForJoin()).toBe(true);
      }
      const before = (await sessions(person)).map(session => session.id);
      expect(before).toHaveLength(1);
      const home = fixture.server.proc.child;
      if (!home.pid) throw new Error('The fixture Home has no PID');
      process.kill(home.pid, 'SIGKILL');
      await waitForNoProcess(home.pid, 'the killed Home process is gone');
      await fixture.restartHome();
      expect(fixture.server.proc.child.pid).not.toBe(home.pid);
      birth?.release();
      hold.releaseJoin();

      pty.send(later + '\r');
      await pty.answer(later, 'the Agent replies after Home restarts');
      expect((await standInInputs(agent, later)).pid).toBe(runner.pid);
      await waitForApi(async () => {
        if (row === 'D3' && localNotice.test((await pty.diagnostics()).replaceAll(/\s/gu, ''))) return true;
        const messages = await readPublishedMessages(person, before[0]!);
        return [first, later].every(text => messages.filter(message =>
          message?.role === 'user' && JSON.stringify(message.content)?.includes(text)).length === 1);
      }, { context: 'Home publishes both prompts or the birth cut reports local custody', timeoutMs: observationMs });
      pty.send('\x03');
      await pty.exit();
      await waitForNoProcess(runner.pid, 'the Agent exits with its terminal');
      expect((await sessions(person)).map(session => session.id)).toEqual(before);
      const messages = await readPublishedMessages(person, before[0]!);
      const nativeCounts = await Promise.all([first, later].map(async text => (await nativeInputs(agent, text)).length));
      const homeCounts = [first, later].map(text => messages.filter(message =>
        message?.role === 'user' && JSON.stringify(message.content)?.includes(text)).length);
      const reportedLocal = localNotice.test((await pty.diagnostics()).replaceAll(/\s/gu, ''));
      expect(nativeCounts).toEqual([1, 1]);
      if (row === 'D3' && reportedLocal) {
        for (const count of homeCounts) expect(count).toBeLessThanOrEqual(1);
      } else {
        expect(homeCounts).toEqual([1, 1]);
      }
      console.info(row + ' Home restart', { sessionId: before[0], nativeCounts, homeCounts, reportedLocal, liveAgents: 0 });
    } finally {
      birth?.release();
      hold.releaseJoin();
    }
  });
});

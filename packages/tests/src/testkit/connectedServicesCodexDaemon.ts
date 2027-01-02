import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { type Dirent, readdirSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { upsertEncryptedAccountSettingsV2 } from './accountSettings';
import { createTestAuth, type TestAuth } from './auth';
import { seedCliAuthForTestAccount } from './cliAuth';
import { writeFakeCodexAppServerScript } from './codexAppServerRemoteHarness';
import { createConnectedServiceProfile } from './connectedServicesRecovery';
import { daemonControlPostJson } from './daemon/controlServerClient';
import { startTestDaemon, type StartedDaemon } from './daemon/daemon';
import { writeTestManifestForServer } from './manifestForServer';
import { repoRootDir } from './paths';
import { startServerLight, type StartedServer } from './process/serverLight';
import { withWorkspaceSourceRuntime } from './process/tsxImportHook';
import { applyNoInstalledAgentsEnv } from './providers/harness/harnessEnv';
import { waitForSessionActive } from './providers/scenarios/sessionRuntime';
import { fetchSessionV2 } from './sessions';
import { sendUserMessage } from './sessionUserMessage';
import { waitFor } from './timing';

export type FakeTokenServerRequest = Readonly<{
  path: string;
  method: string;
  body: string;
}>;

export async function startFakeTokenServer(params: Readonly<{
  respond: (request: FakeTokenServerRequest & { headers: IncomingMessage['headers'] }) => Readonly<{ status: number; body: unknown }> | Promise<Readonly<{ status: number; body: unknown }>>;
}>): Promise<Readonly<{
  tokenUrl: string;
  requests: () => readonly FakeTokenServerRequest[];
  stop: () => Promise<void>;
}>> {
  const requests: FakeTokenServerRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const request = { path: url.pathname, method: req.method ?? 'GET', body };
      requests.push(request);
      try {
        const response = await params.respond({ ...request, headers: req.headers });
        res.statusCode = response.status;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(response.body));
      } catch (error) {
        res.destroy(error instanceof Error ? error : undefined);
      }
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address !== 'object') throw new Error('fake token server missing address');

  return {
    tokenUrl: `http://127.0.0.1:${address.port}/oauth/token`,
    requests: () => [...requests],
    stop: async () => {
      server.close();
      await once(server, 'close');
    },
  };
}

export type StartedConnectedServicesCodexDaemonFixture = Readonly<{
  server: StartedServer;
  serverBaseUrl: string;
  daemonServerBaseUrl: string;
  auth: TestAuth;
  /** The sign-in of this computer. */
  terminalToken: string;
  accountSecret: Uint8Array;
  machineId: string;
  machineKey: Uint8Array | null;
  daemon: StartedDaemon;
  daemonHomeDir: string;
  workspaceDir: string;
  agentHome: string;
  serverId: string;
  daemonPort: number;
  controlToken: string | undefined;
}>;

export async function startConnectedServicesCodexDaemon(params: Readonly<{
  testDir: string;
  testName: string;
  tokenUrl: string;
  accessToken: string;
  refreshToken: string;
  idToken: string | null;
  expiresAt: number;
  authMode?: 'legacy' | 'dataKey';
  accountSettings?: Parameters<typeof upsertEncryptedAccountSettingsV2>[0]['settings'];
  serverExtraEnv?: NodeJS.ProcessEnv;
  daemonExtraEnv?: Readonly<Record<string, string>>;
  requireMachineControlReady?: boolean;
  resolveDaemonServerBaseUrl?: (serverBaseUrl: string) => Promise<string>;
}>): Promise<StartedConnectedServicesCodexDaemonFixture> {
  const startedAt = new Date().toISOString();
  const server = await startServerLight({
    testDir: params.testDir,
    dbProvider: 'sqlite',
    extraEnv: params.serverExtraEnv,
  });
  const serverBaseUrl = server.baseUrl;
  const auth = await createTestAuth(serverBaseUrl);
  const daemonServerBaseUrl = params.resolveDaemonServerBaseUrl
    ? await params.resolveDaemonServerBaseUrl(serverBaseUrl)
    : serverBaseUrl;
  const daemonHomeDir = resolve(join(params.testDir, 'daemon-home'));
  const workspaceDir = resolve(join(params.testDir, 'workspace'));
  await mkdir(daemonHomeDir, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  // Its own small repository: without it every turn waits for Git in the one around the test folder.
  execFileSync('git', ['init', '--quiet', workspaceDir]);

  const authMode = params.authMode ?? 'legacy';
  const secret = auth.accountSigningSeed;
  const machineKey = authMode === 'dataKey' ? auth.accountMachineKey : null;
  const seeded = await seedCliAuthForTestAccount({
    cliHome: daemonHomeDir,
    serverUrl: daemonServerBaseUrl,
    auth,
    mode: authMode,
  });
  const { serverId, machineId } = seeded;
  if (params.accountSettings) {
    await upsertEncryptedAccountSettingsV2({
      baseUrl: serverBaseUrl, token: auth.token, secret, settings: params.accountSettings,
    });
  }

  writeTestManifestForServer({
    testDir: params.testDir,
    server,
    startedAt,
    runId: params.testName,
    testName: params.testName,
    sessionIds: [],
    env: {
      CI: process.env.CI,
      HAPPIER_HOME_DIR: daemonHomeDir,
      HAPPIER_SERVER_URL: daemonServerBaseUrl,
      HAPPIER_WEBAPP_URL: daemonServerBaseUrl,
    },
  });

  await createConnectedServiceProfile({
    fixture: { serverBaseUrl, auth, accountSecret: secret, machineKey },
    serviceId: 'openai-codex',
    profileId: 'work',
    providerEmail: 'user@example.test',
    providerAccountId: 'acct-1',
    accessToken: params.accessToken,
    refreshToken: params.refreshToken,
    idToken: params.idToken,
    expiresAt: params.expiresAt,
  });

  const agentHome = resolve(join(params.testDir, 'agent-home'));
  await mkdir(agentHome, { recursive: true });
  const daemonEnv: NodeJS.ProcessEnv = {
    ...applyNoInstalledAgentsEnv({ home: agentHome, env: process.env }),
    CI: '1',
    HAPPIER_VARIANT: 'dev',
    HAPPIER_DISABLE_CAFFEINATE: '1',
    HAPPIER_HOME_DIR: daemonHomeDir,
    HAPPIER_SERVER_URL: daemonServerBaseUrl,
    HAPPIER_WEBAPP_URL: daemonServerBaseUrl,
    HAPPIER_DAEMON_HEARTBEAT_INTERVAL: '5000',
    HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '1',
    HAPPIER_CONNECTED_SERVICES_REFRESH_TICK_MS: '300000',
    // Renewal and usage reads use fixed vendor addresses; the preload sends them to the stand-in.
    HAPPIER_E2E_FAKE_CODEX_VENDOR_URL: params.tokenUrl,
    NODE_OPTIONS: `${withWorkspaceSourceRuntime(process.env).NODE_OPTIONS} --import ${
      pathToFileURL(resolve(repoRootDir(), 'packages/tests/src/fixtures/fake-codex-vendor-api.mjs')).href}`,
    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    ...params.daemonExtraEnv,
  };

  const daemon = await startTestDaemon({
    testDir: params.testDir,
    happyHomeDir: daemonHomeDir,
    env: daemonEnv,
    requireMachineControlReady: params.requireMachineControlReady,
  });
  const daemonPort = daemon.state.httpPort;
  const controlToken = daemon.state.controlToken;
  await waitFor(async () => {
    const res = await daemonControlPostJson({ port: daemonPort, path: '/list', body: {}, controlToken });
    return res.status === 200;
  }, { timeoutMs: 20_000 });

  return {
    server,
    serverBaseUrl,
    daemonServerBaseUrl,
    auth,
    terminalToken: seeded.token,
    accountSecret: secret,
    machineId,
    machineKey,
    daemon,
    daemonHomeDir,
    workspaceDir,
    agentHome,
    serverId,
    daemonPort,
    controlToken,
  };
}

/** Starts Codex on a connected account the only way it takes one: over its App Server. */
export async function spawnConnectedCodexSession(
  fixture: StartedConnectedServicesCodexDaemonFixture,
  sessionId: string,
  opts: Readonly<{
    groupId?: string;
    profileId?: string;
    managerSessionId?: string;
    refusedAccessTokens?: Parameters<typeof writeFakeCodexAppServerScript>[0]['refusedAccessTokens'];
    persistThreadRollouts?: boolean;
    chatgptTurnUrl?: string;
    environmentVariables?: NodeJS.ProcessEnv;
  }> = {},
) {
  const dir = join(dirname(fixture.daemonHomeDir), `codex-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const agent = await writeFakeCodexAppServerScript({
    dir,
    requestLogPath: join(dir, 'requests.jsonl'),
    ...(opts.refusedAccessTokens ? { refusedAccessTokens: opts.refusedAccessTokens } : {}),
    chatgptTurnUrl: opts.chatgptTurnUrl,
    persistThreadRollouts: opts.persistThreadRollouts,
  });
  return await daemonControlPostJson<{ success?: boolean; sessionId?: string; error?: string; errorCode?: string }>({
    port: fixture.daemonPort,
    path: '/spawn-session',
    controlToken: fixture.controlToken,
    body: {
      directory: fixture.workspaceDir,
      agent: 'codex',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      sessionId,
      ...(opts.managerSessionId ? { manager: { sessionId: opts.managerSessionId } } : {}),
      terminal: { mode: 'plain' },
      codexBackendMode: 'appServer',
      modelId: 'gpt-5.4',
      environmentVariables: {
        CI: '1',
        HAPPIER_HOME_DIR: fixture.daemonHomeDir,
        HAPPIER_SERVER_URL: fixture.daemonServerBaseUrl,
        HAPPIER_WEBAPP_URL: fixture.daemonServerBaseUrl,
        HAPPIER_VARIANT: 'dev',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_CODEX_PATH: agent,
        HAPPIER_CODEX_APP_SERVER_BIN: agent,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        ...opts.environmentVariables,
      },
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': opts.groupId
            ? { source: 'connected', selection: 'group', groupId: opts.groupId, ...(opts.profileId ? { profileId: opts.profileId } : {}) }
            : { source: 'connected', profileId: opts.profileId ?? 'work' },
        },
      },
    },
    timeoutMs: 150_000,
  });
}

/** Starts a Codex Session on a pool. */
export async function spawnConnectedCodexGroupSession(params: Readonly<{
  fixture: StartedConnectedServicesCodexDaemonFixture;
  sessionId: string;
  groupId: string;
  profileId?: string;
  chatgptTurnUrl?: string;
  /** Finishes one message first: only a running Codex can move to another account. */
  firstMessage?: boolean;
}>): Promise<string> {
  const { status, data } = await spawnConnectedCodexSession(params.fixture, params.sessionId, params);
  if (status !== 200 || data?.success !== true || !data.sessionId) {
    throw new Error(`Expected the Codex pool Session to start (status=${status}, data=${JSON.stringify(data)})`);
  }
  const target = { baseUrl: params.fixture.serverBaseUrl, token: params.fixture.auth.token, sessionId: data.sessionId };
  await waitForSessionActive({ ...target, timeoutMs: 60_000 });
  if (params.firstMessage) {
    await sendUserMessage({ fixture: params.fixture, sessionId: data.sessionId, text: 'First message.' });
    await waitFor(async () => (await fetchSessionV2(target.baseUrl, target.token, target.sessionId)).latestTurnStatus === 'completed',
      { timeoutMs: 90_000, intervalMs: 1_000, context: 'the first message is finished' });
  }
  return data.sessionId;
}

export function codexAuthPath(
  fixture: Pick<StartedConnectedServicesCodexDaemonFixture, 'daemonHomeDir' | 'serverId'>,
): string {
  const materializedBase = resolve(
    join(fixture.daemonHomeDir, 'daemon', 'connected-services', 'materialized'),
  );
  let materializedEntries: Dirent[];
  try {
    materializedEntries = readdirSync(materializedBase, { withFileTypes: true });
  } catch {
    materializedEntries = [];
  }
  const materializedAuthPaths = materializedEntries.flatMap((entry) => {
    if (!entry.isDirectory() || !entry.name.startsWith('csm_')) return [];
    const authPath = resolve(join(materializedBase, entry.name, 'codex', 'codex-home', 'auth.json'));
    try {
      return statSync(authPath).isFile() ? [authPath] : [];
    } catch {
      return [];
    }
  });
  if (materializedAuthPaths.length === 1) {
    return materializedAuthPaths[0]!;
  }

  return resolve(
    join(
      fixture.daemonHomeDir,
      'servers',
      fixture.serverId,
      'daemon',
      'connected-services',
      'homes',
      'openai-codex',
      'work',
      'codex',
      'codex-home',
      'auth.json',
    ),
  );
}

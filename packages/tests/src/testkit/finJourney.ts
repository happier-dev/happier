import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { readStoredMachineRegistration, resolveMachineRegistrationPath, resolveRegisteredMachineId } from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { HOME_OWNER_CLAIM_COMMAND_ARGUMENT_V1, HomeOwnerClaimCommandOutputV1Schema } from '@happier-dev/protocol/home/governance/claim';
import { handleAuthEmailNativeCommand } from '../../../../apps/cli/src/cli/commands/auth/nativeEmail';
import { configuration, reloadConfiguration } from '../../../../apps/cli/src/configuration';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createPqEnrolledTestAccount, createTestAuth, createTestTerminalAuth, type TestSigningAuth } from './auth';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from './cliAuth';
import { withEnvOverrides } from './env';
import { startTestDaemon, type StartedDaemon } from './daemon/daemon';
import { enrollProjectDaemonHome } from './daemon/projectDaemon';
import { fakeClaudeFixturePath } from './fakeClaude';
import { fetchJson } from './http';
import { startHttpRequestRecordingProxy } from './httpRequestRecordingProxy';
import { startInterruptibleTcpProxy } from './network/interruptibleTcpProxy';
import { reserveAvailablePort } from './network/reserveAvailablePort';
import { withWorkspaceSourceRuntime } from './process/tsxImportHook';
import { startServerLight, resolveServerStartLaunchSpec, type TestDbProvider } from './process/serverLight';
import { runLoggedCommand } from './process/spawnProcess';
import { pairRecoveryMachineFixture } from './recoveryMachinePairing';
import { sanitizeCliTestEnv } from './process/cliTestEnv';

/** The command line's own recovery sign-in, without loading the whole command line again for each computer. */
async function signInWithRecoveryKeyHere(params: Readonly<{ homeDir: string; serverUrl: string; accountId: string; recoveryKey: string }>) {
  const kept = sanitizeCliTestEnv(process.env);
  const removed = Object.fromEntries(Object.keys(process.env).filter(name => !(name in kept)).map(name => [name, undefined]));
  try {
    return await withEnvOverrides({ ...removed, CI: '1', HAPPIER_SESSION_AUTOSTART_DAEMON: '0', HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_VARIANT: 'dev', HAPPIER_HOME_DIR: params.homeDir, HAPPIER_SERVER_URL: params.serverUrl, HAPPIER_WEBAPP_URL: params.serverUrl,
      // The sign-in selects its Home by these; the next case has another one.
      HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined,
    }, async () => {
      reloadConfiguration();
      const refused = await handleAuthEmailNativeCommand(['recovery-key', 'login', `--key=${params.recoveryKey}`]);
      if (refused) throw new Error(`FIN recovery pairing refused: ${JSON.stringify(refused)}`);
      const serverId = configuration.activeServerId;
      const registration = await readStoredMachineRegistration(
        resolveMachineRegistrationPath(resolveCliHomeStoragePaths(params.homeDir).serversDir, serverId));
      return { accountId: params.accountId, serverId,
        machineId: registration ? resolveRegisteredMachineId(registration, params.accountId) : undefined };
    });
  } finally {
    reloadConfiguration();
  }
}

/** FIN composition of committed server/auth/daemon fixtures, with its own database.
 * Provider executables are the only substituted boundary. Account B is a real
 * second Account; no shared QA data or foreign in-flight fixture is consumed. */
export async function startFinJourneyFixture(params: Readonly<{
  testDir: string;
  dbProvider?: TestDbProvider;
  serverEnv?: Record<string, string | undefined>;
  requestObservation?: Omit<Parameters<typeof startHttpRequestRecordingProxy>[0], 'targetBaseUrl'>;
  interruptibleHome?: boolean;
}>) {
  const dbProvider = params.dbProvider ?? 'sqlite';
  const port = await reserveAvailablePort();
  const sourceOptions = withWorkspaceSourceRuntime(process.env).NODE_OPTIONS;
  const requestProxy = params.requestObservation
    ? await startHttpRequestRecordingProxy({ targetBaseUrl: `http://127.0.0.1:${port}`, ...params.requestObservation })
    : undefined;
  const homeConnection = params.interruptibleHome ? await startInterruptibleTcpProxy(requestProxy?.baseUrl ?? `http://127.0.0.1:${port}`) : undefined;
  const stopIngress = async () => {
    try { await homeConnection?.close(); } finally { await requestProxy?.stop(); }
  };
  // Native requester custody resolves this Home through its published descriptor.
  const serverEnv = { ...process.env, NODE_OPTIONS: sourceOptions, HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
    HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1', ...params.serverEnv,
    HAPPIER_PUBLIC_SERVER_URL: homeConnection?.baseUrl ?? requestProxy?.baseUrl ?? `http://127.0.0.1:${port}` };
  // The published ingress is also the Home audience used by UI key challenges.
  const startedServer = await startServerLight({ testDir: params.testDir, dbProvider, port,
    extraEnv: { ...serverEnv, HAPPIER_CANONICAL_SERVER_URL: serverEnv.HAPPIER_PUBLIC_SERVER_URL } })
    .catch(async error => { await stopIngress(); throw error; });
  const server = { ...startedServer, baseUrl: serverEnv.HAPPIER_PUBLIC_SERVER_URL };
  const daemons: StartedDaemon[] = [];
  try {
    const features = await fetchJson<unknown>(`${server.baseUrl}/v1/features`);
    const discoveredServerId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (!discoveredServerId) throw new Error('FIN Home did not publish its identity');
    const serverId = discoveredServerId;
    async function createAccount(name: string, options: Readonly<{ enrollPqRecovery?: boolean }> = {}) {
      const enrolled = options.enrollPqRecovery !== false ? await createPqEnrolledTestAccount(server.baseUrl, serverId) : undefined;
      const auth = enrolled?.auth ?? await createTestAuth(server.baseUrl);
      const terminal = enrolled?.terminal ?? await createTestTerminalAuth(server.baseUrl, auth);
      const decoded = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth: terminal, mode: 'dataKey' }));
      if (decoded?.encryption?.type !== 'dataKey') throw new Error('FIN test Account terminal credential did not contain Account encryption material');
      const credentials = { ...decoded, encryption: decoded.encryption };
      return { name, auth, terminal, credentials, uiCredentials: buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }),
        execute: createCliExecute(credentials),
        executeFromEnrolledCli: (machine: EnrolledCli) => readEnrolledCliExecute(auth.token, machine),
      };
    }
    type EnrolledCli = Readonly<{ homeDir: string; cliServerId: string }>;
    /** The real terminal sign-in of this Account's paired CLI on one enrolled Machine. */
    async function readEnrolledCliExecute(accountToken: string, machine: EnrolledCli) {
      const { serversDir } = resolveCliHomeStoragePaths(machine.homeDir);
      const stored = decodeStoredCredentials(JSON.parse(await readFile(join(serversDir, machine.cliServerId, 'access.key'), 'utf8')));
      if (!stored || readAccountIdFromToken(stored.token) !== readAccountIdFromToken(accountToken)) {
        throw new Error('FIN enrolled CLI credentials unavailable for this Account');
      }
      return createCliExecute(stored);
    }
    function createCliExecute(credentials: Parameters<typeof createCliActionExecutorFromCredentials>[0]['credentials']) {
      const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
        serverId, serverIdentityId: serverId, serverApiUrl: server.baseUrl });
      return (actionId: ActionId, input: unknown, context: Partial<ActionExecutorContext> = {}) =>
        executor.execute(actionId, input, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
          serverId, serverIdentityId: serverId, actionRequestId: randomUUID(), ...context });
    }
    type DaemonAccount =
      | (Pick<Awaited<ReturnType<typeof createAccount>>, 'name' | 'auth'>
        & Partial<Pick<Awaited<ReturnType<typeof createAccount>>, 'terminal'>>)
      | Readonly<{ name: string; auth: TestSigningAuth; mode: 'plain' }>;
    async function enrollDaemon(account: DaemonAccount, options: Readonly<{
      env?: Record<string, string | undefined>;
      prepareHome?: (homeDir: string) => Promise<void>;
      credentialMode?: Parameters<typeof seedCliAuthForTestAccount>[0]['mode'];
      recoverMachineContentRoot?: true;
      beforeDaemonStart?: (machineId: string) => Promise<void>;
    }> = {}) {
      const directory = join(params.testDir, account.name);
      const homeDir = join(directory, 'home');
      const workspaceDir = join(directory, 'workspace');
      const claudeConfigDir = join(homeDir, '.claude');
      await Promise.all([mkdir(workspaceDir, { recursive: true }), mkdir(claudeConfigDir, { recursive: true })]);
      await options.prepareHome?.(homeDir);
      const enrollment = await (async () => {
        if ('mode' in account) {
          return await enrollProjectDaemonHome({ serverUrl: server.baseUrl, serverId, sourceOptions,
            account: { auth: account.auth, uiCredentials: { token: account.auth.token } }, testDir: directory, homeDir });
        }
        if (!options.recoverMachineContentRoot) {
          return await seedCliAuthForTestAccount({ cliHome: homeDir, serverUrl: server.baseUrl, auth: account.terminal ?? account.auth,
            mode: options.credentialMode ?? 'dataKey' });
        }
        const accountId = readAccountIdFromToken(account.auth.token);
        if (!accountId) throw new Error('FIN recovery pairing requires an Account ID');
        return pairRecoveryMachineFixture({ homeUrl: server.baseUrl, cliHome: homeDir, accountId,
          recoverySeed: account.auth.accountSigningSeed,
          login: () => signInWithRecoveryKeyHere({ homeDir, serverUrl: server.baseUrl, accountId,
            recoveryKey: formatRecoveryKey(account.auth.accountSigningSeed) }),
          observeProducerStatus: path => requestProxy?.entries().filter(entry => entry.method === 'POST' && entry.path === path).at(-1)?.statusCode ?? undefined,
        });
      })();
      await options.beforeDaemonStart?.(enrollment.machineId);
      const daemon = await startTestDaemon({ testDir: directory, happyHomeDir: homeDir,
        requireMachineControlReady: true, env: {
        ...process.env, CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(), HAPPIER_CLAUDE_CONFIG_DIR: claudeConfigDir,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
        NODE_OPTIONS: sourceOptions, ...options.env,
        HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: server.baseUrl, HAPPIER_WEBAPP_URL: server.baseUrl,
      } });
      daemons.push(daemon);
      return { daemon, homeDir, workspaceDir, cliServerId: enrollment.serverId,
        target: { serverId, machineId: enrollment.machineId } };
    }
    /** Ends the computers of one case while its Home goes on for the next one. */
    async function stopDaemons() {
      await Promise.all(daemons.splice(0).map(daemon => daemon.stop()));
    }
    async function claimHomeOwner(account: Pick<Awaited<ReturnType<typeof createAccount>>, 'auth'>) {
      const launch = resolveServerStartLaunchSpec({ provider: dbProvider, env: { ...process.env, ...serverEnv } });
      const stdoutPath = join(server.dataDir, 'fin-claim.stdout.log');
      await runLoggedCommand({ ...launch, args: [...launch.args,
        `${HOME_OWNER_CLAIM_COMMAND_ARGUMENT_V1}=${readAccountIdFromToken(account.auth.token)}`],
        env: { ...process.env, ...serverEnv, ...launch.env, HAPPIER_DB_PROVIDER: dbProvider, HAPPY_DB_PROVIDER: dbProvider,
          HAPPIER_SERVER_LIGHT_DATA_DIR: server.dataDir, HAPPY_SERVER_LIGHT_DATA_DIR: server.dataDir,
          DATABASE_URL: server.databaseUrl },
        stdoutPath, stderrPath: join(server.dataDir, 'fin-claim.stderr.log'), timeoutMs: null });
      const output = (await readFile(stdoutPath, 'utf8')).split(/\r?\n/).some(line => {
        try { return HomeOwnerClaimCommandOutputV1Schema.safeParse(JSON.parse(line)).success; } catch { return false; }
      });
      if (!output) throw new Error('FIN Home owner claim did not return its structured result');
    }
    return { server, serverId, sourceOptions, actionServerApiUrl: server.baseUrl, requestProxy, homeConnection,
      createAccount, enrollDaemon, claimHomeOwner, stopDaemons,
      async stop() {
        try { await stopDaemons(); } finally {
          try { await server.stop(); } finally { await stopIngress(); }
        }
      },
    };
  } catch (error) {
    try { await server.stop(); } finally { await stopIngress(); }
    throw error;
  }
}
export type FinJourneyFixture = Awaited<ReturnType<typeof startFinJourneyFixture>>;

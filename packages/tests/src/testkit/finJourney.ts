import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { HOME_OWNER_CLAIM_COMMAND_ARGUMENT_V1, HomeOwnerClaimCommandOutputV1Schema } from '@happier-dev/protocol/home/governance/claim';
import { buildMachineContentRootUpgradePathV1, MachineContentRootUpgradeStateV1Schema } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { isServerIdFilesystemSafe, readStoredMachineRegistration, resolveMachineRegistrationPath, resolveRegisteredMachineId } from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { signPluginInstallationPublisherHeader } from '../../../../apps/cli/src/plugins/installations/publisherProof';
import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createPqEnrolledTestAccount, createTestAuth, createTestTerminalAuth, type TestSigningAuth } from './auth';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from './cliAuth';
import { startTestDaemon, type StartedDaemon } from './daemon/daemon';
import { enrollProjectDaemonHome } from './daemon/projectDaemon';
import { fakeClaudeFixturePath } from './fakeClaude';
import { fetchJson } from './http';
import { startHttpRequestRecordingProxy } from './httpRequestRecordingProxy';
import { reserveAvailablePort } from './network/reserveAvailablePort';
import { withWorkspaceSourceRuntime } from './process/tsxImportHook';
import { startServerLight, resolveServerStartLaunchSpec, type TestDbProvider } from './process/serverLight';
import { runLoggedCommand } from './process/spawnProcess';
import { runCliJson } from './uiE2e/cliJson';

/** FIN composition of committed server/auth/daemon fixtures, with its own database.
 * Provider executables are the only substituted boundary. Account B is a real
 * second Account; no shared QA data or foreign in-flight fixture is consumed. */
export async function startFinJourneyFixture(params: Readonly<{
  testDir: string;
  dbProvider?: TestDbProvider;
  serverEnv?: Record<string, string | undefined>;
  requestObservation?: Omit<Parameters<typeof startHttpRequestRecordingProxy>[0], 'targetBaseUrl'>;
}>) {
  const dbProvider = params.dbProvider ?? 'sqlite';
  const port = await reserveAvailablePort();
  const sourceOptions = withWorkspaceSourceRuntime(process.env).NODE_OPTIONS;
  const requestProxy = params.requestObservation
    ? await startHttpRequestRecordingProxy({ targetBaseUrl: `http://127.0.0.1:${port}`, ...params.requestObservation })
    : undefined;
  // Native requester custody resolves this Home through its published descriptor.
  const serverEnv = { ...process.env, NODE_OPTIONS: sourceOptions, HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
    HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1', ...params.serverEnv,
    HAPPIER_PUBLIC_SERVER_URL: requestProxy?.baseUrl ?? `http://127.0.0.1:${port}` };
  // The published ingress is also the Home audience used by UI key challenges.
  const startedServer = await startServerLight({ testDir: params.testDir, dbProvider, port,
    extraEnv: { ...serverEnv, HAPPIER_CANONICAL_SERVER_URL: serverEnv.HAPPIER_PUBLIC_SERVER_URL } })
    .catch(async error => { await requestProxy?.stop(); throw error; });
  const server = requestProxy ? { ...startedServer, baseUrl: requestProxy.baseUrl } : startedServer;
  const daemons: StartedDaemon[] = [];
  try {
    const features = await fetchJson<unknown>(`${server.baseUrl}/v1/features`);
    const discoveredServerId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (!discoveredServerId) throw new Error('FIN Home did not publish its identity');
    const serverId = discoveredServerId;
    async function createAccount(name: string, options: Readonly<{ enrollPqRecovery?: true }> = {}) {
      const enrolled = options.enrollPqRecovery ? await createPqEnrolledTestAccount(server.baseUrl, serverId) : undefined;
      const auth = enrolled?.auth ?? await createTestAuth(server.baseUrl);
      const terminal = enrolled?.terminal ?? await createTestTerminalAuth(server.baseUrl, auth);
      const credentials = { token: terminal.token, encryption: { type: 'dataKey' as const,
        machineKey: auth.accountMachineKey, publicKey: tweetnacl.box.keyPair.fromSecretKey(auth.accountMachineKey).publicKey },
        credentialProvenance: 'stored_session' as const };
      return { name, auth, credentials, uiCredentials: buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }),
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
      | Pick<Awaited<ReturnType<typeof createAccount>>, 'name' | 'auth'>
      | Readonly<{ name: string; auth: TestSigningAuth; mode: 'plain' }>;
    async function enrollDaemon(account: DaemonAccount, options: Readonly<{
      env?: Record<string, string | undefined>;
      prepareHome?: (homeDir: string) => Promise<void>;
      credentialMode?: Parameters<typeof seedCliAuthForTestAccount>[0]['mode'];
      recoverMachineContentRoot?: true;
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
          return await seedCliAuthForTestAccount({ cliHome: homeDir, serverUrl: server.baseUrl, auth: account.auth,
            mode: options.credentialMode ?? 'dataKey' });
        }
        // A preissued terminal credential cannot produce the signed pairing acknowledgement.
        const login = await runCliJson({ testDir: directory, cliHomeDir: homeDir, serverUrl: server.baseUrl, webappUrl: server.baseUrl,
          env: { ...process.env, NODE_OPTIONS: sourceOptions }, label: 'recovery-pair',
          launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1],
          args: ['auth', 'recovery-key', 'login', '--secrets-json-stdin', '--json'],
          stdin: JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(account.auth.accountSigningSeed) } }),
        });
        if (!login.ok) throw new Error(`FIN recovery pairing refused: ${JSON.stringify(login.error)}`);
        const accountId = readAccountIdFromToken(account.auth.token);
        const loginData = login.data;
        if (!accountId || !loginData || typeof loginData !== 'object'
          || !('accountId' in loginData) || loginData.accountId !== accountId
          || !('serverId' in loginData) || typeof loginData.serverId !== 'string' || !isServerIdFilesystemSafe(loginData.serverId)
          || !('machineId' in loginData) || typeof loginData.machineId !== 'string' || !loginData.machineId) {
          throw new Error('FIN recovery login did not return the expected Account and Machine');
        }
        // The temporary Home is selected through HAPPIER_SERVER_URL. The login
        // reports its active profile even when no persisted profile is selected.
        const { serverId: cliServerId, machineId } = loginData;
        const { serversDir } = resolveCliHomeStoragePaths(homeDir);
        const registration = await readStoredMachineRegistration(resolveMachineRegistrationPath(serversDir, cliServerId));
        if (!registration || resolveRegisteredMachineId(registration, accountId) !== machineId) {
          throw new Error('FIN recovery pairing did not persist the expected Machine registration');
        }
        const stored = decodeStoredCredentials(JSON.parse(await readFile(join(serversDir, cliServerId, 'access.key'), 'utf8')));
        if (!stored || readAccountIdFromToken(stored.token) !== accountId) {
          throw new Error('FIN recovery pairing did not persist the expected Account credential');
        }
        const installation = MachineInstallationIdentityV1Schema.parse(JSON.parse(await readFile(join(homeDir, 'installation-identity.json'), 'utf8')));
        const path = buildMachineContentRootUpgradePathV1(machineId);
        const proof = signPluginInstallationPublisherHeader({ identity: installation, machineId, path, body: null, method: 'GET' });
        const response = await fetch(new URL(path, server.baseUrl), { headers: { authorization: `Bearer ${stored.token}`,
          [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: proof } });
        const requestId = response.headers.get('x-request-id');
        const body: unknown = await response.json();
        if (!response.ok) {
          const error = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
            && /^[a-z0-9_-]+$/i.test(body.error) ? body.error : 'unknown';
          throw new Error(`FIN signed Machine content-root read refused (${response.status}, ${error}, request ${requestId})`);
        }
        const { slot } = MachineContentRootUpgradeStateV1Schema.parse(body);
        if (slot?.phase !== 'ready' || !('source' in slot.acknowledgement) || slot.acknowledgement.source !== 'local-recovery') {
          const producer = requestProxy?.entries().filter(entry => entry.method === 'POST' && entry.path === path).at(-1);
          throw new Error(`FIN signed Machine content-root acknowledgement unavailable (${slot?.phase ?? 'absent'}, read ${requestId}, producer ${producer?.statusCode ?? 'not observed'})`);
        }
        return { serverId: cliServerId, machineId };
      })();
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
    return { server, serverId, sourceOptions, actionServerApiUrl: server.baseUrl, requestProxy,
      createAccount, enrollDaemon, claimHomeOwner,
      async stop() {
        try { await Promise.all(daemons.map(daemon => daemon.stop())); } finally {
          try { await server.stop(); } finally { await requestProxy?.stop(); }
        }
      },
    };
  } catch (error) {
    try { await server.stop(); } finally { await requestProxy?.stop(); }
    throw error;
  }
}
export type FinJourneyFixture = Awaited<ReturnType<typeof startFinJourneyFixture>>;

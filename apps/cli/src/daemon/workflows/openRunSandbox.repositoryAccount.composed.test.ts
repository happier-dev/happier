import { execFile as execFileCallback, spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import { admitAgentStartV1, AutomationRunCauseSchema, createActionExecutor, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { openWorkflowRunSandbox } from './openRunSandbox';
import { createProductionWorkflowRunCoordinator } from './production';
import { createRunRepositoryAccounts, requesterToken, RUN_REPOSITORY, startRunRepositoryForge, startRunRepositoryHome } from './runRepository.testkit';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

// This computer's stored identity and sign-in are files outside the behavior under test.
const custody = vi.hoisted(() => ({ installation: null as unknown }));
vi.mock('@/daemon/identity/currentMachineInstallation', async original => ({
  ...await original<typeof import('@/daemon/identity/currentMachineInstallation')>(),
  readCurrentMachineInstallation: async () => custody.installation,
}));
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(),
  readStoredCredentials: async () => custody.installation ? { token: 'custodian-token', encryption: null } : null }));

const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const { machineId, homeId, branch, service, app, appToken } = RUN_REPOSITORY;
const holder = resolveSessionHolderExecutablePath();
const helper = resolveProcessCustodySupportExecutable('linux');

/** One Run with a saved Sandbox and repository; its only step reads the file that tells the branches apart. */
async function run(input: Readonly<{
  requester: 'custodian' | 'guest';
  /** The accounts that person has connected. The computer's owner always has `own-default` and `own-second`. */
  guestAccounts?: readonly string[];
  choice: Readonly<{ gitAccount: { service: typeof service; accountId: string } } | { gitHubApp: typeof app }>;
  forgeAccepts: string;
  home?: Awaited<ReturnType<typeof startRunRepositoryHome>>;
}>) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'run-repository-account-'));
  const lifetime = new AbortController();
  onTestFinished(async () => { lifetime.abort(); await rm(root, { recursive: true, force: true }); });
  const guest = join(root, 'guest');
  const project = join(root, 'project');
  await Promise.all([mkdir(guest), mkdir(project)]);
  await writeFile(join(guest, 'sentinel.txt'), 'home folder\n');
  const forge = await startRunRepositoryForge(input.forgeAccepts);
  await writeFile(join(root, 'gitconfig'), '');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'));
  const usedByOwner: string[] = [];
  const usedByGuest: string[] = [];
  const plugins = await createAdmittedPluginRuntimeFixture({ happyHomeDir: root, controller: pluginReloadController,
    runtimeOptions: { pluginIds: [...RUN_REPOSITORY.pluginIds], connectedAccounts: createRunRepositoryAccounts(['own-default', 'own-second'], usedByOwner) } });
  onTestFinished(plugins.dispose);
  const guestOwner = createRunRepositoryAccounts(input.guestAccounts ?? [], usedByGuest);
  const requesterCredentials = { token: requesterToken(input.requester), encryption: null };
  const execFile = promisify(execFileCallback);
  const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
  const automationCause = AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: 1 });
  const actions = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['cli'] } });
  const storage = createWorkflowRunStorageTestkit({ runId, accountId: input.requester, machineId,
    origin: { kind: 'automation', automationId: 'saved-sandbox', cause: automationCause } });
  const coordinate = createProductionWorkflowRunCoordinator({
    token: requesterCredentials.token, accountId: input.requester, machineId, storage,
    resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
    isAcceptedAuthorizationCurrent: async () => true,
    resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
    resolveMaterializationHost: async ({ runId, workDepth, directory }) => ({
      effects: { resolveTargetAvailability: async () => true },
      admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
        caller: { kind: 'originless', runId, runDepth: workDepth }, baseline: { machineId, directory },
        ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling }),
    }),
    openRunSandbox: request => openWorkflowRunSandbox({ ...request, requesterAccountId: input.requester, requesterCredentials }, {
      serverId: homeId, installationId: RUN_REPOSITORY.installationId, machineId, custodianAccountId: 'custodian',
      signal: lifetime.signal, activeServerDir: root, readMachineMetadata: () => undefined,
      resolveRequesterScmAccounts: async () => guestOwner,
      holder: { version: 'test', resolveArtifacts: async () => { throw new Error('unexpected holder install'); } },
      // The provider's sandbox is a folder on this computer, reached through the real holder and helper.
      adapter: { acquireRunSandbox: async () => 'sandbox', openSessionTarget: async ({ lifetime: signal }) => ({
        id: 'sandbox', lifetime: signal, home: guest, platform: { os: 'linux', arch: 'x64', home: guest },
        holderPath: holder!, helperPath: helper!, socketDirectory: join(guest, 'run'),
        exec: async (command, signal) => {
          try { return { status: 0, ...await execFile('sh', ['-c', command], { signal }) }; }
          catch (error) {
            const result = error as { code?: number; stdout?: string; stderr?: string };
            return { status: result.code ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
          }
        },
        openChannel: (argv, signal) => {
          const child = spawn(argv[0]!, argv.slice(1), { signal, stdio: ['pipe', 'pipe', 'ignore'] });
          const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
          child.once('error', error => channel.destroy(error));
          return channel;
        },
        putFile: async () => { throw new Error('unexpected provider file write'); },
        ensureWorkspaceRuntime: async () => { throw new Error('unexpected guest runtime install'); },
      }) },
    }),
    execution: {
      credentials: requesterCredentials, serverId: homeId,
      machineAdmissionTransport: async () => { throw new Error('unexpected Machine input RPC'); },
      resolveExistingSessionConversation: async () => { throw new Error('unexpected existing Session'); },
      detachedRun: { actionExecutor: createActionExecutor({}), buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) },
      sessionInput: { enqueue: async () => { throw new Error('unexpected Session input'); }, observe: async () => { throw new Error('unexpected Session input'); } },
      sessionStartup: async () => { throw new Error('unexpected Session'); },
      action: { executor: createActionExecutor({ readActionsSettings: () => actions }),
        buildContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        observeRun: async () => { throw new Error('unexpected child Run'); } },
    },
    onCommittedTransition: () => {},
  });
  const target = { serverId: homeId, machineId };
  const claim = () => coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness, automationId: 'saved-sandbox',
    automationCause, causeWorkDepth: 0,
    definitionEnvelope: JSON.stringify({ t: 'plain', v: {
      executionTarget: { kind: 'session' },
      workspace: { directory: project, sessionPlacement: { kind: 'machine', target,
        configuredSandbox: { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'shared-kept',
          provisioner: { pluginId: 'happier.machine.test', localId: 'sandbox' }, presetId: 'development' },
        projectFiles: { kind: 'git_clone', branch, ...input.choice, source: RUN_REPOSITORY.source } } },
      inlineDefinition: { version: 1, inputs: [], blocks: [{ kind: 'code', id: 'read-marker', input: [], code: `
        const { readFile } = await import('node:fs/promises');
        const marker = await readFile('sentinel.txt', 'utf8');
        if (marker !== 'selected branch\\n') throw new Error('Wrong folder: ' + marker);
        return { outcome: 'continue' };
      ` }] },
    } }) });
  custody.installation = input.home?.installation ?? null;
  const result = await (input.home ? runWithServerHttpBaseUrl(input.home.url, claim) : claim());
  return { result, usedByOwner: [...new Set(usedByOwner)], usedByGuest: [...new Set(usedByGuest)],
    served: forge.requests.filter(({ status }) => status === 200).length };
}

const account = (accountId: string) => ({ gitAccount: { service, accountId } });

afterEach(() => { custody.installation = null; vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe.skipIf(process.platform !== 'linux' || !holder || !helper)('the saved repository of a Run in a Sandbox', { timeout: 120_000 }, () => {
  it('opens with the account its requester chose, not their default or the computer owner’s', async () => {
    const opened = await run({ requester: 'guest', guestAccounts: ['guest-default', 'guest-second'],
      choice: account('guest-second'), forgeAccepts: 'token-guest-second' });
    expect(opened.result, JSON.stringify(opened)).toMatchObject({ state: 'succeeded' });
    expect(opened).toMatchObject({ usedByGuest: ['guest-second'], usedByOwner: [] });
  });

  it('opens with the account the computer’s owner chose for their own Run', async () => {
    const opened = await run({ requester: 'custodian', choice: account('own-second'), forgeAccepts: 'token-own-second' });
    expect(opened.result, JSON.stringify(opened)).toMatchObject({ state: 'succeeded' });
    expect(opened).toMatchObject({ usedByOwner: ['own-second'], usedByGuest: [] });
  });

  it('asks for a sign-in when the requester no longer has the chosen account, whoever else has it', async () => {
    const refused = await run({ requester: 'guest', guestAccounts: ['guest-default'],
      choice: account('own-second'), forgeAccepts: 'token-own-second' });
    expect(refused.result, JSON.stringify(refused)).toMatchObject({ state: 'failed', reason: 'REMOTE_AUTH_REQUIRED' });
    expect(refused).toMatchObject({ usedByOwner: [], usedByGuest: [], served: 0 });
  });

  it.each(['plain', 'e2ee'] as const)('opens with the chosen GitHub App, admitted for the requester (%s Account)', async mode => {
    const home = await startRunRepositoryHome({ mode });
    const opened = await run({ requester: 'guest', choice: { gitHubApp: app }, forgeAccepts: appToken, home });
    expect(opened.result, JSON.stringify(opened)).toMatchObject({ state: 'succeeded' });
    expect(home.issuedFor).toEqual(['guest']);
    expect(opened).toMatchObject({ usedByOwner: [], usedByGuest: [] });
  });

  it('keeps Home’s reason when the requester can no longer read the App’s repository', async () => {
    const home = await startRunRepositoryHome({ mode: 'plain', refuse: 'github_account_access_required' });
    const refused = await run({ requester: 'guest', choice: { gitHubApp: app }, forgeAccepts: appToken, home });
    expect(refused.result, JSON.stringify(refused)).toMatchObject({ state: 'failed', reason: 'github_account_access_required' });
    expect(refused).toMatchObject({ usedByOwner: [], usedByGuest: [], served: 0 });
  });
});

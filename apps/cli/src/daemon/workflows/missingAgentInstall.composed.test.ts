import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import axios from 'axios';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import { accountSettingsParse } from '@happier-dev/protocol';
import { projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { openAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { managedMachineActionEndpointPathV1, ManagedListInputV1Schema, ManagedListOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { HomeGovernanceGetInputV1Schema } from '@happier-dev/protocol/home/governance/actionsV1';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { bindApiSessionSocketMock, createApiSessionSocketStub, createAvailableSessionSpawnMachineSnapshot } from '@/testkit/backends/apiSessionSocketHarness';
import type { RpcHandler } from '@/api/rpc/types';
import { registerMachineAgentInstallJobRpcHandlers } from '@/api/machine/rpcHandlers.agentInstallJobs';
import { createAgentInstallJobOwner } from '@/capabilities/installJobs/agentInstallJobOwner';
import { executeClaimedRun } from '@/daemon/automation/automationRunExecutor';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { MachineActionDirectTargetTransport } from '@/session/actions/createCliActionDeps';
import { logger } from '@/ui/logger';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';

const mocks = vi.hoisted(() => ({ io: vi.fn(), answerCurrentness: vi.fn() }));
// HTTP and Socket.IO are boundaries; admission, materialization, the installer and settlement remain real.
vi.mock('socket.io-client', () => ({ io: mocks.io }));
vi.mock('@/api/client/credentialAxios', async importOriginal => {
  const { answerAccountEncryptionCurrentness } = await import('@/testkit/http/accountEncryptionCurrentnessHome');
  return answerAccountEncryptionCurrentness(
    await importOriginal<typeof import('@/api/client/credentialAxios')>(), mocks.answerCurrentness);
});
import { createProductionDaemonWorkflowRuntime } from './daemonRuntime';

const machineId = 'machine-1';
const accountId = 'account-1';
const homeId = 'home-1';
const agentId = 'fixture';
const identity = { pluginId: 'acme.agent', localId: 'fixture' };
/** The sign-in of the person who presses "Run now", as this computer's daemon receives it. */
const personToken = (account: string) => `fixture.${Buffer.from(JSON.stringify({ sub: account, tokenEpoch: 0,
  provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
const encryptedWitness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'content-key' };

/** The Home's record of the computer this daemon runs on. A Home-made one names no computer that controls it. */
const managedRecord = (overrides: Readonly<Record<string, unknown>> = {}) => ManagedMachineV1Schema.parse({ id: 'managed-1', homeId,
  custodianAccountId: accountId, enrollmentAccountId: accountId, enrolledMachineId: machineId,
  launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
  resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
  allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
  retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, ...overrides });

const block = (id: string) => ({ kind: 'step', id, document: { text: 'reply', references: [], attachments: [] },
  input: [], result: { kind: 'text' } });
// Two steps ask for the same Agent.
const blocks = [block('ask'), block('answer')];
const agentTarget = { kind: 'agent', identity };

type Scenario = Readonly<{
  /** What the Home answers for this computer; null is a refused read. */
  machines?: readonly unknown[] | null;
  recipe?: 'works' | 'fails' | 'hangs';
  folderGone?: true;
  homeAdmission?: 'disabled' | 'lost';
  existingInstall?: true;
  runtime?: 'own' | 'requester';
  /** An encrypted Account's first start: this computer holds no sign-in that reads the Home's record. */
  firstStart?: 'homeDelegated';
  /** The Account whose sign-in presses "Run now". */
  startedBy?: string;
  /** An Agent asks for the start, so the person has to approve it first. */
  asks?: true;
  detectedPlatformSupported?: false;
  /** How many connections the Home opens; the ones after that never do. */
  homeConnections?: number;
  /** Separate users: the person who starts has no user on this computer yet, so nobody knows what it finds there. */
  userNotSetUp?: true;
  /** Where the steps run; a Session unless said otherwise. */
  runsIn?: 'detached_run';
  /** This computer's own answer to what it has fails. */
  localCheck?: 'fails';
}>;

describe.skipIf(process.platform === 'win32')('a Run that needs an Agent this computer does not have', () => {
  const cleanups: Array<() => Promise<unknown>> = [];
  beforeAll(async () => {
    const lease = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: () =>
      resolveExecutablePluginRuntimeRegistry({ pluginIds: ['happier.agent.claude'] }) });
    await lease.release();
  });
  afterAll(async () => { await pluginReloadController.shutdown(); });
  afterEach(async () => {
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function openComputer(scenario: Scenario) {
    const root = await mkdtemp(join(tmpdir(), 'happier-missing-agent-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const bin = join(root, 'bin');
    await mkdir(bin);
    const command = join(bin, agentId);
    const releaseFile = join(root, 'release-install');
    const recipe = { works: `printf '#!/bin/sh\\necho "fixture 1.0.0"\\n' > '${command}' && chmod 755 '${command}'`,
      fails: 'exit 7', hangs: 'exec sleep 60' }[scenario.recipe ?? 'works'];
    const step = [{ cmd: '/bin/sh', args: ['-c', scenario.existingInstall
      ? `while [ ! -f '${releaseFile}' ]; do sleep 0.02; done; ${recipe}` : recipe] }];
    const runtimeSpec: AgentCliRuntimeDescriptor = { id: agentId, title: 'Fixture', binaryName: agentId,
      sourcePreferenceDefault: 'system-first', managedInstall: null, manualInstallKind: 'vendor_recipe',
      manualInstallRecipes: { linux: step, darwin: step }, acceptsJavaScriptFileOverride: false };
    const owner = createAgentInstallJobOwner({
      readRegistry: () => ({ agents: [{ id: agentId, runtimeSpec, pluginId: identity.pluginId }], managedDependencies: [] }),
      env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: [bin, '/usr/bin', '/bin'].join(delimiter) } });
    cleanups.push(() => owner.shutdown());
    const handlers = new Map<string, RpcHandler>();
    registerMachineAgentInstallJobRpcHandlers({ owner,
      rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler as RpcHandler); } } });
    const installs: unknown[] = [];
    const installResponses: unknown[] = [];

    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1, signingKeyFingerprint: null,
      contentKeyFingerprint: null, updatedAt: 1 });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: {
        ...createAvailableSessionSpawnMachineSnapshot(machineId), storageMode: 'plain', accountId } } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain',
        v: scenario.asks ? { actionsSettingsV1: { v: 1, actions: { 'workflow.run.start': { approvalRequiredSurfaces: ['mcp'] } } } } : {} }, version: 1 } };
      if (path === '/v1/artifacts') return { status: 200, data: new URL(String(url)).search
        ? { items: [], hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } } : [] };
      throw Object.assign(new Error(`Unexpected Home read ${path}`), { response: { status: 404, data: {} } });
    });
    const request = axios.request.bind(axios);
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (new URL(String(config.url)).pathname !== '/v1/home/governance/get') return request(config);
      expect(config.method).toBe('POST');
      expect(HomeGovernanceGetInputV1Schema.parse(config.data)).toEqual({ projection: 'session_defaults' });
      return { status: 200, data: HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }) };
    });
    const accepted: unknown[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const path = new URL(String(url)).pathname;
      if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return projectAccountRowsReadHttpResponse([], path, body);
      if (path === managedMachineActionEndpointPathV1('machines.managed.list')) {
        expect(ManagedListInputV1Schema.parse(body)).toEqual({ homeId, enrolledMachineId: machineId });
        if (!scenario.machines) throw Object.assign(new Error('Home read refused'), { response: { status: 403, data: {} } });
        return { status: 200, data: ManagedListOutputV1Schema.parse({ machines: scenario.machines }) };
      }
      if (body && typeof body === 'object' && 'operation' in body && body.operation === 'get') {
        throw Object.assign(new Error('run_not_found'), { isAxiosError: true, response: { status: 404, data: { error: 'run_not_found' } } });
      }
      if (body && typeof body === 'object' && 'operation' in body
        && (body.operation === 'accepted-snapshot.resolve' || body.operation === 'admit')) {
        accepted.push(body);
        if (body.operation === 'admit' && scenario.homeAdmission === 'disabled') {
          throw Object.assign(new Error('Workflows off'), { isAxiosError: true, response: { status: 409, data: { error: 'feature_disabled' } } });
        }
        if (body.operation === 'admit' && scenario.homeAdmission === 'lost') {
          throw Object.assign(new Error('Connection reset'), { isAxiosError: true, code: 'ECONNRESET' });
        }
        throw new Error('accepted_snapshot_captured');
      }
      throw new Error(`Unexpected Home write ${path}`);
    });
    const answerMachineRead = async (method: string) => {
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1,
        projection: { v: 2, generation: 1, agentsById: { [agentId]: { id: agentId, identity,
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } };
      const installed = await access(command).then(() => true, () => false);
      if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
        [`cli.${agentId}`]: { ok: true, data: { installed,
          ...(scenario.userNotSetUp && !installed ? { preparation: 'member_not_prepared' } : {}),
          version: null, latestVersion: null, update: { supported: false, command: null },
          signIn: { status: 'unknown', loginSupport: 'unsupported' },
          platform: scenario.detectedPlatformSupported === false ? { supported: false, reason: 'arch' } : { supported: true },
          install: { available: true, mode: 'vendor_recipe', sizeBytes: null, guideUrl: null }, dependencies: [] } },
        'tool.executionRuns': { ok: true, data: { available: true, features: { detachedScope: true },
          backends: { [agentId]: { available: true } } } },
      } };
      throw new Error(`Unexpected Machine read ${method}`);
    };
    const homeSocket = createApiSessionSocketStub({ async emitWithAck(event, payload) {
      if (event !== SOCKET_RPC_EVENTS.CALL || !payload || typeof payload !== 'object' || !('method' in payload)
        || typeof payload.method !== 'string' || !('params' in payload)) throw new Error('Unexpected Machine RPC');
      const method = payload.method.slice(`${machineId}:`.length);
      const decoded = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
      const result = await answerMachineRead(method);
      return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, result, decoded.callId) };
    } });
    bindApiSessionSocketMock(mocks.io, homeSocket);
    if (scenario.homeConnections !== undefined) {
      const silent = createApiSessionSocketStub();
      silent.connect.mockImplementation(() => silent);
      let opened = 0;
      mocks.io.mockImplementation(() => opened++ < scenario.homeConnections! ? homeSocket : silent);
    }

    // The daemon's own ingress adds the admission Home gave the requester to a local Machine call.
    const invoke: MachineActionDirectTargetTransport['invoke'] = async (method, request, options) => {
      const handler = handlers.get(method);
      if (!handler) {
        if (scenario.localCheck === 'fails') throw new Error('detect broke, API_KEY=not-a-real-key');
        return await answerMachineRead(method);
      }
      installs.push(request);
      const response = await handler(request, { signal: options?.signal ?? new AbortController().signal,
        machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
          installationId: 'installation-1', role: 'manage', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true });
      installResponses.push(response);
      return response;
    };
    return { root, owner, installs, installResponses, accepted, transport: { machineId, invoke },
      releaseInstall: () => writeFile(releaseFile, '') };
  }

  /** What a schedule does: the Home's claim reaches this computer's daemon. */
  async function startRun(scenario: Scenario) {
    const { root, owner, installs, accepted, transport } = await openComputer(scenario);
    const runtime = createProductionDaemonWorkflowRuntime({ credentials: { token: 'token', encryption: null }, accountId,
      ...(scenario.runtime === 'requester' ? {} : { machineOwnRuntime: true }) });
    const coordinate = runtime.createCoordinatorForMachine({ machineId, serverIdentityId: homeId,
      ...(scenario.firstStart === 'homeDelegated' ? { homeMadeOwnComputer: true } : {}),
      machineAdmissionTransport: async () => { throw new Error('No Session effect before the accepted snapshot'); },
      machineActionDirectTargetTransport: transport,
    });
    const failRun = vi.fn(async (_failure: Parameters<Parameters<typeof executeClaimedRun>[0]['claimClient']['failRun']>[0]) => {});
    const stop = new AbortController();
    const claimedDefinition = { inlineDefinition: { version: 1, inputs: [], defaults: { engine: { agentTarget } }, blocks },
      workspace: { directory: root }, executionTarget: { kind: 'session' } };
    const results: unknown[] = [];
    const finished = executeClaimedRun({ machineId, heartbeatMs: 60_000, leaseDurationMs: 120_000, signal: stop.signal,
      claimClient: { heartbeatRun: async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs, failRun },
      coordinateWorkflowRun: async claim => {
        const result = await coordinate(!scenario.firstStart ? claim : { ...claim, accountCurrentness: encryptedWitness,
          restrictedFirstStart: { v: 1, runId: 'run-1', automationRunId: 'run-1', automationId: 'automation-1', accountId,
            accountCurrentness: encryptedWitness, templateVersion: 1, armingGrantId: 'arming-1', definition: claimedDefinition,
            triggerEvidence: null, launchFacts: projectWorkflowMaterializationLaunchFacts(accountSettingsParse({})),
            runDataKey: new Uint8Array(32).fill(3), recipientKeyEnvelopes: [],
            grant: {} } as never });
        results.push(result);
        return result;
      },
      resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness }),
      claimed: { protocol: 'v3', accountCurrentness: witness, automation: { id: 'automation-1', name: 'Morning', enabled: true },
        run: { id: 'run-1', automationId: 'automation-1', revision: 0, attempt: 1, leaseExpiresAt: Date.now() + 120_000,
          recipeKind: 'workflow-v2', triggerId: null, cause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
          executionInputEnvelope: JSON.stringify({ t: 'plain', v: claimedDefinition }),
          resultDelivery: { kind: 'none' } } },
    });
    return { finished, stop, owner, installs, accepted, results, failRun, readFailure: () => {
      const envelope = failRun.mock.calls[0]?.[0].errorDetailEnvelope;
      return openAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'plain', envelope: JSON.parse(String(envelope)) });
    } };
  }

  /** What "Run now" does: this computer's daemon receives the person's own start. */
  async function runNow(scenario: Scenario) {
    const { root, owner, installs, installResponses, accepted, transport, releaseInstall } = await openComputer(scenario);
    const existing = scenario.existingInstall
      ? await transport.invoke(RPC_METHODS.DAEMON_AGENTS_INSTALL_START, { agentId, intent: 'install', consent: { vendorRecipe: true } })
      : undefined;
    const stop = new AbortController();
    const finished = createCliActionExecutorFromCredentials({
      credentials: { token: personToken(scenario.startedBy ?? accountId), encryption: null, credentialProvenance: 'stored_session' },
      serverId: homeId, serverIdentityId: homeId, serverApiUrl: 'https://home.test', machineId, machineActionDirectTargetTransport: transport,
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { workflows: { enabled: true } }, capabilities: {} }) }),
    }).execute('workflow.run.start', { runId: '00000000-0000-4000-8000-000000000001',
      source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: { agentTarget }, blocks } },
      ...(scenario.runsIn ? { executionTarget: { kind: scenario.runsIn } } : {}) }, {
      ...(scenario.asks ? { surface: 'mcp', authority: 'account_automation' } : { surface: 'ui', authority: 'present_user' }), signal: stop.signal,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: scenario.folderGone ? join(root, 'gone') : root } },
    });
    return { finished, stop, owner, installs, installResponses, accepted, existing, releaseInstall };
  }

  it('installs it for the person who presses "Run now" as for a schedule, then starts', async () => {
    const run = await runNow({ machines: [managedRecord()] });
    const result = await run.finished;
    expect(run.installs, JSON.stringify(result)).toHaveLength(1);
    expect(run.accepted, JSON.stringify(result)).not.toEqual([]);
  });

  it('starts "Run now" and a schedule for a person without a user here yet, whose first Session sets it up', async () => {
    const now = await runNow({ machines: [], userNotSetUp: true });
    const result = await now.finished;
    expect(now.accepted, JSON.stringify(result)).not.toEqual([]);
    expect(now.installs).toEqual([]);

    const scheduled = await startRun({ machines: [], userNotSetUp: true });
    await scheduled.finished;
    expect(scheduled.failRun.mock.calls).toEqual([]);
    expect(scheduled.accepted).not.toEqual([]);
    expect(scheduled.installs).toEqual([]);
  });

  it.each<[string, Scenario]>([
    ['a Session step', {}], ['a background step', { runsIn: 'detached_run' }],
  ])('still installs the Agent first on a computer the Home made, when the person has no user there yet, for %s', async (_name, scenario) => {
    const run = await runNow({ machines: [managedRecord()], userNotSetUp: true, ...scenario });
    const result = await run.finished;
    expect(run.installs, JSON.stringify(result)).toHaveLength(1);
    expect(run.accepted, JSON.stringify(result)).not.toEqual([]);
  });

  it('refuses a background step for a person without a user here with that cause, not a missing Agent', async () => {
    const run = await runNow({ machines: [], userNotSetUp: true, runsIn: 'detached_run' });
    await expect(run.finished).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { reason: 'detached_execution_unavailable', agentId, blockId: 'ask', errorCode: 'member_not_prepared' } });
    expect(run.accepted).toEqual([]);
  });

  it.each<[string, Scenario]>([
    ['a computer the Home did not make', { machines: [] }],
    ['a computer made for another person', { machines: [managedRecord({ custodianAccountId: 'account-2' })] }],
    ['a record that cannot be read', { machines: null }],
    ['another person who starts it', { machines: [managedRecord()], startedBy: 'account-2' }],
  ])('keeps the refusal of "Run now" and installs nothing for %s', async (_name, scenario) => {
    const run = await runNow(scenario);
    await expect(run.finished).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { reason: 'agent_not_installed', agentId, blockId: 'ask' } });
    expect(run.installs).toEqual([]);
    expect(run.accepted).toEqual([]);
  });

  it('installs nothing while a start still waits for the person\'s approval', async () => {
    const run = await runNow({ machines: [managedRecord()], asks: true });
    await run.finished;
    // The start got as far as saving the approval request at the Home, past the check of the computer.
    expect(vi.mocked(axios.post).mock.calls.map(([url]) => new URL(String(url)).pathname)).toContain('/v1/artifacts/read');
    expect(run.installs).toEqual([]);
    expect(run.accepted).toEqual([]);
  });

  it('ends "Run now" with the installer\'s reason when the install fails', async () => {
    const run = await runNow({ machines: [managedRecord()], recipe: 'fails' });
    await expect(run.finished).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable',
      effectAttempted: false, details: { reason: 'agent_not_installed', agentId, blockId: 'ask', errorCode: 'install_failed' } });
    expect(run.installs).toHaveLength(1);
    expect(run.accepted).toEqual([]);
  });

  it('refuses a missing folder before admitting a Run', async () => {
    const run = await runNow({ machines: [managedRecord()], folderGone: true });
    await expect(run.finished).resolves.toMatchObject({
      ok: false, errorCode: 'target_unavailable', effectAttempted: false,
      details: { reason: 'workspace_unavailable', errorCode: 'workspace_unavailable' },
    });
    expect(run.accepted).toEqual([]);
  });

  it.each([
    { homeAdmission: 'disabled', errorCode: 'feature_disabled', refusedBeforeEffect: true },
    { homeAdmission: 'lost', errorCode: 'workflow_outcome_unresolved', refusedBeforeEffect: false },
  ] as const)('reports an admission reply from Home as $errorCode ($homeAdmission)', async ({ homeAdmission, errorCode, refusedBeforeEffect }) => {
    const run = await runNow({ machines: [managedRecord()], homeAdmission });
    const result = await run.finished;
    expect(run.accepted).toContainEqual(expect.objectContaining({ operation: 'admit' }));
    expect(result).toMatchObject({ ok: false, errorCode });
    if (refusedBeforeEffect) expect(result).toHaveProperty('effectAttempted', false);
    else expect(result).not.toHaveProperty('effectAttempted', false);
  });

  it('stops the installer when "Run now" is stopped during the install', async () => {
    const run = await runNow({ machines: [managedRecord()], recipe: 'hangs' });
    await vi.waitFor(() => expect(run.owner.list(accountId)).toMatchObject({ ok: true, jobs: [{ agentId, done: false }] }), { timeout: 20_000 });
    run.stop.abort();
    await run.finished.catch(() => undefined);
    expect(run.accepted).toEqual([]);
    await vi.waitFor(() => expect(run.owner.list(accountId)).toMatchObject({ jobs: [{ outcome: { code: 'cancelled' } }] }));
  });

  it('lets a Machine install finish after a Workflow stops waiting for it', async () => {
    const run = await runNow({ machines: [managedRecord()], existingInstall: true });
    try {
      expect(run.existing, JSON.stringify(run.existing)).toMatchObject({ ok: true, jobId: expect.any(String) });
      await vi.waitFor(() => expect(run.installs).toEqual([
        expect.objectContaining({ agentId, intent: 'install' }),
        expect.objectContaining({ agentId, intent: 'install', waitForTerminal: true }),
      ]));
      run.stop.abort();
      await run.finished.catch(() => undefined);
      await vi.waitFor(() => expect(run.installResponses).toContainEqual(expect.objectContaining({ ok: false, errorCode: 'cancelled' })));
      expect(run.accepted).toEqual([]);
      expect(run.owner.list(accountId)).toMatchObject({ jobs: [{ done: false }] });
    } finally {
      await run.releaseInstall();
    }
    await vi.waitFor(() => expect(run.owner.list(accountId)).toMatchObject({ jobs: [{ outcome: { kind: 'succeeded' } }] }));
  });

  it.each<[string, Scenario]>([
    ['the Home record', { machines: [managedRecord()] }],
    ['an encrypted Account\'s first start, delegated by the Home', { machines: null, firstStart: 'homeDelegated' }],
    ['the same start with its own sealed credentials', { machines: null, firstStart: 'homeDelegated', runtime: 'requester' }],
  ])('installs it once on a computer the Home made for this person, then starts (%s)', async (_name, scenario) => {
    const run = await startRun(scenario);
    await run.finished;
    expect(run.failRun.mock.calls).toEqual([]);
    expect(run.accepted).not.toEqual([]);
    // Two steps ask for the same Agent.
    expect(run.installs).toHaveLength(1);
  });

  it('checks this computer without a new connection through the Home', async () => {
    const run = await startRun({ machines: [managedRecord()], homeConnections: 1 });
    await run.finished;
    expect(run.failRun.mock.calls).toEqual([]);
    expect(run.accepted).not.toEqual([]);
    expect(run.installs).toHaveLength(1);
  }, 30_000);

  it('says the computer could not be checked, and logs why without secrets', async () => {
    const warn = vi.spyOn(logger, 'warnLocalFile');
    const run = await startRun({ machines: [managedRecord()], localCheck: 'fails' });
    await run.finished;
    expect(run.accepted).toEqual([]);
    expect(run.failRun.mock.calls[0]?.[0]).toMatchObject({ errorCode: 'target_unavailable' });
    expect(run.readFailure()).toMatchObject({ kind: 'available',
      failureCause: { errorCode: 'target_unavailable', diagnostic: { reason: 'machine_check_failed' } } });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('detect broke');
    expect(logged).not.toContain('not-a-real-key');
  });

  it.each<[string, Scenario]>([
    ['a computer the Home did not make', { machines: [] }],
    ['a computer another computer made', { machines: [managedRecord({
      controller: { machineId: 'laptop', installationId: 'laptop-installation' } })] }],
    ['a computer made for another person', { machines: [managedRecord({ custodianAccountId: 'account-2' })] }],
    ['a computer enrolled for another person', { machines: [managedRecord({ enrollmentAccountId: 'account-2' })] }],
    ['a record of another computer', { machines: [managedRecord({ enrolledMachineId: 'machine-2' })] }],
    ['a record that cannot be read', { machines: null }],
    ['another person\'s Run', { machines: [managedRecord()], runtime: 'requester' }],
  ])('installs nothing and says the Agent is missing for %s', async (_name, scenario) => {
    const run = await startRun(scenario);
    await run.finished;
    expect(run.installs).toEqual([]);
    expect(run.accepted).toEqual([]);
    expect(run.readFailure()).toMatchObject({ kind: 'available',
      detail: 'Selected Agent is not installed on this Machine (agent_not_installed) (block ask)',
      failureCause: { errorCode: 'target_unavailable', diagnostic: { reason: 'agent_not_installed' } } });
  });

  it('ends the Run with the installer\'s reason when the install fails', async () => {
    const run = await startRun({ machines: [managedRecord()], recipe: 'fails' });
    await run.finished;
    expect(run.installs).toHaveLength(1);
    expect(run.accepted).toEqual([]);
    expect(run.readFailure()).toMatchObject({ kind: 'available',
      detail: 'Could not install the selected Agent on this Machine (install_failed) (block ask)',
      failureCause: { errorCode: 'target_unavailable', nativeErrorReason: 'install_failed',
        diagnostic: { reason: 'agent_not_installed' } } });
  });

  it('keeps today\'s refusal for what else is missing after the install', async () => {
    const run = await startRun({ machines: [managedRecord()], detectedPlatformSupported: false });
    await run.finished;
    expect(run.installs).toHaveLength(1);
    expect(run.readFailure()).toMatchObject({ failureCause: { diagnostic: { reason: 'platform_unsupported', platformReason: 'arch' } } });
  });

  it('ends as stopped, and stops the installer, when the Run is stopped during the install', async () => {
    const run = await startRun({ machines: [managedRecord()], recipe: 'hangs' });
    await vi.waitFor(() => expect(run.owner.list(accountId)).toMatchObject({ ok: true, jobs: [{ agentId, done: false }] }), { timeout: 20_000 });
    // The install is work of its own, so the computer does not count as idle meanwhile.
    expect(run.owner.activity.read()).toMatchObject({ items: [{ state: 'active' }] });
    run.stop.abort();
    await expect(run.finished).resolves.toEqual({ custodySettled: false });
    expect(run.failRun).not.toHaveBeenCalled();
    expect(run.accepted).toEqual([]);
    await vi.waitFor(() => expect(run.owner.list(accountId)).toMatchObject({ jobs: [{ outcome: { code: 'cancelled' } }] }));
  });
});

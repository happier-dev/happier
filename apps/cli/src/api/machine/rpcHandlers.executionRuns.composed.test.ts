import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { appendFile, chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { PROJECT_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { invokeHostReviewedChildV1, readHostReviewedChildRootV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { ExecutionRunListResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandler, RpcHandlerConfig } from '@/api/rpc/types';
import { createInstalledProjectAgentLaunchFixture } from '@/daemon/testkit/installedProjectAgentLaunchFixture';
import { prepareProjectAgentLaunch } from '@/workspaces/projectSetup/projectAgentLaunch';
import { projectRuntimeAccountRowsInput } from '@/workspaces/projectAccountRows';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import type { ActionOperationDomainOwner } from '@/daemon/actionOperations/actionOperationTypes';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { writeCredentialsTokenOnly, writeDaemonState } from '@/persistence';
import { PROCESS_OWNER_ENV_KEY, parseProcessOwnerTag } from '@/processes/ownerTag';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { PtyExitEvent, PtyProcess, PtySpawnParams } from '@/terminal/pty/provider';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { registerMachineRpcHandlers } from './rpcHandlers';
import { requireSessionHolderExecutablePath } from '@/subprocess/supervision/sessionHolder';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { admitRequesterAccountActionContext, prepareRequesterAccountActionContext, readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { decodeBase64 } from '@/api/encryption';
import type { AccountSettingsSnapshotResolver } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { buildRoleArtifactHeaderV1, type RoleArtifactV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, FeaturesResponseSchema, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { DaemonExecutionRunBrokerAuthorityResponseV1Schema } from '@happier-dev/protocol/daemon/executionRuns';
import { createDetachedRunTeamCredentialProviderBindingPreparer } from '@/daemon/providers/sessionTeamCredentialProviderBindingComposition';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { buildBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { readMachineAgentIsolationPolicyV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { observeAgentIsolationNativeReadiness, type AgentIsolationReadinessSystem } from '@/daemon/agentIsolation/agentIsolationReadiness';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { retainVerifiedExternalActionRequester, type HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';

const ptyBoundary = vi.hoisted(() => ({ spawns: [] as Array<{ launch: PtySpawnParams; finish(): void }> }));
const nativeBoundary = vi.hoisted(() => ({ home: '', adapter: '' }));
// Only the OS identity switch and ACL commands are substituted. The real
// readiness owner, frame reader, materialization and native child remain live.
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual,
    spawn: ((command: string, args?: readonly string[], options?: import('node:child_process').SpawnOptions) => command === 'sudo' && nativeBoundary.adapter
      ? actual.spawn(process.execPath, ['--conditions=happier-source', '--import', createRequire(import.meta.url).resolve('tsx'), nativeBoundary.adapter], options)
      : actual.spawn(command, [...args ?? []], options)) as typeof actual.spawn,
    execFile: (...args: unknown[]) => {
      if (args[0] === 'setfacl') {
        const callback = args.at(-1);
        if (typeof callback === 'function') callback(null, '', '');
        return undefined;
      }
      if (args[0] === 'getent' && nativeBoundary.home) return Reflect.apply(actual.execFile, undefined,
        [process.execPath, ['-e', 'process.stdout.write(process.argv[1])', nativePasswd()], ...args.slice(2)]);
      return Reflect.apply(actual.execFile, undefined, args);
    },
  };
});
vi.mock('cross-spawn', async original => {
  const actual = await original<{ default: typeof import('cross-spawn') }>();
  const native = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  return { ...actual, default: (command: string, args?: readonly string[], options?: import('node:child_process').SpawnOptions) =>
    command === 'sudo' && nativeBoundary.adapter
      ? native.spawn(process.execPath, ['--conditions=happier-source', '--import', createRequire(import.meta.url).resolve('tsx'), nativeBoundary.adapter], options)
      : actual.default(command, [...args ?? []], options) };
});
vi.mock('@happier-dev/cli-common/process', async original => {
  const actual = await original<typeof import('@happier-dev/cli-common/process')>();
  return { ...actual, execFileWithDeadline: async (...args: Parameters<typeof actual.execFileWithDeadline>) => {
    if (args[0] === 'getent' && nativeBoundary.home) return { stdout: args[1]?.includes('group')
      ? `${args[1].at(-1)}:x:${(process.getgid?.() ?? 1) + 1}:\n` : nativePasswd(), stderr: '' };
    if (args[0] === 'sudo' && nativeBoundary.adapter) return actual.execFileWithDeadline(process.execPath,
      ['--conditions=happier-source', '--import', createRequire(import.meta.url).resolve('tsx'), nativeBoundary.adapter], args[2]);
    return actual.execFileWithDeadline(...args);
  } };
});

function nativePasswd() {
  return `happier-agent:x:${(process.getuid?.() ?? 1) + 1}:${(process.getgid?.() ?? 1) + 1}::${nativeBoundary.home}:/usr/sbin/nologin\n`;
}

async function prepareNativeIsolationBoundary(directory: string, cwd: string) {
  nativeBoundary.home = join(directory, 'native-home');
  await mkdir(nativeBoundary.home, { mode: 0o700 });
  nativeBoundary.adapter = join(directory, 'native-identity-boundary.mjs');
  await writeFile(nativeBoundary.adapter, `
    import { readAgentLaunchFrame } from ${JSON.stringify(new URL('../../daemon/agentIsolation/agentLaunchFrame.ts', import.meta.url).href)};
    import { executeAgentLaunchPayload } from ${JSON.stringify(new URL('../../daemon/agentIsolation/agentLaunchShim.ts', import.meta.url).href)};
    const frame = await readAgentLaunchFrame(process.stdin, undefined, true);
    const result = await executeAgentLaunchPayload(frame, { agentHome: ${JSON.stringify(nativeBoundary.home)},
      input: process.stdin, stdout: process.stdout, stderr: process.stderr });
    process.exitCode = result.code ?? 1;
  `);
  const system: AgentIsolationReadinessSystem = { run: async (command, args, options) => {
    if (command === 'getent') return { stdout: args.includes('group')
      ? `${args.at(-1)}:x:${(process.getgid?.() ?? 1) + 1}:\n` : nativePasswd(), stderr: '' };
    if (command !== 'sudo' || !options?.inputBytes) throw new Error('Unexpected native readiness OS operation');
    const frame = await readAgentLaunchFrame(Readable.from([options.inputBytes], { objectMode: false }));
    if ('action' in frame) throw new Error('Expected native readiness launch');
    const header = Buffer.from(frame.selectedMaterials.find(file => file.relativePath === 'files/headers')!.contentBase64,
      'base64').toString('utf8').trim().slice('Authorization: '.length);
    for (const authorization of [header, undefined]) await new Promise<void>((resolve, reject) => {
      const request = httpRequest({ socketPath: frame.args[7], path: '/readiness',
        ...(authorization ? { headers: { authorization } } : {}) }, response => {
        response.resume(); response.once('end', resolve);
      });
      request.once('error', reject); request.end();
    });
    for (const root of frame.args.slice(10)) {
      await appendFile(join(root, 'daemon'), 'agent');
      await writeFile(join(root, 'agent'), 'agent');
    }
    return { stdout: Buffer.from(frame.selectedMaterials.find(file => file.relativePath === 'files/challenge')!.contentBase64,
      'base64'), stderr: Buffer.alloc(0) };
  } };
  const { status } = await observeAgentIsolationNativeReadiness({ installedCli: process.execPath, roots: [cwd], privateRoots: [], system });
  expect(status).toMatchObject({ kind: 'effective' });
  const policy = readMachineAgentIsolationPolicyV1({ agentIsolation: { enabled: true } });
  if (policy.status !== 'ready') throw new Error('Fixture isolation policy unavailable');
  expect(policy.policy.enabled).toBe(true);
  return { ...policy.policy, status, workspaceRoots: [cwd, nativeBoundary.home] };
}

const requesterAccountToken = `e30.${Buffer.from(JSON.stringify({ sub: 'requester',
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
})).toString('base64url')}.signature`;
// Native PTY creation is the setup-process boundary. The finite terminal,
// reservation, review producer and Run controller remain their real owners.
vi.mock('@/terminal/pty/provider', async importOriginal => ({
  ...await importOriginal<typeof import('@/terminal/pty/provider')>(),
  createNodePtyProvider: () => ({ spawn(launch: PtySpawnParams) {
    const exits = new Set<(event: PtyExitEvent) => void>();
    const pty: PtyProcess = { pid: 2_147_483_647, ownedProcessGroupId: 2_147_483_647,
      write() {}, resize() {}, kill() {}, onData: () => ({ dispose() {} }),
      onExit(listener) { exits.add(listener); return { dispose: () => { exits.delete(listener); } }; } };
    ptyBoundary.spawns.push({ launch, finish() { for (const listener of exits) listener({ exitCode: 0, signal: 0 }); } });
    return pty;
  } }),
}));

describe('detached execution-run Machine composition', () => {
  // Network boundaries stay installed until every real Run/Account owner closes.
  beforeEach(() => onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); ptyBoundary.spawns.length = 0; }));

  it('refuses detached reads without requester custody on the installed Machine transport', async () => {
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine-detached', encryptionMode: 'plain' });
    const registration = registerMachineRpcHandlers({
      rpcHandlerManager: rpc,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
      deps: { currentMachineId: 'machine-detached' },
    });
    // HTTP is a genuine system boundary. Installed transport alone supplies
    // no requester Account proof for detached Run reads.
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('network unavailable'));
    const deps = createCliActionDeps({
      sessionId: 'cli-global', token: 'token', mode: 'plain', ctx: null,
      credentials: { token: 'token', encryption: null },
      machineActionDirectTargetTransport: {
        machineId: 'machine-detached',
        invoke: (method, request, options) => rpc.invokeLocal(method, request, options),
      },
    });
    try {
      const options = { exactMachineId: 'machine-detached' };
      const listed = await deps.executionRunList(null, { limit: 3 }, options);
      expect(listed).toMatchObject({ ok: false, code: 'execution_run_target_unavailable' });
      await expect(deps.executionRunGet(null, { runId: 'missing-run' }, options))
        .resolves.toMatchObject({ ok: false, code: 'execution_run_target_unavailable' });
    } finally {
      await registration.dispose();
    }
  });

  it('retains the preparation decision owner in the installed Machine Project runtime', async () => {
    const h = await createInstalledProjectAgentLaunchFixture();
    // The real external-operation projection reads the installed Account's
    // credential partition even when this Project operation does not exist.
    await writeCredentialsTokenOnly({ token: requesterAccountToken });
    const runtime = await h.machine.resolveProjectFiniteRuntime({ signal: h.signal, requesterSessionBootstrap: h.f.bootstrap });
    if (!runtime) throw new Error('Missing installed requester Project runtime');
    await expect(runtime.operationRuntime.decideSetupReview(
      { accountId: 'requester', machineId: 'machine' }, randomUUID(),
      { serverId: 'session-home', machineId: 'machine', workspaceId: 'workspace', rootPath: h.cwd }, 'setup',
      { reviewedEffectDigest: 'missing-effect', skipForInvocation: false },
    )).resolves.toBeNull();
  });

  it('detaches the original Run operation owner when Machine registration is disposed', async () => {
    const actionOperations = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'requester' });
    let runOwner: ActionOperationDomainOwner | undefined;
    const registration = registerMachineRpcHandlers({
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' }),
      handlers: { spawnSession: async () => ({ type: 'success', sessionId: 'unused' }), stopSession: async () => true, requestShutdown() {},
      },
      deps: { currentMachineId: 'machine', actionOperations: { ...actionOperations,
        attachOwner(owner) {
          // Observe the actual constructor attachment while preserving the
          // canonical owner's attachment and subscription lifecycle.
          if (owner.actionIds.includes('execution.run.start')) runOwner = owner;
          return actionOperations.attachOwner(owner);
        },
      } },
    });
    onTestFinished(() => registration.dispose());
    const attachedRunOwner = runOwner;
    if (!attachedRunOwner) throw new Error('The Machine constructor did not attach its Run operation owner');
    expect(() => actionOperations.attachOwner(attachedRunOwner)).toThrow('action_operation_domain_owner_already_attached');
    await registration.dispose();
    const detach = actionOperations.attachOwner(attachedRunOwner);
    detach();
  });

  it.runIf(process.platform === 'linux').each([
    { requesterKind: 'session', rootActionId: 'execution.run.start' },
    { requesterKind: 'account', rootActionId: 'execution.run.start' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', transport: 'retained_root' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', transport: 'reviewed_child' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', transport: 'reviewed_review_child' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', transport: 'host_workflow_review' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', transport: 'host_workflow_review', brokeredTeamGrant: true },
    // A detached Workflow reviewer reads the exact capture of the Run's admitted
    // origin Session, as its starter would directly, and nothing else.
    { requesterKind: 'account', rootActionId: 'execution.run.start', transport: 'host_workflow_review', originCapture: 'starter_origin' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', transport: 'host_workflow_review', originCapture: 'other_session' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', transport: 'host_workflow_review', originCapture: 'other_account' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', transport: 'host_workflow_review', originCapture: 'team_member' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', transport: 'host_workflow_review', originCapture: 'no_origin' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', roleId: 'scout' },
    { requesterKind: 'account', rootActionId: 'review.start', roleId: 'custom-review' },
    { requesterKind: 'account', rootActionId: 'review.start', roleId: 'builder' },
    { requesterKind: 'account', rootActionId: 'scm.diffSummary.generate' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', selectedMcp: 'owner' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', selectedMcp: 'member' },
    { requesterKind: 'account', rootActionId: 'execution.run.start', selectedMcp: 'foreign-requester' },
  ] as const)('carries the captured $requesterKind requester under $rootActionId through real Action dispatch and Machine registration ($selectedMcp, Role $roleId, $transport, origin capture $originCapture, brokered Team grant $brokeredTeamGrant)', async row => {
    const { requesterKind, rootActionId } = row;
    const originCapture = 'originCapture' in row ? row.originCapture : undefined;
    const selectedMcp = 'selectedMcp' in row ? row.selectedMcp : undefined;
    const roleId = 'roleId' in row ? row.roleId : undefined;
    const brokeredTeamGrant = 'brokeredTeamGrant' in row;
    const retainedRoot = 'transport' in row && row.transport === 'retained_root';
    const hostWorkflowReview = 'transport' in row && row.transport === 'host_workflow_review';
    const publicReviewChild = 'transport' in row && (row.transport === 'reviewed_review_child' || hostWorkflowReview);
    const reviewedChild = 'transport' in row && (row.transport === 'reviewed_child' || row.transport === 'reviewed_review_child');
    const retainedRequester = retainedRoot || reviewedChild || hostWorkflowReview;
    const reviewRole = { name: 'Writable review', instructions: 'Inspect the selected comparison.',
      runsAs: { kind: 'background_run', intent: 'review' }, workspaceWrites: 'allow', secondOpinion: 'off', enabled: true } satisfies RoleArtifactV1;
    const custodianAccountId = selectedMcp === 'member' || brokeredTeamGrant ? 'other-custodian' : 'requester';
    const actorAccountId = selectedMcp === 'foreign-requester' ? 'member' : 'requester';
    const memberCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'member',
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.signature`, encryption: null };
    // Each fixture owns a different Home transport, including detached cleanup.
    const serverHttpBaseUrl = `https://${randomUUID()}.session-home.test`;
    let phase = 'Project fixture admission';
    const homeReads: string[] = [];
    let readFailedRun: (() => Promise<unknown>) | undefined;
    onTestFailed(async () => {
      console.error(`Machine composition failed during: ${phase}`, { homeReads: homeReads.slice(-8), ...(readFailedRun ? { run: await readFailedRun() } : {}) });
    });
    onTestFinished(() => { nativeBoundary.home = ''; nativeBoundary.adapter = ''; });
    let isolationSnapshot: ReturnType<HostAgentIsolationLaunchContext['read']>;
    // An isolated Agent reaches its Session tools through the holder shipped beside the installed CLI.
    const payload = await mkdtemp(join(tmpdir(), 'happier-installed-payload-'));
    onTestFinished(() => rm(payload, { recursive: true, force: true }));
    const holder = requireSessionHolderExecutablePath();
    const shippedHolder = join(payload, 'node_modules', '@happier-dev', 'iroh-native', 'native', basename(holder));
    await mkdir(dirname(shippedHolder), { recursive: true });
    await copyFile(holder, shippedHolder);
    const agentIsolation: HostAgentIsolationLaunchContext = { managedHappierBinaryPath: join(payload, 'happier'), read: () => isolationSnapshot };
    const h = await createInstalledProjectAgentLaunchFixture({ accountActionCredentials: { token: requesterAccountToken, encryption: null },
      serverUrl: serverHttpBaseUrl, agentIsolation, agentIsolationEnabled: true,
      nativeEnvironment: { HAPPIER_DAEMON_TOKEN: 'custodian-token-sentinel', HAPPIER_SESSION_CREDENTIAL_FILE: '/private/source-credential-sentinel' },
      readAdditionalHttpResponse: async url => {
        const path = new URL(url).pathname;
        homeReads.push(path);
        if (path === '/v1/artifacts/custom-review') return { status: 200, data: {
          id: 'custom-review', ownerAccountId: 'requester', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
          header: encodePlainArtifactStoredContent(buildRoleArtifactHeaderV1(reviewRole)),
          body: encodePlainArtifactStoredContent({ body: JSON.stringify(reviewRole) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        } };
        return path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1
          ? { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) } : undefined;
      },
      ...(brokeredTeamGrant ? { machineAccess: { custodianAccountId, role: 'manage' } } : {}),
      ...(selectedMcp ? { homeServerIdentityId: 'srv_session_home',
        ...(selectedMcp === 'foreign-requester' ? { additionalAccountCredentials: [memberCredentials] } : {}),
        machineAccess: { custodianAccountId, role: 'manage' }, mcpCatalog: { v: 1, servers: [{ id: 'selected', name: 'selected', title: 'Selected fixture',
          transport: 'stdio', stdio: { command: process.execPath, args: ['-e', 'process.stdin.resume()'] },
          env: {}, createdAt: 1, updatedAt: 1 }], bindings: [{ id: 'selected-all', serverId: 'selected', enabled: true,
          target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }] } } : {}),
    });
    const { f, cwd, finite } = h;
    isolationSnapshot = await prepareNativeIsolationBoundary(f.directory, cwd);
    if (roleId || publicReviewChild) {
      // The Home rows are the storage boundary. Seed the current empty library
      // so Role admission does not require unrelated legacy history migration.
      for (const key of PromptLibraryCatalogKeyV1Schema.options) f.mutatePromptLibraryRow(key, {
        expectedRevision: 'absent', sourceSettingsVersion: 0, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
      });
    }
    const callerCredentials = selectedMcp === 'foreign-requester' ? memberCredentials : f.bootstrap.credentials;
    expect(f.bootstrap.savedSecretOperationContext.readSnapshot()?.scopeKey, 'The admitted requester must belong to the current fixture Home')
      .toBe(resolveAccountSettingsScopeKey(f.bootstrap.credentials));
    const bin = join(f.directory, 'bin');
    await mkdir(bin);
    const toolName = process.platform === 'win32' ? 'fixture-project-agent.exe' : 'fixture-project-agent';
    await copyFile(process.execPath, join(bin, toolName));
    if (process.platform !== 'win32') await chmod(join(bin, toolName), 0o755);
    const env = createEnvKeyScope(['PATH', 'HAPPIER_TEST_UNSELECTED_ACCESS_TOKEN']);
    env.patch({ PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`, HAPPIER_TEST_UNSELECTED_ACCESS_TOKEN: 'ambient-secret-sentinel' });
    onTestFinished(() => env.restore());
    const receipt = join(f.directory, 'native-child.json');
    const child = `require('node:fs').writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({
      executable: process.execPath, cwd: process.cwd(), native: process.env.NATIVE, original: process.env.ORIGINAL,
      owner: process.env[${JSON.stringify(PROCESS_OWNER_ENV_KEY)}], args: process.argv.slice(1),
      custodianToken: process.env.HAPPIER_DAEMON_TOKEN, sourceCredential: process.env.HAPPIER_SESSION_CREDENTIAL_FILE,
      ambientSecret: process.env.HAPPIER_TEST_UNSELECTED_ACCESS_TOKEN }));`;
    const pluginId = 'acme.detached-project';
    const backendTarget = roleId ? { kind: 'agent' as const, identity: { pluginId, localId: 'agent' } }
      : { kind: 'backend' as const, backendId: `${pluginId}/agent` };
    const plugin = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: f.directory, controller: pluginReloadController,
      ...(publicReviewChild ? { runtimeOptions: { pluginIds: [pluginId, 'happier.scm.backend.git'] } } : {}),
      plugins: [{ manifest: createPluginManifestV2Fixture({ id: pluginId,
        hostAccess: { required: [{ id: 'process', capability: 'process', reason: 'Launch the fixture Agent',
          scope: { executables: [{ kind: 'systemTool', id: 'fixture-cli' }], envKeys: ['ORIGINAL'] } },
        { id: 'workspace', capability: 'filesystem', reason: 'Use the admitted Project working directory',
          scope: { locations: [{ root: 'workspace' }], access: ['read'] } }], optional: [] },
        contributes: { agents: [{ id: 'agent', title: 'Detached Project Agent', runtime: { kind: 'custom' }, primary: 'sessions',
          capabilities: { ...(selectedMcp ? { tools: { delivery: 'native_mcp', mcpToolControl: { off: 'blocked', approval: 'host' } } } : {}), sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true,
            executionRunContext: { versions: [1] } } } }],
        systemTools: [{ id: 'fixture-cli', title: 'Fixture Agent', executableNames: [toolName] }] } }),
        files: { 'daemon.mjs': `import { factory } from './agent.mjs';
          export function activate(api) { api.agents.register('agent', factory, {
            sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } }); }`,
          'agent.mjs': `          async function openRun(request, context) {
            if (request.kind === 'fork') throw new Error('Fixture supports create and resume');
            if (${Boolean(selectedMcp)}) {
              const servers = await context.executionRun.services.mcp.resolveServers();
              if (!request.mcpServers?.selected || !servers.some(server => server.id === 'selected' && server.transport.kind === 'stdio')) {
                throw new Error('Selected MCP material did not reach the native Agent');
              }
              if (request.mcpToolPolicy?.selected?.unlisted !== 'deny') {
                throw new Error('Retained Agent host control did not enforce read-only MCP policy');
              }
            }
            const result = await context.services.exec.run({ executable: { kind: 'systemTool', id: 'fixture-cli' },
              args: ['-e', ${JSON.stringify(child)}, '--', '--cold-run', request.kind], cwd: { root: 'workspace', relativePath: '' },
              env: { ORIGINAL: 'host' } }, { nativeLaunch: context.executionRun.services.nativeLaunch });
            if (result.termination.observed.kind !== 'exit' || result.termination.observed.exitCode !== 0) {
              throw new Error('Fixture Agent child failed');
            }
            let listener;
            return { watch(next) { listener = next; next({ kind: 'provider-session-id', providerSessionId: 'native-project-thread' });
                return { dispose() { listener = undefined; } }; },
              async send(input) {
                const turnId = input.delivery.turnId;
                listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                listener?.({ kind: 'turn-start', turnId, startedBy: 'host' });
                listener?.({ kind: 'message-delta', turnId, channel: 'assistant', text: 'Native Project Run completed.' });
                listener?.({ kind: 'turn-complete', turnId });
                return { status: 'admitted' };
              },
              async cancel() { return { status: 'notRunning' }; }, async dispose() { listener = undefined; },
            };
          }
          export function factory() { return { sessions: {
            open: openRun,
          } }; }` } }] });
    onTestFinished(() => plugin.dispose());
    // The loopback daemon admission endpoint is the network boundary. Its real
    // client and response parser consume the isolated Home's fixture state.
    const daemonHttp = createServer((request, response) => {
      if (request.url !== '/execution-run/admission') { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ admitted: true }));
    });
    await new Promise<void>(resolve => daemonHttp.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => new Promise<void>((resolve, reject) => daemonHttp.close(error => error ? reject(error) : resolve())));
    const daemonAddress = daemonHttp.address();
    if (!daemonAddress || typeof daemonAddress === 'string') throw new Error('Missing fixture daemon endpoint');
    writeDaemonState({ pid: process.pid, httpPort: daemonAddress.port, startedAt: Date.now(), startedWithCliVersion: 'fixture', controlToken: 'fixture-control-token' });
    const incoming = new Map<string, RpcHandler>();
    // Observe the callbacks installed for the authenticated Home transport;
    // registration, Action dispatch and the complete Run controller remain real.
    class HomeRpc extends RpcHandlerManager {
      override registerHandler<TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) {
        super.registerHandler(method, handler);
        incoming.set(method, handler);
      }
    }
    const authorizeRequest = Reflect.get(h.rpc, 'authorizeRequest') as RpcHandlerConfig['authorizeRequest'];
    if (!authorizeRequest) throw new Error('Missing installed Machine admission owner');
    const rpc = new HomeRpc({ scopePrefix: 'machine', scopeKind: 'machine', localMachineId: 'machine',
      encryptionMode: 'plain', authorizeRequest });
    const readSnapshot = () => {
      const snapshot = f.bootstrap.savedSecretOperationContext.readSnapshot();
      if (!snapshot) throw new Error('Requester Account lifetime retired');
      return snapshot;
    };
    // Observe the resolver built by the actual ApiMachine constructor, rather
    // than authoring an Agent-context callback in this receiving transport fixture.
    const installedSnapshot = Reflect.get(h.machine, 'executionRunAccountSnapshots') as AccountSettingsSnapshotResolver | undefined;
    const readRunSnapshot = installedSnapshot;
    if (typeof readRunSnapshot !== 'function') throw new Error('Missing installed Machine Account snapshot owner');
    const actionOperations = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'requester',
      custodyBinding: { serverId: 'session-home', installationId: f.installation.installationId } });
    const actionsSettingsProvider = createActionSettingsProvider({ getAccountSettings: () => readSnapshot().settings,
      scopeKey: readSnapshot().scopeKey });
    const filesystemEffectAdmission = createFilesystemEffectAdmission({
      readAgentIsolation: agentIsolation.read, resolveHomeServerIdentityId: async () => 'srv_session_home',
      resolveHostIdentity: async () => ({ machineId: 'machine', installationId: f.installation.installationId, custodianAccountId }),
    });
    const workflowRunId = randomUUID();
    const teamCredentialModel = {
      kind: 'team_credential_provider_model', resourceId: 'requester-team-offer', teamId: 'team',
      expectedResourceRevision: 3, agentTargetKey: buildBackendTargetKeyV2(readBackendTargetRefV2({ kind: 'backend', backendId: `${pluginId}/agent` })), modelId: 'model-a', deliveryMode: 'brokered',
    } as const;
    const brokerAuthority: Array<{
      requester: ReturnType<typeof DaemonExecutionRunBrokerAuthorityResponseV1Schema.parse>;
      custodian: ReturnType<typeof DaemonExecutionRunBrokerAuthorityResponseV1Schema.parse>;
    }> = [];
    const prepareRunTeamCredentialProviderBinding = createDetachedRunTeamCredentialProviderBindingPreparer(async open => {
      // Substitute Home's broker transport. Its two grant initiators are
      // separately bound to the requester and custodian Accounts.
      if (open.consumer?.kind !== 'execution_run') throw new Error('Expected detached Review broker open');
      const token = open.providerSettingsOperationContext?.credentials.token;
      const requesterAccountId = token ? readAccountIdFromToken(token) : null;
      if (!requesterAccountId) throw new Error('Missing broker requester Account');
      const authorityRequest = { v: 1, requestNonce: randomUUID(), serverIdentityId: 'srv_session_home',
        workerMachineId: 'machine', executionRunId: open.consumer.executionRunId, expectedOccurrenceId: null } as const;
      const resolveAuthority = async (requestingAccountId: string) => DaemonExecutionRunBrokerAuthorityResponseV1Schema.parse(
        await rpc.invokeLocal(RPC_METHODS.DAEMON_EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE,
          { ...authorityRequest, requestingAccountId }, { signal: f.signal }));
      const requester = await resolveAuthority(requesterAccountId);
      const custodian = await resolveAuthority(custodianAccountId);
      brokerAuthority.push({ requester, custodian });
      if (requester.status !== 'current') throw new Error(requester.reason);
      return {
        providerBinding: { source: { kind: 'team_resource', resourceId: open.resourceId,
          resourceRevision: open.expectedResourceRevision }, model: { id: open.modelId, name: 'Model A' },
          upstream: { protocol: 'openai-responses', normalizedUrl: 'https://broker.test/v1', credential: 'apiKey' },
          materialization: { v: 1, kind: 'spawnEnv' } },
        environmentOverlay: [], additionalRedactionValues: [], cleanup: async () => {},
      };
    }, () => 'machine');
    const nativePreparations: Array<Parameters<typeof h.machine.prepareNativeOperation>[0]['requesterIdentity']> = [];
    const registration = registerMachineRpcHandlers({ rpcHandlerManager: rpc,
      handlers: { spawnSession: async () => { throw new Error('No replacement Session expected'); },
        stopSession: async () => true, requestShutdown() {} },
      deps: { currentMachineId: 'machine', currentServerId: 'session-home', workingDirectory: cwd,
        executionRunRuntimeAccountId: brokeredTeamGrant ? custodianAccountId : 'requester',
        ...(brokeredTeamGrant ? { prepareRunTeamCredentialProviderBinding,
          getServerFeaturesSnapshot: () => ({ status: 'ready' as const,
            features: FeaturesResponseSchema.parse({ features: { providers: { enabled: true } },
              capabilities: { serverIdentity: { serverIdentityId: 'srv_session_home' } } }) }) } : {}),
        createProjectFiniteRuntime: finite, actionOperations, actionsSettingsProvider, agentIsolation,
        filesystemEffectAdmission,
        nativeOperationRuntime: { prepareNativeOperation: async input => {
          const prepared = await h.machine.prepareNativeOperation(input);
          nativePreparations.push(input.requesterIdentity);
          return prepared;
        },
          readMemberFolderOwner: path => h.machine.readMemberFolderOwner(path) },
        resolveHostHomeServerIdentityId: async () => 'srv_session_home',
        executionRunAccountSettings: { serverUrl: serverHttpBaseUrl, resolveAccountSettings: () => readSnapshot().settings,
          resolveAccountSettingsSnapshot: readRunSnapshot,
          actionsSettingsProvider } } });
    onTestFinished(() => registration.dispose());
    // An installed CLI's Account token is not an authenticated requester
    // carrier at the receiving Machine. Ordinary direct transport must refuse
    // before creating a Run; it cannot borrow this daemon's Account custody.
    const unscopedCli = createCliActionDeps({ sessionId: 'cli-global', token: f.bootstrap.credentials.token,
      mode: 'plain', ctx: null, credentials: f.bootstrap.credentials, serverId: 'session-home',
      serverHttpBaseUrl, machineActionDirectTargetTransport: {
        machineId: 'machine', invoke: (method, request, options) => rpc.invokeLocal(method, request, options),
      } });
    expect(await unscopedCli.executionRunStart(null, { intent: 'agent', ...(roleId ? { roleId } : {}),
      backendTarget, instructions: 'Run the native Project Agent.',
      cwd, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    }, { exactMachineId: 'machine' })).toMatchObject({ ok: false,
      errorCode: 'project_requester_credentials_unavailable', details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    expect(await unscopedCli.executionRunList(null, {}, { exactMachineId: 'machine' }))
      .toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
    expect(h.nativeEffects()).toBe(0);
    let currentIngress = new AbortController();
    const requesterInput = { authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'native-run-root', binding: {
      accountId: actorAccountId, custodianAccountId, authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'srv_session_home', machineId: 'machine', installationId: f.installation.installationId,
      actionId: reviewedChild ? 'workflow.run.start' : rootActionId, requestId: randomUUID(), requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
    } }), serverId: 'session-home', serverIdentityId: 'srv_session_home',
      serverHttpBaseUrl, isCurrent: async () => f.isHomeCurrent(), isCustodyCurrent: async () => f.isHomeCurrent(),
      ...(rootActionId === 'review.start' ? { invocation: { surface: 'cli' as const, authority: 'account_automation' as const,
        caller: { kind: 'host' as const }, callerPermissionMode: 'read-only' as const } } : {}) };
    // The owner's own computer admits the request like the daemon does; only that admission can outlive the call.
    const prepareOwnRequester = async () => {
      const prepared = await prepareRequesterAccountActionContext({ ...requesterInput, purpose: { kind: 'external_action' },
        machineId: 'machine', installationId: f.installation.installationId,
        installationPrivateKey: decodeBase64(f.installation.privateKey, 'base64url'),
        ownCredentials: callerCredentials, isRetainedCustodyCurrent: async () => f.isHomeCurrent(),
        createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
      const context = readRequesterAccountActionContext(prepared?.authorization);
      return prepared && context ? { ...context, dispose: async () => { await prepared.dispose?.(); } } : null;
    };
    const accountRequester = requesterKind !== 'account' ? null : actorAccountId === custodianAccountId ? await prepareOwnRequester()
      : await admitRequesterAccountActionContext({ ...requesterInput, credentials: callerCredentials });
    if (requesterKind === 'account' && !accountRequester) throw new Error('Account requester admission failed');
    if (accountRequester) onTestFinished(() => accountRequester.dispose());
    const projectedAccountAuthorization = accountRequester ? await projectExternalActionRequesterHttpAuthorization({
      authorization: accountRequester.authorization, serverId: 'session-home', serverIdentityId: 'srv_session_home',
      serverHttpBaseUrl, target: { kind: 'machine', machineId: 'machine' },
      installationId: f.installation.installationId, privateKey: decodeBase64(f.installation.privateKey, 'base64url'),
      isCurrent: accountRequester.isCustodyCurrent,
    }) : null;
    if (accountRequester && !projectedAccountAuthorization) throw new Error('Account requester HTTP projection failed');
    // Original ingress retains verified proof after Account/HTTP projection,
    // before Workflow/replay delegates without a raw Machine receipt.
    const accountAuthorization = accountRequester && projectedAccountAuthorization && retainedRequester
      ? retainVerifiedExternalActionRequester({ authorization: projectedAccountAuthorization, isCurrent: accountRequester.isCurrent })
      : projectedAccountAuthorization;
    const accountRootAuthorization = retainedRequester ? accountAuthorization : accountRequester?.authorization;
    const machineAdmission = SocketRpcMachineAdmissionContextV1Schema.parse({ actorAccountId: actorAccountId, custodianAccountId,
      machineId: 'machine', installationId: f.installation.installationId, role: 'manage', encryptionMode: 'plain' });
    const deps = createCliActionDeps({ sessionId: 'cli-global', token: callerCredentials.token, mode: 'plain', ctx: null,
      credentials: callerCredentials, serverId: 'session-home', serverHttpBaseUrl,
      externalActionMachineInstallationId: f.installation.installationId,
      externalActionMachineRequestPrivateKey: decodeBase64(f.installation.privateKey, 'base64url'),
      ...(requesterKind === 'session' || reviewedChild || hostWorkflowReview ? { requesterSessionBootstrap: f.bootstrap } : {}),
      machineActionDirectTargetTransport: { machineId: 'machine',
        ...(brokeredTeamGrant ? { workflowRunId } : {}), async invoke(method, request, options) {
        return await rpc.invokeLocal(method, request, { ...options, signal: options?.signal ?? currentIngress.signal,
          // The receiving Home transport stamps every call, including reads,
          // with its admitted caller; installed runtime identity is insufficient.
          rpcContext: { ...options?.rpcContext,
            // Workflow/replay transports retain the verified root rather than a new raw-RPC receipt.
            ...(!retainedRequester || method !== SESSION_RPC_METHODS.EXECUTION_RUN_START ? { machineAdmission } : {}),
            verifyMachineAdmissionCurrent: f.bootstrap.isCurrent,
            ...(!reviewedChild && !hostWorkflowReview && accountAuthorization && method === SESSION_RPC_METHODS.EXECUTION_RUN_START
              ? { callerInputAuthorization: accountAuthorization, verifyMachineAdmissionCurrent: accountRequester!.isCurrent }
              : {}) } });
      } } });
    const options = { exactMachineId: 'machine', surface: 'cli' as const, authority: 'present_user' as const };
    phase = 'initial native Run admission';
    // The accepted Run origin, stamped by createWorkflowActionContextResolver as defaultSessionId.
    const originSessionId = originCapture && originCapture !== 'no_origin' ? 'cmworiginsession0000000001' : undefined;
    const actionContext = { surface: 'cli' as const, authority: 'present_user' as const,
      executionRunTargetMachineId: 'machine', serverId: 'session-home', runtimeAccountId: actorAccountId, actionRequestId: randomUUID(),
      ...(hostWorkflowReview ? { ...buildWorkflowActionContext({ runId: workflowRunId,
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        workspace: { machineId: 'machine' },
        ...(originSessionId ? { origin: { kind: 'direct' as const, originSessionId } } : {}),
      }, f.bootstrap.attribution),
        ...(originSessionId ? { defaultSessionId: originSessionId } : {}),
        agentStartContext: { caller: { kind: 'originless' as const, runId: workflowRunId, runDepth: 0 },
          baseline: { machineId: 'machine', directory: cwd }, ledSubtreeSessionIds: [], roles: {},
          callerPermissionCeiling: 'default' as const, workDepthLimit: 4 },
        machineAdmission, admittedHostWorkflowRequester: machineAdmission, verifyMachineAdmissionCurrent: f.bootstrap.isCurrent,
        requesterWorkAttributionV1: f.bootstrap.attribution,
        externalActionTarget: { kind: 'machine' as const, machineId: 'machine', project: { machineId: 'machine', directory: cwd } },
      } : accountRootAuthorization ? { externalActionExecutionAuthorization: accountRootAuthorization,
        externalActionTarget: { kind: 'machine' as const, machineId: 'machine' } } : {}) };
    if (rootActionId === 'review.start' || publicReviewChild) execFileSync('git', ['init', cwd], { stdio: 'ignore' });
    const comparison = rootActionId === 'review.start' ? await runWithScmAccountScope(actorAccountId,
      () => captureScmComparison({ cwd, source: { kind: 'workingTree' } })) : undefined;
    // The real capture owner writes the Session capture under its writer's Account namespace.
    const originComparison = originCapture ? await runWithScmAccountScope(
      originCapture === 'other_account' ? 'stranger' : originCapture === 'team_member' ? 'member' : f.bootstrap.attribution.accountId,
      () => captureScmComparison({ cwd, source: { kind: 'workingTree' },
        sessionId: originCapture === 'other_session' ? 'cmwothersession00000000001' : 'cmworiginsession0000000001' })) : undefined;
    const executionRunInput = { sessionId: null,
      intent: 'agent', ...(roleId ? { roleId } : {}), backendTarget,
      instructions: 'Run the native Project Agent.', permissionMode: 'read_only', retentionPolicy: requesterKind === 'account' && !selectedMcp && !roleId ? 'resumable' : 'ephemeral',
      cwd, runClass: requesterKind === 'account' && !selectedMcp && !roleId ? 'long_lived' : 'bounded', ioMode: 'request_response',
      ...(selectedMcp ? { capabilitySelection: { mcp: { managedServersEnabled: true } } } : {}),
      ...(requesterKind === 'account' ? { connectedServices: { v: 2, bindingsByServiceId: {} } } : {}),
    };
    // Substitute only Artifact persistence; real Review records, inventory,
    // public Action dispatch and Machine native preparation remain live.
    const reviewRecords = createInMemoryReviewRecordPortV1();
    const executor = createActionExecutor({ ...deps, ...(publicReviewChild ? {
      reviewRecords: () => reviewRecords, runActionOperation: actionOperations.runActionOperation,
    } : {}) });
    const reviewInput = ReviewStartInputSchema.parse({ target: { kind: 'detached' }, cwd,
      ...(originComparison ? { comparisonId: originComparison.comparison.id, source: originComparison.comparison.source }
        : { scope: 'repository' }),
      instructions: 'Review the native Project repository.', permissionMode: 'read_only',
      reviewers: [{ kind: 'engine', engineId: `${pluginId}/agent`, connectedServices: { v: 2, bindingsByServiceId: {} },
        ...(brokeredTeamGrant ? { teamCredentialModel } : {}) }],
    });
    const issuedActionId = publicReviewChild ? 'review.start' : 'execution.run.start';
    const issuedInput = publicReviewChild ? reviewInput : executionRunInput;
    const action = reviewedChild
      ? await invokeHostReviewedChildV1({
        parent: { actionId: 'workflow.run.start', input: { runId: randomUUID(), source: { kind: 'inline', definition: {
          version: 1, defaults: {}, inputs: [], blocks: [{ kind: 'action', id: 'start-native-run',
            actionId: issuedActionId, input: Object.fromEntries(Object.entries(issuedInput)
              .map(([key, value]) => [key, { kind: 'literal', value }])) }],
        } }, inputs: {} } },
        context: actionContext,
        child: { action: issuedActionId, role: 'start-native-run', input: issuedInput },
        admittedReview: { action: issuedActionId, role: 'start-native-run', surface: 'cli' },
        execute: async (input, childContext, actionId) => {
          expect(readHostReviewedChildRootV1(childContext, actionId, input)?.actionId).toBe('workflow.run.start');
          return executor.execute(actionId, input, childContext);
        },
      })
      : hostWorkflowReview
      ? await executor.execute('review.start', reviewInput, actionContext)
      : rootActionId === 'review.start'
      ? await deps.executionRunStart(null, { intent: 'review', cwd, backendTarget, roleId,
          intentInput: { comparisonId: comparison!.comparison.id }, childSelection: 'agentDefault',
          instructions: 'Review the captured change.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
          runClass: 'bounded', ioMode: 'streaming', notifyParentOnCompletion: false,
        }, { ...options, externalActionExecutionAuthorization: accountRequester!.authorization,
          externalActionTarget: { kind: 'machine', machineId: 'machine' } })
      : await executor.execute('execution.run.start', executionRunInput, actionContext);
    if (rootActionId === 'review.start') {
      if (roleId === 'builder') {
        expect(action, JSON.stringify(action)).toMatchObject({ ok: false,
          errorCode: 'role_runs_as_mismatch', details: { executionRunStart: { runCreation: 'noRunCreated' } } });
        expect(await deps.executionRunList(null, {}, options)).toMatchObject({ runs: [] });
        expect(h.nativeEffects()).toBe(0);
        return;
      }
      expect(action, JSON.stringify(action)).toMatchObject({ runId: expect.any(String) });
      const runs = ExecutionRunListResponseSchema.parse(await deps.executionRunList(null, {}, options));
      expect(runs).toMatchObject({ runs: [expect.objectContaining({ intent: 'review', permissionMode: 'read_only' })] });
      const runId = runs.runs[0]!.runId;
      onTestFinished(async () => {
        await deps.executionRunStop(null, { runId }, options);
        await deps.executionRunWait(null, { runId }, options);
      });
      await vi.waitFor(async () => expect(await readRetainedExecutionRunRecord(runId)).toMatchObject({ state: {
        runId, sessionId: null, roleId: 'custom-review', intent: 'review',
        permissionMode: 'read_only', workspaceWrites: 'allow',
      } }));
      return;
    }
    if (rootActionId !== 'execution.run.start') {
      // The signed SCM root starts its Run on the requester's own computer once the Account's
      // Before checks answered; it isn't a second admission by the Machine.
      expect(action, JSON.stringify(action)).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
      if (!action.ok) throw new Error('Expected the SCM Run');
      const { runId } = ExecutionRunStartResponseSchema.parse(action.result);
      onTestFinished(async () => {
        await deps.executionRunStop(null, { runId }, options);
        await deps.executionRunWait(null, { runId }, options);
      });
      expect(homeReads).toContain(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1);
      return;
    }
    if (selectedMcp === 'member' || selectedMcp === 'foreign-requester') {
      // The registered Action owner refuses this authority before creating a
      // Run. Do not bypass that owner merely to exercise a deeper MCP callee.
      expect(action).toMatchObject({ ok: false, errorCode: 'target_unavailable',
        details: { executionRunStart: { runCreation: 'outcomeUnknown' } } });
      expect(await deps.executionRunList(null, {}, options)).toMatchObject({ runs: [] });
      expect(h.nativeEffects()).toBe(0);
      return;
    }
    expect(action, JSON.stringify(action)).toMatchObject({ ok: true });
    if (!action.ok) throw new Error(`Action start refused: ${action.errorCode}`);
    let started = action.result;
    if (publicReviewChild) {
      if (originCapture && originCapture !== 'starter_origin') {
        // The starter could not read this capture directly, so the detached reviewer is refused before launch.
        expect(started, JSON.stringify(started)).toMatchObject({ results: [{ ok: false, errorCode: 'DIFF_UNAVAILABLE',
          details: { executionRunStart: { runCreation: 'noRunCreated' } } }] });
        expect(await deps.executionRunList(null, {}, options)).toMatchObject({ runs: [] });
        expect(h.nativeEffects()).toBe(0);
        return;
      }
      expect(started, JSON.stringify(started)).toMatchObject({ results: [{ ok: true, result: { runId: expect.any(String) } }] });
      const results = readRecord(started).results;
      if (!Array.isArray(results)) throw new Error('Missing public Review Run results');
      const binding = readRecord(started).reviewRound;
      expect(binding).toMatchObject({ reviewId: expect.any(String), roundOrdinal: 1 });
      expect(await reviewRecords.read(String(readRecord(binding).reviewId))).toMatchObject({ rounds: [expect.any(Object)] });
      started = readRecord(results[0]).result;
    }
    expect(started, JSON.stringify(started)).toMatchObject({ runId: expect.any(String) });
    const runId = ExecutionRunStartResponseSchema.parse(started).runId;
    onTestFinished(async () => {
      await deps.executionRunStop(null, { runId: runId }, options);
      await deps.executionRunWait(null, { runId: runId }, options);
    });
    if (brokeredTeamGrant) {
      phase = 'detached Workflow reviewer broker authority';
      await vi.waitFor(() => expect(brokerAuthority).toMatchObject([{
        requester: { status: 'current', requestingAccountId: actorAccountId, executionRunId: runId,
          workflowRunId, parentSessionId: null,
          teamCredentialProviderModel: { resourceId: teamCredentialModel.resourceId, deliveryMode: 'brokered' } },
        custodian: { status: 'not_current', reason: 'identity_mismatch' },
      }]));
      return;
    }
    if (retainedRequester) {
      phase = 'retained Action requester native admission';
      expect(nativePreparations.at(-1)).toMatchObject({ kind: 'isolated', requester: reviewedChild || hostWorkflowReview ? f.bootstrap.attribution : {
        serverId: 'srv_session_home', accountId: actorAccountId, machineId: 'machine', installationId: f.installation.installationId,
      } });
      await vi.waitFor(async () => {
        const record = await readRetainedExecutionRunRecord(runId);
        expect(record).toMatchObject({
          requesterWorkAttributionV1: { serverId: 'session-home', accountId: actorAccountId,
            machineId: 'machine', installationId: f.installation.installationId },
          state: { runId, sessionId: null, launch: { cwd } },
        });
        expect(record && buildBackendTargetKeyV2(readBackendTargetRefV2(record.state.backendTarget)))
          .toEqual(buildBackendTargetKeyV2(readBackendTargetRefV2(backendTarget)));
        // The reviewer started on the exact evidence of the starter's origin Session.
        if (originComparison) expect(record?.state.intentInput).toMatchObject({ comparisonId: originComparison.comparison.id,
          comparison: { id: originComparison.comparison.id } });
      });
      return;
    }
    if (roleId) {
      phase = 'admitted Role Run projection';
      expect(await deps.executionRunGet(null, { runId }, options)).toMatchObject({ run: {
        runId, intent: 'task', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
      } });
      // The real persisted Run records the canonical admission output.
      await vi.waitFor(async () => {
        expect(await readRetainedExecutionRunRecord(runId)).toMatchObject({ state: {
          runId, sessionId: null, roleId: 'scout', intent: 'task', depth: 0,
          permissionMode: 'read_only', workspaceWrites: 'deny',
        } });
      });
      await deps.executionRunStop(null, { runId }, options);
      await deps.executionRunWait(null, { runId }, options);
      return;
    }
    if (selectedMcp) {
      phase = 'bounded Machine selected-MCP settlement';
      const settled = await deps.executionRunWait(null, { runId, timeoutSeconds: 30 }, options);
      // Agent requester custody under enabled isolation cannot own SDK stdio.
      // Preserve that typed refusal rather than fabricating Account automation.
      expect(settled).toMatchObject({ ok: true, status: 'failed', result: { run: {
        status: 'failed', error: { code: 'agent_isolation_unavailable' },
      } } });
      expect(h.nativeEffects()).toBe(0);
      await expect(readFile(receipt)).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    // The original Account Action returns before the native Run opens. Its
    // private requester must survive through the Run's own runtime lifetime.
    await accountRequester?.dispose();
    let latestRunSnapshot: unknown;
    let latestNativeChild: unknown;
    readFailedRun = async () => ({
      run: latestRunSnapshot,
      nativeEffects: h.nativeEffects(),
      nativeChild: latestNativeChild ?? await readFile(receipt, 'utf8').then(value => JSON.parse(value)).catch(() => undefined),
    });
    phase = 'initial native child execution';
    const observedChild = await vi.waitFor(async () => {
      latestRunSnapshot = await deps.executionRunGet(null, { runId }, options);
      latestNativeChild = JSON.parse(await readFile(receipt, 'utf8'));
      return latestNativeChild;
    }, { timeout: 30_000 });
    expect(observedChild).toEqual({ executable: join(bin, toolName), cwd, native: 'active', args: ['--cold-run', 'create'], owner: expect.any(String) });
    expect(h.nativeEffects()).toBe(1);
    if (!observedChild || typeof observedChild !== 'object' || !('owner' in observedChild)) throw new Error('Missing native process owner');
    expect(parseProcessOwnerTag(String(observedChild.owner))?.owner).toEqual({ kind: 'run', runId });
    if (accountRequester) {
      await vi.waitFor(async () => {
        expect(await deps.executionRunGet(null, { runId }, options)).toMatchObject({ run: { runId, status: 'running', turnInFlight: false } });
      }, { timeout: 30_000 });
      expect(await accountRequester.isCurrent()).toBe(true);
      expect(h.accountReads()).not.toContain('Bearer custodian-token');
      expect(await deps.executionRunStop(null, { runId }, options)).toMatchObject({ ok: true });
      expect(await deps.executionRunWait(null, { runId }, options)).toMatchObject({ ok: true, status: 'cancelled' });
      expect(h.nativeEffects()).toBe(1);
      // Stop owns terminal truth; detached plugin disposal does not promise
      // requester retirement. Withdraw the actual source before a new start.
      f.retire();
      expect(await accountRequester.isCurrent()).toBe(false);
      phase = 'withdrawn requester refuses replacement native launch';
      expect(await deps.executionRunStart(null, { intent: 'agent',
        backendTarget: { kind: 'backend', backendId: `${pluginId}/agent` },
        instructions: 'Must not launch with released requester custody.', cwd,
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      }, options)).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      expect(h.nativeEffects()).toBe(1);
      return;
    }
    phase = 'initial native Run settlement';
    const waited = await deps.executionRunWait(null, { runId, timeoutSeconds: 30 }, options);
    expect(waited).not.toHaveProperty('disposition');
    expect(waited, JSON.stringify(waited)).toMatchObject({ ok: true, status: 'succeeded', result: { run: { status: 'succeeded' } } });
    expect(h.nativeEffects()).toBe(1);
    expect(h.accountReads()).not.toContain('Bearer custodian-token');

    for (const method of ['ensure', 'send'] as const) {
      // Each cold entry needs a terminal Run. An idle reopened Run is also stoppable.
      phase = `resumable native Run admission for cold ${method}`;
      const retainedStart = await deps.executionRunStart(null, { intent: 'agent', backendTarget: { kind: 'backend', backendId: `${pluginId}/agent` },
        instructions: 'Prepare the retained native Run.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response' }, options);
      expect(retainedStart, JSON.stringify(retainedStart)).toMatchObject({ runId: expect.any(String) });
      const retainedRunId = ExecutionRunStartResponseSchema.parse(retainedStart).runId;
      phase = `retained native Run checkpoint and idle before cold ${method}`;
      await vi.waitFor(async () => {
        expect(await deps.executionRunGet(null, { runId: retainedRunId }, options)).toMatchObject({
          run: { runId: retainedRunId, turnInFlight: false, resumeHandle: { kind: 'provider_session.v1', providerSessionId: 'native-project-thread' } },
        });
      }, { timeout: 30_000 });
      phase = `native Run stop before cold ${method}`;
      expect(await deps.executionRunStop(null, { runId: retainedRunId }, options)).toMatchObject({ ok: true, status: 'cancelled' });
      expect(await deps.executionRunWait(null, { runId: retainedRunId }, options)).toMatchObject({ ok: true, status: 'cancelled' });
      currentIngress.abort();
      currentIngress = new AbortController();
      const beforeResume = h.nativeEffects();
      phase = `actual Machine cold ${method}`;
      const resumed = method === 'ensure'
        ? await deps.executionRunEnsure(null, { runId: retainedRunId, resume: true }, options)
        : await deps.detachedExecutionRunSend(null, { runId: retainedRunId, resume: true, message: 'Continue the original native Run.' }, options);
      expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true });
      expect(h.nativeEffects()).toBe(beforeResume + 1);
      const resumedChild = JSON.parse(await readFile(receipt, 'utf8'));
      expect(resumedChild.args).toEqual(['--cold-run', 'resume']);
      expect(parseProcessOwnerTag(resumedChild.owner)?.owner).toEqual({ kind: 'run', runId: retainedRunId });
      if (method === 'ensure') {
        phase = 'Stop with no active turn on a reopened native Run';
        expect(await deps.executionRunStop(null, { runId: retainedRunId }, options)).toMatchObject({ ok: true, status: 'cancelled' });
        expect(await deps.executionRunWait(null, { runId: retainedRunId }, options)).toMatchObject({ ok: true, status: 'cancelled' });
        expect(await deps.executionRunGet(null, { runId: retainedRunId }, options)).toMatchObject({
          run: { runId: retainedRunId, status: 'cancelled' },
        });
      }
    }
    const nativeBeforeSetup = h.nativeEffects();

    await h.requireSetup();
    const projectRuntime = await h.machine.resolveProjectFiniteRuntime({ signal: h.signal, requesterSessionBootstrap: f.bootstrap });
    if (!projectRuntime) throw new Error('Missing original Project runtime');
    expect(await prepareProjectAgentLaunch({ cwd, machineId: 'machine', serverId: 'session-home', serverHttpBaseUrl,
      account: projectRuntimeAccountRowsInput(projectRuntime), nativeIo: projectRuntime.nativeIo, successHomeDir: projectRuntime.successHomeDir,
      platform: { os: 'linux', arch: 'x64' }, signal: h.signal })).toMatchObject({ kind: 'prepared', outcome: { kind: 'pendingApproval' } });
    phase = 'original setup-held Run admission';
    const heldStart = await deps.executionRunStart(null, { intent: 'agent', backendTarget: { kind: 'backend', backendId: `${pluginId}/agent` },
      instructions: 'Continue this same Run after setup.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
      runClass: 'bounded', ioMode: 'request_response' }, options);
    const heldRunId = ExecutionRunStartResponseSchema.parse(heldStart).runId;
    onTestFinished(async () => {
      await deps.executionRunStop(null, { runId: heldRunId }, options);
      await deps.executionRunWait(null, { runId: heldRunId }, options);
    });
    let heldSnapshot: unknown;
    readFailedRun = async () => ({ operation: heldSnapshot, run: await deps.executionRunGet(null, { runId: heldRunId }, options),
      reservations: h.admission.dependencies(), nativeEffects: h.nativeEffects() });
    const ingress = { signal: h.signal, requesterSessionBootstrap: f.bootstrap };
    phase = 'original setup review projection';
    const held = await vi.waitFor(async () => {
      const observed = await actionOperations.handlers.getV2({ operationId: heldRunId, refreshSetupReview: true }, ingress);
      heldSnapshot = observed;
      expect(observed).toMatchObject({ kind: 'found', operation: { operationId: heldRunId,
        actionId: 'execution.run.start', state: 'running', setupReview: { code: 'project_setup_consent_required' } } });
      return observed;
    }, { timeout: 30_000 });
    if (held.kind !== 'found' || !held.operation.setupReview) throw new Error('Missing original Run setup review');
    expect(ptyBoundary.spawns).toHaveLength(0);
    expect(h.nativeEffects()).toBe(nativeBeforeSetup);
    const prepare = incoming.get(RPC_METHODS.DAEMON_PROJECTS_PREPARE);
    if (!prepare) throw new Error('Missing production preparation decision registration');
    phase = 'retained setup decision and native setup spawn';
    const setupInput = {
      workspace: { serverId: 'session-home', machineId: 'machine', workspaceId: 'workspace', rootPath: cwd },
      phase: 'setup', heldOperationId: heldRunId, expectedEffectDigest: held.operation.setupReview.reviewedEffectDigest, consentScope: 'thisTime',
    };
    const actionRequestId = randomUUID();
    const setupMachineAdmission = { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: 'machine',
      installationId: f.installation.installationId, role: 'use', encryptionMode: 'plain' } as const;
    // The approving Account is separately admitted; Session-write credentials
    // may observe the Run but cannot supply a human setup decision.
    const decision = prepare(setupInput, {
      signal: h.signal, callerAuthority: 'present_user', machineAdmission: setupMachineAdmission, verifyMachineAdmissionCurrent: f.bootstrap.isCurrent,
      localActionContext: { surface: 'rpc', authority: 'present_user', actionRequestId, presentUserApproval: {
        actionId: PROJECT_PREPARE_ACTION_ID_V1, requestId: actionRequestId,
        decidingAccountId: setupMachineAdmission.actorAccountId,
        inputDigest: computeActionInputApprovalDigestV1(PROJECT_PREPARE_ACTION_ID_V1, setupInput),
      } },
    });
    let decisionResult: unknown;
    void decision.then(result => { decisionResult = result; });
    await vi.waitFor(() => expect(ptyBoundary.spawns, JSON.stringify(decisionResult)).toHaveLength(1), { timeout: 30_000 });
    expect(ptyBoundary.spawns[0]!.launch.options).toMatchObject({ cwd, env: { NATIVE: 'active' } });
    ptyBoundary.spawns[0]!.finish();
    phase = 'retained setup decision completion';
    expect(await decision).toMatchObject({ operation: { operationId: heldRunId } });
    phase = 'continued native Run settlement';
    const continued = await deps.executionRunWait(null, { runId: heldRunId }, options);
    expect(continued, JSON.stringify(continued)).toMatchObject({ ok: true, status: 'succeeded', result: { run: { runId: heldRunId, status: 'succeeded' } } });
    const continuedChild = JSON.parse(await readFile(receipt, 'utf8'));
    expect(parseProcessOwnerTag(continuedChild.owner)?.owner).toEqual({ kind: 'run', runId: heldRunId });
    expect(ptyBoundary.spawns).toHaveLength(1);
    expect(h.trustWrites()).toBe(1);
    const operations = await actionOperations.handlers.listV2({}, ingress);
    expect(operations.items.filter(operation => operation.actionId === 'projects.prepare')).toHaveLength(0);
    expect(operations.items.map(operation => operation.operationId)).toContain(heldRunId);
    phase = 'Machine registration disposal';
    await registration.dispose();
    const disposedOperations = await actionOperations.handlers.listV2({}, ingress);
    // How a Run ended stays readable after its owner has left; no Run is still shown as live.
    const disposedRuns = disposedOperations.items.filter(operation => operation.actionId === 'execution.run.start');
    expect(disposedRuns.find(operation => operation.operationId === heldRunId)?.state).toBe('succeeded');
    expect(disposedRuns.filter(operation => operation.state !== 'succeeded' && operation.state !== 'cancelled')).toEqual([]);
  }, 120_000);
});

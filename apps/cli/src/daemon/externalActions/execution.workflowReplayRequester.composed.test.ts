import fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { ApprovalRequestV2Schema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createDaemonShutdownCancellationDomains } from '@/daemon/startup/shutdownCancellationDomains';
import { retainWorkflowRequesterCredentials } from '@/daemon/workflows/requesterCustody';
import { createMachineAccessReadFixture } from '@/daemon/workflows/machineAccessRead.testkit';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createCapabilitiesService } from '@/capabilities/service';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import type { StoredCredentials } from '@/persistence';
import { createDaemonExternalActionExecution } from './execution';
import type { DaemonApprovalExecutionOriginCurrentness } from './daemonExternalActionTargetResolver';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function unmounted<T>(name: string): T {
  const unavailable = () => { throw new Error(`Unexpected daemon capability: ${name}`); };
  return new Proxy(unavailable, { get: unavailable }) as T;
}

const tokenFor = (accountId: string, signature: string) =>
  `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.${signature}`;

type Custody = 'this Run' | 'another person' | 'another Run';

it.each(['this Run', 'another person', 'another Run'] as const)(
  'replays an approved native Workflow Run start with the Run requester custody, never the installed credential (%s)',
  async (custody: Custody) => {
    const endpoint = 'http://workflow-native-replay.test';
    await withConfiguredDaemonTestHome({ prefix: 'workflow-native-replay-', env: { HAPPIER_SERVER_URL: endpoint } }, async () => {
      vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
      const app = fastify();
      const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
      const channel = await createRequesterCurrentnessSocketHarness();
      const homeId = 'srv_workflow_native';
      const machineId = 'workflow-native-machine';
      const runId = 'a3c1f0de-5d4b-4c8e-9f21-7e0b6a1c2d34';
      const serverId = configuration.activeServerId;
      // The installed daemon (Machine custodian 'owner') decides and replays.
      const installed: StoredCredentials = { token: tokenFor('owner', 'installed-signature'), encryption: null };
      // The Run's own retained requester credential is a different credential from the installed one.
      const runRequester: StoredCredentials = { token: tokenFor(custody === 'another person' ? 'mallory' : 'owner', 'run-signature'),
        encryption: null };
      // HTTP is the Home boundary: Account facts, Artifacts and the Machine access read.
      const features = registerAccountHomeHttp(app, { accountId: 'owner', serverId: homeId });
      registerPlainArtifactRoutes(app, 'owner');
      app.get('/v1/features', async () => features);
      app.get('/v1/machines/:machineId/access', async () => createMachineAccessReadFixture({
        machineId, custodianAccountId: 'owner', effectiveAccessClass: 'full' }));
      const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
        const url = new URL(resource instanceof Request ? resource.url : String(resource));
        const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
      });
      const replaySignal = new AbortController();
      try {
        await app.ready();
        const installation = await readOrCreateInstallationIdentity();
        const custodyAccountId = custody === 'another person' ? 'mallory' : 'owner';
        await retainWorkflowRequesterCredentials({ scopeId: custody === 'another Run' ? 'b9e2d7c4-1111-4222-8333-944455556666' : runId,
          credentials: runRequester, happyHomeDir: configuration.happyHomeDir, homeServerIdentityId: homeId, fromRunClaim: true,
          attribution: { serverId, accountId: custodyAccountId, machineId, installationId: installation.installationId },
          machineAdmission: { actorAccountId: custodyAccountId, custodianAccountId: 'owner', role: 'use' } });

        // A person-started Run retains its authenticated starter in the accepted origin.
        const caller = { kind: 'workflowRun' as const, runId,
          authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'read-only' as const },
          authenticatedStarterV1: { requestRef: 'workflow-invocation', requester: { serverId: homeId, accountId: 'owner' } } };
        const input = { sessionId: null, intent: 'delegate',
          backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
          instructions: 'Review the pinned change', permissionMode: 'read_only', retentionPolicy: 'resumable',
          runClass: 'bounded', ioMode: 'request_response' };
        // The native Workflow leaf's Ask, produced by the real origin owner.
        const origin = buildApprovalExecutionOriginV1({ actionId: 'execution.run.start', input, admittedInput: input,
          targetSessionId: null, context: { surface: 'agent', authority: 'account_automation', actionCaller: caller,
            serverId, serverIdentityId: homeId, runtimeAccountId: 'owner', actionRequestId: `${runId}/review/0`,
            executionRunWorkflowRunId: runId, agentStartWorkDepth: 1, callerPermissionMode: 'read-only',
            executionRunTargetMachineId: machineId } });
        if (!origin) throw new Error('Expected a native Workflow approval origin');
        const store = createCliApprovalsArtifactStore({ credentials: installed, serverId, serverHttpBaseUrl: endpoint });
        const created = await runWithServerHttpBaseUrl(endpoint, () => store.approvalsCreate({ request: ApprovalRequestV2Schema.parse({
          v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'agent' },
          actionId: 'execution.run.start', actionArgs: input, summary: 'Start the Workflow review Run',
          executionOriginV1: origin, decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 } }) }));
        const artifactId = created && typeof created === 'object' && 'artifactId' in created ? String(created.artifactId) : '';
        if (!artifactId) throw new Error(`Approval was not created: ${JSON.stringify(created)}`);

        // Home's verification of the Run's accepted invocation is the boundary stubbed here.
        // Like the real owner (daemonExternalActionTargetResolver.ts:433-445), a verified native
        // Run origin admits its Run requester from that origin's own Account, Run and Machine.
        const currentness: DaemonApprovalExecutionOriginCurrentness = async ({ origin, request,
          onWorkflowRequesterAdmitted, onVerifiedDaemonReplayHome }) => {
          if (origin.accountId !== 'owner' || origin.machineId !== machineId) return false;
          if (origin.caller.kind === 'workflowRun' && !origin.externalActionExecutionAuthorization
            && origin.serverIdentityId && request?.v === 2) {
            onWorkflowRequesterAdmitted?.({ serverId: origin.serverId, homeServerIdentityId: origin.serverIdentityId,
              accountId: origin.accountId, machineId: origin.machineId, runId: origin.caller.runId, requestId: origin.requestId,
              principal: origin.caller.authorization.principal.kind === 'host' ? 'host' : 'requester' });
          }
          if (origin.serverIdentityId) onVerifiedDaemonReplayHome?.(origin.serverIdentityId);
          return true;
        };

        const capabilities = createCapabilitiesService({ capabilities: [executionRunsCapability],
          checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
          buildContext: async () => { throw new Error('No capability probes during start'); } });
        const machineCalls: Array<{ method: string; rpcContext?: Record<string, unknown> }> = [];
        // The installed ApiMachine's local Machine RPC dispatch is the Machine boundary. The receiving
        // start handler refuses without requester custody (rpcHandlers.ts:677-679 →
        // dispatchExecutionRunRpcAction.ts project_requester_credentials_unavailable).
        const invokeLocalMachineAction = vi.fn(async (method: string, _request: unknown,
          options?: Readonly<{ rpcContext?: Record<string, unknown> }>) => {
          machineCalls.push({ method, ...(options?.rpcContext ? { rpcContext: options.rpcContext } : {}) });
          if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return capabilities.describe();
          if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return null;
          if (method !== SESSION_RPC_METHODS.EXECUTION_RUN_START) throw new Error(`Unexpected Machine method ${method}`);
          if (!options?.rpcContext?.requesterSessionBootstrap && !options?.rpcContext?.callerInputAuthorization) {
            return { ok: false, errorCode: 'project_requester_credentials_unavailable',
              error: 'Project launch requester custody is unavailable',
              details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } };
          }
          return { runId: 'review-run-1', callId: 'review-call-1', sidechainId: 'review-call-1' };
        });
        const apiMachine = new Proxy({ invokeLocalMachineAction, getMachineEncryptionMode: () => 'plain' as const },
          { get: (target, key) => key === 'then' ? undefined : key in target ? Reflect.get(target, key) : vi.fn() }) as never;
        const isCallerCurrent = async () => true;
        const createExternal = createDaemonExternalActionExecution({
          params: { machineId, serverId, serverBaseUrl: endpoint, credentials: installed,
            getApiMachineForSessions: () => apiMachine,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }) },
          requiresPortableSessionSpawnServerIdentity: () => false,
          requesterAccountOperationContext: unmounted('requesterAccountOperationContext'),
          acquireDaemonPluginRuntimeRegistryLease: unmounted('pluginRegistry'),
          shutdownCancellationDomains: createDaemonShutdownCancellationDomains(),
          isSessionCallerCurrent: isCallerCurrent,
          externalActionApprovalExecutionOriginCurrentness: currentness,
          externalActionIngressOwner: undefined,
          externalActionContributedApprovalReplay: null,
          observeContributedPluginExecution: unmounted('pluginExecution'),
          relayDiscussionAgentPublication: unmounted('discussion'),
          externalActionInstallationIdentity: installation,
          ownerRemainder: unmounted('processRemainder'),
          isRuntimePublicationQuiescing: () => false,
          pluginRuntimeController: unmounted('plugins'),
          connectedAccountRequestAuthRegistry: unmounted('connectedAccounts'),
          requireConnectedAccountRequestAuthHttpPort: unmounted('connectedAccountHttp'),
          localServicesActionFeatureGate: unmounted('localServicesGate'),
          localServicesRuntimeActionRoutes: unmounted('localServicesRoutes'),
          localServicesRuntime: unmounted('localServices'),
          externalActionContributedInvoker: null,
          externalActionContributedDefinitionLister: null,
          externalActionTranscriptFollowLeaseRegistry: null,
        });

        const replayed = await runWithServerHttpBaseUrl(endpoint, () => createExternal(installed)
          .replayApprovedApprovalRequest({ artifactId, signal: replaySignal.signal, callerAuthority: 'present_user' }));
        const settled = ApprovalRequestV2Schema.parse(await runWithServerHttpBaseUrl(endpoint,
          () => store.approvalsGet({ artifactId, serverId: null })));
        const evidence = JSON.stringify({ replayed, execution: settled.execution, status: settled.status,
          machineCalls: machineCalls.map(call => ({ method: call.method, rpcContextKeys: Object.keys(call.rpcContext ?? {}) })) });
        const starts = machineCalls.filter(call => call.method === SESSION_RPC_METHODS.EXECUTION_RUN_START);
        // The installed custodian credential never stands in for the Run's requester.
        expect(JSON.stringify(starts.map(call => call.rpcContext?.requesterSessionBootstrap ?? null)), evidence)
          .not.toContain(installed.token);
        if (custody === 'this Run') {
          expect(starts, evidence).toHaveLength(1);
          expect(starts[0]?.rpcContext, evidence).toMatchObject({
            callerAuthority: 'account_automation',
            machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', role: 'use', machineId,
              installationId: installation.installationId },
            requesterSessionBootstrap: { credentials: { token: runRequester.token },
              attribution: { accountId: 'owner', machineId, installationId: installation.installationId } },
          });
          const execution = settled.execution;
          expect(execution?.ok === false ? execution.errorCode : null, evidence)
            .not.toBe('project_requester_credentials_unavailable');
          return;
        }
        // Custody retained for another person or another Run is never reopened for this Run.
        expect(starts.every(call => call.rpcContext?.requesterSessionBootstrap === undefined), evidence).toBe(true);
        expect(JSON.stringify(starts.map(call => call.rpcContext ?? null)), evidence).not.toContain(runRequester.token);
        expect(settled.execution, evidence).toMatchObject({ ok: false });
        expect(settled.execution?.ok, evidence).not.toBe(true);
      } finally {
        replaySignal.abort();
        await channel.close();
        fetchBoundary.mockRestore();
        restore();
        await app.close();
      }
    });
  }, 120_000);

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { isRecord } from '@happier-dev/protocol/common/records';
import { freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ArtifactJsonCreateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AccountSettingsSchema,
  createActionExecutor,
  FeaturesResponseSchema,
  DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
  DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1,
  getActionSpec,
} from '@happier-dev/protocol';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import { registerProjectOpenRpcHandlers } from '@/rpc/handlers/projects/registerProjectOpenRpcHandlers';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { openWorkflowRunSandbox } from './openRunSandbox';
import { registerProjectFiniteRpcHandlers } from '@/rpc/handlers/projects/registerProjectFiniteRpcHandlers';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { readAccountChangeRefusalV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import type { WorkflowAcceptedAuthorizationV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { prepareRequesterNativeOperation } from '@/daemon/agentIsolation/prepareNativeOperation';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { createTestGitScmBackendRegistry, runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import type { ProjectFiniteActionRuntime } from '@/workspaces/projectSetup/projectFiniteAction';
import { ListAccountSessionFollowsResponseV1Schema, SESSION_FOLLOW_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/api';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { bindHeldRunKey } from './restrictedWorkflowRunClaimPlaintext';
import { readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createCredentialedTargetActionCurrentIntent } from '@/session/actions/approvals/credentialedTargetActionCurrentIntent';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createCliMachineActionTransport } from '@/session/actions/cliActionDeps/machineTransport';
import { buildWorkflowActionContext, createWorkflowActionContextResolver } from './workflowActionContext';
import { createWorkflowRunMachineTransport } from './workflowMachineTransport';

import * as databaseWorkbench from '../../../../../packages/plugins/database-workbench/src/index';
import { DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { createAccountEncryptionCurrentnessFixture, createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createCommittedContributedActionInvoker, createCommittedContributedActionSchemaReader,
  listRuntimeContributedActionDefinitions } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createDaemonExternalActionContributedApprovalReplay } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createMachineAccessReadFixture } from './machineAccessRead.testkit';
import { retainWorkflowRequesterCredentials } from './requesterCustody';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { createWorkflowCoordinator } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from './workflowRunStorageClient';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

// Socket.IO is the Account currentness observation transport boundary.
const mocks = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mocks.io }));

describe('Workflow Run native Machine admission', () => {
  let releaseHome = () => {};
  afterEach(() => {
    releaseHome();
    vi.restoreAllMocks();
    resetInMemoryAccountSettingsContextForTests();
  });

  // A Workflow step reaches the same installed receivers as the directly invoked
  // Action. The Run's Home-admitted Machine access is the receiving admission;
  // the signed worker claim supplies the admission.
  it.each(['owner', 'refused', 'guest'] as const)(
    'spends the claimed Run Machine admission at native receivers (%s)',
    async (access) => {
      const accountId = 'workflow-requester',
        machineId = 'workflow-machine';
      const custodianAccountId =
        access === 'guest' ? 'machine-custodian' : accountId;
      const installationId = 'workflow-installation';
      const runId = '6c0f4f0e-6f5f-4c1a-9a35-1e1d3c1f2a10';
      const home = 'http://127.0.0.1:43188',
        homeId = 'srv_workflow_admission';
      const serverId = configuration.activeServerId;
      releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
      const root = await createTempDir('workflow-native-admission-');
      onTestFinished(async () => {
        await removeTempDir(root);
      });
      await seedTestServerProfile({ id: serverId, serverUrl: home, homeId });
      const credentials = {
        token: `fixture.${Buffer.from(
          JSON.stringify({
            sub: accountId,
            tokenEpoch: 0,
            provenance: {
              v: 1,
              kind: 'terminal',
              authority: 'account_automation',
            },
          }),
        ).toString('base64url')}.signature`,
        encryption: null,
        credentialProvenance: 'stored_session' as const,
      };
      const publishedMachine = MachinePublishedRowV1Schema.parse({
        id: machineId,
        managedMachineRef: null,
        metadata: null,
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 0,
        storageMode: 'plain',
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        installationId,
        access: {
          custodian: {
            accountId: custodianAccountId,
            displayName: 'Machine custodian',
          },
          role: access === 'guest' ? 'use' : 'manage',
          resourceMode: 'plain',
          accessState: access === 'refused' ? 'refused' : 'ready',
        },
      });
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        async () =>
          new Response(
            JSON.stringify(
              FeaturesResponseSchema.parse({
                features: {},
                capabilities: { serverIdentity: { serverIdentityId: homeId } },
              }),
            ),
            { status: 200 },
          ),
      );
      let machineAccessReads = 0;
      const unhandledHttp: string[] = [];
      vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/profile')
          return { status: 200, data: { id: accountId } };
        if (path === `/v1/machines/${machineId}`) {
          machineAccessReads++;
          return { status: 200, data: { machine: publishedMachine } };
        }
        if (path === '/v1/account/encryption')
          return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness')
          return {
            status: 200,
            data: AccountEncryptionCurrentnessResponseSchema.parse({
              mode: 'plain',
              version: 1,
              settingsVersion: 1,
              signingKeyFingerprint: null,
              contentKeyFingerprint: null,
              updatedAt: 1,
            }),
          };
        if (path === '/v2/account/settings')
          return {
            status: 200,
            data: {
              content: { t: 'plain', v: AccountSettingsSchema.parse({}) },
              version: 1,
            },
          };
        if (path === SESSION_FOLLOW_HTTP_PATHS_V1.otherSource)
          return { status: 200, data: ListAccountSessionFollowsResponseV1Schema.parse({ follows: [] }) };
        if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1)
          return { status: 200, data: { status: 'listed', rows: [] } };
        unhandledHttp.push(`GET ${path}`);
        throw new Error(`Unexpected Workflow admission HTTP read ${path}`);
      });

      vi.spyOn(axios, 'request').mockImplementation(async (request) => {
      unhandledHttp.push(`${request.method} ${new URL(String(request.url)).pathname}`);
      throw new Error('Unexpected Workflow admission HTTP request');
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url) => {
      unhandledHttp.push(`POST ${new URL(String(url)).pathname}`);
      throw new Error('Unexpected Workflow admission HTTP mutation');
    });

    bindApiSessionSocketMock(mocks.io, createApiSessionSocketStub());

    // The installed receiver: real RPC admission and the real registrars. Native
      // launch is the system boundary below the admission gates under test.
      const finiteAdmissions: unknown[] = [];
      const reboots: Readonly<Record<string, unknown>>[] = [];
      let runStarts = 0;
      let scmAdmissionReads = 0;
      const rpc = new RpcHandlerManager({
        scopePrefix: machineId,
        encryptionMode: 'plain',
        authorizeRequest: (request) =>
          authorizeMachineRpcRequest(request, {
            machineId,
            resolveCustodianAccountId: async () => custodianAccountId,
            resolveInstallationId: () => installationId,
            // Home's signed currentness read is the external boundary.
            verifyMachineAdmission: async ({ method }) => {
              if (method === `${machineId}:${RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE}`) scmAdmissionReads++;
              return true;
            },
          }),
      });
      const scmRegistry = createTestGitScmBackendRegistry();
      const requesterAdmission = createFilesystemEffectAdmission({
        resolveHomeServerIdentityId: async () => homeId,
        resolveHostIdentity: async () => ({ custodianAccountId, machineId, installationId }),
      });
      let nativePreparations = 0;
      let memberFolderAvailable = true;
      registerScmHandlers(rpc, root, { machineId, registry: scmRegistry,
        resolveRequester: requesterAdmission.resolveRpcRequester,
        actionExecutor: createActionExecutor({ scmActionExecute: args => executeScmActionOperation({
          ...args, actionContext: args.context, workingDirectory: root, registry: scmRegistry,
        }) }),
        nativeOperationRuntime: {
          readMemberFolderOwner: async () => {
            if (!memberFolderAvailable) throw new Error('Fixture member binding unavailable');
            return null;
          },
          prepareNativeOperation: request => {
            nativePreparations++;
            return prepareRequesterNativeOperation(request, {
              machine: { read: () => undefined }, homeServerIdentityId: homeId, machineId, installationId,
            });
          },
        },
      });
      registerProjectOpenRpcHandlers(rpc, { serverId, machineId, runtime: {
        serverId, machineId, serverHttpBaseUrl: home, accountId: custodianAccountId, registry: scmRegistry,
        readCredentials: async () => { throw new Error('Project Open used the installed Account'); },
      } });
      registerProjectFiniteRpcHandlers(rpc, {
        serverId: homeId,
        machineId,
        runtime: async () =>
          ({ serverId: homeId, machineId }) as ProjectFiniteActionRuntime,
        createActionExecutor: (_runtime, ingress) => ({
          execute: async () => {
            finiteAdmissions.push(ingress.machineAdmission);
            return { ok: true, result: { launched: true } };
          },
        }),
      });
      registerExecutionRunActionRpcHandlers(rpc, {
        defaultSessionId: null,
        machineId,
        runtimeAccountId: custodianAccountId,
        executor: {
          execute: async (_actionId, _request, context) => {
            const refusal = readAccountChangeRefusalV1(context);
            if (refusal) return refusal;
            runStarts++;
            return {
              ok: false,
              errorCode: 'native_launch_boundary',
              error: 'native_launch_boundary',
            };
          },
        },
      });

      const requesterWorkAttributionV1 = {
        serverId,
        accountId,
        machineId,
        installationId,
      };
      let currentRun = true;
      const workflowTransport = createWorkflowRunMachineTransport({
        runId,
        credentials,
        requesterWorkAttributionV1,
        isCurrent: async () => currentRun,
        boundary: {
          serverId,
          serverHttpBaseUrl: home,
          happyHomeDir: root,
          getObservedServerIdentityId: () => homeId,
        },
        machineAdmission: {
          actorAccountId: accountId,
          custodianAccountId,
          machineId,
          installationId: access === 'refused' ? 'wrong-installation' : installationId,
          role: access === 'guest' ? 'use' : 'manage',
          encryptionMode: 'plain',
        },
        transport: {
          machineId,
          invoke: (method, request, options) =>
            rpc.invokeLocal(method, request, options),
          // The installed reboot lifecycle owner (apiMachine.executeMachineRebootAction)
          // is the receiver; its caller-Run exclusion reads the stamped Run id.
          machineReboot: async (request) => {
            reboots.push(request.context);
            return { kind: 'accepted', bootedAt: 1 };
          },
        },
      });
      onTestFinished(async () => {
        await workflowTransport.dispose();
      });

      if (access === 'guest') {
        const signal = new AbortController().signal;
        const provision = vi.fn(() => 'sandbox');
        const failure = await openWorkflowRunSandbox({
          runId, requesterAccountId: accountId, requesterCredentials: credentials,
          selection: { kind: 'sandbox', configuredSandboxId: 'sandbox', lifecycle: 'fresh',
            presetId: 'preset', provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' } },
          project: { machineId, directory: root },
          invokeProjectFilesSource: workflowTransport.invokeProjectFilesSource, signal,
          retainProjectFiles: async () => { throw new Error('retained a forbidden clone'); },
        }, {
          serverId: homeId, machineId, installationId, custodianAccountId, signal, activeServerDir: root,
          readMachineMetadata: () => undefined,
          holder: { version: 'test', resolveArtifacts: async () => { throw new Error('unexpected holder installation'); } },
          adapter: {
            acquireRunSandbox: async ({ prepareProjectFiles }) => {
              await prepareProjectFiles?.({ kind: 'git_clone' });
              return provision();
            },
            openSessionTarget: async () => { throw new Error('the Sandbox was already provisioned'); },
          },
        }).catch(parseActionExecuteFailure);
        expect(failure).toMatchObject({ ok: false, errorCode: 'workspace_private_checkout_required', effectAttempted: false });
        expect(provision).not.toHaveBeenCalled();
      }

      const localActionContext = (attempt: number) => ({
        localActionContext: {
          executionRunWorkflowRunId: runId,
          requesterWorkAttributionV1,
          authority: 'account_automation' as const,
          actionRequestId: `${runId}/step/${attempt}`,
        },
      });
      const finiteStep = (attempt: number) =>
        workflowTransport.transport.invoke(
          getActionSpec('projects.script.run').bindings!.rpcMethod!,
          {
            workspace: {
              serverId: homeId,
              workspaceId: 'workspace',
              machineId,
              rootPath: root,
            },
            selection: { kind: 'named', name: 'fail-once' },
            choice: { kind: 'primary' },
          },
          localActionContext(attempt),
        );
      const runStep = (attempt: number, requesterAccountId = accountId) =>
        workflowTransport.transport.invoke(
          getActionSpec('execution.run.start').bindings!.rpcMethod!,
          {
            intent: 'delegate',
            backendTarget: {
              kind: 'backend',
              backendId: 'codex',
              sourceKind: 'built_in',
            },
            instructions: 'Summarize recent changes.',
            permissionMode: 'read_only',
            retentionPolicy: 'ephemeral',
            runClass: 'bounded',
            ioMode: 'request_response',
          },
          { localActionContext: {
            ...localActionContext(attempt).localActionContext,
            actionRequestAttributionV1: {
              requestRef: 'review-start',
              requester: { serverId: homeId, accountId: requesterAccountId },
              persona: { serverId: homeId, sessionId: 'review-origin' },
              origin: null,
            },
          } },
        );
      const comparisonInput = { cwd: root, source: { kind: 'workingTree' } };
      const headInput = { cwd: root, projection: { kind: 'pullRequestHead' }, source: { kind: 'pullRequest',
        locator: { providerId: 'github', repository: 'acme/reviews', number: 7 },
      } };
      const comparisonRequest = (targetMachineId = machineId, input: unknown = comparisonInput, defaultSessionId?: string) => createTargetedActionRpcRequestV1(input,
        { kind: 'machine', machineId: targetMachineId, project: { machineId: targetMachineId, directory: root } }, { defaultSessionId });
      const compare = (callerRunId: string, targetMachineId = machineId, input?: unknown,
        principal: WorkflowAcceptedAuthorizationV1['principal'] = { kind: 'host' }) => workflowTransport.transport.invoke(
        RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE,
        comparisonRequest(targetMachineId, input), {
          localActionContext: {
            ...localActionContext(4).localActionContext,
            actionCaller: { kind: 'workflowRun', runId: callerRunId,
              authorization: { admittedPermissionCeiling: 'default', principal } },
          },
        },
      );

      // REBOOT-RECIPE: a Restart-when-needed step reboots its own Machine through
      // the installed lifecycle owner, never back over Machine RPC, which drops
      // the Run identity that excludes this Run's own live work.
      const rebootStep = (attempt: number, stepRunId = runId) =>
        workflowTransport.transport.machineReboot!({
          input: { serverId: homeId, machineId, expectedInstallationId: installationId },
          context: { ...localActionContext(attempt).localActionContext, executionRunWorkflowRunId: stepRunId },
        });

      onTestFinished(() => { expect(unhandledHttp).toEqual([]); });
      expect(await rebootStep(90, crypto.randomUUID())).toEqual({ kind: 'unavailable', reason: 'admission_unavailable' });
      expect(reboots).toEqual([]);
    if (access === 'refused') {
        expect(await rebootStep(91)).toEqual({ kind: 'unavailable', reason: 'admission_unavailable' });
        expect(reboots).toEqual([]);
        expect(await finiteStep(0)).toMatchObject({
          ok: false,
          errorCode: 'project_requester_credentials_unavailable',
        });
        expect(await runStep(1)).toMatchObject({
          ok: false,
          errorCode: 'project_requester_credentials_unavailable',
        });
        expect(await compare(runId)).toMatchObject({ errorCode: 'project_requester_credentials_unavailable' });
        expect(finiteAdmissions).toEqual([]);
        expect(runStarts).toBe(0);
      } else if (access === 'owner') {
        expect(await finiteStep(0)).toMatchObject({ launched: true });
        expect(await finiteStep(1)).toMatchObject({ launched: true });
        expect(finiteAdmissions).toEqual([
          expect.objectContaining({
            actorAccountId: accountId,
            custodianAccountId: accountId,
            machineId,
            installationId,
            role: 'manage',
          }),
          expect.objectContaining({
            actorAccountId: accountId,
            machineId,
            installationId,
          }),
        ]);
        expect(await runStep(2)).toMatchObject({
          ok: false,
          errorCode: 'native_launch_boundary',
        });
        expect(runStarts).toBe(1);
        expect(await compare(crypto.randomUUID())).toMatchObject({ errorCode: 'agent_isolation_unavailable', effectAttempted: false,
          failureCause: { phase: 'rpc.admission.requester_execution_isolation', errorCode: 'agent_isolation_unavailable' } });
        const { callMachineAction } = createCliMachineActionTransport({ credentials, serverId, serverIdentityId: homeId,
          serverHttpBaseUrl: home, machineActionDirectTargetTransport: workflowTransport.transport });
        runGit(root, ['init']);
        runGit(root, ['config', 'user.email', 'fixture@example.test']);
        runGit(root, ['config', 'user.name', 'SCM fixture']);
        await writeFile(join(root, 'review.txt'), 'before\n');
        runGit(root, ['add', 'review.txt']);
        runGit(root, ['commit', '-m', 'base']);
        await writeFile(join(root, 'review.txt'), 'after\n');
        const result = await callMachineAction({ machineId, method: RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, request: comparisonRequest(),
          effectActionId: 'scm.diffSummary.capture', exactMachine: true,
          context: buildWorkflowActionContext({ runId, authorization: { admittedPermissionCeiling: 'default',
            principal: { kind: 'host' } } }, requesterWorkAttributionV1) });
        expect(result).toMatchObject({ success: true, comparison: { inventory: { files: [expect.objectContaining({ path: 'review.txt' })] } } });
        expect(ScmComparisonCaptureOutputSchema.safeParse(result).success).toBe(true);
        // The native after-turn Workflow keeps its origin as invoking context;
        // the explicit Machine and working-tree source still own execution.
        expect(await callMachineAction({ machineId, method: RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE,
          request: comparisonRequest(machineId, comparisonInput, 'origin-session'),
          effectActionId: 'scm.diffSummary.capture', exactMachine: true,
          context: { ...buildWorkflowActionContext({ runId, authorization: { admittedPermissionCeiling: 'default',
            principal: { kind: 'host' } } }, requesterWorkAttributionV1), defaultSessionId: 'origin-session' } }))
          .toMatchObject({ success: true, comparison: { inventory: { files: [expect.objectContaining({ path: 'review.txt' })] } } });
        // An unavailable provider port still reaches the admitted SCM owner.
        // Its metadata read spends the same Run admission as ordinary capture.
        expect(await compare(runId, machineId, headInput)).toEqual({ success: true, observation: null });
        expect(nativePreparations).toBe(0);
        memberFolderAvailable = false;
        expect(ScmComparisonCaptureOutputSchema.parse(await compare(runId))).toMatchObject({
          success: false, errorCode: 'DIFF_UNAVAILABLE', effectAttempted: false,
          failureCause: { phase: 'scm.requester.member_folder', errorCode: 'agent_isolation_unavailable' },
        });
        expect(scmAdmissionReads).toBe(1); // Only the unattached caller was checked for a fresh admission.
        expect(await compare(runId, machineId, { cwd: root, source: { kind: 'session', sessionId: 'source-session' } }))
          .toMatchObject({ effectAttempted: false, failureCause: { phase: 'rpc.admission.requester_execution_isolation' } });
        expect(await compare(runId, machineId, { cwd: root, source: { kind: 'turnCheckpoint', sessionId: 'source-session', turnId: 'source-turn' } }))
          .toMatchObject({ effectAttempted: false, failureCause: { phase: 'rpc.admission.requester_execution_isolation' } });
        for (const principal of [
          { kind: 'session', sessionId: 'source-session' },
          { kind: 'api', accountId, principalId: 'automation-api', credentialId: 'automation-token' },
        ] as const) {
          expect(await compare(runId, machineId, comparisonInput, principal))
            .toMatchObject({ effectAttempted: false, failureCause: { phase: 'rpc.admission.requester_execution_isolation' } });
        }
        expect(await compare(runId, 'other-machine')).toMatchObject({ effectAttempted: false });
        expect(await rebootStep(3)).toEqual({ kind: 'accepted', bootedAt: 1 });
        expect(reboots).toEqual([expect.objectContaining({
          executionRunWorkflowRunId: runId,
          machineAdmission: expect.objectContaining({ actorAccountId: accountId, custodianAccountId: accountId,
            machineId, installationId, role: 'manage' }),
          verifyMachineAdmissionCurrent: expect.any(Function),
        })]);
      } else {
        // A guest's Run keeps its own requester custody; it never borrows the
        // custodian's Account for the work it starts on the shared Machine.
        expect(await runStep(0)).toMatchObject({
          ok: false,
          errorCode: 'native_launch_boundary',
        });
        expect(await runStep(1, custodianAccountId)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
        expect(runStarts).toBe(1);
        expect(await compare(runId)).toMatchObject({ errorCode: 'machine_manage_required', effectAttempted: false });
        expect(await compare(runId, machineId, headInput)).toMatchObject({ errorCode: 'machine_manage_required', effectAttempted: false });
      }
      currentRun = false;
      expect(await compare(runId)).toMatchObject({ errorCode: 'project_requester_credentials_unavailable' });
      expect(machineAccessReads).toBe(0);
      expect(unhandledHttp).toEqual([]);
    },
  );

  it.each([
    { mode: 'plain', decision: 'none' },
    { mode: 'e2ee', decision: 'reject' },
    { mode: 'e2ee', decision: 'approve' },
    { mode: 'e2ee', decision: 'other requester' },
  ] as const)('settles a shared Workflow database step ($mode, $decision)', async ({ mode, decision }) => {
    const accountId = 'database-guest';
    const machineId = 'shared-machine';
    const installation = await readOrCreateInstallationIdentity();
    const { installationId } = installation;
    const runId = crypto.randomUUID();
    const home = 'http://127.0.0.1:43196';
    const homeId = 'srv_workflow_guest_database';
    const serverId = configuration.activeServerId;
    releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
    const directory = await createTempDir('workflow-guest-database-');
    onTestFinished(() => removeTempDir(directory));
    await seedTestServerProfile({ id: serverId, serverUrl: home, homeId });

    const tokenFor = (sub: string) => `fixture.${Buffer.from(JSON.stringify({
      sub, tokenEpoch: 0, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.signature`;
    const credentials = { token: tokenFor(accountId), encryption: null, credentialProvenance: 'stored_session' as const };
    const installed = { token: tokenFor('machine-owner'), encryption: null };
    const app = { ...credentials, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(5) } };
    const recipient = mode === 'e2ee' ? await readOwnAccountXWingPublicKey(app) : null;
    const sealCurrentness = mode === 'e2ee' ? await createAccountSealCurrentnessFixture(app, homeId) : undefined;
    const launchFacts = { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3,
      allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 };
    const encryptionCurrentness = createAccountEncryptionCurrentnessFixture(mode === 'plain' ? { version: 1, settingsVersion: 1, updatedAt: 1 } : {
      mode: 'e2ee', contentKeyFingerprint: '00'.repeat(32),
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } },
    })), { status: 200 }));
    let publishedApproval: ({ id: string } & Record<string, unknown>) | undefined;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const target = new URL(String(url));
      const path = target.pathname;
      if (publishedApproval && path === `/v1/artifacts/${publishedApproval.id}`) return { status: 200, data: publishedApproval };
      if (path === `/v1/machines/${machineId}/access`) return { status: 200, data: createMachineAccessReadFixture({
        machineId, custodianAccountId: 'machine-owner', effectiveAccessClass: 'full',
      }) };
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (`${path}${target.search}` === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return { status: 200, data: sealCurrentness };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: encryptionCurrentness };
      if (path === '/v2/account/settings' && mode === 'plain') {
        return { status: 200, data: { content: { t: 'plain', v: AccountSettingsSchema.parse({}) }, version: 1 } };
      }
      if (path === SESSION_FOLLOW_HTTP_PATHS_V1.otherSource) return { status: 200, data: { follows: [] } };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [] } };
      throw new Error(`Unexpected Home GET ${path}`);
    });
    bindApiSessionSocketMock(mocks.io, createApiSessionSocketStub());

    const requesterWorkAttributionV1 = { serverId, accountId, machineId, installationId };
    const transport = createWorkflowRunMachineTransport({
      runId, credentials, requesterWorkAttributionV1, isCurrent: async () => true,
      boundary: { serverId, serverHttpBaseUrl: home, happyHomeDir: directory, getObservedServerIdentityId: () => homeId },
      machineAdmission: { actorAccountId: accountId, custodianAccountId: 'machine-owner', machineId,
        installationId, role: 'use', encryptionMode: mode },
      transport: { machineId, invoke: async () => { throw new Error('List databases is local to the Workflow host'); } },
    });
    onTestFinished(() => transport.dispose());
    const catalogueReads: unknown[] = [];
    const daemonEntrypoint = databaseWorkbench.manifest.entrypoints?.daemon;
    if (typeof daemonEntrypoint !== 'string') throw new Error('Workbench daemon entrypoint unavailable');
    const mounted = await createAuthoredAdmittedPluginRuntimeFixture({
      plugins: [{ manifest: databaseWorkbench.manifest, files: {
        [daemonEntrypoint]: 'export function activate() {}',
        ...Object.fromEntries((databaseWorkbench.manifest.contributes.resources ?? []).flatMap(resource =>
          'path' in resource && typeof resource.path === 'string' ? [[resource.path, '{}']] : [])),
      },
        instantiateCommittedModule: () => ({ activate: databaseWorkbench.activate }) }],
      resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
        loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
      })),
      runtimeOptions: {
        resolveCurrentMachineId: () => machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: homeId }),
        accountStorageDependencies: {
          readCredentials: async () => installed,
          resolveAccountScopeKey: () => 'installed-account-scope',
          isCurrentAccount: () => true,
          http: {
            get: async () => { throw new Error('Account Data reads currentness from its admitted Home'); },
            post: async (url, _body, config) => {
              const path = new URL(url).pathname;
              if (path === '/v1/plugins/availability/collection-writers/claim') return { status: 200, data: {} };
              if (path !== '/v1/plugins/data/query') throw new Error(`Unexpected Account Data request ${path}`);
              catalogueReads.push(isRecord(config?.headers) ? config.headers.Authorization : undefined);
              return { status: 200, data: { rows: [], changeCursor: 0 } };
            },
          },
        },
      },
    });
    onTestFinished(() => mounted.dispose());
    const store = createInMemoryWorkflowCoordinatorStore();
    const runDataKey = Buffer.alloc(32, 1);
    const sealedRunKey = Buffer.from(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run',
      contentRoot: app.encryption.secret, dataKey: runDataKey, randomBytes: length => Buffer.alloc(length, 19) })).toString('base64');
    const runCrypto = mode === 'e2ee' ? { mode, runDataKey, randomBytes } as const : { mode } as const;
    let runStorage: ReturnType<typeof createWorkflowRunStorageTestkit>;
    const listDefinitions: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['listContributedActionDefinitions']> =
      selection => listRuntimeContributedActionDefinitions(mounted.registry, selection);
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/artifacts/read') {
        return artifactReadResponse(body, id => publishedApproval?.id === id ? publishedApproval : null);
      }
      if (path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
        expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
        if (!isRecord(body)) throw new Error('Expected a Workflow storage request');
        if (body.operation === 'get') return { status: 200, data: await runStorage.execute({ ...body, operation: body.operation }) };
        if (body.operation === 'invocations.get' && typeof body.invocationId === 'string') {
          const row = await store.readInvocationBindingRow(body.invocationId);
          if (!row) throw new Error('Expected the saved invocation');
          const { id: recordId, sequence, parentRecordId, memberOrdinal, attempt } = row.index;
          const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            ...runCrypto, binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
              recordId, sequence, parentRecordId, memberOrdinal, attempt }, progress: row.progress,
          }));
          return { status: 200, data: { invocation: { index: row.index, contentEnvelope } } };
        }
        throw new Error(`Unexpected Home storage operation ${body.operation}`);
      }
      if (path !== '/v1/artifacts') throw new Error(`Unexpected Home POST ${path}`);
      expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      publishedApproval = { ...ArtifactJsonCreateHttpInputV1Schema.parse(body), ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
        encryptionMode: mode, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      return { status: 200, data: { ...publishedApproval, created: true } };
    });
    const approvalCredentials = recipient ? bindHeldRunKey(credentials, {
      runId, accountXWingPublicKey: recipient,
      birth: {
        runDataKey: runDataKey.toString('base64'),
        questionKey: Buffer.alloc(32, 2).toString('base64'),
        dataEncryptionKey: sealedRunKey,
        launchFacts,
      },
    }) : credentials;
    const approvals = createCliApprovalsArtifactStore({
      credentials: approvalCredentials, serverId, serverIdentityId: homeId, serverHttpBaseUrl: home,
    });
    const appCatalogue = { targets: [], completeness: { complete: false, reason: 'transport_unproven' } };
    const acquireRuntimeRegistryLease = async () => {
      const lease = mounted.controller.tryAcquireRuntimeRegistry();
      if (!lease) throw new Error('Workbench registry unavailable');
      return lease;
    };
    const invoke = createCommittedContributedActionInvoker({
      acquireRuntimeRegistryLease,
      daemonHoldsApprovalWaiter: true,
      requestCurrentIntent: createCredentialedTargetActionCurrentIntent(approvalCredentials),
    });
    let storedDecision: TargetActionApprovalRequestV1 | null = null;
    const observer = createCliActionExecutorHarness({
      token: credentials.token, credentials: approvalCredentials, mode: 'plain', ctx: null, sessionId: 'cli-global',
      serverId, serverIdentityId: homeId, serverHttpBaseUrl: home,
    }, { approvalsGet: async () => storedDecision });
    const retained = await retainWorkflowRequesterCredentials({
      happyHomeDir: configuration.happyHomeDir, scopeId: runId, credentials: approvalCredentials,
      attribution: requesterWorkAttributionV1, homeServerIdentityId: homeId, fromRunClaim: true,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: 'machine-owner', role: 'use', encryptionMode: mode },
    });
    onTestFinished(retained.cleanup);
    const replay = createDaemonExternalActionContributedApprovalReplay({
      credentials: installed, readInstallationIdentity: () => installation, acquireRuntimeRegistryLease,
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
        credentials, machineId, serverId, serverApiUrl: home,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: homeId }),
      }),
      targetActionApprovals: {
        targetActionApprovalsGet: async () => storedDecision,
        targetActionApprovalsUpdate: async ({ request, transition }) => {
          if (!storedDecision) throw new Error('Missing published Ask');
          const admission = admitTargetActionApprovalTransition(storedDecision, request, transition);
          if (!admission.ok) return admission;
          storedDecision = request;
          return { ok: true };
        },
      },
    });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: listDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      // Supply the exact continuation issued when the Run's stored review admits this leaf.
      invokeContributedAction: request => invokeHostReviewedChildV1({
        parent: { actionId: 'workflow.run.start', input: {} },
        child: { action: request.action, input: { scope: { kind: 'catalog' } }, role: 'list' },
        context: request.context,
        approvedBy: { accountId },
        admittedReview: { action: request.action, role: 'list', surface: 'agent' },
        execute: (_input, context) => invoke({ ...request, context }),
      }),
    });
    const workspace = { machineId, directory, checkoutRootPath: directory };
    const actionId = DATABASE_TARGETS_LIST_ACTION_ID_V1;
    // Only the Agent-start materializer is irrelevant to this Action-only Workflow.
    const resolveContext = createWorkflowActionContextResolver(async () => ({
      agentStartPolicySnapshot: launchFacts,
    }) as Awaited<ReturnType<Parameters<typeof createWorkflowActionContextResolver>[0]>>,
      requesterWorkAttributionV1, transport.resolveActionRequesterContext);
    const coordinator = createWorkflowCoordinator({
      store, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('No Session step in this Workflow'); },
      action: { executor, buildContext: async execution => ({
        ...await resolveContext(execution), serverId, serverIdentityId: homeId, runtimeAccountId: accountId,
      }), observeRun: async () => { throw new Error('No child Run in this Workflow'); },
      observeApproval: async ({ artifactId, actionRequestId, actionId, signal }) => {
        storedDecision = await approvals.targetActionApprovalsGet({ artifactId });
        expect(storedDecision).toMatchObject({
          status: 'open', askedForSavedData: true,
          replayPlacement: { machineId },
          executionOriginV1: { accountId, caller: { kind: 'workflowRun', runId } },
        });
        // The signed App ingress has opened only the catalogue result and sent it with the decision.
        const decidingAccountId = decision === 'other requester' ? 'other-account' : accountId;
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'app-decision-root',
          binding: { accountId: decidingAccountId, custodianAccountId: 'machine-owner', serverIdentityId: homeId,
            machineId, installationId, accountEncryptionMode: mode,
            authentication: { kind: 'account', tokenEpoch: 0 }, actionId: 'approval.request.decide',
            requestId: 'app-decision', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId } },
        });
        const requesterAccountProjection = {
          accountId: decidingAccountId, serverId, accountEncryptionMode: mode,
          projectAccountRowCipher: {
            open() { throw new Error('Replaying the saved catalogue must not open Project rows'); },
          },
          isCurrent: async () => true,
          readArtifact: async () => null,
          [requesterActionContext]: {
            savedSecretOperationContext: {},
            invocation: { requesterPolicy: { pluginData: [{ pluginId: databaseWorkbench.manifest.id, kv: [], result: appCatalogue }] } },
          },
        };
        const result = await replay({ artifactId, decision: decision === 'reject' ? 'reject' : 'approve',
          context: { surface: 'ui', authority: 'present_user', runtimeAccountId: decidingAccountId, serverIdentityId: homeId,
            externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection },
          },
        });
        if (!result) throw new Error('Missing approval replay result');
        if (!result.ok) return result;
        return await observer.observeRecordedApprovalExecution({
          artifactId, signal,
          expectedOrigin: { actionId: actionId ?? 'action.invoke', requestId: actionRequestId, accountId,
            serverIdentityId: homeId, machineId },
        });
      } },
    });
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'list', actionId,
        input: { scope: { kind: 'literal', value: { kind: 'catalog' } } } }] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: workspace }, authorization: { principal: { kind: 'host' } },
        origin: { kind: 'direct', actionPolicy: { surface: 'ui', authority: 'present_user' }, authenticatedStarterV1: { requestRef: 'app-run-now',
          requester: { serverId: homeId, accountId } } } },
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true, readActionContract: async id => {
        const definition = listDefinitions().find(definition => definition.id === id);
        return definition ? freezeWorkflowActionContractV1(definition) : null;
      } },
    });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const census = createPlainWorkflowRunKeyCensusFixture({ runId, accountId });
    runStorage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, state: 'paused', origin: { kind: 'direct' },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        ...runCrypto, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
      })),
      keyCensus: mode === 'e2ee' ? { ...census, encryptionMode: mode,
        ownerAccountCurrentness: { mode, version: 1, contentKeyFingerprint: '00'.repeat(32) },
        dataEncryptionKey: sealedRunKey, callerDataEncryptionKey: sealedRunKey,
      } : census,
    });
    const settled = await coordinator.run({ ...accepted.snapshot, runId });
    const leaf = store.list().find(row => row.blockId === 'list');
    if (decision === 'none') {
      expect(settled, JSON.stringify(leaf)).toMatchObject({ state: 'succeeded' });
      expect(leaf?.result).toMatchObject({ targets: [] });
      expect(new Set(catalogueReads)).toEqual(new Set([`Bearer ${credentials.token}`]));
    } else {
      expect(publishedApproval, JSON.stringify(leaf)).toBeDefined();
      if (decision === 'approve') {
        expect(settled, JSON.stringify(leaf)).toMatchObject({ state: 'succeeded' });
        expect(leaf?.result).toEqual(appCatalogue);
      } else {
        expect(settled, JSON.stringify(leaf)).toMatchObject({ state: 'interrupted' });
        expect(leaf?.reason, JSON.stringify(leaf)).toBe(decision === 'reject' ? 'approval_rejected' : 'present_user_required');
      }
      expect(catalogueReads).toEqual([]);
    }
  });

  it.each(['reuse', 'rate limit'] as const)('opens claim-scoped requester admission (%s)', async scenario => {
    const accountId = 'workflow-requester-claim';
    const machineId = 'workflow-machine-claim';
    const installationId = 'workflow-installation-claim';
    const runId = '7c0f4f0e-6f5f-4c1a-9a35-1e1d3c1f2a11';
    const home = 'http://127.0.0.1:43189';
    const homeId = 'srv_workflow_claim_reuse';
    const serverId = configuration.activeServerId;
    releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
    const root = await createTempDir('workflow-claim-reuse-');
    onTestFinished(async () => {
      await removeTempDir(root);
    });
    await seedTestServerProfile({ id: serverId, serverUrl: home, homeId });
    const credentials = {
      token: `fixture.${Buffer.from(JSON.stringify({
        sub: accountId,
        tokenEpoch: 0,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
      })).toString('base64url')}.signature`,
      encryption: null,
      credentialProvenance: 'stored_session' as const,
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
        features: {},
        capabilities: { serverIdentity: { serverIdentityId: homeId } },
      })), { status: 200 }),
    );
    let rateLimited = scenario === 'rate limit';
    const rateLimit = Object.assign(new Error('Too many requests'), { response: { status: 429 } });
    const homeReadConnection: HomeReadConnection = {
      read: () => ({ phase: 'online', lastConnectedAt: 1 }),
      subscribe(listener) {
        listener(this.read());
        return () => {};
      },
    };
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') {
        if (rateLimited) { rateLimited = false; throw rateLimit; }
        return {
          status: 200,
          data: AccountEncryptionCurrentnessResponseSchema.parse({
            mode: 'plain', version: 1, settingsVersion: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
          }),
        };
      }
      if (path === '/v2/account/settings') {
        return {
          status: 200,
          data: { content: { t: 'plain', v: AccountSettingsSchema.parse({}) }, version: 1 },
        };
      }
      if (path === SESSION_FOLLOW_HTTP_PATHS_V1.otherSource) {
        return { status: 200, data: ListAccountSessionFollowsResponseV1Schema.parse({ follows: [] }) };
      }
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
        return { status: 200, data: { status: 'listed', rows: [] } };
      }
      throw new Error(`Unexpected HTTP read ${path}`);
    });
    bindApiSessionSocketMock(mocks.io, createApiSessionSocketStub());

    const claimController = new AbortController();
    let isCurrentCalls = 0;
    let invokeCalls = 0;
    let runActionOpCalls = 0;
    const requesterWorkAttributionV1 = { serverId, accountId, machineId, installationId };
    const workflowTransport = createWorkflowRunMachineTransport({
      runId,
      credentials,
      requesterWorkAttributionV1,
      signal: claimController.signal,
      homeReadConnection,
      isCurrent: async () => {
        isCurrentCalls++;
        return !claimController.signal.aborted;
      },
      boundary: {
        serverId,
        serverHttpBaseUrl: home,
        happyHomeDir: root,
        getObservedServerIdentityId: () => homeId,
      },
      machineAdmission: {
        actorAccountId: accountId,
        custodianAccountId: accountId,
        machineId,
        installationId,
        role: 'manage',
        encryptionMode: 'plain',
      },
      transport: {
        machineId,
        invoke: async () => {
          invokeCalls++;
          return { ok: true };
        },
      },
      runActionOperation: async (request) => {
        runActionOpCalls++;
        return await request.execute(request.context);
      },
    });
    onTestFinished(async () => {
      await workflowTransport.dispose();
    });

    if (scenario === 'rate limit') {
      await expect(workflowTransport.resolveSavedSecretOperationContext()).rejects.toMatchObject({
        code: 'project_requester_home_unavailable', retryable: true,
        data: { failureCause: { httpStatus: 429 } },
      });
      await expect(workflowTransport.resolveSavedSecretOperationContext()).resolves.not.toBeNull();
      return;
    }
    // Claim initialization checks currentness once.
    const secretContext = await workflowTransport.resolveSavedSecretOperationContext();
    expect(secretContext).not.toBeNull();
    const isCurrentAfterInit = isCurrentCalls;

    const localActionContext = {
      executionRunWorkflowRunId: runId,
      requesterWorkAttributionV1,
      authority: 'account_automation' as const,
      actionRequestId: `${runId}/leaf`,
    };
    // Subsequent leaves, RPCs, and operations reuse the admitted claim bootstrap with 0 extra isCurrent() awaits.
    for (let i = 0; i < 3; i++) {
      expect(await workflowTransport.resolveActionRequesterContext()).not.toBeNull();
      expect(await workflowTransport.transport.invoke(RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, {}, { localActionContext }))
        .toEqual({ ok: true });
      expect(await workflowTransport.runActionOperation!({
        actionId: 'session.title.set',
        input: {},
        context: localActionContext,
        execute: async () => ({ ok: true as const, result: { updated: true } }),
      })).toEqual({ ok: true, result: { updated: true } });
    }
    const isCurrentAfterLeaves = isCurrentCalls;
    console.info('DP0_8_IS_CURRENT_COUNTS', { afterInit: isCurrentAfterInit, afterLeaves: isCurrentAfterLeaves });
    expect(invokeCalls).toBe(3);
    expect(runActionOpCalls).toBe(3);
    expect(isCurrentAfterLeaves).toBe(isCurrentAfterInit);

    // Materializer resolution is memoized per (runId, machineId, directory) for the active claim AbortSignal.
    let materializeCalls = 0;
    const resolveMaterializer = vi.fn(async (args: { machineId: string; directory: string; signal?: AbortSignal }) => {
      args.signal?.throwIfAborted();
      materializeCalls++;
      return {
        agentStartPolicySnapshot: {
          policy: { kind: 'allow_all' },
          workDepthLimit: 3,
          allowLists: {},
        },
      };
    }) as unknown as Parameters<typeof createWorkflowActionContextResolver>[0];
    const resolveContext = createWorkflowActionContextResolver(
      resolveMaterializer,
      requesterWorkAttributionV1,
      workflowTransport.resolveActionRequesterContext,
    );
    const leafExecution = (signal: AbortSignal) => ({
      runId,
      authorization: { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } },
      workspace: { machineId, directory: root },
      workDepth: 0,
      signal,
    });
    for (let i = 0; i < 4; i++) {
      const ctx = await resolveContext(leafExecution(claimController.signal));
      expect(ctx.machineAdmission?.actorAccountId).toBe(accountId);
    }
    console.info('DP0_8_MATERIALIZER_CALLS', { leaves: 4, calls: materializeCalls });
    expect(materializeCalls).toBe(1);
    expect(isCurrentCalls).toBe(isCurrentAfterInit);

    // Aborting the claim's AbortSignal immediately invalidates both transport admission and materializer cache.
    claimController.abort(new Error('claim_revoked'));
    expect(await workflowTransport.resolveActionRequesterContext()).toBeNull();
    expect(await workflowTransport.transport.invoke(RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, {}, { localActionContext }))
      .toMatchObject({ ok: false, errorCode: 'project_requester_credentials_unavailable' });
    expect(await workflowTransport.runActionOperation!({
      actionId: 'session.title.set',
      input: {},
      context: localActionContext,
      execute: async () => ({ ok: true as const, result: { updated: true } }),
    })).toMatchObject({ ok: false, errorCode: 'project_requester_credentials_unavailable' });
    expect(isCurrentCalls).toBe(isCurrentAfterInit);
    await expect(resolveContext(leafExecution(claimController.signal))).rejects.toThrow('claim_revoked');

    // A fresh claim signal resolves cleanly without reusing the evicted claim entry.
    const nextClaimController = new AbortController();
    await resolveContext(leafExecution(nextClaimController.signal));
    expect(materializeCalls).toBe(2);
  });
});

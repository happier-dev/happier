import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { bindExternalActionExecutionAuthorizationHttpPathV1,
  ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createActionExecutor, describeApprovalRequestFields } from '@happier-dev/protocol/actions';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { APPROVAL_NOT_SUPPORTED_REASONS_V1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DiscussionInviteInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { buildWorkflowActionContext } from './workflowActionContext';
import { prepareEnrolledRunAction, type EnrolledRunAdmission } from './heldWorkflowAction';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import { readWorkflowActionApprovalSettlement } from './actionApproval';
import { createWorkflowApprovedOperationReader, prepareWorkflowApprovedOperationSnapshot } from './workflowApprovedOperation';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { AutomationRunCauseSchema, deriveAutomationOccurrenceKeyV1, type JsonValue } from '@happier-dev/protocol';
import { formatWorkflowDefinitionRefV1, WorkflowApprovedOperationV1Schema, WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { WorkflowActionFailureV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { OTHER_PERSON_MACHINE_REACH_ERROR_V1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ApprovalProfileV1Schema, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';

describe('workflow built-in Action approval holds', () => {
  it.each([
    { mode: 'Ask', workspaceWrites: 'ask' },
    { mode: 'Require', workspaceWrites: 'allow' },
  ] as const)('runs an approved step with a schema default exactly once under $mode', async ({ mode, workspaceWrites }) => {
    await withConfiguredDaemonTestHome({ prefix: 'held-workflow-ask-' }, async () => {
      const runId = 'pressed-run';
      const machineId = 'held-machine';
      const serverIdentityId = 'home';
      const origin = 'https://held-workflow-ask.example.invalid';
      await updateMachineRegistration(() => ({ machineId }));
      const { installationId } = await readOrCreateInstallationIdentity();
      const actionId = 'scm.repository.clone';
      const provider = { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' };
      const repository = { nameWithOwner: 'example/repo', webUrl: 'https://github.com/example/repo', visibility: 'public' };
      const input = { provider, repository, destinationParentPath: '/projects', destinationDirectoryName: 'repo',
        protocol: 'https', confirmed: true, authorizationToken: 'clone-repository' };
      // The provider schema fills this field even when the Workflow author omitted it.
      const normalizedInput = { ...input, provider: { ...provider, urlSafety: { allowedSchemes: ['https:'] } } };
      const actionRecordId = 'step';
      const creationKey = `workflow:${runId}:${actionRecordId}`;
      const target = { kind: 'machine' as const, machineId };
      const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'custodian', sid: 'installed',
        provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
        restrictedMachine: { v: 1, homeId: serverIdentityId, machineId, installationId },
      })).toString('base64url')}.signature`, encryption: null };
      const app = Fastify();
      app.post(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), async request => {
        expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
        const { envelope, enrolledWorkflowRunStep } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
        expect(enrolledWorkflowRunStep).toEqual({ runId, creationKey });
        expect(envelope).toEqual({ v: 1, requestId: creationKey, target, input });
        return { v: 1, token: 'home-signed-step', binding: { actionId, authentication: { kind: 'account', tokenEpoch: 0 },
          accountId: 'requester', custodianAccountId: 'custodian', accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
          serverIdentityId, machineId, installationId, requestId: creationKey, target, restrictedTarget: true,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          enrolledWorkflowRunStep: { runId, creationKey, pressed: true } } };
      });
      const restoreHttp = installAxiosFastifyAdapter({ app, origin });
      let questions = 0;
      try {
        const cloneRepository = vi.fn(async () => ({ success: true, destinationPath: '/projects/repo',
          cloneProtocol: 'https', cloneUrl: 'https://github.com/example/repo.git', repository: { ...repository, provider } }));
        const executor = createActionExecutor({
          ...createUnavailableActionTransportDeps(), readApprovedOperation: async () => null, scmActionExecute: cloneRepository,
          actionAutomations: createActionAutomationPortV1({ accountId: 'requester', seed: async () => ({ v: 1, rows: [] }),
            settle: async () => { throw new Error('No matching Automation'); } }),
        });
        const store = createInMemoryWorkflowCoordinatorStore();
        const questionRecord = await store.ensureIntent({ key: 'question', recordId: 'question', runId, blockId: 'question',
          blockKind: 'wait', path: { blockId: 'question', scope: [] }, memberOrdinal: '0',
          attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
        const prepared = await prepareEnrolledRunAction({
          credentials, runId, machineId, serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl: origin,
          admission: {
            pressed: { runId, accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
            machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'custodian', machineId,
              installationId, role: 'manage', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true,
          },
          isAcceptedStep: (key, stepAction) => key === creationKey && stepAction === actionId,
          prepare: (context, options) => executor.prepare(actionId, input, context, options),
        }, actionId, input, {
          surface: 'agent', authority: 'account_automation', workspaceWrites,
          actionsSettings: ActionsSettingsV1Schema.parse(mode === 'Require'
            ? { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }
            : { v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
          actionCaller: { kind: 'workflowRun', runId, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
          executionRunWorkflowRunId: runId, runtimeAccountId: 'requester', serverId: serverIdentityId, serverIdentityId,
          externalActionTarget: { ...target, project: { machineId, directory: '/repo' } },
          actionRequestId: creationKey, workflowSessionInput: { purpose: 'invocation', runId, invocationRecordId: actionRecordId },
        }, {
          actionRecordId, trackPreparation: prepare => prepare(), read: async () => undefined,
          ask: async question => {
            questions++;
            expect(cloneRepository).not.toHaveBeenCalled();
            return { ...questionRecord, lifecycle: 'completed', contentRevision: '1',
              result: { ...question, answer: { decision: 'allow', revision: '0' } } };
          },
        });
        if (prepared?.kind !== 'ready') throw new Error(JSON.stringify(prepared));
        expect(cloneRepository).not.toHaveBeenCalled();
        expect(questions).toBe(1);
        const result = await prepared.invocation.run();
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { success: true } });
        expect(cloneRepository).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId, input: normalizedInput,
          context: expect.objectContaining({ runtimeAccountId: 'requester' }) }));
      } finally {
        restoreHttp();
        await app.close();
      }
    });
  });

  it.each([
    { mode: 'plain', rawActionId: 'machines.command.run', input: { command: 'printf test' }, askExpected: true,
      expected: { errorCode: 'approval_rejected', effectAttempted: false } },
    { mode: 'e2ee', rawActionId: 'machines.command.run', input: { command: 'printf test' }, askExpected: false,
      expected: { errorCode: 'approvals_not_supported', failureCause: {
        nativeErrorReason: APPROVAL_NOT_SUPPORTED_REASONS_V1.requestCreationUnavailable } } },
    { mode: 'plain', rawActionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: {
      runId: '52bd37c4-99c6-41cf-90a5-3a1be2b1e031',
      source: { kind: 'saved', definitionId: 'child', revision: { headerVersion: 1, bodyVersion: 1 } },
    }, askExpected: false, expected: { errorCode: 'requester_account_material_unavailable', effectAttempted: false } },
    { mode: 'plain', rawActionId: 'session.folders.list', input: {}, askExpected: false,
      expected: { errorCode: 'requester_account_material_unavailable', effectAttempted: false } },
  ] as const)('settles $rawActionId before dispatch for a $mode requester without an approval pin (Ask: $askExpected)', async ({
    mode, rawActionId, input, askExpected, expected,
  }) => {
    const runId = 'pressed-run';
    const machineId = 'machine';
    const installationId = 'installation';
    const actionId = ActionIdSchema.parse(rawActionId);
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'custodian', sid: 'installed',
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
      restrictedMachine: { v: 1, homeId: 'home', machineId, installationId },
    })).toString('base64url')}.signature`, encryption: null };
    const admission: EnrolledRunAdmission = {
      pressed: { runId, accountCurrentness: mode === 'plain' ? { mode, version: 1, contentKeyFingerprint: null }
        : { mode, version: 1, contentKeyFingerprint: 'requester-content-key' } },
      machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'custodian', machineId,
        installationId, role: 'use', encryptionMode: mode },
      verifyMachineAdmissionCurrent: async () => true,
    };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), readApprovedOperation: async () => null });
    const store = createInMemoryWorkflowCoordinatorStore();
    const questionRecord = await store.ensureIntent({ key: 'question', recordId: 'question', runId, blockId: 'question',
      blockKind: 'wait', path: { blockId: 'question', scope: [] }, memberOrdinal: '0',
      attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
    let asked = false;
    const answer = await prepareEnrolledRunAction({ credentials, runId, machineId,
      serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test', admission,
      isAcceptedStep: creationKey => creationKey === `workflow:${runId}:step`,
      prepare: (context, options) => executor.prepare(actionId, input, context, options),
    }, actionId, input, {
      surface: 'agent', authority: 'account_automation',
      ...(actionId === WORKFLOW_RUN_START_ACTION_ID_V1 ? { workspaceWrites: 'ask' as const } : {}),
      actionCaller: { kind: 'workflowRun', runId,
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
      executionRunWorkflowRunId: runId, runtimeAccountId: 'requester', serverId: 'home', serverIdentityId: 'home',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: '/repo' } },
      workflowSessionInput: { purpose: 'invocation', runId, invocationRecordId: 'step' },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }),
    }, {
      actionRecordId: 'step', trackPreparation: prepare => prepare(),
      read: async () => undefined,
      // Home retains the approval answer. The worker must honor it for this exact invocation.
      ask: async question => {
        asked = true;
        return { ...questionRecord, lifecycle: 'completed', contentRevision: '1',
          result: { ...question, answer: { decision: mode === 'e2ee' ? 'allow' : 'deny', revision: '0' } } };
      },
    });
    expect(answer).toMatchObject({ kind: 'settled', result: { ok: false, ...expected } });
    expect(asked).toBe(askExpected);
  });
  it.each([
    { choice: 'reject', cause: undefined, ends: 'interrupted' },
    { choice: 'reject', cause: 'manual', ends: 'interrupted' },
    // Nobody waits for a Run a trigger started. Kept open, it would hold back the next one.
    { choice: 'reject', cause: 'trigger', ends: 'failed' },
    { choice: 'approve', cause: undefined, ends: 'succeeded' },
  ] as const)('links the native approval while a Workflow source change waits, then settles its $choice decision (cause: $cause)', async ({ choice, cause, ends }) => {
    const actionId = ActionIdSchema.parse('usage.sources.root.set');
    const artifactId = 'source-root-approval';
    const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
    const store = createInMemoryWorkflowCoordinatorStore();
    const blockingApprovals = createBlockingApprovalCoordinator();
    const abort = new AbortController();
    const waiting = Promise.withResolvers<void>();
    let storedApproval: ApprovalRequestV2 | null = null;
    const effectStarted = Promise.withResolvers<void>();
    const finishEffect = Promise.withResolvers<void>();
    let effects = 0;
    const readApprovedOperation = createWorkflowApprovedOperationReader({
      storage: { execute: async () => { throw new Error('No approved operation was accepted for this Run'); } },
      resolveEncryption: async () => null,
    });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readApprovedOperation: async request => request.runId
        ? readApprovedOperation({ ...request, runId: request.runId }) : null,
      approvalsCreate: async ({ request }) => {
        storedApproval = ApprovalRequestV2Schema.parse(request);
        return { artifactId };
      },
      approvalsGet: async () => storedApproval,
      approvalsUpdate: async ({ request }) => {
        storedApproval = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      approvalsResolveBlockingDecision: args => blockingApprovals.resolveBlockingDecision(args),
      // The process that runs the Workflow holds its waiter and answers `local`, as the App does for its own.
      admitOpenApprovalDecision: ({ artifactId: waiting }) => blockingApprovals.getLiveWaiterCount(waiting) > 0 ? { kind: 'local' } : null,
      approvalsWaitForDecision: async args => {
        const pending = blockingApprovals.waitForDecision({ ...args, signal: abort.signal });
        waiting.resolve();
        const decision = await pending;
        return { ...decision, request: ApprovalRequestV2Schema.parse(decision.request) };
      },
      isApprovalExecutionOriginCurrent: async () => true,
      usageSourceAction: async () => {
        effects++;
        effectStarted.resolve();
        await finishEffect.promise;
        return { source: { serverId: 'home', machineId: 'machine', sourceId: 'new-root',
          agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, root: { kind: 'override', path: '/private/new-root' },
          consent: 'disabled', status: 'found', coverage: 'unknown', pendingCount: 0, asOfMs: null } };
      },
    });
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('Workflow Action has no Agent step'); },
      action: {
        executor,
        buildContext: async input => ({
          ...buildWorkflowActionContext(input),
          serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account', expectedAccountId: 'account',
          actionsSettings: ActionsSettingsV1Schema.parse({
            v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
          }),
        }),
        observeRun: async () => { throw new Error('Source change has no child Run'); },
      },
    });
    const runId = 'source-root-run';
    const running = coordinator.run({
      runId,
      ...(cause === undefined ? {} : { automationCause: AutomationRunCauseSchema.parse(cause === 'manual'
        ? { kind: 'manual', invokedAt: 1 }
        : { kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule-1', triggerRevision: 1, occurredAt: 1,
          evidence: { scheduledFor: 1 }, occurrenceKey: 'A'.repeat(43) }) }),
      definition: {
        version: 1, inputs: [], defaults: {},
        blocks: [{
          kind: 'action', id: 'source-effect', actionId, timeoutMs: 350,
          input: {
            serverId: { kind: 'literal', value: 'home' },
            machineId: { kind: 'literal', value: 'machine' },
            sourceId: { kind: 'literal', value: 'old-root' },
            root: { kind: 'literal', value: '/private/new-root' },
          },
        }],
      },
      inputs: {},
      executionTarget: { kind: 'session' },
      hasApprovedOperation: false,
      origin: { kind: 'direct', authenticatedStarterV1: {
        requestRef: 'source-root-start', requester: { serverId: 'home', accountId: 'account' },
      } },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    });
    const readInvocation = () => store.list().find(row => row.blockId === 'source-effect');
    try {
      const opened = await Promise.race([
        waiting.promise.then(() => ({ state: 'approval_wait_open' })),
        running,
      ]);
      expect(opened).toMatchObject({ state: 'approval_wait_open' });
      expect(storedApproval).toMatchObject({
        actionId, status: 'open', approval: { flow: 'blocking' },
        executionOriginV1: { caller: { kind: 'workflowRun', runId } },
      });
      await vi.waitFor(() => expect(readInvocation()).toMatchObject({
        lifecycle: 'waiting_for_approval', reason: 'approval_required',
        execution: { kind: 'action', actionId, output: { kind: 'approval_request_created', actionId, artifactId } },
      }));
      const invocation = readInvocation();
      const approval = ApprovalRequestV2Schema.parse(storedApproval);
      expect(approval.executionOriginV1?.requestId).toBe(
        invocation?.execution?.kind === 'action' ? invocation.execution.actionRequestId : undefined,
      );
      expect(effects).toBe(0);

      // The person can decide after the authored effect budget would have elapsed.
      await new Promise(resolve => setTimeout(resolve, 375));
      expect(readInvocation()).toMatchObject({ lifecycle: 'waiting_for_approval' });
      const decision = await executor.execute('approval.request.decide', { artifactId, decision: choice }, {
        surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
      });
      expect(decision).toMatchObject({ ok: true });
      if (choice === 'reject') {
        expect(await running).toMatchObject({ state: ends, reason: 'approval_rejected' });
        expect(readInvocation()).toMatchObject({ lifecycle: 'failed', reason: 'approval_rejected' });
        expect(storedApproval).toMatchObject({ status: 'rejected' });
        expect(effects).toBe(0);
      } else {
        await effectStarted.promise;
        await vi.waitFor(() => expect(readInvocation()?.lifecycle).toBe('running'), { interval: 5, timeout: 150 });
        finishEffect.resolve();
        // The approved change ran. Its private result stays with the person, so the step completes without one.
        const settled = await running;
        expect(readInvocation()).toMatchObject({ lifecycle: 'completed', result: {} });
        expect(settled).toMatchObject({ state: 'succeeded' });
        expect(storedApproval).toMatchObject({ status: 'executed' });
        expect(effects).toBe(1);
        expect(JSON.stringify([readInvocation()?.result, storedApproval])).not.toContain('/private/new-root');
        // A restarted Run reads the same answer from the recorded approval.
        const recorded = readInvocation()?.execution;
        if (recorded?.kind !== 'action') throw new Error('The settled step lost its Action');
        expect(await readWorkflowActionApprovalSettlement({ runId, execution: recorded, read: async id => {
          const read = await executor.execute('approval.request.get', { artifactId: id }, { surface: 'ui', authority: 'present_user',
            serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account' });
          return read.ok ? read.result : null;
        } })).toEqual({ kind: 'completed', result: {}, resultHeld: true });
      }
    } finally {
      finishEffect.resolve();
      abort.abort();
      blockingApprovals.dispose();
      await running.catch(() => undefined);
    }
  });

  it('lets an explicit Account choice on a Code step override its Workflow profile before launch', async () => {
    const workspace = { machineId: 'machine', directory: process.cwd(), checkoutRootPath: process.cwd() };
    const profile = ApprovalProfileV1Schema.parse({ id: 'ask-command', name: 'Ask before commands',
      actions: { 'machines.command.run': { approvalRequiredSurfaces: ['agent'] } } });
    let approval: ApprovalRequestV2 | undefined;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      readApprovalProfile: id => bindApprovalProfileV1([{ id: profile.id, profile }], id),
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'code-approval' }; },
    });
    const coordinator = createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      executeStep: async () => { throw new Error('Authored Code has no Agent step'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async input => ({ ...buildWorkflowActionContext(input),
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['agent'] } }),
      }), observeRun: async () => { throw new Error('Authored Code owns its local execution'); } },
    });
    const result = await coordinator.run({ runId: 'code-account-choice', inputs: {}, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      origin: { kind: 'direct', authenticatedStarterV1: {
        requestRef: 'code-account-choice', requester: { serverId: 'home', accountId: 'account' },
      } },
      definition: { version: 1, inputs: [], defaults: { approvalProfileId: profile.id }, blocks: [{
        kind: 'code', id: 'answer', execution: { approvalProfileId: null },
        code: 'return { outcome: "continue", data: 42 };', timeoutMs: 10_000, input: [],
      }], finalOutput: { kind: 'result', producer: { blockId: 'answer', scope: { kind: 'current' } }, path: [] } },
    });
    expect(approval).toBeUndefined();
    expect(result).toMatchObject({ state: 'succeeded', finalOutput: { outcome: 'continue', data: 42 } });
  });

  it('starts no Code step after a Pause that came while it was being prepared, and starts it once after Resume', async () => {
    const workspace = { machineId: 'machine', directory: process.cwd(), checkoutRootPath: process.cwd() };
    let control: 'running' | 'pause_requested' = 'running';
    let starts = 0;
    const durable = createInMemoryWorkflowCoordinatorStore();
    const store = { ...durable, readControl: async () => control,
      commitFact: async (fact: Parameters<typeof durable.commitFact>[0]) => {
        if (fact.lifecycle === 'running' && durable.records.get(fact.key)?.blockKind === 'code') starts++;
        return await durable.commitFact(fact);
      } };
    let pauseOnce = true;
    const coordinator = createTestWorkflowCoordinator({ store,
      executeStep: async () => { throw new Error('Authored Code has no Agent step'); },
      resolveWorkspace: async () => {
        if (pauseOnce) { pauseOnce = false; control = 'pause_requested'; }
        return { ok: true, workspace };
      } });
    const run = { runId: 'code-pause', inputs: {}, executionTarget: { kind: 'session' as const },
      authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const },
      definition: WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
        kind: 'code', id: 'answer', code: 'return { outcome: "continue", data: 42 };', timeoutMs: 10_000, input: [],
      }], finalOutput: { kind: 'result', producer: { blockId: 'answer', scope: { kind: 'current' } }, path: [] } }) };
    expect(await coordinator.run(run)).toEqual({ state: 'paused' });
    expect(starts).toBe(0);
    control = 'running';
    expect(await coordinator.run(run)).toMatchObject({ state: 'succeeded', finalOutput: { outcome: 'continue', data: 42 } });
    expect(starts).toBe(1);
  });

  it.each([
    { placement: 'root', selected: undefined, native: false, waived: false, held: false },
    { placement: 'root', selected: 'builtin:apply-safe', native: false, waived: false, held: false },
    { placement: 'root', selected: 'builtin:full-trust', native: false, waived: false, held: true },
    { placement: 'nested', selected: 'builtin:full-trust', native: false, waived: false, held: true },
    { placement: 'nested', selected: null, native: false, waived: false, held: true },
    { placement: 'root', selected: null, native: true, waived: false, held: false },
    // An agent waiver does not answer an approval-profile change (owner 2026-11-20).
    { placement: 'root', selected: null, native: false, waived: true, held: true },
  ] as const)('requires profile-control consent for an agent Workflow selection change ($placement, $selected, native=$native, waived=$waived)', async ({ placement, selected, native, waived, held }) => {
    let effects = 0;
    let approval: ApprovalRequestV2 | undefined;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      readApprovalProfile: id => bindApprovalProfileV1([], id),
      machinesList: async () => { effects++; return { items: [] }; },
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'selection-approval' }; },
      approvalsGet: async () => approval ?? null,
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
    const child = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: selected === undefined ? {} : { approvalProfileId: selected },
      blocks: [{ kind: 'action', id: 'list', actionId: 'machines.list', input: {} }] });
    const definition = placement === 'root' ? child : WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
      blocks: [{ kind: 'workflow', id: 'child', workflowRef: 'builtin:child', input: {} }] });
    const origin = { kind: 'direct' as const, originSessionId: 'origin',
      ...(native ? { authenticatedStarterV1: { requestRef: 'native-start', requester: { serverId: 'home', accountId: 'account' } } } : {}),
      actionRequestAttributionV1: { requestRef: 'request', requester: { serverId: 'home', accountId: 'account' },
        persona: { serverId: 'home', sessionId: 'origin' }, origin: null },
      actionPolicy: { authority: 'account_automation' as const, approvalProfileId: 'builtin:apply-safe' } };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: workspace }, origin, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async () => ({ definition: child, sourceKey: 'builtin:child' }),
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } });
    if (!accepted.ok) throw new Error(`selection_fixture_unavailable:${accepted.error.code}`);
    const coordinator = createTestWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Action has no Agent step'); },
      resolveWorkspace: async () => ({ ok: true, workspace }), action: { executor,
        buildContext: async input => ({ ...buildWorkflowActionContext(input),
          serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account', defaultSessionId: 'origin',
          ...(waived ? { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'session.approval_profile.set': ['agent'] } }) } : {}) }),
        observeRun: async () => { throw new Error('Listing has no execution Run'); } } });
    const result = await coordinator.run({ ...accepted.snapshot, runId: 'selection-run', originSessionId: 'origin' });
    expect(result).toMatchObject(held ? { state: 'paused', reason: 'approval_required' } : { state: 'succeeded' });
    expect(effects).toBe(held ? 0 : 1);
    expect(approval?.actionId).toBe(held ? 'machines.list' : undefined);
  });
  it.each([
    { choice: 'read_only', count: 1, questions: 0 },
    { choice: 'read_only', count: 3, questions: 0 },
    { choice: 'ask_me', count: 1, questions: 0 },
    { choice: 'ask_me', count: 3, questions: 0 },
    { choice: 'approved', count: 1, questions: 0 },
    { choice: 'approved', count: 3, questions: 0 },
    { choice: 'approved_workflow_default', count: 3, questions: 0 },
    { choice: 'approved_saved_reference', count: 1, questions: 1 },
    { choice: 'approved_other_account', count: 1, questions: 1 },
    { choice: 'other_person_saved', count: 1, questions: 1 },
    { choice: 'team_settings', count: 1, questions: 1 },
    { choice: 'agent_saved', count: 1, questions: 1 },
    { choice: 'agent_saved', count: 3, questions: 3 },
  ] as const)('counts profile-change questions for $count $choice Workflow Action steps', async ({ choice, count, questions }) => {
    const runId = 'profile-count';
    const accountId = 'account';
    const usesAccountDefault = choice === 'read_only' || choice === 'ask_me' || choice === 'team_settings'
      || choice === 'other_person_saved';
    const profileId = choice === 'ask_me' ? EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID
      : usesAccountDefault ? READ_ONLY_APPROVAL_PROFILE_ID : 'builtin:full-trust';
    const inlineReview = choice === 'approved' || choice === 'approved_workflow_default'
      || choice === 'approved_other_account';
    const setsWorkflowDefault = choice === 'approved_workflow_default';
    const approvedBy = choice === 'approved_other_account' ? 'other-account'
      : inlineReview || choice === 'approved_saved_reference' ? accountId : undefined;
    const savedSource = { kind: 'saved' as const, definitionId: '11111111-1111-4111-8111-111111111111',
      revision: { headerVersion: 1, bodyVersion: 1 } };
    const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
    const effect = 'machines.list';
    const approvals = new Map<string, ApprovalRequestV2>();
    const person = { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId,
      serverId: 'home', serverIdentityId: 'home' } as const;
    const makeDefinition = (approvalProfileId: string) => WorkflowDefinitionV1Schema.parse({
      version: 1,
      defaults: setsWorkflowDefault ? { approvalProfileId } : {},
      blocks: Array.from({ length: count }, (_, index) => ({ kind: 'action', id: `list-${index}`, actionId: effect,
        ...(setsWorkflowDefault ? {} : { execution: { approvalProfileId } }), input: {} })),
    });
    const definition = makeDefinition(profileId);
    const admitted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: inlineReview ? { kind: 'inline' }
        : { ...savedSource, savedBy: { kind: 'agent', accountId: choice === 'other_person_saved' ? 'other-account' : accountId,
          sessionId: 'writer' } },
        inputs: {}, machineId: workspace.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: workspace },
        origin: { kind: 'direct', originSessionId: 'origin',
          actionRequestAttributionV1: { requestRef: 'request', requester: { serverId: 'home', accountId },
            persona: { serverId: 'home', sessionId: 'origin' }, origin: null },
          actionPolicy: { authority: 'account_automation', approvalProfileId: usesAccountDefault ? null : 'builtin:apply-safe',
            ...(choice === 'team_settings' ? { approvalProfileTeamOrGroupDerived: true } : {}) },
          ...(approvedBy === accountId ? { startApprovedBy: { accountId } } : {}) },
        authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } });
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.error));
    const parent = { actionId: 'workflow.run.start' as const, input: WorkflowApprovedOperationV1Schema.shape.parent.shape.input.parse(
      getActionSpec('workflow.run.start').inputSchema.parse({
        runId: '22222222-2222-4222-8222-222222222222',
        source: choice === 'approved_saved_reference' ? savedSource : { kind: 'inline', definition },
      }),
    ) };
    if (approvedBy) {
      const { rows } = describeApprovalRequestFields({ actionId: parent.actionId, actionArgs: parent.input });
      const shownProfiles = rows.flatMap(row => row.kind === 'value' && !row.technical
        ? (row.entries ?? []).filter(entry => !entry.technical && entry.reference?.kind === 'approvalProfile') : []);
      expect(shownProfiles.map(entry => entry.reference)).toEqual(inlineReview
        ? Array.from({ length: setsWorkflowDefault ? 1 : count }, () => ({ kind: 'approvalProfile', id: profileId })) : []);
    }
    const snapshot = approvedBy ? await prepareWorkflowApprovedOperationSnapshot({
      snapshot: admitted.snapshot, parent, steps: admitted.snapshot.materializedLeaves.map(leaf => {
        if (leaf.kind !== 'action' || !leaf.actionId || leaf.actionInput === undefined) throw new Error('Expected the shown Action');
        return { actionId: leaf.actionId, input: leaf.actionInput };
      }), context: { actionRequestId: 'start', approvedActionReplay: { artifactId: 'start-approval' },
        presentUserApproval: { artifactId: 'start-approval', actionId: parent.actionId, requestId: 'start',
          inputDigest: computeActionInputApprovalDigestV1(parent.actionId, parent.input), decidingAccountId: approvedBy } },
    }) : admitted.snapshot;
    let effects = 0;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      readApprovedOperation: async request => request.runId === runId ? snapshot.approvedOperation ?? null : null,
      readApprovalProfile: id => bindApprovalProfileV1([], id),
      machinesList: async () => { effects++; return { items: [] }; },
      approvalsCreate: async ({ request }) => {
        const artifactId = `approval-${approvals.size + 1}`;
        approvals.set(artifactId, ApprovalRequestV2Schema.parse(request));
        return { artifactId };
      },
      approvalsGet: async ({ artifactId }) => approvals.get(artifactId) ?? null,
      approvalsUpdate: async ({ artifactId, request }) => {
        approvals.set(artifactId, ApprovalRequestV2Schema.parse(request));
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const coordinator = createTestWorkflowCoordinator({ store: createInMemoryWorkflowCoordinatorStore(),
      executeStep: async () => { throw new Error('Listing has no Agent step'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async input => ({ ...buildWorkflowActionContext(input),
        serverId: person.serverId, serverIdentityId: person.serverIdentityId, runtimeAccountId: accountId, defaultSessionId: 'origin' }),
        observeRun: async () => { throw new Error('Listing has no execution Run'); } },
    });
    const accepted = { ...snapshot, runId, originSessionId: 'origin', hasApprovedOperation: Boolean(snapshot.approvedOperation) };
    let result = await coordinator.run(accepted);
    for (let index = 0; index < count && result.state === 'paused'; index++) {
      const open = [...approvals].find(([, request]) => request.status === 'open');
      expect(open?.[1]).toMatchObject({ actionId: effect, status: 'open' });
      const decision = await executor.execute('approval.request.decide', { artifactId: open![0], decision: 'approve' }, person);
      expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
      result = await coordinator.run(accepted);
    }
    expect(result, JSON.stringify(result)).toMatchObject({ state: 'succeeded' });
    expect(effects).toBe(count);
    expect(approvals.size).toBe(questions);
  });

  const alice = { kind: 'person' as const, accountId: 'alice' };
  const bob = { kind: 'person' as const, accountId: 'bob' };
  it.each([
    { version: 'Alice saved', savedBy: alice, nested: [], held: false },
    { version: "Alice's Agent saved", savedBy: { kind: 'agent' as const, accountId: 'alice' }, nested: [], held: false },
    { version: 'Bob saved in the Workflow they share', savedBy: bob, nested: [], held: true },
    { version: 'nobody is named for', savedBy: null, nested: [], held: true },
    { version: 'stands in a Workflow of hers inside hers', savedBy: alice, nested: [alice], held: false },
    { version: 'stands in a Workflow of hers inside the one Bob saved', savedBy: bob, nested: [alice], held: true },
    { version: "stands in Bob's Workflow inside hers", savedBy: alice, nested: [bob], held: true },
    { version: "stands in a Workflow of hers that Bob's Workflow inside hers calls", savedBy: alice, nested: [bob, alice], held: true },
    { version: 'stands in a repository file inside hers', savedBy: alice, nested: [null], held: true },
  ])("lets Alice's schedule run a webhook in a version that $version (asks: $held)", async ({ savedBy, nested, held }) => {
    let calls = 0;
    let approval: ApprovalRequestV2 | undefined;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      webhookCall: async () => { calls++; return { status: 200, body: '' }; },
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'webhook-approval' }; },
      approvalsGet: async () => approval ?? null,
    });
    const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
    const calling = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'call', actionId: 'webhooks.call',
      input: { url: { kind: 'literal', value: 'https://hooks.example.test/run' }, body: { kind: 'literal', value: null } } }] });
    // The Workflows inside this one, from the outside in; the last one holds the webhook.
    const refs = nested.map((author, index) => author ? `22222222-2222-4222-8222-22222222222${index}` : 'repo:.happier/workflows/deploy.yaml');
    const at = (depth: number) => depth === nested.length ? calling : WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
      blocks: [{ kind: 'workflow', id: 'child', workflowRef: refs[depth], input: {} }] });
    const definition = at(0);
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'automation', automationId: 'nightly', definitionId: '11111111-1111-4111-8111-111111111111',
        revision: { headerVersion: 2, bodyVersion: 2 }, savedBy }, inputs: {}, machineId: workspace.machineId,
        executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace },
        origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'nightly-run', requester: { serverId: 'home', accountId: 'alice' } } },
        authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async ref => {
          const index = refs.indexOf(formatWorkflowDefinitionRefV1(ref));
          return { definition: at(index + 1), sourceKey: refs[index]!, ...(nested[index] ? { savedBy: nested[index] } : {}) };
        },
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const coordinator = createTestWorkflowCoordinator({ store: createInMemoryWorkflowCoordinatorStore(),
      executeStep: async () => { throw new Error('Action has no Agent step'); },
      resolveWorkspace: async () => ({ ok: true, workspace }), action: { executor,
        buildContext: async input => ({ ...buildWorkflowActionContext(input),
          serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'alice' }),
        observeRun: async () => { throw new Error('A webhook has no child Run'); } } });
    const result = await coordinator.run({ ...accepted.snapshot, runId: 'nightly-run', automationCause: AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerId: 'nightly', triggerKind: 'schedule', triggerRevision: 0, occurredAt: 1, evidence: { scheduledFor: 1 },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: 'nightly', evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }) }) });
    expect(result, JSON.stringify(result)).toMatchObject(held ? { state: 'paused', reason: 'approval_required' } : { state: 'succeeded' });
    expect(calls).toBe(held ? 0 : 1);
    expect(approval?.actionId).toBe(held ? 'webhooks.call' : undefined);
  });
  it.each([
    { defaultProfile: undefined, stepProfile: undefined, held: true },
    { defaultProfile: 'blank', stepProfile: undefined, held: false },
    { defaultProfile: 'blank', stepProfile: 'ask-list', held: true },
    { defaultProfile: 'ask-list', stepProfile: null, held: false },
  ])('routes a child Action through its frozen step/default/origin profile ($defaultProfile, $stepProfile)', async ({ defaultProfile, stepProfile, held }) => {
    let effects = 0;
    let approval: ApprovalRequestV2 | undefined;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      // Replace the Artifact read boundary; binding and policy remain real.
      readApprovalProfile: id => bindApprovalProfileV1([
        { id: 'blank', profile: ApprovalProfileV1Schema.parse({ id: 'blank', name: 'Blank' }) },
        { id: 'ask-list', profile: ApprovalProfileV1Schema.parse({ id: 'ask-list', name: 'Ask before listing',
          actions: { 'machines.list': { approvalRequiredSurfaces: ['agent'] } } }) },
      ], id),
      machinesList: async () => { effects++; return { items: [] }; },
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'profile-approval' }; },
      approvalsGet: async () => approval ?? null,
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
    const coordinator = createTestWorkflowCoordinator({ store,
      executeStep: async () => { throw new Error('Action has no Agent step'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async input => ({ ...buildWorkflowActionContext(input),
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account', defaultSessionId: 'origin' }),
        observeRun: async () => { throw new Error('Listing has no execution Run'); } },
    });
    const result = await coordinator.run({ runId: 'profile-run',
      definition: { version: 1, inputs: [], defaults: defaultProfile === undefined ? {} : { approvalProfileId: defaultProfile },
        blocks: [{ kind: 'action', id: 'list', actionId: 'machines.list', input: {},
          ...(stepProfile === undefined ? {} : { execution: { approvalProfileId: stepProfile } }) }] },
      inputs: {}, executionTarget: { kind: 'session' }, originSessionId: 'origin',
      origin: { kind: 'direct', originSessionId: 'origin', authenticatedStarterV1: {
        requestRef: 'start-request', requester: { serverId: 'home', accountId: 'account' } },
        actionPolicy: { authority: 'account_automation', approvalProfileId: 'ask-list' } },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    });
    expect(result).toMatchObject(held ? { state: 'paused', reason: 'approval_required' } : { state: 'succeeded' });
    expect(effects).toBe(held ? 0 : 1);
    expect(approval?.actionId).toBe(held ? 'machines.list' : undefined);
  });

  it('settles a Before check when its child approval has no public read', async () => {
    const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
    const store = createInMemoryWorkflowCoordinatorStore();
    let approval: ApprovalRequestV2 | undefined;
    let effects = 0;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      readApprovalProfile: id => bindApprovalProfileV1([{
        id: 'ask-list', profile: ApprovalProfileV1Schema.parse({ id: 'ask-list', name: 'Ask before listing',
          actions: { 'machines.list': { approvalRequiredSurfaces: ['agent'] } } }),
      }], id),
      machinesList: async () => { effects++; return { items: [] }; },
      approvalsCreate: async ({ request }) => {
        approval = ApprovalRequestV2Schema.parse(request);
        return { artifactId: 'child-approval' };
      },
      // The public Artifact view is unavailable to the host. The receipt owner
      // can still observe the exact admitted invocation.
      approvalsGet: async () => null,
    });
    const coordinator = createTestWorkflowCoordinator({ store,
      executeStep: async () => { throw new Error('Action has no Agent step'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async input => ({ ...buildWorkflowActionContext(input),
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account', defaultSessionId: 'origin' }),
        observeRun: async () => { throw new Error('Listing has no execution Run'); },
        observeApproval: async ({ artifactId, actionId, actionRequestId }) => {
          expect(artifactId).toBe('child-approval');
          expect(approval).toMatchObject({ approval: { flow: 'deferred' }, executionOriginV1: {
            actionId, requestId: actionRequestId, caller: { kind: 'workflowRun', runId: 'before-check' },
          } });
          return { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' };
        },
      },
    });
    const result = await coordinator.run({ runId: 'before-check',
      definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'action', id: 'list', actionId: 'machines.list', input: {} }] },
      inputs: {}, executionTarget: { kind: 'session' }, originSessionId: 'origin',
      automationCause: AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerId: 'before-trigger', triggerRevision: 1, triggerKind: 'action',
        occurrenceKey: 'A'.repeat(43), occurredAt: 1,
        evidence: { actionId: 'machines.command.run', requestId: 'parent-action', phase: 'before', machineId: workspace.machineId },
      }),
      origin: { kind: 'direct', originSessionId: 'origin', authenticatedStarterV1: {
        requestRef: 'start-request', requester: { serverId: 'home', accountId: 'account' } },
        actionPolicy: { authority: 'account_automation', approvalProfileId: 'ask-list' } },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    });
    expect(approval?.actionId).toBe('machines.list');
    expect(result).toMatchObject({ state: 'failed', reason: 'approval_rejected' });
    expect(store.list().find(row => row.blockId === 'list')).toMatchObject({
      lifecycle: 'failed', reason: 'approval_rejected',
    });
    expect(effects).toBe(0);
  });

  it.each(['artifact-echo', 'reservation-fields'] as const)(
    'binds the recorded invitation receipt without revalidating same-Account %s', async edited => {
      const launch = { executionTarget: { serverId: 'home', machineId: 'machine' },
        directory: { kind: 'path', path: '/repo' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
      const spec = getActionSpec('discussion.invite');
      const input = DiscussionInviteInputV1Schema.parse({ discussionId: 'discussion',
        participant: { kind: 'model', participantSlotId: 'slot', launch } });
      const result = spec.outputSchema!.parse({ discussionId: 'discussion', ownerAccountId: 'account',
        access: 'owner', grants: [], changed: true, modelParticipant: {
          participant: { kind: 'model', participantSlotId: 'slot' }, launch, sessionId: null,
          answerPolicy: 'when_addressed', createdAt: 1 } });
      const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent', actionId: 'discussion.invite',
        actionArgs: edited === 'reservation-fields' ? { ...input, discussionId: 'edited-discussion' } : input,
        summary: 'Invite', approval: { flow: 'deferred', result: 'none' },
        decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'home',
          accountId: 'account', machineId: 'machine', actionId: 'discussion.invite', requestId: 'invitation-request',
          caller: { kind: 'workflowRun', runId: 'run', authorization: {
            principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
            discussionModelReservation: { discussionId: edited === 'reservation-fields' ? 'edited-discussion' : 'discussion',
              participantSlotId: edited === 'reservation-fields' ? 'edited-slot' : 'slot' } } },
        execution: { executedAtMs: 2, ok: true, result },
      });
      const reads: string[] = [];
      expect(await readWorkflowActionApprovalSettlement({ runId: 'run', execution: {
        kind: 'action', actionId: 'discussion.invite', actionRequestId: 'invitation-request', localInputId: 'invitation-input',
        input, output: { kind: 'approval_request_created', artifactId: 'invitation-approval', actionId: 'discussion.invite' },
      }, read: async artifactId => {
        reads.push(artifactId);
        return { ...(edited === 'artifact-echo' ? {} : { artifactId }), request };
      } })).toEqual(edited === 'artifact-echo' ? { kind: 'unresolved', code: 'approval_unavailable' }
        : { kind: 'completed', result });
      expect(reads).toEqual(['invitation-approval']);
    });

  it.each(['executed', 'rejected', 'outcome_unknown', 'failed_unknown', 'failed'] as const)('parks a built-in Ask receipt and observes its existing settlement (%s)', async settlement => {
    const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'trigger', actionId: 'workflow.trigger.add', input: {
      workflow: { kind: 'literal', value: 'builtin:review-and-converge' },
      project: { kind: 'literal', value: { machineId: workspace.machineId, directory: workspace.directory } },
      trigger: { kind: 'literal', value: { kind: 'schedule', enabled: true,
        schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } } },
    } };
    let stored: ApprovalRequestV2 | undefined;
    let approvals = 0;
    let effects = 0;
    // Only the persistent Artifact and Workflow transport boundaries are replaced.
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      approvalsCreate: async ({ request }) => {
        stored = ApprovalRequestV2Schema.parse(request);
        approvals++;
        return { artifactId: 'trigger-approval' };
      },
      approvalsGet: async () => stored ?? null,
      workflowAction: async () => { effects++; throw new Error('Unconfirmed trigger must not execute'); },
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({ store,
      executeStep: async () => { throw new Error('Action must not spawn an Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async input => ({ ...buildWorkflowActionContext(input),
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
        defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        agentStartContext: { caller: { kind: 'originless', runId: input.runId, runDepth: input.workDepth },
          baseline: { machineId: workspace.machineId, directory: workspace.directory },
          ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: input.authorization.admittedPermissionCeiling },
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId,
          project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { throw new Error('Trigger mutation has no execution Run'); } },
    });
    const input = { runId: 'builtin-approval-run',
      definition: { version: 1 as const, inputs: [], defaults: {}, blocks: [leaf] }, inputs: {},
      executionTarget: { kind: 'session' as const }, originSessionId: 'origin',
      origin: { kind: 'direct' as const, originSessionId: 'origin', authenticatedStarterV1: {
        requestRef: 'start-request', requester: { serverId: 'home', accountId: 'account' } } },
      authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const } };
    expect(await coordinator.run(input)).toMatchObject({ state: 'paused', reason: 'approval_required' });
    const row = store.list().find(value => value.blockId === leaf.id);
    if (row?.execution?.kind !== 'action') throw new Error('Expected retained Action correspondence');
    expect(row).toMatchObject({ lifecycle: 'waiting_for_approval', execution: { kind: 'action',
      actionId: leaf.actionId, output: { kind: 'approval_request_created', artifactId: 'trigger-approval', actionId: leaf.actionId } } });
    expect(stored).toMatchObject({ status: 'open', actionId: leaf.actionId,
      executionOriginV1: { caller: { kind: 'workflowRun', runId: input.runId }, requestId: row.execution.actionRequestId } });
    expect(await coordinator.run(input)).toMatchObject({ state: 'paused', reason: 'approval_required' });
    expect(approvals).toBe(1);
    expect(effects).toBe(0);
    if (!stored) throw new Error('Expected the approval owner to create its request');
    const original = stored;
    // An unrelated Artifact body is not this retained invocation's settlement.
    stored = ApprovalRequestV2Schema.parse({ ...original, executionOriginV1: {
      ...original.executionOriginV1, requestId: 'different-invocation' } });
    expect(await coordinator.run(input)).toMatchObject({ state: 'paused', reason: 'approval_unavailable' });
    // Approval alone is not the completed effect.
    stored = ApprovalRequestV2Schema.parse({ ...original, status: 'approved', decision: {
      kind: 'approve', authority: 'present_user', decidedAtMs: Date.now() } });
    expect(await coordinator.run(input)).toMatchObject({ state: 'paused', reason: 'approval_required' });
    const output = WorkflowTriggerWriteResultV1Schema.parse({ set: {
      automationId: '11111111-1111-4111-8111-111111111111', revision: 1, enabled: false,
      health: 'available', triggers: [] } });
    // This is the persisted response from the separate approval execution owner,
    // not execution by the coordinator or evidence of a live confirmation replay.
    const uncertain = settlement === 'outcome_unknown' || settlement === 'failed_unknown';
    const failure = WorkflowActionFailureV1Schema.parse({ ok: false, errorCode: 'workflow_http_error',
      error: 'Receipt effect did not settle', details: { status: 503 },
      failureCause: { phase: 'workflow.trigger.write', errorClass: 'HttpStatusError', errorCode: 'database_transaction_timeout', httpStatus: 503 } });
    stored = ApprovalRequestV2Schema.parse(settlement === 'executed' ? { ...stored, status: 'executed',
      execution: { executedAtMs: Date.now(), ok: true, result: output } }
      : settlement === 'rejected' ? { ...original, status: 'rejected', decision: { kind: 'reject', authority: 'present_user', decidedAtMs: Date.now() } }
      : { ...stored, status: settlement === 'failed_unknown' ? 'failed' : settlement, execution: { executedAtMs: Date.now(),
        ...failure, ...(uncertain ? { errorCode: 'approval_execution_outcome_unknown',
          details: { reasonCode: 'approval_execution_outcome_unknown' } } : {}) } });
    const expected = settlement === 'executed' ? { lifecycle: 'completed', result: output }
      : settlement === 'rejected' ? { lifecycle: 'failed', reason: 'approval_rejected' }
      : uncertain ? { lifecycle: 'outcome_uncertain', reason: 'approval_execution_outcome_unknown' }
      : { lifecycle: 'failed', reason: 'workflow_http_error', result: { status: 503 },
        failureCause: { phase: 'workflow.trigger.write', errorClass: 'HttpStatusError', errorCode: 'database_transaction_timeout', httpStatus: 503 },
        reasonMessage: 'Receipt effect did not settle' };
    expect(await coordinator.run(input)).toMatchObject(settlement === 'executed'
      ? { state: 'succeeded' } : { state: uncertain ? 'outcome_uncertain' : 'interrupted', reason: expected.reason });
    expect(store.list().find(value => value.blockId === leaf.id)).toMatchObject(expected);
    if (uncertain) {
      expect(await coordinator.run(input)).toMatchObject({ state: 'outcome_uncertain' });
      expect(store.list().filter(value => value.blockId === leaf.id)).toHaveLength(1);
    }
    expect(approvals).toBe(1);
    expect(effects).toBe(0);
  });
});

describe('the computers a step uses in a Run another person started', () => {
  const literal = (value: string) => ({ kind: 'literal' as const, value });
  const chosen = { kind: 'input' as const, name: 'computer' };
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
  const refresh = (id: string, machineId: WorkflowActionLeafV1['input'][string]): WorkflowActionLeafV1 => ({ kind: 'action', id,
    actionId: 'localServices.inventory.refresh', input: { machineId } });
  const search = (id: string, machineId: WorkflowActionLeafV1['input'][string]): WorkflowActionLeafV1 => ({ kind: 'action', id,
    actionId: 'workspace.files.search', input: { machineId, rootPath: literal('/repo'), query: literal('lantern') } });
  const agent = (id: string, machineId: string | typeof chosen): WorkflowActionLeafV1 => ({ kind: 'action', id, actionId: 'session.spawn_new', input: {
    executionTarget: typeof machineId === 'string' ? { kind: 'literal', value: { serverId: 'home', machineId } } : machineId,
    directory: { kind: 'literal', value: { kind: 'path', path: '/repo' } }, agentTarget: { kind: 'literal', value: agentTarget } } });

  /** The owner's Workflow, whose steps may go to any of the owner's computers. */
  async function run(requester: string, blocks: WorkflowActionLeafV1[], computer: JsonValue) {
    const reached: unknown[] = [];
    const store = createInMemoryWorkflowCoordinatorStore();
    const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      // What runs on a computer is outside the executor. Record which computer was asked.
      runtimeActionExecute: async ({ input }) => {
        const { machineId } = input as Readonly<{ machineId: string }>;
        reached.push(machineId);
        return { v: 1, machineId, generatedAt: 1, refreshState: 'idle', entries: [], diagnostics: [] };
      },
      workspaceFilesSearch: async ({ machineId }) => {
        reached.push(machineId);
        return { ok: true, files: [], hasMore: false, coverage: 'complete' };
      },
      sessionSpawnNew: async ({ executionTarget }) => {
        reached.push(executionTarget?.machineId);
        return { type: 'success', disposition: 'created', sessionId: 'started', executionTarget,
          organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
      },
    });
    await createTestWorkflowCoordinator({ store, executeStep: async () => { throw new Error('No Agent step'); }, resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, observeRun: async () => { throw new Error('No child Run'); },
        buildContext: async input => ({ ...buildWorkflowActionContext(input), serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'owner',
          defaultSessionMachineId: workspace.machineId, sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
          agentStartContext: { caller: { kind: 'originless', runId: input.runId, runDepth: input.workDepth }, roles: {}, ledSubtreeSessionIds: [],
            baseline: { machineId: workspace.machineId, directory: workspace.directory }, workDepthLimit: 4, callerPermissionCeiling: 'default' },
          actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'localServices.inventory.refresh': ['agent'], 'session.spawn_new': ['agent'] } }) }) },
    }).run({ runId: 'shared-run', executionTarget: { kind: 'session' }, inputs: { computer },
      source: { kind: 'saved', definitionId: 'definition', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: { kind: 'person', accountId: 'owner' } },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      origin: { kind: 'direct', actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: 'home', accountId: requester },
        persona: { serverId: 'home', sessionId: 'shared' }, origin: null } },
      definition: { version: 1, defaults: {}, inputs: [{ name: 'computer', valueType: 'json', required: true }], blocks } });
    return { reached, refused: store.list().filter(row => row.lifecycle === 'failed').map(row => row.reasonMessage) };
  }

  it.each([
    { requester: 'guest', computer: 'laptop', reached: ['studio'], refused: [OTHER_PERSON_MACHINE_REACH_ERROR_V1], who: 'refuses the one a guest brings along' },
    { requester: 'guest', computer: ' laptop ', reached: ['studio'], refused: [OTHER_PERSON_MACHINE_REACH_ERROR_V1], who: 'refuses it with spaces around its id too' },
    { requester: 'guest', computer: 'machine', reached: ['studio', 'machine'], refused: [], who: 'takes the Run\u2019s own from a guest' },
    { requester: 'guest', computer: 'studio', reached: ['studio', 'studio'], refused: [], who: 'takes one the owner named too from a guest' },
    { requester: 'owner', computer: 'laptop', reached: ['studio', 'laptop'], refused: [], who: 'takes any from the owner' },
  ])('goes to the computer the owner wrote in the Workflow and $who', async ({ requester, computer, reached, refused }) => {
    expect(await run(requester, [refresh('fixed', literal('studio')), refresh('chosen', chosen)], computer)).toEqual({ reached, refused });
    expect(await run(requester, [search('fixed', literal('studio')), search('chosen', chosen)], computer)).toEqual({ reached, refused });
    expect(await run(requester, [agent('fixed', 'studio'), agent('chosen', chosen)], { serverId: 'home', machineId: computer }))
      .toEqual({ reached, refused });
  });
});

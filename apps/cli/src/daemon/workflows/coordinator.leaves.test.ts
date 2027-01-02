import { createTestWorkflowCoordinator as createWorkflowCoordinator } from './workflowCoordinator.testkit';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionIdSchema, ActionSessionAddressV1Schema, AutomationRunCauseSchema, createWorkflowAccountRunActionOwner, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, ExecutionRunResultContractV1Schema, ResolvedRoleV1Schema, withExecutionRunStartFailureDetails, type WorkflowAccountRunActionDeps } from '@happier-dev/protocol';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { normalizeExecutionBackendOptionValue } from '@happier-dev/protocol/actions/executor/executionRuns';
import { validateExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowRunAcceptedEnvelopesV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowActionLeafV1, type WorkflowDefinitionV1, type WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows';
import { projectStoppedBranchCreation, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, WorkflowRuntimeInterruption, workflowInvocationKey, type WorkflowCoordinatorInvocation } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { describeExecutionRunProtocolV2 } from '@/session/actions/cliActionDeps/preflight';
import { createCapabilitiesService } from '@/capabilities/service';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { createDefaultWorkspaceWorkerPreferenceV1, ProjectExecutionChoiceV1Schema, resolveProjectExecutionChoiceV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import { createCoordinatorWorkspaceResolver } from './resolveWorkflowWorkspace';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { DurableWorkflowCoordinatorStore } from './production';
import { bindWorkflowActionInputV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { ScmComparisonCaptureInputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { reviewReviewerIdForSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { projectSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';

const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
const authorization = { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const };
const executionTarget = { kind: 'session' as const };
// These are host transport boundaries; all Action admission and execution logic stays real.
function createTestActionExecutor(overrides: Partial<ActionExecutorDeps>) {
  const unexpected = async (): Promise<never> => { throw new Error('unexpected_action_dependency'); };
  const reviewRecords = createInMemoryReviewRecordPortV1();
  return createActionExecutor({
    executionRunStart: unexpected,
    executionRunList: unexpected,
    executionRunGet: unexpected,
    detachedExecutionRunSend: unexpected,
    executionRunStop: unexpected,
    executionRunAction: unexpected,
    executionRunWait: unexpected,
    sessionOpen: unexpected,
    sessionFork: unexpected,
    sessionRollback: unexpected,
    sessionSpawnNew: unexpected,
    pathsListRecent: unexpected,
    machinesList: unexpected,
    serversList: unexpected,
    reviewEnginesList: unexpected,
    reviewRecords: () => reviewRecords,
    // The Machine SCM transport supplies captured evidence; Review admission stays real.
    scmActionExecute: async ({ actionId, input }) => {
      if (actionId !== 'scm.diffSummary.capture') throw new Error(`Unexpected SCM boundary: ${actionId}`);
      const capture = ScmComparisonCaptureInputSchema.parse(input);
      if (!capture.source) throw new Error('Review fixture requires a comparison source');
      const id = 'a'.repeat(64);
      return { success: true, comparison: { id, source: capture.source,
        repository: { rootPath: capture.cwd }, endpoints: { before: 'base-oid', after: 'head-oid' },
        inventory: { state: 'complete', files: [{ path: 'a.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
          evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] }], reasons: [] } },
        metadata: { source: capture.source, sourceKey: id } };
    },
    agentsBackendsList: unexpected,
    agentsModelsList: unexpected,
    sessionSendMessage: unexpected,
    sessionModeSet: unexpected,
    sessionModesList: unexpected,
    sessionList: unexpected,
    sessionActivityGet: unexpected,
    resetGlobalVoiceAgent: unexpected,
    daemonMemorySearch: unexpected,
    daemonMemoryGetWindow: unexpected,
    daemonMemoryEnsureUpToDate: unexpected,
    ...overrides,
  });
}
function definition(blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 {
  return { version: 1, inputs: [], defaults: {}, blocks };
}
function frozen(leaf: WorkflowActionLeafV1): WorkflowMaterializedLeafV1 {
  const spec = getActionSpec(ActionIdSchema.parse(leaf.actionId));
  const actionContract = freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(spec));
  if (!actionContract) throw new Error('action_fixture_requires_output_schema');
  return { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: leaf.id, kind: 'action', selection: {}, executionTarget,
    actionId: leaf.actionId, actionContract,
    actionInput: bindWorkflowActionInputV1(leaf.input, { inputs: {} }, leaf.id, 'definition', undefined, actionContract.inputSchema) };
}
const goal: WorkflowActionLeafV1 = { kind: 'action', id: 'goal', actionId: 'session.goal.set',
  input: { sessionId: { kind: 'origin_session_id' }, status: { kind: 'literal', value: 'complete' } } };

describe('workflow Action leaves', () => {
  it('retains the branch named by an uncertain create receipt that settles after Stop', () => {
    const branch = { details: { branchId: 'stopped-branch-left-behind' } };
    expect(projectStoppedBranchCreation({
      kind: 'action', actionId: 'action.invoke', actionRequestId: 'create-request', localInputId: 'create-input',
      input: { input: { parentBranchRef: { providerProjectId: 'project-created-from' } } },
    }, { kind: 'outcome_uncertain', errorCode: 'outcome_uncertain', value: branch })).toMatchObject({
      reason: 'outcome_unknown',
      reasonMessage: expect.stringContaining(branch.details.branchId),
      result: branch,
    });
  });

  it('retains the reading of a failed Action observed after an approval hold', async () => {
    const runId = 'approved-command-failure';
    const actionId = 'machines.command.run';
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'command', actionId,
      report: { kind: 'reading' }, input: { command: { kind: 'literal', value: 'command' } } };
    const scope: WorkflowCoordinatorInvocation['path']['scope'] = [];
    const recordId = 'command-occurrence';
    const key = workflowInvocationKey({ runId, blockId: leaf.id, scope, attempt: 0 });
    const store = createInMemoryWorkflowCoordinatorStore();
    await store.ensureIntent({ key, runId, recordId, acceptedAtMs: 1, blockId: leaf.id, blockKind: 'action',
      path: { blockId: leaf.id, scope }, attempt: 0, lifecycle: 'admitting', memberOrdinal: '0' });
    await store.commitFact({ key, lifecycle: 'waiting_for_approval', reason: 'approval_required',
      workspace: { descriptor: workspace }, execution: { kind: 'action', actionId, actionRequestId: 'original-ask',
        localInputId: 'original-input', input: { command: 'command' },
        output: { kind: 'approval_request_created', actionId, artifactId: 'approval-receipt' } } });
    const output = { exitCode: 7, stdout: '', stderr: 'failed' };
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Unexpected Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor: createTestActionExecutor({}),
        buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        observeRun: async () => { throw new Error('Command has no awaited Run'); },
        observeApproval: async approval => {
          expect(approval).toMatchObject({ artifactId: 'approval-receipt', actionRequestId: 'original-ask' });
          return { ok: false, errorCode: 'command_failed', error: 'failed', details: {
            ...output, report: { reading: { kind: 'unavailable', reason: 'malformed_report' },
              revision: 'sha', runner: 'worker', environment: 'test' },
          } };
        } } });
    expect(await coordinator.run({ runId, inputs: {}, executionTarget, authorization,
      materializedLeaves: [frozen(leaf)], definition: definition([leaf]) }))
      .toMatchObject({ state: 'interrupted', reason: 'command_failed' });
    const row = store.list().find(entry => entry.blockId === leaf.id)!;
    expect(row.result).toEqual(output);
    expect(row.reading).toMatchObject({ reading: { kind: 'unavailable', reason: 'malformed_report' },
      source: { invocation: { runId, invocationRecordId: recordId, invocationAttempt: '0' } } });
  });

  it('does not send an undeclared Workflow report to a Command', async () => {
    const output = { exitCode: 0, stdout: 'ordinary output', stderr: '' };
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'command', actionId: 'machines.command.run', input: {
      command: { kind: 'literal', value: 'command' },
      report: { kind: 'literal', value: { kind: 'reading' } },
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const sent: unknown[] = [];
    const executor = createTestActionExecutor({ machineCommandRun: async input => {
      sent.push(input);
      return output;
    } });
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Unexpected Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId,
          project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { throw new Error('Command has no awaited Run'); } } });
    expect(await coordinator.run({ runId: 'ordinary-command', definition: definition([leaf]), inputs: {},
      executionTarget, authorization, originSessionId: 'origin' })).toMatchObject({ state: 'succeeded' });
    expect(sent).toEqual([{ command: 'command' }]);
    const row = store.list().find(entry => entry.blockId === leaf.id)!;
    expect(row.result).toEqual(output);
    expect(row.reading).toBeUndefined();
  });

  it('validates an undeclared Workflow Command result without splitting off a report', async () => {
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'command', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: 'command' } } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const executor = createTestActionExecutor({ machineCommandRun: async () => ({
      exitCode: 0, stdout: 'ordinary output', stderr: '',
      report: { reading: { kind: 'unavailable', reason: 'missing_report' }, revision: 'sha', runner: 'worker', environment: 'test' },
    }) });
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Unexpected Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId,
          project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { throw new Error('Command has no awaited Run'); } } });
    expect(await coordinator.run({ runId: 'unexpected-command-report', definition: definition([leaf]), inputs: {},
      executionTarget, authorization, originSessionId: 'origin' })).toMatchObject({ state: 'interrupted', reason: 'schema_mismatch' });
    expect(store.list().find(entry => entry.blockId === leaf.id)?.reading).toBeUndefined();
  });

  it('resolves an unrelated Action’s reading as ordinary output', async () => {
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'machines', actionId: 'machines.list', input: {} };
    const store = createInMemoryWorkflowCoordinatorStore();
    const executor = createTestActionExecutor({ machinesList: async () => ({ items: [], reading: 'catalog value' }) });
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Unexpected Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true }),
        observeRun: async () => { throw new Error('Inventory has no awaited execution'); } } });
    const outcome = await coordinator.run({ runId: 'ordinary-reading', inputs: {}, executionTarget, authorization,
      materializedLeaves: [frozen(leaf)], definition: { ...definition([leaf]),
        finalOutput: { kind: 'result', producer: { blockId: leaf.id, scope: { kind: 'current' } }, path: ['reading'] } } });
    expect(outcome).toMatchObject({ state: 'succeeded', finalOutput: 'catalog value' });
    expect(store.list().find(row => row.blockId === leaf.id)?.reading).toBeUndefined();
  });

  it.each([{ code: 0, report: undefined, reason: 'missing_report' },
    { code: 7, report: { reading: { kind: 'unavailable' as const, reason: 'malformed_report' as const },
      revision: 'sha', environment: 'test', runner: 'machine' }, reason: 'malformed_report' }])(
    'retains a typed unavailable reading and the ordinary command result ($reason)', async ({ code, report, reason }) => {
      const output = { exitCode: code, stdout: 'ordinary output', stderr: '' };
      const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'command', actionId: 'machines.command.run',
        report: { kind: 'reading' }, input: { command: { kind: 'literal', value: 'command' } } };
      const store = createInMemoryWorkflowCoordinatorStore();
      const executor = createTestActionExecutor({ machineCommandRun: async () => ({ ...output, ...(report ? { report } : {}) }) });
      const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Unexpected Agent'); },
        resolveWorkspace: async () => ({ ok: true, workspace }),
        action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
          externalActionTarget: { kind: 'machine', machineId: workspace.machineId,
            project: { machineId: workspace.machineId, directory: workspace.directory } } }),
          observeRun: async () => { throw new Error('Command has no awaited Run'); } } });
      const runId = `unavailable-${reason}`;
      const outcome = await coordinator.run({ runId, inputs: {}, executionTarget, authorization, originSessionId: 'origin',
        definition: { ...definition([leaf]), finalOutput: {
          kind: 'result', producer: { blockId: leaf.id, scope: { kind: 'current' } }, path: ['reading'],
        } } });
      const row = store.list().find(entry => entry.blockId === leaf.id)!;
      const reading = { reading: { kind: 'unavailable', reason }, source: {
        invocation: { runId, invocationRecordId: row.recordId, invocationAttempt: '0' },
      } };
      expect(row).toMatchObject({ lifecycle: code === 0 ? 'completed' : 'failed', result: output, reading });
      expect(row.result).toEqual(output);
      if (code === 0) expect(outcome).toMatchObject({ state: 'succeeded', finalOutput: reading });
      else expect(outcome).toMatchObject({ state: 'interrupted', reason: 'command_failed' });
    },
  );

  it('counts exact declared readings inside a Group across two loop iterations', async () => {
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'measurement', actionId: 'machines.command.run',
      report: { kind: 'reading' }, input: { command: { kind: 'literal', value: 'command' } } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const executor = createTestActionExecutor({ machineCommandRun: async () => ({ exitCode: 0, stdout: '', stderr: '' }) });
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Unexpected Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId,
          project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { throw new Error('Command has no awaited Run'); } } });
    const outcome = await coordinator.run({ runId: 'trailing-reading', inputs: {}, executionTarget, authorization,
      originSessionId: 'origin', definition: definition([{
        kind: 'loop', id: 'rounds', repetition: { kind: 'until', maxIterations: 3, stopWhen: {
          kind: 'compare', operator: 'gte',
          left: { kind: 'loop_trailing_count', producer: { blockId: 'sample', scope: { kind: 'current' } },
            path: ['measurement', 'reading', 'reading', 'kind'], equals: 'unavailable' },
          right: { kind: 'literal', value: 2 },
        } }, body: [{ kind: 'group', id: 'sample', body: [leaf] }],
      }]) });
    expect(outcome).toMatchObject({ state: 'succeeded' });
    expect(store.list().filter(row => row.blockId === leaf.id)).toHaveLength(2);
  });

  it('retains a missing recorded workspace as recoverable before the next Action effect', async () => {
    const runId = 'missing-action-workspace';
    const store = createInMemoryWorkflowCoordinatorStore();
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    await store.ensureIntent({ key: rootKey, recordId: 'root', runId, blockId: '$root', blockKind: 'root',
      path: { blockId: '$root', scope: [] }, attempt: 0, memberOrdinal: '0', acceptedAtMs: 0, lifecycle: 'running' });
    const recorded = { descriptor: { ...workspace, directory: '/owned-worktree', checkoutRootPath: '/owned-worktree',
      checkout: { kind: 'git_worktree' as const, branchName: 'owned' } }, creationIntent: {
      kind: 'git_worktree' as const, sourceDirectory: '/repo', baseRef: 'a'.repeat(40), displayName: 'owned', branchMode: 'new' as const } };
    await store.commitFact({ key: rootKey, lifecycle: 'running', workspace: recorded });
    const first: WorkflowActionLeafV1 = { kind: 'action', id: 'first', actionId: 'machines.list', input: {} };
    const second: WorkflowActionLeafV1 = { ...first, id: 'second' };
    let present = true;
    let effects = 0;
    const executor = createTestActionExecutor({ machinesList: async () => {
      effects++;
      present = false;
      return { items: [] };
    } });
    const coordinator = createWorkflowCoordinator({ store,
      executeStep: async () => { throw new Error('Actions must not start an Agent'); },
      resolveWorkspace: createCoordinatorWorkspaceResolver({ store, projectWorkspace: workspace,
        scm: { verifyRecordedWorkspace: async () => present ? 'available' : 'missing' } }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true }),
        observeRun: async () => { throw new Error('Inventory has no awaited execution'); } } });
    const input = { runId, definition: { ...definition([first, second]), defaults: {
      workspace: { kind: 'new_worktree' as const, source: { kind: 'original' as const } } } },
      inputs: {}, executionTarget, authorization, materializedLeaves: [frozen(first), frozen(second)] };
    expect(await coordinator.run(input)).toEqual({ state: 'interrupted', reason: 'workspace_unavailable' });
    expect(store.list().find(row => row.blockId === 'second')).toMatchObject({ lifecycle: 'needs_attention',
      reason: 'workspace_unavailable', attempt: 0 });
    expect(store.list().find(row => row.blockId === 'second')?.execution).toBeUndefined();
    expect(store.list().find(row => row.blockId === 'first')).toMatchObject({ lifecycle: 'completed', result: { items: [] } });
    expect(store.read(rootKey)?.workspace).toEqual(recorded);
    expect(effects).toBe(1);
  });

  it('retains a failed read-only Action as retryable failure rather than an unknown effect', async () => {
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'machines', actionId: 'machines.list', input: {} };
    const store = createInMemoryWorkflowCoordinatorStore();
    // The Home transport fails after admission; a read has no unrecorded mutation to replay.
    const executor = createTestActionExecutor({ machinesList: async () => { throw new Error('Disconnected'); } });
    const coordinator = createWorkflowCoordinator({ store,
      executeStep: async () => { throw new Error('Read-only Action has no Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true }),
        observeRun: async () => { throw new Error('Read-only Action has no awaited execution'); } } });
    expect(await coordinator.run({ runId: 'read-failure', definition: definition([leaf]), inputs: {}, executionTarget,
      authorization, materializedLeaves: [frozen(leaf)] })).toMatchObject({ state: 'interrupted' });
    expect(store.list().find(row => row.blockId === leaf.id)).toMatchObject({ lifecycle: 'failed',
      failureCause: { errorClass: 'Error' } });
  });

  it('records the immediate validation result of a repeated body Action without replaying it', async () => {
    const unusedStorage = async (): Promise<never> => { throw new Error('Validation does not access stored definitions or Runs'); };
    const workflowAction = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true,
      definitions: { list: unusedStorage, get: unusedStorage, create: unusedStorage, update: unusedStorage,
        edit: unusedStorage, delete: unusedStorage, importDocument: unusedStorage, exportDocument: unusedStorage },
      runs: { execute: unusedStorage } });
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'validate', actionId: 'workflow.validate',
      input: { definition: { kind: 'literal', value: { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'action', id: 'machines', actionId: 'machines.list', input: {} },
      ] } } } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const executor = createTestActionExecutor({ workflowAction });
    const coordinator = createWorkflowCoordinator({ store,
      executeStep: async () => { throw new Error('Validation must not start an Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true }),
        observeRun: async () => { throw new Error('Validation has no awaited execution'); } } });
    const input = { runId: 'scalar-validation', definition: definition([{ kind: 'loop', id: 'body',
      repetition: { kind: 'items', items: { kind: 'literal', value: ['first'] }, execution: 'sequential', failurePolicy: 'fail_stop' },
      body: [leaf] }]), inputs: {}, executionTarget, authorization, materializedLeaves: [frozen(leaf)] };
    expect(await coordinator.run(input)).toMatchObject({ state: 'succeeded' });
    expect(store.list().find(row => row.blockId === leaf.id)).toMatchObject({ lifecycle: 'completed', result: { valid: true } });
    expect(await coordinator.run(input)).toMatchObject({ state: 'succeeded' });
  });

  it('retains a scalar Action lost acknowledgement as uncertain without replaying its effect', async () => {
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'setup', actionId: 'machines.setup.apply', input: {
      homeId: { kind: 'literal', value: 'home' }, machineId: { kind: 'literal', value: workspace.machineId },
      targets: { kind: 'literal', value: [{ homeId: 'home', machineId: workspace.machineId,
        desiredRevision: 0, recipePlans: [], sources: [
        { kind: 'direct', setup: { scripts: [{ body: 'echo retained', affects: 'none' }] } },
      ] }] },
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    let effects = 0;
    const executor = createTestActionExecutor({ machineSetupApply: async () => {
      effects++;
      // The native transport delivered the scalar effect but lost its reply.
      return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
    } });
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Action has no Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true }),
        observeRun: async () => { throw new Error('Scalar Action has no awaited Run'); } } });
    const input = { runId: 'scalar-unknown', definition: definition([leaf]), inputs: {}, executionTarget,
      authorization, materializedLeaves: [frozen(leaf)] };
    expect(await coordinator.run(input)).toMatchObject({ state: 'outcome_uncertain', reason: 'outcome_unknown' });
    expect(store.list().find(row => row.blockId === leaf.id)).toMatchObject({ lifecycle: 'outcome_uncertain' });
    expect(await coordinator.run(input)).toMatchObject({ state: 'outcome_uncertain' });
    expect(effects).toBe(1);
  });

  it.each(['native_effect_failed', 'action_failed'] as const)('preserves a scalar read Action %s cause and result payload as a retryable failure', async errorCode => {
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'setup', actionId: 'machines.setup.plan', input: {
      homeId: { kind: 'literal', value: 'home' }, machineId: { kind: 'literal', value: workspace.machineId },
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    let effects = 0;
    const failureCause = { phase: 'machines.setup.plan', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null } as const;
    const details = { phase: 'native_effect' };
    const executor = createTestActionExecutor({ machineSetupPlan: async () => {
      effects++;
      // The native boundary supplies a closed diagnosis independently of result details.
      return { ok: false, errorCode, error: errorCode, failureCause, details };
    } });
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Action has no Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true }),
        observeRun: async () => { throw new Error('Scalar Action has no awaited Run'); } } });
    const input = { runId: 'scalar-unknown', definition: definition([leaf]), inputs: {}, executionTarget,
      authorization, materializedLeaves: [frozen(leaf)] };
    expect(await coordinator.run(input)).toMatchObject({ state: 'interrupted', reason: errorCode });
    expect(store.list().find(row => row.blockId === leaf.id)).toMatchObject({ lifecycle: 'failed', failureCause, result: details });
    expect(effects).toBe(1);
  });

  it.each([
    ['projects.script.run', false],
    ['projects.compute.exec', false],
    ['projects.script.run', true],
  ] as const)(
    'keeps accepted Machine A at the actual %s transport and never resends it on replay (deferred=%s)', async (actionId, deferred) => {
      const acceptedMachineId = 'machine-a';
      const homeId = 'srv_workflow_finite';
      const directory = await realpath(await mkdtemp(join(tmpdir(), 'happier-workflow-finite-')));
      onTestFinished(async () => { await rm(directory, { recursive: true, force: true }); });
      const sourceWorkspace = { serverId: homeId, workspaceId: 'workspace-a', machineId: acceptedMachineId, rootPath: directory };
      const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'finite', actionId, input: actionId === 'projects.script.run'
        ? { workspace: deferred ? { kind: 'item', field: 'value' } : { kind: 'literal', value: sourceWorkspace },
          selection: { kind: 'literal', value: { kind: 'named', name: 'test' } },
          report: { kind: 'literal', value: { kind: 'reading' } } }
        : { workspace: { kind: 'literal', value: sourceWorkspace }, executable: { kind: 'literal', value: '/bin/echo' },
          argv: { kind: 'literal', value: ['hello'] }, cwd: { kind: 'literal', value: directory } } };
      const blocks: WorkflowDefinitionV1['blocks'] = deferred ? [{ kind: 'loop', id: 'workspaces',
        repetition: { kind: 'items', items: { kind: 'literal', value: [sourceWorkspace] }, execution: 'sequential',
          failurePolicy: 'fail_stop' }, body: [leaf] }] : [leaf];
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: definition(blocks),
        context: { source: { kind: 'inline' }, inputs: {}, machineId: acceptedMachineId, executionTarget,
          workspaceTarget: { project: { machineId: acceptedMachineId, directory, checkoutRootPath: directory } },
          origin: { kind: 'direct' }, authorization }, admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true, readActionContract: async () => frozen(leaf).actionContract! } });
      if (!accepted.ok) throw new Error(accepted.error.code);
      const requests: unknown[] = [];
      const executor = createActionExecutor(createCliActionDeps({ mode: 'plain', ctx: null, token: 'token', sessionId: 'origin',
        serverId: 'home', serverIdentityId: homeId, serverHttpBaseUrl: 'http://127.0.0.1:3005',
        machineActionDirectTargetTransport: { machineId: acceptedMachineId, invoke: async (method, request) => {
          requests.push({ method, request });
          // Use the receiving finite owner's real pre-admission refusal, not a
          // fabricated finite process or Run. FIN still conservatively retains
          // uncertainty because this envelope has no launch correspondence.
          return { ok: false, errorCode: 'machine_admission_required', error: 'machine_admission_required' };
        } } }));
      const store = createInMemoryWorkflowCoordinatorStore();
      const coordinator = createWorkflowCoordinator({ store,
        executeStep: async () => { throw new Error('Finite Action must not spawn an Agent'); },
        resolveWorkspace: createCoordinatorWorkspaceResolver({ store, projectWorkspace: accepted.snapshot.workspaceTarget.project,
          scm: createGitWorkflowWorkspaceTestDependencies() }),
        action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
          serverId: homeId, serverIdentityId: homeId,
          externalActionTarget: { kind: 'machine', machineId: acceptedMachineId,
            project: { machineId: acceptedMachineId, directory } } }),
          observeRun: async () => { throw new Error('Refused finite work has no native Run'); } } });
      const input = { ...accepted.snapshot, runId: `finite-${actionId}`, inputs: {} };
      const outcome = await coordinator.run(input);
      expect(outcome, JSON.stringify({ requests, invocations: store.list() })).toMatchObject({
        state: 'outcome_uncertain', reason: 'machine_admission_required',
      });
      expect(requests).toEqual([{ method: getActionSpec(actionId).bindings?.rpcMethod,
        request: expect.objectContaining({ choice: { kind: 'primary' } }) }]);
      expect(requests[0]).toMatchObject({ request: expect.not.objectContaining({ report: expect.anything() }) });
      const execution = store.list().find((row) => row.blockId === 'finite')?.execution;
      expect(execution).toMatchObject({ kind: 'action', input: { choice: { kind: 'primary' } } });
      if (execution?.kind !== 'action') throw new Error('Expected a durable finite Action invocation');
      // This is the same precedence owner consumed by the real finite receiver.
      // Primary-only on the accepted primary checkout must remain runnable,
      // even when the current workspace preference points at Machine B.
      expect(resolveProjectExecutionChoiceV1({ execution: actionId === 'projects.script.run' ? 'primary' : 'portable',
        adHoc: actionId === 'projects.compute.exec', invocation: ProjectExecutionChoiceV1Schema.parse(execution.input.choice),
        preference: { status: 'ready', value: { ...createDefaultWorkspaceWorkerPreferenceV1(), enabled: true,
          allowAdHoc: true, destination: { kind: 'machine', machineId: 'machine-b' } } } }))
        .toMatchObject({ status: 'resolved', choice: { kind: 'primary' } });
      expect(await coordinator.run(input)).toMatchObject({ state: 'outcome_uncertain', reason: 'machine_admission_required' });
      expect(requests).toHaveLength(1);
    },
  );
  it.each(['failure_envelope', 'finite_output'] as const)('retains JSON failure output and gives the effect its run/step/attempt idempotency identity (%s)', async responseKind => {
    const contexts: string[] = [];
    const store = createInMemoryWorkflowCoordinatorStore();
    const output = { exitCode: 7, stdout: 'partial', stderr: 'refused' };
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'command', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: 'exit 7' } } };
    const executor = createTestActionExecutor({ machineCommandRun: async (_input, context) => {
      contexts.push(context.actionRequestId ?? '');
      return responseKind === 'finite_output' ? output
        : { ok: false, errorCode: 'command_failed', error: 'Command failed', details: output };
    } });
    // Admission remains real; the process-effect dependency supplies its definitive response.
    const observedCoordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Action has no Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId,
          project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { throw new Error('Immediate Action has no awaited Runs'); } } });
    const outcome = await observedCoordinator.run({ runId: 'effect-run', definition: definition([leaf]), inputs: {},
      executionTarget, authorization, originSessionId: 'origin' });
    expect(outcome.state).toBe('interrupted');
    const row = store.list().find((entry) => entry.blockId === leaf.id)!;
    expect(row).toMatchObject({ lifecycle: 'failed', reason: 'command_failed', result: output });
    expect(contexts).toEqual([`effect-run/${row.logicalInvocationRecordId ?? row.recordId}/0`]);
  });
  it.each([{ authoritative: true, success: false }, { authoritative: false, success: false },
    { authoritative: true, success: true }, { authoritative: false, success: true }])('keeps known command output only after authoritative Stop (authoritative=$authoritative, success=$success)', async ({ authoritative, success }) => {
    const controller = new AbortController();
    const store = createInMemoryWorkflowCoordinatorStore();
    const output = { exitCode: success ? 0 : -1, stdout: 'printed before Stop', stderr: '' };
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'command', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: 'long-running-command' } } };
    const executor = createTestActionExecutor({ machineCommandRun: async () => {
      controller.abort(authoritative ? WORKFLOW_CANCEL_REQUESTED_ABORT_REASON : new WorkflowRuntimeInterruption());
      return success ? output : { ok: false, errorCode: 'command_cancelled', error: 'Command cancelled', details: output };
    } });
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Action has no Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId,
          project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { throw new Error('Immediate Action has no awaited Runs'); } } });
    const running = coordinator.run({ runId: 'stopped-command', definition: definition([leaf]), inputs: {},
      executionTarget, authorization, signal: controller.signal, materializedLeaves: [frozen(leaf)] });
    if (authoritative) {
      await expect(running).resolves.toMatchObject({ state: 'cancelled' });
      expect(store.list().find((row) => row.blockId === leaf.id)).toMatchObject({
        lifecycle: 'cancelled', ...(!success ? { reason: 'command_cancelled' } : {}), result: output,
      });
    } else {
      await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      expect(store.list().find((row) => row.blockId === leaf.id)).toMatchObject({ lifecycle: 'admitting' });
      expect(store.list().find((row) => row.blockId === leaf.id)?.result).toBeUndefined();
    }
  });
  it('finishes Group and Run Always after Stop during a cleanup command', async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<AbortSignal>();
    const commandResult = { exitCode: 0, stdout: 'finished', stderr: '' };
    const commandFinished = Promise.withResolvers<typeof commandResult>();
    const store = createInMemoryWorkflowCoordinatorStore();
    const held: WorkflowActionLeafV1 = { kind: 'action', id: 'held', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: 'wait-for-release' } } };
    const inner: WorkflowActionLeafV1 = { kind: 'action', id: 'inner', actionId: 'machines.list', input: {} };
    const outer = { ...inner, id: 'outer' };
    let commandCalls = 0;
    let cleanupCalls = 0;
    const executor = createTestActionExecutor({
      machineCommandRun: async (_input, { signal }) => {
        if (!signal) throw new Error('Expected the active Workflow signal');
        commandCalls += 1;
        started.resolve(signal);
        return await commandFinished.promise;
      },
      machinesList: async () => { cleanupCalls += 1; return { items: [] }; },
    });
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Action has no Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async ({ signal }) => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
        ...(signal ? { signal } : {}),
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId,
          project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { throw new Error('Immediate Action has no awaited Runs'); } } });
    const request = { runId: 'stopped-cleanup-command', definition: {
      ...definition([{ kind: 'group', id: 'group', body: [], always: [held, inner] }]), alwaysAtEnd: [outer],
    }, inputs: {}, executionTarget, authorization, materializedLeaves: [held, inner, outer].map(frozen) };
    const running = coordinator.run({ ...request, signal: controller.signal });
    const commandSignal = await Promise.race([
      started.promise,
      running.then(result => { throw new Error(`Run settled before the cleanup command started: ${JSON.stringify(result)}`); }),
    ]);

    controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    const commandAbortedOnStop = commandSignal.aborted;
    commandFinished.resolve(commandResult);

    await expect(running).resolves.toMatchObject({ state: 'cancelled' });
    expect(commandAbortedOnStop).toBe(false);
    expect(store.list().find(row => row.blockId === held.id)).toMatchObject({ lifecycle: 'completed', result: commandResult });
    await expect(coordinator.run({ ...request, cancelCleanup: true })).resolves.toMatchObject({ state: 'cancelled' });
    expect(store.list().filter(row => row.lifecycle === 'completed').map(row => row.blockId)).toEqual(['held', 'inner', 'outer']);
    expect(commandCalls).toBe(1);
    expect(cleanupCalls).toBe(2);
  });

  it.each([{ timeoutMs: 50, queued: false }, { timeoutMs: undefined, queued: false }, { timeoutMs: 50, queued: true }])(
    'settles a hanging Action using its own deadline ($timeoutMs, queued=$queued)', async ({ timeoutMs, queued }) => {
    const controller = new AbortController();
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const lateAnswer = Promise.withResolvers<{ exitCode: number; stdout: string; stderr: string }>();
    const accountId = 'account';
    const runId = 'action-deadline';
    const rootRecordId = 'deadline-root';
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId: workspace.machineId,
      origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootRecordId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootRecordId,
          sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
          blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootRecordId },
      })) } });
    const loadStore = () => DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId,
      storage, revision: storage.run().revision,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: '1',
        frontier: { nextBlockOrdinal: 0, paused: false } } });
    const store = await loadStore();
    const blockerFinished = Promise.withResolvers<{ exitCode: number; stdout: string; stderr: string }>();
    const blockerStarted = Promise.withResolvers<void>();
    const held: WorkflowActionLeafV1 = { kind: 'action', id: 'held', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: 'wait-for-release' } }, onFailure: { then: 'continue' },
      ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(queued ? { oneAtATime: true } : {}) };
    const cleanup: WorkflowActionLeafV1 = { kind: 'action', id: 'cleanup', actionId: 'machines.list', input: {} };
    const next = { ...cleanup, id: 'next' };
    const blocker: WorkflowActionLeafV1 = { kind: 'action', id: 'blocker', actionId: held.actionId, oneAtATime: true,
      input: { command: { kind: 'literal', value: 'blocker' } } };
    const prepare: WorkflowActionLeafV1 = { kind: 'action', id: 'prepare', actionId: held.actionId,
      input: { command: { kind: 'literal', value: 'prepare' } } };
    const executor = createTestActionExecutor({
      machineCommandRun: async (input, { signal }) => {
        if (input.command === 'blocker') {
          blockerStarted.resolve();
          return await blockerFinished.promise;
        }
        if (input.command === 'prepare') {
          await blockerStarted.promise;
          return { exitCode: 0, stdout: '', stderr: '' };
        }
        started.resolve(signal);
        return await lateAnswer.promise;
      },
      machinesList: async () => ({ items: [] }),
    });
    const coordinator = createWorkflowCoordinator({ store, rootInvocationRecordId: rootRecordId,
      executeStep: async () => { throw new Error('Action has no Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async ({ signal }) => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
        signal, externalActionTarget: { kind: 'machine', machineId: workspace.machineId,
          project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { throw new Error('Immediate Action has no awaited Runs'); } } });
    const request = { runId, definition: definition([
      { kind: 'group', id: 'group', body: queued ? [{
        kind: 'parallel', id: 'parallel', failurePolicy: 'collect_outcomes',
        branches: [
          { id: 'first', blocks: [blocker] },
          { id: 'second', blocks: [prepare, held] },
        ],
      }] : [held], always: [cleanup] }, next,
    ]), inputs: {}, executionTarget, authorization, materializedLeaves: [held, cleanup, next, ...(queued ? [blocker, prepare] : [])].map(frozen) };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
    const running = coordinator.run({ ...request, signal: controller.signal });
    try {
      let admittedAt: number | undefined;
      let queuedAt: number | undefined;
      if (queued) {
        await blockerStarted.promise;
        const waiting = await vi.waitFor(async () => {
          const rows = await store.listByLifecycle({ runId, lifecycles: ['waiting_for_capacity'] });
          const waiting = rows.find(row => row.blockId === 'held');
          expect(waiting).toBeDefined();
          return waiting!;
        });
        queuedAt = waiting.acceptedAtMs;
        expect((await store.readInvocationBindingRow(waiting.recordId))?.progress.timing).toBeUndefined();
        await vi.advanceTimersByTimeAsync(500);
        admittedAt = Date.now();
        blockerFinished.resolve({ exitCode: 0, stdout: '', stderr: '' });
      }
      const effectSignal = await Promise.race([started.promise, running.then(result => { throw new Error(JSON.stringify(result)); })]);
      await vi.advanceTimersByTimeAsync(50);
      expect(effectSignal?.aborted).toBe(timeoutMs !== undefined);
      if (timeoutMs === undefined) {
        expect(await store.listByLifecycle({ runId, lifecycles: ['admitting'] })).toEqual([
          expect.objectContaining({ blockId: 'held' }),
        ]);
        controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        expect(effectSignal?.aborted).toBe(true);
        lateAnswer.resolve({ exitCode: 0, stdout: '', stderr: '' });
        await expect(running).resolves.toMatchObject({ state: 'cancelled' });
      } else {
        await expect(running).resolves.toMatchObject({ state: 'succeeded' });
        expect(await store.listByLifecycle({ runId, lifecycles: ['completed'] })).toEqual(expect.arrayContaining([
          expect.objectContaining({ blockId: 'cleanup' }), expect.objectContaining({ blockId: 'next' }),
        ]));
        lateAnswer.resolve({ exitCode: 0, stdout: 'late result', stderr: '' });
        await vi.advanceTimersByTimeAsync(0);
        const reopened = await loadStore();
        const failed = await reopened.listByLifecycle({ runId, lifecycles: ['failed'] });
        expect(failed).toEqual(expect.arrayContaining([expect.objectContaining({ blockId: 'held', reason: 'code_step_timeout' })]));
        if (admittedAt !== undefined) {
          const heldRow = failed.find(row => row.blockId === 'held')!;
          const timing = (await reopened.readInvocationBindingRow(heldRow.recordId))?.progress.timing;
          expect(timing).toEqual({
            startedAt: new Date(admittedAt).toISOString(),
            finishedAt: new Date(admittedAt + timeoutMs).toISOString(),
          });
          expect(Number(queuedAt)).toBeLessThanOrEqual(admittedAt - 500);
          expect(Date.parse(timing!.finishedAt!) - Date.parse(timing!.startedAt)).toBe(timeoutMs);
        }
      }
    } finally {
      lateAnswer.resolve({ exitCode: 0, stdout: '', stderr: '' });
      blockerFinished.resolve({ exitCode: 0, stdout: '', stderr: '' });
      try { await running; } finally { vi.useRealTimers(); }
    }
  });

  describe('Execution Run Action receipts', () => {
    const sessionId = 'origin';
    const start = { runId: 'native', callId: 'call', sidechainId: 'sidechain' };
    const error = { code: 'provider_connection_not_found', message: 'The provider connection was not found.' };
    const run = { ...start, intent: 'task', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      startedAtMs: 1, finishedAtMs: 2,
    } as const;
    const failed = { ok: true, status: 'failed', result: { run: { ...run, status: 'failed', error } } } as const;
    const timedOut = { ok: true, status: 'running', disposition: 'observation_timeout',
      runId: start.runId, timeoutMs: 1_000, observedAtMs: 1_001, deadlineAtMs: 1_001,
    } as const;
    const succeeded = { ok: true, status: 'succeeded', result: { run: { ...run, status: 'succeeded' } } } as const;
    const cancelled = { ok: true, status: 'cancelled', result: { run: { ...run, status: 'cancelled' } } } as const;
    const waitingTurn = { ok: true, status: 'running', disposition: 'snapshot', result: { run: { ...run,
      status: 'running', intent: 'agent', retentionPolicy: 'resumable', runClass: 'long_lived', turnInFlight: false,
      inputTurns: { occurrenceId: 'native-occurrence', last: { turnId: 'native-turn', inputIds: [], state: 'completed',
        result: { kind: 'text', value: 'MAPLE' },
      } },
    } } } as const;
    const failedTurn = { ...waitingTurn, result: { run: { ...waitingTurn.result.run, inputTurns: {
      occurrenceId: 'native-occurrence', last: { turnId: 'native-turn', inputIds: [], state: 'failed', error },
    } } } } as const;

    it.each([
      { name: 'fails an Action step when the Run it started fails', wait: failed, reason: error },
      { name: 'fails a start-and-wait step when the Run is still running at the deadline', wait: timedOut,
        reason: { code: timedOut.disposition } },
      { name: 'cancels a start-and-wait step when the Run was cancelled', wait: cancelled,
        reason: { code: 'cancelled' }, lifecycle: 'cancelled' },
      { name: 'completes a start-and-wait step when the Run succeeds', wait: succeeded },
      { name: 'completes a start-and-wait step when its long-lived turn answers', wait: waitingTurn },
      { name: 'fails a start-and-wait step when its long-lived turn fails', wait: failedTurn, reason: error },
      { name: 'completes a step that only watches a failed Run', wait: failed, watchesOnly: true },
      { name: 'completes a step that only starts a Run' },
    ])('$name', async ({ wait, reason, watchesOnly, lifecycle }) => {
      const invokedRun = wait === waitingTurn || wait === failedTurn ? waitingTurn.result.run : run;
      const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'native',
        actionId: watchesOnly ? 'execution.run.wait' : 'execution.run.start',
        input: watchesOnly ? {
          sessionId: { kind: 'literal', value: sessionId },
          runId: { kind: 'literal', value: start.runId },
        } : {
          sessionId: { kind: 'literal', value: sessionId },
          intent: { kind: 'literal', value: invokedRun.intent },
          backendTarget: { kind: 'literal', value: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
          instructions: { kind: 'literal', value: 'Summarize the project' },
          permissionMode: { kind: 'literal', value: run.permissionMode },
          retentionPolicy: { kind: 'literal', value: invokedRun.retentionPolicy },
          runClass: { kind: 'literal', value: invokedRun.runClass },
          ioMode: { kind: 'literal', value: run.ioMode },
          ...(wait ? { waitForCompletion: { kind: 'literal', value: true } } : {}),
          ...(wait === timedOut ? { waitTimeoutSeconds: { kind: 'literal', value: 1 } } : {}),
        },
      };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: definition([leaf]),
        context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId, executionTarget,
          workspaceTarget: { project: workspace }, origin: { kind: 'direct', originSessionId: sessionId }, authorization },
        admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true, readActionContract: async () => frozen(leaf).actionContract! } });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const store = createInMemoryWorkflowCoordinatorStore();
      const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Action has no Agent step'); },
        resolveWorkspace: async () => ({ ok: true, workspace }),
        action: { executor: createTestActionExecutor({
          executionRunCheckProtocolV2: async () => ({ ok: true }),
          executionRunStart: async (target) => {
            expect(watchesOnly).toBeFalsy();
            expect(target).toBe(sessionId);
            return start;
          },
          executionRunWait: async (target, request) => {
            if (!wait) throw new Error('Start-only step called wait');
            expect(target).toBe(sessionId);
            expect(request).toEqual({ runId: start.runId, ...(wait === timedOut ? { timeoutSeconds: 1 } : {}) });
            return wait;
          },
        }), buildContext: async () => ({ surface: 'cli', defaultSessionId: sessionId,
          externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace },
        }), observeRun: async () => { throw new Error('Action receipt already includes the wait result'); } } });
      const result = await coordinator.run({ ...accepted.snapshot, runId: 'attached-native' });
      const row = store.list().find(row => row.blockId === leaf.id);
      expect(row?.lifecycle).toBe(lifecycle ?? (reason ? 'failed' : 'completed'));
      expect(row?.reason).toBe(reason?.code);
      expect(row?.reasonMessage).toBe(reason && 'message' in reason ? reason.message : undefined);
      expect(row?.result).toEqual(watchesOnly ? wait : { ...start, ...(wait ? { wait } : {}) });
      expect(result.state).toBe(lifecycle ?? (reason ? 'interrupted' : 'succeeded'));
    });
  });

  it('keeps a native start with defined outcome-unknown details nonterminal after Stop', async () => {
    const controller = new AbortController();
    const store = createInMemoryWorkflowCoordinatorStore();
    let starts = 0;
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'native', actionId: 'execution.run.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } },
      intent: { kind: 'literal', value: 'review' },
      backendTarget: { kind: 'literal', value: { kind: 'backend', backendId: 'codex' } },
      instructions: { kind: 'literal', value: 'Review' },
      permissionMode: { kind: 'literal', value: 'read_only' },
      retentionPolicy: { kind: 'literal', value: 'ephemeral' },
      runClass: { kind: 'literal', value: 'bounded' },
      ioMode: { kind: 'literal', value: 'request_response' },
    } };
    const executor = createTestActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true }),
      executionRunStart: async () => {
        starts++;
        controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        return { ok: false, errorCode: 'native_response_lost', error: 'native_response_lost',
          details: withExecutionRunStartFailureDetails(undefined, 'outcomeUnknown') };
      },
    });
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Action has no Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', externalActionTarget: {
        kind: 'machine', machineId: workspace.machineId,
        project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { throw new Error('Unknown native start has no acknowledged correspondence'); } } });
    await expect(coordinator.run({ runId: 'unknown-stopped-native', definition: definition([leaf]), inputs: {},
      executionTarget, authorization, signal: controller.signal, materializedLeaves: [frozen(leaf)] }))
      .resolves.toMatchObject({ state: 'cancelled' });
    expect(starts).toBe(1);
    expect(store.list().find((row) => row.blockId === leaf.id)).toMatchObject({ lifecycle: 'admitting' });
    expect(store.list().find((row) => row.blockId === leaf.id)?.result).toBeUndefined();
  });
  it.each([true, false])('keeps a successful Action with invalid frozen output repairable only when review is enabled (%s)', async (pauseForReview) => {
    let effects = 0;
    const leaf = { ...goal, pauseForReview };
    const materialized = frozen(leaf);
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Action has no Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor: createTestActionExecutor({ sessionGoalSet: async () => { effects++; return { ok: true }; } }),
        buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        observeRun: async () => { throw new Error('Immediate Action has no awaited Runs'); } } });
    const outcome = await coordinator.run({ runId: 'invalid-action-output', definition: definition([leaf]),
      inputs: {}, executionTarget, authorization, originSessionId: 'origin', materializedLeaves: [{ ...materialized,
        actionContract: { ...materialized.actionContract!, outputSchema: { type: 'object', required: ['answer'] } } }] });
    expect(outcome.state).toBe(pauseForReview ? 'waiting_for_review' : 'interrupted');
    expect(effects).toBe(1);
    expect(store.list().find((row) => row.blockId === leaf.id)).toMatchObject({
      lifecycle: pauseForReview ? 'waiting_for_review' : 'failed', reason: 'schema_mismatch',
    });
    expect(store.list().find((row) => row.blockId === leaf.id)?.result).toBeUndefined();
  });
  it.each([
    { target: 'unselected', reason: 'session_not_selected', lifecycle: 'failed', state: 'interrupted' },
    { target: 'disappeared', reason: 'session_not_found', lifecycle: 'failed', state: 'interrupted' },
    { target: 'reply lost', reason: 'outcome_uncertain', lifecycle: 'outcome_uncertain', state: 'outcome_uncertain' },
  ] as const)('settles a Delegate Action when its Session is $target', async ({ target, reason, lifecycle, state }) => {
    const sessionId = 'c222222222222222222222222';
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'check', actionId: 'subagents.delegate.start', input: {
      instructions: { kind: 'literal', value: 'Check the changes' },
      backendTargetKeys: { kind: 'literal', value: [buildBackendTargetKeyV2({
        kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      })] },
      ...(target === 'unselected' ? {} : { sessionId: { kind: 'literal', value: sessionId } }),
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const start = vi.fn(async () => target === 'disappeared'
      // The selected Session vanished before the CLI could dispatch Start.
      ? { ok: false, code: 'session_not_found', details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') }
      // The transport reached the Session host but lost the reply.
      : { ok: false, errorCode: 'native_response_lost', error: 'native_response_lost' });
    const coordinator = createWorkflowCoordinator({
      store,
      executeStep: async () => { throw new Error('An Action step does not use the Delegate step executor'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: {
        executor: createTestActionExecutor({
          executionRunStart: start,
          resolveSessionReference: async ({ sessionId: selectedId }) => selectedId
            ? { kind: 'unique', address: { serverId: 'home', sessionId: selectedId } } : { kind: 'none' },
        }),
        buildContext: async ({ runId, authorization }) => ({
          surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'workflowRun', runId, authorization },
        }),
        observeRun: async () => { throw new Error('A failed start has no helper to observe'); },
      },
    });
    const run = { runId: 'delegate-action-failure', definition: definition([leaf]), inputs: {}, executionTarget,
      authorization, materializedLeaves: [frozen(leaf)] };

    await expect(coordinator.run(run)).resolves.toMatchObject({ state, reason });
    expect(store.list().find(row => row.blockId === leaf.id)).toMatchObject({ lifecycle, reason });
    expect(start).toHaveBeenCalledTimes(target === 'unselected' ? 0 : 1);
  });

  it('collects definitive pre-invoke Action failures without preventing a successful sibling', async () => {
    let effects = 0;
    const leaf: WorkflowActionLeafV1 = { ...goal, input: { sessionId: { kind: 'item', field: 'value', path: ['sessionId'] },
      status: { kind: 'literal', value: 'complete' } } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor: createTestActionExecutor({ sessionGoalSet: async () => { effects++; return { ok: true }; } }),
        buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        observeRun: async () => { throw new Error('Immediate Action'); } } });
    const result = await coordinator.run({ runId: 'collect-action-refusal', definition: definition([{ kind: 'loop', id: 'items',
      repetition: { kind: 'items', items: { kind: 'literal', value: [{ sessionId: null }, { sessionId: 'valid' }] },
        execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [leaf] }]),
      inputs: {}, executionTarget, authorization, materializedLeaves: [frozen(leaf)] });
    expect(result).toMatchObject({ state: 'succeeded', completedWithFailures: true });
    expect(effects).toBe(1);
    expect(store.list().filter((row) => row.blockKind === 'action').map((row) => row.lifecycle).sort()).toEqual(['completed', 'failed']);
  });
  it.each([false, true])('collects typed terminal failures only when no native launch failed (%s)', async (launchFailure) => {
    const observed: string[] = [];
    let starts = 0;
    let downstreamEffects = 0;
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'panel', actionId: 'review.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } }, instructions: { kind: 'literal', value: 'Review' },
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'codex' }, { kind: 'engine', engineId: 'claude' }] },
      // This case exercises an admitted native round; an unprepared panel composes a child Workflow.
      reviewRound: { kind: 'literal', value: { reviewId: 'native-round', roundOrdinal: 1 } },
    } };
    const materialized = frozen(leaf);
    const completion = materialized.actionContract?.completion;
    if (!completion || typeof completion !== 'object' || Array.isArray(completion)) throw new Error('Expected Action completion contract');
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor: createTestActionExecutor({
        executionRunCheckProtocolV2: async () => ({ ok: true }),
        executionRunStart: async () => {
          starts++;
          return launchFailure && starts === 2
            ? { ok: false, errorCode: 'native_response_lost', error: 'native_response_lost' }
            : { runId: `run-${starts}`, callId: 'call', sidechainId: 'call' };
        },
        reviewEnginesList: async () => ({ items: ['codex', 'claude'].map((value) => ({ value, label: value })) }),
        sessionGoalSet: async () => { downstreamEffects++; return { ok: true }; },
      }), buildContext: async () => ({ surface: 'cli', externalActionTarget: {
        kind: 'machine', machineId: workspace.machineId,
        project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async (run) => {
          observed.push(run.runId);
          return { kind: 'completed', result: {}, commentIds: [], materialization: { kind: 'complete' } };
        } } });
    const outcome = await coordinator.run({ runId: 'terminal-failure', definition: definition([{ kind: 'loop', id: 'items',
      repetition: { kind: 'items', items: { kind: 'literal', value: [1] }, execution: 'parallel',
        failurePolicy: 'collect_outcomes' }, body: [leaf] }, goal]),
      inputs: {}, executionTarget, authorization, originSessionId: 'origin', materializedLeaves: [
        { ...materialized, actionContract: { ...materialized.actionContract!, completion: {
          ...completion, terminalOutputSchema: { type: 'object', required: ['missing'] },
        } } }, frozen(goal),
      ] });
    expect(outcome).toMatchObject(launchFailure ? { state: 'outcome_uncertain' }
      : { state: 'succeeded', completedWithFailures: true });
    expect(observed.sort()).toEqual(launchFailure ? ['run-1'] : ['run-1', 'run-2']);
    expect(store.list().find((row) => row.blockId === leaf.id))
      .toMatchObject(launchFailure ? { lifecycle: 'outcome_uncertain', reason: 'outcome_uncertain' }
        : { lifecycle: 'failed', reason: 'invalid_action_output' });
    expect(downstreamEffects).toBe(launchFailure ? 0 : 1);
  });
  it('never collects an uncertain native launch failure or repeats its effect on replay', async () => {
    let starts = 0;
    let observations = 0;
    let downstreamEffects = 0;
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'panel', actionId: 'review.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } }, instructions: { kind: 'literal', value: 'Review' },
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'codex' }] },
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor: createTestActionExecutor({
        executionRunCheckProtocolV2: async () => ({ ok: true }),
        executionRunStart: async () => {
          starts++;
          // The native process may exist even though its launch acknowledgement was lost.
          return { ok: false, errorCode: 'native_response_lost', error: 'native_response_lost' };
        },
        reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
        sessionGoalSet: async () => { downstreamEffects++; return { ok: true }; },
      }), buildContext: async () => ({ surface: 'cli', externalActionTarget: {
        kind: 'machine', machineId: workspace.machineId,
        project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { observations++; throw new Error('No launch correspondence'); } } });
    const params = { runId: 'uncertain-launch', definition: definition([{ kind: 'loop', id: 'items',
      repetition: { kind: 'items', items: { kind: 'literal', value: [1] }, execution: 'parallel',
        failurePolicy: 'collect_outcomes' }, body: [leaf] }, goal]),
      inputs: {}, executionTarget, authorization, originSessionId: 'origin',
      materializedLeaves: [frozen(leaf), frozen(goal)] };
    expect(await coordinator.run(params)).toMatchObject({ state: 'outcome_uncertain', reason: 'native_response_lost' });
    expect(await coordinator.run(params)).toMatchObject({ state: 'outcome_uncertain' });
    expect(store.list().find((row) => row.blockId === leaf.id))
      .toMatchObject({ lifecycle: 'outcome_uncertain', reason: 'native_response_lost' });
    expect(starts).toBe(1);
    expect(observations).toBe(0);
    expect(downstreamEffects).toBe(0);
  });
  it.each([false, true])('retries a failed helper only if the other launch proves non-creation (%s)', async unanswered => {
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'plan', actionId: 'subagents.plan.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } },
      instructions: { kind: 'literal', value: 'Plan' },
      backendTargetKeys: { kind: 'literal', value: ['agent:codex', 'agent:claude'] },
    }, retry: { maxAttempts: 2, allowSideEffects: true } };
    const starts: Array<string | undefined> = [];
    const acceptedRuns: string[] = [];
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Unexpected Agent step'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor: createTestActionExecutor({
        executionRunCheckProtocolV2: async () => ({ ok: true }),
        executionRunStart: async (_target, _request, options) => {
          const index = starts.push(options?.actionRequestId);
          if (index === 1) {
            return { ok: false, errorCode: 'ETIMEDOUT', error: 'Launch reply timed out',
              ...(unanswered ? {} : { details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') }) };
          }
          return { runId: `helper-${index}`, callId: 'call', sidechainId: 'side' };
        },
      }), buildContext: async () => ({ surface: 'cli', externalActionTarget: {
        kind: 'machine', machineId: workspace.machineId,
        project: { machineId: workspace.machineId, directory: workspace.directory },
      } }),
        observeRun: async run => {
          acceptedRuns.push(run.runId);
          return run.runId === 'helper-2' ? { kind: 'failed', code: 'ETIMEDOUT' }
            : { kind: 'completed', result: { summary: 'Plan' } };
        } } });
    const input = { runId: 'retry-plan', definition: definition([leaf]), inputs: {}, executionTarget, authorization,
      materializedLeaves: [frozen(leaf)] };
    const first = await coordinator.run(input);
    if (unanswered) {
      expect(first.state).toBe('outcome_uncertain');
      expect((await coordinator.run(input)).state).toBe('outcome_uncertain');
      expect(store.list().filter(row => row.blockId === leaf.id)).toMatchObject([{ lifecycle: 'outcome_uncertain' }]);
      expect(starts).toHaveLength(2);
      expect(acceptedRuns).toEqual(['helper-2']);
    } else {
      expect(first.state).toBe('succeeded');
      expect(starts).toHaveLength(4);
      expect(acceptedRuns).toEqual(['helper-2', 'helper-3', 'helper-4']);
    }
  });
  it('keeps Action context preparation in flight while an independent leaf is held', async () => {
    let release!: () => void;
    let preparing!: () => void;
    const started = new Promise<void>((resolve) => { preparing = resolve; });
    const preparation = new Promise<void>((resolve) => { release = resolve; });
    let effects = 0;
    const executor = createTestActionExecutor({ sessionGoalSet: async () => { effects++; return { ok: true }; } });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Wait has no Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => {
        preparing(); await preparation;
        return { surface: 'cli', authority: 'account_automation' };
      }, observeRun: async () => { throw new Error('Immediate Action has no awaited Runs'); } } });
    const running = coordinator.run({ runId: 'action-context', definition: definition([{ kind: 'parallel', id: 'p', failurePolicy: 'fail_stop',
      branches: [{ id: 'a', blocks: [{ kind: 'wait', id: 'human', document: { text: 'Continue', references: [], attachments: [] } }] },
        { id: 'b', blocks: [goal] }] }]), materializedLeaves: [frozen(goal)], inputs: {}, executionTarget, authorization, originSessionId: 'origin' });
    await started;
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    release();
    expect(await running).toMatchObject({ state: 'waiting_for_review' });
    expect(effects).toBe(1);
    expect(store.list().find((row) => row.blockId === goal.id)?.lifecycle).toBe('completed');
  });
  it('keeps the built Action ceiling when launching the named Role from the frozen leaf selection', async () => {
    const limits: unknown[] = [];
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const targetKey = buildBackendTargetKeyV2(agentTarget);
    const requestIds: (string | undefined)[] = [];
    const executor = createTestActionExecutor({ executionRunCheckProtocolV2: async () => ({ ok: true }),
      executionRunStart: async (_sessionId, _request, options) => {
        requestIds.push(options?.actionRequestId);
        limits.push(options?.workspaceWrites); return { runId: 'role-run', callId: 'call', sidechainId: 'call' };
      },
      reviewEnginesList: async () => ({ items: [{ value: targetKey, label: 'Codex' }] }),
    });
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'review-role', actionId: 'review.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } }, instructions: { kind: 'literal', value: 'Review' },
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: targetKey }] }, roleId: { kind: 'literal', value: 'pinned-reviewer' },
    } };
    const role = ResolvedRoleV1Schema.parse({ roleId: 'pinned-reviewer', name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review'),
      engine: { agentTargetKey: targetKey },
      runsAs: { kind: 'background_run', intent: 'review' }, workspaceWrites: 'ask', secondOpinion: 'off', enabled: true });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async (input) => {
        const selected = ResolvedRoleV1Schema.safeParse('role' in input ? input.role : undefined);
        return { surface: 'agent', authority: 'account_automation', agentStartWorkspaceWrites: 'deny', sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
          agentStartContext: { caller: { kind: 'originless', runId: input.runId, runDepth: input.workDepth },
            baseline: { machineId: workspace.machineId, directory: workspace.directory }, ledSubtreeSessionIds: [],
            roles: selected.success ? { [selected.data.roleId]: selected.data } : {}, workDepthLimit: 4,
            callerPermissionCeiling: input.authorization.admittedPermissionCeiling },
          externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: { machineId: workspace.machineId, directory: workspace.directory } } };
      }, observeRun: async () => ({ kind: 'completed', result: {}, commentIds: [], materialization: { kind: 'complete' } }) } });
    const result = await coordinator.run({ runId: 'role-action', definition: definition([leaf]), inputs: {}, executionTarget,
      authorization, materializedLeaves: [{ ...frozen(leaf), role, selection: { agentTarget } }] });
    expect(result.state, result.reason).toBe('succeeded');
    expect(limits).toEqual(['deny']);
    const launch = store.list().find((row) => row.blockId === leaf.id)?.execution;
    expect(launch).toMatchObject({ kind: 'action', actionRequestId: expect.any(String) });
    expect(requestIds).toEqual([launch?.kind === 'action' ? launch.actionRequestId : undefined]);
  });
  it('retains launch correspondence when interruption arrives during Action invocation', async () => {
    let release!: () => void;
    let started!: () => void;
    const invocationStarted = new Promise<void>((resolve) => { started = resolve; });
    const invocationRelease = new Promise<void>((resolve) => { release = resolve; });
    const executor = createTestActionExecutor({ executionRunCheckProtocolV2: async () => ({ ok: true }),
      executionRunStart: async () => { started(); await invocationRelease; return { runId: 'interrupted-run', callId: 'call', sidechainId: 'call' }; },
      reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
    });
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'review', actionId: 'review.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } }, instructions: { kind: 'literal', value: 'Review' },
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'codex' }] },
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', externalActionTarget: {
        kind: 'machine', machineId: workspace.machineId, project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => { throw new Error('Interrupted claim cannot observe'); } } });
    const controller = new AbortController();
    const running = coordinator.run({ runId: 'interrupted-action', definition: definition([leaf]), materializedLeaves: [frozen(leaf)],
      inputs: {}, executionTarget, authorization, signal: controller.signal });
    const outcome = expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    await invocationStarted;
    controller.abort(new WorkflowRuntimeInterruption());
    release();
    await outcome;
    expect(store.list().find((row) => row.blockId === leaf.id)?.execution).toMatchObject({
      kind: 'action', awaitedRuns: [{ key: reviewReviewerIdForSelectionV1(0), runId: 'interrupted-run' }], output: expect.any(Object),
    });
  });
  it('continues a held Action evaluator with human-supplied decisions inside its exact loop iteration', async () => {
    let actionEffects = 0;
    const agentEffects: string[] = [];
    const evaluator = { ...goal, id: 'evaluator', pauseForReview: true };
    const executor = createTestActionExecutor({ sessionGoalSet: async () => { actionEffects++; return { ok: true }; } });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store,
      executeStep: async (params) => {
        agentEffects.push(params.step.id);
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'origin', localInputId: params.invocationRecordId! });
        return { kind: 'completed', result: 'body' };
      }, resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        observeRun: async () => { throw new Error('Immediate Action has no awaited Runs'); } } });
    const body = { kind: 'step' as const, id: 'body', document: { text: 'Body', references: [], attachments: [] },
      input: [], result: { kind: 'text' as const } };
    const params = { runId: 'action-evaluator', definition: definition([{ kind: 'loop', id: 'loop', body: [body],
      repetition: { kind: 'evaluate', maxIterations: 2, history: 'none', evaluator } }]),
      inputs: {}, executionTarget, authorization, originSessionId: 'origin', materializedLeaves: [frozen(evaluator),
        { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: body.id, kind: 'step' as const, selection: {}, executionTarget }] };
    expect(await coordinator.run(params))
      .toMatchObject({ state: 'waiting_for_review' });
    expect(actionEffects).toBe(1);
    expect(agentEffects).toEqual(['body']);
    expect(store.list().find((row) => row.blockId === evaluator.id)).toMatchObject({ blockKind: 'action',
      lifecycle: 'waiting_for_review', result: { ok: true }, path: { scope: [{ kind: 'iteration', blockId: 'loop', index: 0 }] } });
    // The native goal Action is not a decision producer. Human replacement values
    // are permitted by its frozen JSON contract and become the loop's decisions.
    for (const decision of ['continue', 'done']) {
      const held = store.list().find((row) => row.blockId === evaluator.id && row.lifecycle === 'waiting_for_review')!;
      const accepted = validateExecutionRunProfileResult(decision, ExecutionRunResultContractV1Schema.parse(held.resultContract));
      expect(accepted).toEqual({ ok: true, value: decision });
      if (!accepted.ok) throw new Error('human_decision_invalid');
      await store.commitFact({ key: held.key, lifecycle: 'completed', result: accepted.value,
        review: { resultSource: { kind: 'human', accountId: 'person' },
          decision: { kind: 'use_result', requestedFromContentRevision: held.contentRevision! } } });
      expect(await coordinator.run(params)).toMatchObject({ state: decision === 'continue' ? 'waiting_for_review' : 'succeeded' });
      expect(actionEffects).toBe(2);
      expect(agentEffects).toEqual(['body', 'body']);
    }
    expect(store.list().filter((row) => row.blockId === evaluator.id).map((row) => ({ lifecycle: row.lifecycle,
      result: row.result, scope: row.path.scope }))).toEqual([
      { lifecycle: 'completed', result: 'continue', scope: [{ kind: 'iteration', blockId: 'loop', index: 0 }] },
      { lifecycle: 'completed', result: 'done', scope: [{ kind: 'iteration', blockId: 'loop', index: 1 }] },
    ]);
    expect(store.list().find((row) => row.blockId === 'loop')?.container).toMatchObject({
      kind: 'loop', closing: { outcome: { kind: 'decision', value: 'done' } },
    });
  });
  it.each([{ workDepth: 4, allowModelOverride: true }, { workDepth: 0, allowModelOverride: true },
    { workDepth: 0, allowModelOverride: false }])('enforces current Action policy and frozen depth %j', async ({ workDepth, allowModelOverride }) => {
    let starts = 0;
    const executor = createTestActionExecutor({ executionRunCheckProtocolV2: async () => ({ ok: true }),
      executionRunStart: async () => { starts++; return { runId: 'review-run', callId: 'call', sidechainId: 'call' }; },
      reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
    });
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'review', actionId: 'review.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } }, instructions: { kind: 'literal', value: 'Review' },
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'codex' }] },
      modelId: { kind: 'literal', value: 'selected-model' },
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async (input) => ({ surface: 'agent', authority: 'account_automation',
        actionCaller: { kind: 'workflowRun', runId: input.runId, authorization: input.authorization },
        callerPermissionMode: input.authorization.admittedPermissionCeiling,
        sessionAgentSpawnPolicyV1: { ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, allowModelOverride },
        agentStartContext: { caller: { kind: 'originless', runId: input.runId, runDepth: input.workDepth },
          baseline: { machineId: workspace.machineId, directory: workspace.directory },
          ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: 'default' },
        executionRunTargetMachineId: workspace.machineId,
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async () => ({ kind: 'completed', result: {}, commentIds: [], materialization: { kind: 'complete' } }) } });
    expect(await coordinator.run({ runId: `depth-${workDepth}`, workDepth, definition: definition([leaf]), inputs: {},
      executionTarget, authorization, materializedLeaves: [frozen(leaf)] }))
      .toMatchObject(workDepth === 4 ? { state: 'failed', reason: 'work_depth_exceeded' }
        : !allowModelOverride ? { state: 'failed', reason: 'policy_denied_field' } : { state: 'succeeded' });
    expect(starts).toBe(workDepth === 4 || !allowModelOverride ? 0 : 1);
    if (workDepth === 4 || !allowModelOverride) expect(store.list()[0]?.execution).toBeUndefined();
  });
  it.each(['manual', 'before'] as const)('settles %s Action schema failures consistently from fresh and retained output', async phase => {
    const executor = createTestActionExecutor({ sessionGoalSet: async () => ({ ok: true }) });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli' }), observeRun: async () => { throw new Error('No runs'); } } });
    const sidecar = frozen(goal);
    const run = { runId: 'schema-drift', definition: definition([goal]), inputs: {}, executionTarget,
      ...(phase === 'before' ? { automationCause: AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerId: 'schema-check', triggerRevision: 1, triggerKind: 'action',
        occurrenceKey: 'A'.repeat(43), occurredAt: 1,
        evidence: { actionId: 'deployments.deploy', requestId: 'original-action', phase: 'before', machineId: workspace.machineId },
      }) } : {}),
      authorization, originSessionId: 'origin', materializedLeaves: [{ ...sidecar, actionContract: {
        ...sidecar.actionContract!, outputSchema: { type: 'object', required: ['acceptedAnswer'] },
      } }] };
    const expected = { state: phase === 'before' ? 'failed' : 'interrupted', reason: 'schema_mismatch' };
    expect(await coordinator.run(run)).toMatchObject(expected);
    expect(store.list().find((row) => row.blockId === goal.id)).toMatchObject({ lifecycle: 'failed', reason: 'schema_mismatch' });
    expect(await coordinator.run(run)).toMatchObject(expected);
  });
  it('uses isolated inline Workflow frames for repeated children with colliding ids', async () => {
    let writes = 0;
    const executor = createTestActionExecutor({ sessionGoalSet: async () => { writes++; return { ok: true }; } });
    const store = createInMemoryWorkflowCoordinatorStore();
    const first = { kind: 'workflow' as const, id: 'first', workflowRef: 'builtin:child', input: {} };
    const second = { ...first, id: 'second' };
    const child = { ...definition([goal]), finalOutput: { kind: 'result' as const,
      producer: { blockId: goal.id, scope: { kind: 'current' as const } }, path: [] } };
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli' }), observeRun: async () => { throw new Error('No runs'); } } });
    const leaves: WorkflowMaterializedLeafV1[] = [frozen(goal), { ...frozen(goal), sourceKey: first.workflowRef },
      ...[first, second].map((leaf) => ({ authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: leaf.id, kind: 'workflow' as const,
        selection: {}, executionTarget, childRef: leaf.workflowRef }))];
    expect(await coordinator.run({ runId: 'nested', definition: { ...definition([goal, first, second]), finalOutput: {
      kind: 'result', producer: { blockId: second.id, scope: { kind: 'current' } }, path: [] } },
      frozenChildren: { [first.workflowRef]: child }, materializedLeaves: leaves, inputs: {}, executionTarget, authorization,
      originSessionId: 'origin' })).toMatchObject({ state: 'succeeded', finalOutput: { ok: true } });
    expect(writes).toBe(3);
    expect(store.list().filter((row) => row.blockId === goal.id).map((row) => row.path.scope))
      .toEqual([[], [{ kind: 'workflow', blockId: first.id }], [{ kind: 'workflow', blockId: second.id }]]);
  });
  it.each((['review.start', 'subagents.plan.start', 'subagents.delegate.start'] as const).flatMap(actionId =>
    (['deferred', 'literal'] as const).map(binding => ({ actionId, binding }))))(
    'keeps selected settings for a deferred or literal $actionId panel ($binding) without replacing another engine', async ({ actionId, binding }) => {
    const starts: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[1][] = [];
    const muse = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.muse', localId: 'muse' } };
    const codex = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const model = { agentTargetKey: buildBackendTargetKeyV2(muse), modelId: 'meta/muse-spark-1.3-contributor', providerConnectionId: null };
    const selectedOptions = { v: 1 as const, updatedAt: 0,
      overrides: { reasoning_effort: { value: 'minimal', updatedAt: 0 } } };
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'review', actionId, input: {
      ...(actionId === 'subagents.delegate.start'
        ? { sessionId: { kind: 'literal' as const, value: 'c222222222222222222222222' } }
        : { target: { kind: 'literal' as const, value: { kind: 'detached' } } }),
      instructions: { kind: 'literal', value: 'Review the changes' },
      [actionId === 'review.start' ? 'reviewers' : 'backendTargetKeys']: { kind: 'list', items: [{ kind: 'item', field: 'value' }] },
    } };
    const engineValues = actionId === 'review.start'
      ? [{ kind: 'engine', engineId: 'muse' }, { kind: 'engine', engineId: 'codex' }]
      : [buildBackendTargetKeyV2(muse), buildBackendTargetKeyV2(codex)];
    const blocks: WorkflowDefinitionV1['blocks'] = binding === 'literal' ? engineValues.map((engine, index) => ({ ...leaf,
      id: `review-${index}`, input: { ...leaf.input,
        [actionId === 'review.start' ? 'reviewers' : 'backendTargetKeys']: { kind: 'literal', value: [engine] } },
    })) : [{ kind: 'loop', id: 'panel', repetition: {
      kind: 'items', items: { kind: 'input', name: 'engines', path: [] }, execution: 'sequential', failurePolicy: 'fail_stop',
    }, body: [leaf] }];
    const authored: WorkflowDefinitionV1 = { ...definition(blocks), inputs: [{ name: 'engines', valueType: 'json', required: true }], defaults: {
      agentTarget: muse, modelSelection: { v: 1, ref: model, updatedAt: 0 },
      sessionConfigOptionOverrides: selectedOptions, connectedServices: null,
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Action has no Agent step'); },
      resolveWorkspace: async () => ({ ok: true, workspace }), action: {
        // These are native Machine transport and inventory boundaries; selection and Action execution stay real.
        executor: createTestActionExecutor({ executionRunCheckProtocolV2: async () => ({ ok: true }),
          resolveSessionReference: async ({ sessionId }) => sessionId
            ? { kind: 'unique', address: { serverId: 'home', sessionId } } : { kind: 'none' },
          executionRunStart: async (_sessionId, request) => {
            starts.push(request); return { runId: `run-${starts.length}`, callId: 'call', sidechainId: 'call' };
          }, reviewEnginesList: async () => ({ items: ['muse', 'codex'].map(value => ({ value, label: value })) }),
        }), buildContext: async () => ({ surface: 'cli', externalActionTarget: {
          kind: 'machine', machineId: workspace.machineId, project: { machineId: workspace.machineId, directory: workspace.directory },
        } }), observeRun: async () => ({ kind: 'completed', result: {}, commentIds: [], materialization: { kind: 'complete' } }),
      } });
    const outcome = await coordinator.run({ runId: actionId, definition: authored, inputs: {
      engines: engineValues,
    },
      executionTarget, authorization });
    expect(outcome, JSON.stringify({ outcome, rows: store.list().filter(row => row.lifecycle !== 'completed') }))
      .toMatchObject({ state: 'succeeded' });
    expect(starts).toHaveLength(2);
    expect(starts[0]).toMatchObject({ backendTarget: muse, modelSelection: model,
      sessionConfigOptionOverrides: selectedOptions, connectedServices: null });
    expect(starts[0]).not.toHaveProperty('childSelection');
    expect(starts[1]).toMatchObject({ backendTarget: codex });
    expect(starts[1]).not.toHaveProperty('modelSelection');
    expect(starts[1]).not.toHaveProperty('sessionConfigOptionOverrides');
  });

  it.each(['accepted', 'refused'] as const)('settles a composed Review by its child admission outcome (%s)', async outcome => {
    let childStorage: ReturnType<typeof createWorkflowRunStorageTestkit> | undefined;
    const storage: WorkflowAccountRunActionDeps['storage'] = { execute: async (operation, options) => {
      childStorage ??= createWorkflowRunStorageTestkit({ runId: String(operation.runId), machineId: workspace.machineId,
        origin: { kind: 'direct' } });
      return await childStorage.execute(operation, options);
    } };
    const childOwner = createWorkflowAccountRunActionOwner({ storage, resolveAccountId: async () => 'account-1',
      definitions: { get: async () => { throw new Error('Inline Review retains its accepted definition'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
      randomBytes: () => { throw new Error('Plain Account'); },
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        resolveSessionTarget: async value => ({ address: ActionSessionAddressV1Schema.parse(value), machineId: workspace.machineId }),
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: workspace } }),
    });
    const unusedDefinition = async (): Promise<never> => { throw new Error('Inline Review needs no saved definition'); };
    const executor = createTestActionExecutor({
      sessionStatusGet: async ({ sessionId }) => ({ session: { id: sessionId, title: 'Reviewer', createdAt: 1, updatedAt: 1,
        active: true, activeAt: 1, encryption: null, path: workspace.directory, machineId: workspace.machineId } }),
      workflowAction: createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: () => true,
      definitions: { list: unusedDefinition, get: unusedDefinition, create: unusedDefinition, update: unusedDefinition,
        edit: unusedDefinition, delete: unusedDefinition, importDocument: unusedDefinition, exportDocument: unusedDefinition },
      runs: childOwner,
    }) });
    const reviewers = outcome === 'refused' ? [{ kind: 'session', session: { serverId: 'other-home', sessionId: 'outside-scope' } }]
      : ['codex', 'claude', 'gemini'].map(engineId => ({ kind: 'engine', engineId }));
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'child-review', actionId: 'review.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } },
      scope: { kind: 'literal', value: 'repository' },
      instructions: { kind: 'literal', value: 'Review once' },
      reviewers: { kind: 'literal', value: reviewers },
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    let cut = true;
    const boundary = { ...store, commitFact: async (fact: Parameters<typeof store.commitFact>[0]) => {
      const row = await store.commitFact(fact);
      if (cut && fact.lifecycle === 'running' && fact.execution?.kind === 'action' && fact.execution.awaitedWorkflows) {
        cut = false;
        throw new WorkflowRuntimeInterruption();
      }
      return row;
    } };
    let observations = 0;
    const coordinator = createWorkflowCoordinator({ store: boundary,
      executeStep: async () => { throw new Error('Review child owns Agent execution'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', serverId: 'home', externalActionTarget: {
        kind: 'machine', machineId: workspace.machineId, project: { machineId: workspace.machineId, directory: workspace.directory } } }),
      observeRun: async () => { throw new Error('A Workflow child is not a native execution Run'); },
      observeWorkflow: async (target, context) => {
        if (!childStorage) throw new Error('Missing accepted child');
        const child = childStorage.run();
        expect(store.list()[0]?.execution).toMatchObject({ awaitedWorkflows: [{ key: 'review', runId: child.id }] });
        expect(target).toEqual({ key: 'review', runId: child.id });
        observations++;
        await childOwner.execute({ actionId: 'workflow.run.cancel', input: { runId: target.runId, expectedRevision: child.revision }, context });
        return await childOwner.execute({ actionId: 'workflow.run.wait', input: { runId: target.runId, conditions: ['terminal'] }, context });
      } },
    });
    const actionInput = { target: { kind: 'detached' }, scope: 'repository', instructions: 'Review once', reviewers };
    const request = { runId: 'parent-review', definition: definition([leaf]),
      materializedLeaves: [{ ...frozen(leaf), actionInput }],
      inputs: {}, executionTarget, authorization };
    if (outcome === 'refused') {
      expect(await coordinator.run(request)).toMatchObject({ state: 'interrupted', reason: 'subtree_denied' });
      expect(store.list().find(row => row.blockId === leaf.id)).toMatchObject({ lifecycle: 'failed', reason: 'subtree_denied' });
      expect(await coordinator.run(request)).toMatchObject({ state: 'interrupted', reason: 'subtree_denied' });
      expect(childStorage?.calls.filter(operation => operation.operation === 'admit') ?? []).toHaveLength(0);
      expect(observations).toBe(0);
      return;
    }
    let interrupted = false;
    try { await coordinator.run(request); }
    catch (error) {
      if (!(error instanceof WorkflowRuntimeInterruption)) throw error;
      interrupted = true;
    }
    expect(interrupted).toBe(true);
    expect(childStorage?.calls.filter(operation => operation.operation === 'admit')).toHaveLength(1);
    expect(observations).toBe(0);
    expect(await coordinator.run(request)).toMatchObject({ state: 'cancelled' });
    expect(childStorage?.calls.filter(operation => operation.operation === 'admit')).toHaveLength(1);
    expect(observations).toBe(1);
    expect(store.list()[0]?.lifecycle).toBe('cancelled');
  });

  it.each([{ maxConcurrent: undefined }, { maxConcurrent: 1 }])(
    'scopes exact Machine reads to each Review Workflow Run (concurrency $maxConcurrent)', async ({ maxConcurrent }) => {
    const engines = ['codex', 'claude'];
    const leaves = engines.map((engineId): WorkflowActionLeafV1 => ({ kind: 'action', id: `review-${engineId}`, actionId: 'review.start',
      input: { target: { kind: 'literal', value: { kind: 'detached' } },
        scope: { kind: 'literal', value: 'repository' },
        instructions: { kind: 'literal', value: 'Review repository' },
        reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId }] } } }));
    const capabilityService = createCapabilitiesService({ capabilities: [executionRunsCapability],
      checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
      buildContext: async () => { throw new Error('Review preflight is a passive Describe'); } });
    const requestedInventory: (readonly string[] | undefined)[] = [];
    const describedMachines: string[] = [];
    let starts = 0;
    const executor = createTestActionExecutor({
      reviewEnginesList: async ({ engineIds }) => {
        requestedInventory.push(engineIds);
        return { items: (engineIds ?? []).map(value => ({ value, label: value })) };
      },
      executionRunCheckProtocolV2: async (_sessionId, requirement, opts) =>
        describeExecutionRunProtocolV2(async ({ method, machineId }) => {
          expect(method).toBe(RPC_METHODS.CAPABILITIES_DESCRIBE);
          describedMachines.push(machineId);
          return capabilityService.describe();
        }, opts?.targetMachineId ?? '', requirement, opts),
      executionRunStart: async () => ({ runId: `run-${++starts}`, callId: 'call', sidechainId: 'call' }),
    });
    const createCoordinator = () => createWorkflowCoordinator({ store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('Review Action must launch through its Run owner'); },
      action: { executor, buildContext: async ({ runId, authorization, signal }) => ({
        surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'workflowRun', runId, authorization }, signal,
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId,
          project: { machineId: workspace.machineId, directory: workspace.directory } },
      }), observeRun: async () => ({ kind: 'completed', result: {}, reviewedFingerprint: 'fingerprint',
        commentIds: [], materialization: { kind: 'complete' } }) },
    });
    const workflow = definition([{ kind: 'parallel', id: 'reviewers', failurePolicy: 'collect_outcomes',
      ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
      branches: leaves.map(leaf => ({ id: `branch-${leaf.id}`, blocks: [leaf] })) }]);
    expect(await createCoordinator().run({ runId: 'review-panel', definition: workflow, inputs: {}, executionTarget, authorization }))
      .toMatchObject({ state: 'succeeded' });
    expect(starts).toBe(engines.length);
    const admittedEngines = engines.map(normalizeExecutionBackendOptionValue);
    const inventory = admittedEngines.map(engine => [engine]);
    const describe = Array.from({ length: maxConcurrent === 1 ? engines.length : 1 }, () => workspace.machineId);
    expect({ inventory: requestedInventory, describe: describedMachines }).toEqual({ inventory, describe });

    // Each store represents one Run's root and frontier, as in the daemon.
    expect(await createCoordinator().run({ runId: 'next-review-panel', definition: workflow, inputs: {}, executionTarget, authorization }))
      .toMatchObject({ state: 'succeeded' });
    expect(starts).toBe(2 * engines.length);
    expect({ inventory: requestedInventory, describe: describedMachines }).toEqual({
      inventory: [...inventory, ...inventory], describe: [...describe, ...describe],
    });
  });

  it.each(['review.start', 'subagents.plan.start'] as const)('persists %s launches before observing, and replays only observations', async (actionId) => {
    // Multi-reviewer Reviews compose a child Workflow; the native fallback is a single engine.
    const expectedStarts = actionId === 'review.start' ? 1 : 3;
    const expectedRunIds = actionId === 'review.start' ? ['run-1'] : ['run-1', 'run-2'];
    let starts = 0;
    const executor = createTestActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true }),
      executionRunStart: async (_sessionId, request) => {
        starts++;
        if (starts === 3) throw Object.assign(new Error('engine launch failed'), {
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
        });
        return { runId: `run-${starts}`, callId: `call-${starts}`, sidechainId: `call-${starts}` };
      },
      reviewEnginesList: async () => ({ items: ['codex', 'claude', 'gemini'].map((value) => ({ value, label: value })) }),
    }); // Native machine start and inventory transport boundaries.
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'panel', actionId, input: {
      target: { kind: 'literal', value: { kind: 'detached' } },
      instructions: { kind: 'literal', value: 'Work' },
      ...(actionId === 'review.start' ? { scope: { kind: 'literal' as const, value: 'repository' } } : {}),
      [actionId === 'review.start' ? 'reviewers' : 'backendTargetKeys']: { kind: 'literal',
        value: actionId === 'review.start'
          ? [{ kind: 'engine', engineId: 'codex' }]
          : ['agent:codex', 'agent:claude', 'agent:gemini'] },
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    let cut = true;
    const boundary = { ...store, commitFact: async (fact: Parameters<typeof store.commitFact>[0]) => {
      const row = await store.commitFact(fact);
      if (cut && fact.lifecycle === 'running' && fact.execution?.kind === 'action' && fact.execution.awaitedRuns) {
        cut = false; throw new WorkflowRuntimeInterruption();
      }
      return row;
    } };
    const observed: string[] = [];
    const coordinator = createWorkflowCoordinator({ store: boundary,
      executeStep: async () => { throw new Error('Agent dispatch'); }, resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', externalActionTarget: {
        kind: 'machine', machineId: workspace.machineId, project: { machineId: workspace.machineId, directory: workspace.directory } } }),
        observeRun: async (run) => {
          expect(store.list()[0]?.execution).toMatchObject({ kind: 'action', awaitedRuns: expectedRunIds.map(runId => ({ runId })) });
          observed.push(run.runId);
          return run.runId === 'run-1' ? { kind: 'completed', result: { plan: 'ready' }, reviewedFingerprint: 'fingerprint',
            commentIds: ['comment'], materialization: { kind: 'complete' } } : { kind: 'failed', code: 'native_failed' };
        } },
    });
    const admittedActionInput = Object.fromEntries(Object.entries(leaf.input ?? {}).map(([name, value]) => {
      if (value.kind !== 'literal') throw new Error('This accepted fixture requires literal Action inputs');
      return [name, value.value];
    }));
    const params = { runId: actionId, definition: definition([leaf]),
      materializedLeaves: [{ ...frozen(leaf), actionInput: admittedActionInput }], inputs: {}, executionTarget, authorization };
    await expect(coordinator.run(params)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    expect(starts).toBe(expectedStarts);
    expect(observed).toEqual([]);
    expect(await coordinator.run(params)).toMatchObject({ state: 'succeeded' });
    expect(observed).toEqual(expectedRunIds);
    expect(starts).toBe(expectedStarts);
    expect(store.list()[0]?.result).toMatchObject({ perEngineOutcome: actionId === 'review.start' ? [{ outcome: 'completed' }] : [
      { outcome: 'completed' }, { outcome: 'failed', errorCode: 'native_failed' }, { outcome: 'launch_failed' },
    ] });
    if (actionId === 'review.start') expect(store.list()[0]?.result).toMatchObject({ reviewedFingerprint: 'fingerprint', commentIds: ['comment'] });
  });

  it.each([
    { name: 'a finished reviewer', outcome: { kind: 'completed', result: {}, commentIds: [], materialization: { kind: 'complete' },
      usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.04 } }, usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.04 } },
    { name: 'a failed reviewer', outcome: { kind: 'failed', code: 'native_failed', usage: { inputTokens: 12 } }, usage: { inputTokens: 12 } },
    { name: 'a reviewer that reports nothing', outcome: { kind: 'completed', result: {}, commentIds: [],
      materialization: { kind: 'complete' } }, usage: undefined },
  ] as const)('keeps the tokens and cost of $name with the Review step', async ({ outcome, usage }) => {
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'review', actionId: 'review.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } }, instructions: { kind: 'literal', value: 'Review the repository' },
      cwd: { kind: 'literal', value: workspace.directory }, scope: { kind: 'literal', value: 'repository' },
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'claude' }] },
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }), action: { executor: createTestActionExecutor({
        executionRunCheckProtocolV2: async () => ({ ok: true }),
        executionRunStart: async () => ({ runId: 'native-hunt', callId: 'call', sidechainId: 'sidechain' }),
        reviewEnginesList: async () => ({ items: [{ value: 'claude', label: 'Claude' }] }),
      }), buildContext: async () => ({ surface: 'cli', externalActionTarget: {
        kind: 'machine', machineId: workspace.machineId, project: { machineId: workspace.machineId, directory: workspace.directory },
      } }), observeRun: async () => outcome } });
    await coordinator.run({ runId: 'hunt-usage', definition: definition([leaf]),
      materializedLeaves: [frozen(leaf)], inputs: {}, executionTarget, authorization });
    const row = store.list().find(candidate => candidate.blockId === leaf.id);
    expect(row).toMatchObject({ lifecycle: outcome.kind });
    expect(row?.usage).toEqual(usage);
  });

  it.each([{ scheduled: true, state: 'failed' }, { scheduled: false, state: 'interrupted' }] as const)(
    'keeps the exact terminal Review error with the parent Run (scheduled: $scheduled)', async ({ scheduled, state }) => {
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'review', actionId: 'review.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } }, instructions: { kind: 'literal', value: 'Review the repository' },
      cwd: { kind: 'literal', value: workspace.directory }, scope: { kind: 'literal', value: 'repository' },
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'claude' }] },
    } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }), action: { executor: createTestActionExecutor({
        executionRunCheckProtocolV2: async () => ({ ok: true }),
        executionRunStart: async () => ({ runId: 'native-hunt', callId: 'call', sidechainId: 'sidechain' }),
        reviewEnginesList: async () => ({ items: [{ value: 'claude', label: 'Claude' }] }),
      }), buildContext: async () => ({ surface: 'cli', externalActionTarget: {
        kind: 'machine', machineId: workspace.machineId, project: { machineId: workspace.machineId, directory: workspace.directory },
      } }), observeRun: async () => ({ kind: 'failed', code: 'claude_sdk_stream_error' }) } });
    const automationCause = scheduled ? AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule', triggerRevision: 1,
      occurredAt: 1, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 1 },
    }) : undefined;
    expect(await coordinator.run({ runId: 'hunt-native-failure', definition: definition([leaf]),
      materializedLeaves: [frozen(leaf)], inputs: {}, executionTarget, authorization, automationCause }))
      .toMatchObject({ state, reason: 'claude_sdk_stream_error' });
    expect(store.list().find(row => row.blockId === leaf.id)).toMatchObject({ lifecycle: 'failed', reason: 'claude_sdk_stream_error',
      result: { perEngineOutcome: [{ runId: 'native-hunt', outcome: 'failed', errorCode: 'claude_sdk_stream_error' }] } });
  });

  it('holds the exact validated Action output and never re-invokes it on held replay', async () => {
    let effects = 0;
    let entries = 0;
    const reviewed = { ...goal, pauseForReview: true };
    const executor = createTestActionExecutor({ sessionGoalSet: async () => { effects++; return { ok: true }; } });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      onReviewEntered: async () => { entries++; },
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        observeRun: async () => { throw new Error('Immediate Action observation'); } } });
    const params = { runId: 'reviewed-action', definition: definition([reviewed]), materializedLeaves: [frozen(reviewed)],
      inputs: {}, executionTarget, authorization, originSessionId: 'origin' };
    expect(await coordinator.run(params)).toMatchObject({ state: 'waiting_for_review' });
    expect(store.list()[0]).toMatchObject({ lifecycle: 'waiting_for_review', result: { ok: true },
      review: { resultSource: { kind: 'execution_input' } } });
    expect(await coordinator.run(params)).toMatchObject({ state: 'waiting_for_review' });
    expect(effects).toBe(1); expect(entries).toBe(1);
    await store.commitFact({ key: store.list()[0]!.key, lifecycle: 'completed', review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
    expect(await coordinator.run(params)).toMatchObject({ state: 'succeeded' });
    expect(effects).toBe(1);
  });
  it.each(['action_admission', 'action_slot', 'wait_slot'] as const)('parks a server-refused %s under Pause and resumes without an uncertain effect', async refusal => {
    let effects = 0;
    const executor = createTestActionExecutor({ sessionGoalSet: async () => { effects++; return { ok: true }; } });
    const baseStore = createInMemoryWorkflowCoordinatorStore();
    let control: 'running' | 'pause_requested' = 'pause_requested';
    // The durable Run store is the boundary: S29 refuses the write after Pause.
    const store = {
      ...baseStore,
      ensureIntent: async (invocation: Parameters<typeof baseStore.ensureIntent>[0]) => {
        if (control === 'pause_requested' && refusal !== 'action_admission') throw new Error('workflow_input_admission_refused');
        return await baseStore.ensureIntent(invocation);
      },
      commitFact: async (fact: Parameters<typeof baseStore.commitFact>[0]) => {
        if (control === 'pause_requested' && refusal === 'action_admission' && fact.lifecycle === 'admitting') {
          throw new Error('workflow_input_admission_refused');
        }
        return await baseStore.commitFact(fact);
      },
      readControl: async () => control,
    };
    const wait = { kind: 'wait' as const, id: 'human', document: { text: 'Continue', references: [], attachments: [] } };
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }), observeRun: async () => { throw new Error('Immediate Action observation'); } },
    });
    const params = { runId: `paused-${refusal}`, definition: definition([refusal === 'wait_slot' ? wait : goal]),
      materializedLeaves: refusal === 'wait_slot' ? [] : [frozen(goal)], inputs: {}, executionTarget, authorization, originSessionId: 'origin' };
    expect(await coordinator.run(params)).toEqual({ state: 'paused' });
    expect(effects).toBe(0);
    expect(store.list().some(row => row.lifecycle === 'outcome_uncertain' || row.lifecycle === 'failed')).toBe(false);
    if (refusal === 'wait_slot') return;
    control = 'running';
    expect(await coordinator.run(params)).toMatchObject({ state: 'succeeded' });
    expect(effects).toBe(1);
  });

  it('runs the real immediate Action with the bound origin and persists a typed result', async () => {
    const writes: unknown[] = [];
    const executor = createTestActionExecutor({ sessionGoalSet: async (value) => { writes.push(value); return { ok: true }; } });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }), observeRun: async () => { throw new Error('Immediate Action observation'); } },
    });
    const result = await coordinator.run({ runId: 'immediate', definition: definition([goal]), materializedLeaves: [frozen(goal)],
      inputs: {}, executionTarget, authorization, originSessionId: 'origin' });
    expect(result).toMatchObject({ state: 'succeeded' });
    const invocation = store.list()[0]!;
    const actionRequestId = `immediate/${invocation.logicalInvocationRecordId ?? invocation.recordId}/0`;
    expect(writes).toEqual([{ sessionId: 'origin', status: 'complete', actionRequestId,
      context: expect.objectContaining({ surface: 'cli', authority: 'account_automation', actionRequestId }) }]);
    expect(store.list()[0]).toMatchObject({ blockKind: 'action', lifecycle: 'completed', result: { ok: true },
      execution: { kind: 'action', actionId: 'session.goal.set', actionRequestId: expect.any(String) } });
  });

  it('dispatches a Session start with what its Preset filled in at admission and binds only what was still open', async () => {
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'start', actionId: 'session.spawn_new', input: {
      executionTarget: { kind: 'literal', value: { serverId: 'home', machineId: 'machine' } },
      directory: { kind: 'literal', value: { kind: 'path', path: '/repo' } },
      profileId: { kind: 'literal', value: 'team-start' }, title: { kind: 'input', name: 'topic' },
      agentTarget: { kind: 'literal', value: agentTarget }, teamCredentialBindings: { kind: 'literal', value: [] },
    } };
    const teamCredentialBindings = [{ v: 1, slot: { kind: 'connected_service_purpose', purpose: { consumer: agentTarget.identity, purpose: 'auth' } },
      resourceId: 'team-auth', deliveryMode: 'brokered', expectedResourceRevision: 7 }];
    const accepted = frozen(leaf);
    const store = createInMemoryWorkflowCoordinatorStore();
    const completed: WorkflowMaterializedLeafV1 = { ...accepted, selection: { profileRevision: { record: 2 } },
      admittedPresetSecretBindingsV1: { requirements: [], bindings: {} },
      actionInput: { ...accepted.actionInput, teamCredentialBindings, permissionMode: 'read-only' } };
    const born: Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0][] = [];
    const key = buildBackendTargetKeyV2(agentTarget);
    const executor = createTestActionExecutor({
      prepareSessionSpawnNewInput: async (input, _context, documents) => {
        const projected = projectSessionSpawnStartV1(input, {
          documents, managed: {}, routingFor: candidate => candidate === key ? { key, target: agentTarget } : undefined,
        });
        if (!projected.ok) throw new Error(projected.refusal.code);
        const { executionTarget } = projected.input;
        if (!executionTarget) throw new Error('Expected the projected Session execution target');
        return { input: { ...projected.input, executionTarget },
          defaults: { context: {}, authoredChoices: {}, startProvenance: projected.provenance } };
      },
      sessionSpawnNew: async args => {
        born.push(args);
        return { type: 'success', disposition: 'created', sessionId: 'started-by-action',
          executionTarget: { serverId: 'home', machineId: 'machine' },
          organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
      },
    });
    const runId = 'completed-by-preset';
    const result = await createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation',
          serverId: 'home', runtimeAccountId: 'account', executionRunWorkflowRunId: runId, agentStartWorkDepth: 1,
          actionCaller: { kind: 'workflowRun', runId, authorization } }),
        observeRun: async () => { throw new Error('No Run to observe'); } },
    }).run({ runId, definition: definition([leaf]), materializedLeaves: [completed], inputs: { topic: 'Goals' }, executionTarget, authorization });
    expect(result, JSON.stringify(store.list().map(({ reason, reasonMessage }) => ({ reason, reasonMessage })))).toMatchObject({ state: 'succeeded' });
    expect(store.list().find(row => row.blockId === leaf.id)?.execution).toMatchObject({ kind: 'action',
      input: { title: 'Goals', permissionMode: 'read-only', teamCredentialBindings } });
    expect(born).toMatchObject([{ context: { sessionCreationDefaults: { startProvenance: {
      profileId: 'team-start', profileRevision: { record: 2 },
    } } } }]);
  });

  it('runs a reopened two-Action program and binds the first Session result after replay', async () => {
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const first: WorkflowActionLeafV1 = { kind: 'action', id: 'first', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: {
      executionTarget: { kind: 'literal', value: { serverId: 'home', machineId: 'machine' } },
      directory: { kind: 'literal', value: { kind: 'path', path: '/repo' } },
      agentTarget: { kind: 'literal', value: agentTarget },
    } };
    const next: WorkflowActionLeafV1 = { ...first, id: 'next', input: { ...first.input,
      title: { kind: 'result', producer: { blockId: first.id, scope: { kind: 'current' } }, path: ['sessionId'] },
    } };
    const contract = freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(SESSION_SPAWN_NEW_ACTION_ID_V1)));
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: definition([first, next]),
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine', executionTarget,
        workspaceTarget: { project: workspace }, origin: { kind: 'direct' }, authorization },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true, readActionContract: async () => contract },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const binding = { v: 1 as const, purpose: 'accepted_snapshot' as const, accountId: 'account', runId: 'retained-spawn' };
    const { acceptedEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({ ...binding, mode: 'plain', acceptedSnapshot: accepted.snapshot });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', binding,
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    if (opened.kind !== 'available') throw new Error(opened.kind);
    const store = createInMemoryWorkflowCoordinatorStore();
    const titles: unknown[] = [];
    const key = buildBackendTargetKeyV2(agentTarget);
    const executor = createTestActionExecutor({
      prepareSessionSpawnNewInput: async (input, _context, documents) => {
        const projected = projectSessionSpawnStartV1(input, {
          documents, managed: {}, routingFor: candidate => candidate === key ? { key, target: agentTarget } : undefined,
        });
        if (!projected.ok) throw new Error(projected.refusal.code);
        const { executionTarget } = projected.input;
        if (!executionTarget) throw new Error('Expected the projected Session execution target');
        return { input: { ...projected.input, executionTarget },
          defaults: { context: {}, authoredChoices: {}, startProvenance: projected.provenance } };
      },
      sessionSpawnNew: async ({ title }) => {
        titles.push(title);
        return { type: 'success', disposition: 'created', sessionId: `session-${titles.length}`,
          executionTarget: { serverId: 'home', machineId: 'machine' },
          organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
      },
    });
    const run = () => createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation',
          serverId: 'home', runtimeAccountId: 'account', executionRunWorkflowRunId: binding.runId, agentStartWorkDepth: 1,
          actionCaller: { kind: 'workflowRun', runId: binding.runId, authorization } }),
        observeRun: async () => { throw new Error('No Run to observe'); } },
    }).run({ ...opened.content, runId: binding.runId });
    expect(await run(), JSON.stringify(store.list().map(({ reason, reasonMessage }) => ({ reason, reasonMessage }))))
      .toMatchObject({ state: 'succeeded' });
    expect(store.list().find(row => row.blockId === first.id)).toMatchObject({ result: { sessionId: 'session-1' } });
    expect(store.list().find(row => row.blockId === next.id)).toMatchObject({ result: { sessionId: 'session-2' } });
    expect(await run()).toMatchObject({ state: 'succeeded' });
    expect(titles).toEqual([undefined, 'session-1']);
  });

  it('substitutes workflow values inside Action text with the encoding its frozen field type declares', async () => {
    const topic = { kind: MENTION_KIND_V1.workflowInput, ref: 'workflowInput:0', label: 'Topic' };
    const tokenized = { ...topic, token: formatInlineReferenceTokenV1(topic) };
    const leaf: WorkflowActionLeafV1 = { ...goal, input: { ...goal.input, status: { kind: 'literal', value: 'active' },
      objective: { kind: 'text', document: { text: `https://example.test/goals?q=${tokenized.token}`, references: [tokenized] }, input: [{ kind: 'input', name: 'topic' }] } } };
    const objectives: unknown[] = [];
    const run = async (runId: string, sidecar: WorkflowMaterializedLeafV1) => {
      const executor = createTestActionExecutor({ sessionGoalSet: async (value) => { objectives.push((value as { objective?: unknown }).objective); return { ok: true }; } });
      const coordinator = createWorkflowCoordinator({ store: createInMemoryWorkflowCoordinatorStore(), executeStep: async () => { throw new Error('Agent dispatch'); },
        resolveWorkspace: async () => ({ ok: true, workspace }),
        action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }), observeRun: async () => { throw new Error('Immediate Action observation'); } },
      });
      return await coordinator.run({ runId, definition: definition([leaf]), materializedLeaves: [sidecar],
        inputs: { topic: 'goals & more' }, executionTarget, authorization, originSessionId: 'origin' });
    };
    expect(await run('text-plain', frozen(leaf))).toMatchObject({ state: 'succeeded' });
    const plain = frozen(leaf);
    const schema = plain.actionContract!.inputSchema as { properties: Record<string, object> };
    const urlContract = { ...plain.actionContract!, inputSchema: { ...schema, properties: { ...schema.properties,
      objective: { ...schema.properties.objective, format: 'uri' } } } };
    expect(await run('text-url', { ...plain, actionContract: urlContract })).toMatchObject({ state: 'succeeded' });
    expect(objectives).toEqual(['https://example.test/goals?q=goals & more', 'https://example.test/goals?q=goals%20%26%20more']);
  });

  it('keeps a lost invoke response uncertain and never invokes it on replay', async () => {
    let effects = 0;
    const executor = createTestActionExecutor({ sessionGoalSet: async () => { effects++; throw new Error('response lost'); } });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }), observeRun: async () => { throw new Error('No launch fact'); } },
    });
    const params = { runId: 'lost', definition: definition([goal]), materializedLeaves: [frozen(goal)], inputs: {}, executionTarget,
      authorization, originSessionId: 'origin' };
    expect(await coordinator.run(params)).toMatchObject({ state: 'outcome_uncertain' });
    expect(await coordinator.run(params)).toMatchObject({ state: 'outcome_uncertain' });
    expect(effects).toBe(1);
  });

  it('requires an exact child Run ID before a Workflow start Action can reach an approval under Ask', async () => {
    const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'start-child', actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      input: { source: { kind: 'literal',
        value: projectNativeJsonValueForTransport({ kind: 'inline', definition: definition([goal]) }) } } };
    const executor = createTestActionExecutor({});
    const store = createInMemoryWorkflowCoordinatorStore();
    const prepare = vi.spyOn(executor, 'prepare');
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({
        surface: 'agent', authority: 'account_automation', workspaceWrites: 'ask',
      }), observeRun: async () => { throw new Error('No launch'); } },
    });
    expect(await coordinator.run({ runId: 'parent-run', definition: definition([leaf]), materializedLeaves: [frozen(leaf)],
      inputs: {}, executionTarget, authorization })).toMatchObject({ state: 'failed', reason: 'invalid_input' });
    expect(store.list().find(row => row.blockId === leaf.id)).toMatchObject({
      validationIssues: expect.arrayContaining([expect.objectContaining({ pointer: '/runId' })]),
    });
    expect(prepare).not.toHaveBeenCalled();
  });

  it('rejects a runtime input binding with pointer issues before Action admission', async () => {
    let effects = 0;
    const executor = createTestActionExecutor({ sessionGoalSet: async () => { effects++; return { ok: true }; } });
    const store = createInMemoryWorkflowCoordinatorStore();
    const leaf = { ...goal, input: { ...goal.input, status: { kind: 'literal' as const, value: 42 } } };
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Agent dispatch'); },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }), observeRun: async () => { throw new Error('No launch'); } },
    });
    expect(await coordinator.run({ runId: 'invalid', definition: definition([leaf]), materializedLeaves: [frozen(leaf)], inputs: {},
      executionTarget, authorization, originSessionId: 'origin' })).toMatchObject({ state: 'failed', reason: 'invalid_input' });
    expect(effects).toBe(0);
    expect(store.list()[0]).toMatchObject({ lifecycle: 'failed', validationIssues: expect.arrayContaining([expect.objectContaining({ pointer: '/status' })]) });
    expect(store.list()[0]?.execution).toBeUndefined();
  });
});

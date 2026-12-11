import { describe, expect, it } from 'vitest';
import { admitAgentStartV1, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { materializeWorkflowAcceptedSnapshotV1, readWorkflowRunLeafStartRequestV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { manifest as machineServicesManifest } from '@happier-dev/plugins-machine-services/manifest';
import { bindAutomationWorkflowInputs } from './input';
import { createWorkflowCoordinator } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;

describe('coordinator tool-free typed decisionMode execution', () => {
  it('runs the folder arrival starter from admitted event payload into a tool-free decision and its ignore branch', async () => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'summarize-arrived-file');
    if (!starter?.eventSeed) throw new Error('Missing folder starter event');
    const contribution = machineServicesManifest.contributes.events?.find(({ id }) => id === starter.eventSeed?.eventRef.localId);
    if (!contribution) throw new Error('Missing installed folder event contribution');
    const event = { pluginId: machineServicesManifest.id, localId: contribution.id };
    expect(starter.eventSeed.eventRef).toEqual(event);
    const payload = { relativePath: 'invoice.pdf', sizeBytes: 1200, arrivedAt: 42, sourceInstanceId: 'watched-folder' };
    const definition = starter.definition;
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const runId = 'folder-arrival-starter';
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context: {
        source: { kind: 'automation', automationId: 'watch-folder' },
        inputs: bindAutomationWorkflowInputs({ definition, evidence: { eventRef: event, payload } }),
        machineId: workspace.machineId,
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: workspace },
        authorization: { principal: { kind: 'host' } },
      },
      admission: {
        kind: 'trigger', workDepth: 0, eventOccurrence: { event, payload },
        admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
          readWorkflowRunLeafStartRequestV1(leaf), {
            caller: { kind: 'originless', runId, runDepth: 0 },
            baseline: { machineId: workspace.machineId, directory: workspace.directory },
            ledSubtreeSessionIds: [], roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
            workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling,
          }),
      },
      effects: {
        resolveTargetAvailability: async () => true,
        readRoleSelection: async () => ({ defaultEngine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) } }),
        readActionContract: async (id) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const calls: unknown[] = [];
    const coordinator = createWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async ({ step, input, tools, beforeInputAdmission }) => {
        calls.push({ stepId: step.id, values: input.values, tools });
        await beforeInputAdmission();
        return { kind: 'completed', result: '"ignore"' };
      },
    });
    const result = await coordinator.run({ ...accepted.snapshot, runId });
    expect(result).toMatchObject({ state: 'skipped', skippedReason: 'no_work' });
    expect(calls).toEqual([{ stepId: 'classify', values: ['invoice.pdf', 1200], tools: [] }]);
  });

  it('executes yesno, choice, and score decisionMode steps with tools: [] and validates typed output', async () => {
    const observedTools: Array<readonly unknown[] | undefined> = [];
    const coordinator = createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
      }),
      executeStep: async (params) => {
        observedTools.push(params.tools);
        await params.beforeInputAdmission();
        if (params.step.id === 'is_invoice') {
          return { kind: 'completed', result: '```json\n{"value":true,"reason":"PDF invoice header"}\n```' };
        }
        if (params.step.id === 'priority') {
          return { kind: 'completed', result: JSON.stringify({ value: 'urgent', reason: 'Due tomorrow' }) };
        }
        if (params.step.id === 'confidence') {
          return { kind: 'completed', result: JSON.stringify({ value: 9, reason: 'Explicit amount & due date' }) };
        }
        return { kind: 'completed', result: 'notified' };
      },
    });

    const outcome = await coordinator.run({
      runId: 'decision-mode-run-1',
      inputs: { filename: 'invoice-2026.pdf' },
      definition: {
        version: 1,
        inputs: [{ name: 'filename', valueType: 'string', required: true }],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'step',
            id: 'is_invoice',
            document: { text: 'Determine whether the file is an invoice.', references: [], attachments: [] },
            input: [{ kind: 'input', name: 'filename' }],
            decisionMode: { kind: 'yesno' },
            result: { kind: 'text' },
            execution: { conversation: { kind: 'fresh' } },
          },
          {
            kind: 'step',
            id: 'priority',
            document: { text: 'Classify priority of the invoice.', references: [], attachments: [] },
            input: [{ kind: 'input', name: 'filename' }],
            decisionMode: { kind: 'choice', choices: ['urgent', 'normal', 'ignore'] },
            result: { kind: 'text' },
            execution: { conversation: { kind: 'fresh' } },
          },
          {
            kind: 'step',
            id: 'confidence',
            document: { text: 'Score extraction confidence from 1 to 10.', references: [], attachments: [] },
            input: [{ kind: 'input', name: 'filename' }],
            decisionMode: { kind: 'score', min: 1, max: 10 },
            result: { kind: 'text' },
            execution: { conversation: { kind: 'fresh' } },
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome.state).toBe('succeeded');
    expect(observedTools).toEqual([[], [], []]);
  });

  it.each([{ value: 'unknown_bucket' }, { value: 'urgent', extra: true }])(
    'rejects a Session decision outside the advertised result schema (%j)', async decision => {
    const coordinator = createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
      }),
      executeStep: async (params) => {
        await params.beforeInputAdmission();
        return { kind: 'completed', result: JSON.stringify(decision) };
      },
    });

    const outcome = await coordinator.run({
      runId: 'decision-mode-invalid-choice',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'step',
            id: 'classify',
            document: { text: 'Pick one category.', references: [], attachments: [] },
            input: [],
            decisionMode: { kind: 'choice', choices: ['urgent', 'normal'] },
            result: { kind: 'text' },
            execution: { conversation: { kind: 'fresh' } },
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome.state).not.toBe('succeeded');
  });

  it('P2-04: preserves the original step failure cause beside a failed onFailure.then continue recovery handler', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const executed: string[] = [];
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
      }),
      executeStep: async (params) => {
        executed.push(params.step.id);
        await params.beforeInputAdmission();
        if (params.step.id === 'primary') {
          return { kind: 'failed', code: 'primary_step_failed' };
        }
        if (params.step.id === 'recover') {
          return { kind: 'failed', code: 'recovery_handler_failed' };
        }
        return { kind: 'completed', result: params.step.id };
      },
    });

    const outcome = await coordinator.run({
      runId: 'p2-04-preserve-original-failure',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'step',
            id: 'primary',
            document: { text: 'Run primary step.', references: [], attachments: [] },
            input: [],
            result: { kind: 'text' },
            execution: { conversation: { kind: 'fresh' } },
            onFailure: {
              then: 'continue',
              steps: [
                {
                  kind: 'step',
                  id: 'recover',
                  document: { text: 'Attempt recovery.', references: [], attachments: [] },
                  input: [],
                  result: { kind: 'text' },
                  execution: { conversation: { kind: 'fresh' } },
                },
              ],
            },
          },
          {
            kind: 'step',
            id: 'after',
            document: { text: 'Should not run when recovery fails.', references: [], attachments: [] },
            input: [],
            result: { kind: 'text' },
            execution: { conversation: { kind: 'fresh' } },
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome).toEqual({ state: 'failed', reason: 'primary_step_failed' });
    expect(executed).toEqual(['primary', 'recover']);
    expect(store.list().find(row => row.blockId === 'primary')).toMatchObject({
      lifecycle: 'failed',
      reason: 'primary_step_failed',
    });
    expect(store.list().find(row => row.blockId === 'recover')).toMatchObject({
      lifecycle: 'failed',
      reason: 'recovery_handler_failed',
    });
  });
});

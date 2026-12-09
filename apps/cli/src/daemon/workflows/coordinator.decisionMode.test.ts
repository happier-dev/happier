import { describe, expect, it } from 'vitest';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;

describe('coordinator tool-free typed decisionMode execution', () => {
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
          return { kind: 'completed', result: JSON.stringify({ value: true, reason: 'PDF invoice header' }) };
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

  it('rejects out-of-range score or unlisted choice from a decisionMode step', async () => {
    const coordinator = createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
      }),
      executeStep: async (params) => {
        await params.beforeInputAdmission();
        return { kind: 'completed', result: JSON.stringify({ value: 'unknown_bucket' }) };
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

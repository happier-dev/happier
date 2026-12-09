import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { isAcceptedCommandExitCodeV1 } from '@happier-dev/protocol/workflows/stepActionsV1';
import { runWorkflowCodeStep } from '@/codeMode/runWorkflowCodeStep';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import {
  checkSessionAttentionRequestCurrentnessV1,
  planSessionAttentionResolutionV1,
} from './sessionAttentionResolution';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;

describe('PLAN-D1 Daemon Coordinator Composed Wiring (finish(no_work), code step, successExitCodes, sessionAttentionResolution)', () => {
  it('accepts command exit code 1 only when successExitCodes opts in', () => {
    expect(isAcceptedCommandExitCodeV1(0)).toBe(true);
    expect(isAcceptedCommandExitCodeV1(1)).toBe(false);
    expect(isAcceptedCommandExitCodeV1(1, [0, 1])).toBe(true);
    expect(isAcceptedCommandExitCodeV1(2, [0, 1])).toBe(false);
  });

  it('refuses kind: code on shared_server placement with a typed refusal', async () => {
    const result = await runWorkflowCodeStep({
      code: 'return { outcome: "no_work" };',
      placement: 'shared_server',
      connection: {
        execute: async () => ({ ok: true, result: null }),
        close: () => undefined,
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorCode).toBe('code_step_shared_server_unsupported');
    }
  });

  it('settles stale session attention requests as skipped/stale and abstained decisions as skipped/abstain', () => {
    const stale = checkSessionAttentionRequestCurrentnessV1({
      requestId: 'req-1',
      sourceTurnId: 'turn-1',
      pendingRequests: [{ requestId: 'req-other', turnId: 'turn-2' }],
    });
    expect(stale).toEqual({
      current: false,
      settlement: { state: 'skipped', reason: 'stale', leaveRequestOpen: false },
    });

    const abstained = planSessionAttentionResolutionV1({
      stepOutcome: { kind: 'decision', decision: { decision: 'abstain', reason: 'Needs human review' } },
      requestKind: 'permission',
      attentionKind: 'permission',
      requesterAccountId: 'acct-1',
      sessionOwnerAccountId: 'acct-1',
      approvalProfile: null,
    });
    expect(abstained).toEqual({
      kind: 'settle',
      settlement: {
        state: 'skipped',
        reason: 'abstain',
        leaveRequestOpen: true,
        detail: 'Needs human review',
      },
    });
  });

  it('D1-01: executes a kind: code block through the canonical store.ensureIntent owner and feeds downstream steps', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const receivedInputs: unknown[] = [];
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async (params) => {
        receivedInputs.push(params.input.values);
        await params.beforeInputAdmission();
        return { kind: 'completed', result: 'investigated' };
      },
    });

    const outcome = await coordinator.run({
      runId: 'd1-01-code-step-run',
      inputs: { repo: 'happier' },
      definition: {
        version: 1,
        inputs: [{ name: 'repo', valueType: 'string', required: true }],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'check',
            name: 'Inspect repo input',
            code: 'return { outcome: "continue", summary: "Repo " + String(input), detail: String(input) };',
            timeoutMs: 10_000,
            input: [{ kind: 'input', name: 'repo' }],
            output: {
              kind: 'json',
              schema: {
                type: 'object',
                required: ['outcome', 'summary', 'detail'],
                additionalProperties: false,
                properties: {
                  outcome: { type: 'string' },
                  summary: { type: 'string' },
                  detail: { type: 'string' },
                },
              },
            },
          },
          {
            kind: 'step',
            id: 'follow-up',
            document: { text: 'Inspect the finding.', references: [], attachments: [] },
            input: [{ kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['summary'] }],
            result: { kind: 'text' },
            execution: { conversation: { kind: 'fresh' } },
          },
        ],
        finalOutput: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome.state).toBe('succeeded');
    expect(receivedInputs).toEqual([['Repo happier']]);
    if (outcome.state === 'succeeded') {
      expect(outcome.finalOutput).toEqual({ outcome: 'continue', summary: 'Repo happier', detail: 'happier' });
    }
  });

  it('D1-03: persists finish(no_work) disposition and summary so a worker restart replays no_work instead of running subsequent steps', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const executedSteps: string[] = [];
    const definition = {
      version: 1 as const,
      inputs: [],
      defaults: { agentTarget },
      blocks: [
        {
          kind: 'code' as const,
          id: 'check',
          name: 'Check status',
          code: 'return { outcome: "no_work", summary: "All checks green" };',
          timeoutMs: 10_000,
          input: [],
        },
        {
          kind: 'finish' as const,
          id: 'done-quiet',
          name: 'Nothing to do',
          outcome: 'no_work' as const,
          summary: { kind: 'result' as const, producer: { blockId: 'check', scope: { kind: 'current' as const } }, path: ['summary'] },
        },
        {
          kind: 'step' as const,
          id: 'should-not-run',
          document: { text: 'Must never execute after finish(no_work).', references: [], attachments: [] },
          input: [],
          result: { kind: 'text' as const },
          execution: { conversation: { kind: 'fresh' as const } },
        },
      ],
    };

    const firstWorker = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async (params) => {
        executedSteps.push(params.step.id);
        await params.beforeInputAdmission();
        return { kind: 'completed', result: 'unexpected' };
      },
    });

    const firstOutcome = await firstWorker.run({
      runId: 'd1-03-finish-restart-run',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(firstOutcome).toMatchObject({
      state: 'skipped',
      skippedReason: 'no_work',
      skippedSummary: 'All checks green',
    });
    expect(executedSteps).toEqual([]);

    // Simulate a worker restart before final run settlement: replay against the same durable store.
    const secondWorker = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async (params) => {
        executedSteps.push(params.step.id);
        await params.beforeInputAdmission();
        return { kind: 'completed', result: 'unexpected' };
      },
    });

    const replayedOutcome = await secondWorker.run({
      runId: 'd1-03-finish-restart-run',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(replayedOutcome).toMatchObject({
      state: 'skipped',
      skippedReason: 'no_work',
      skippedSummary: 'All checks green',
    });
    expect(executedSteps).toEqual([]);
  });

  it('D1-R6: resolves selected leaf workspace and populates prior steps context for kind: code blocks', async () => {
    const selectedDir = await realpath(await mkdtemp(join(tmpdir(), 'happier-d1-r6-workspace-')));
    try {
      const store = createInMemoryWorkflowCoordinatorStore();
      const resolveWorkspace = vi.fn(async () => ({
        ok: true as const,
        workspace: { machineId: 'machine-1', directory: selectedDir, checkoutRootPath: selectedDir },
      }));
      const coordinator = createTestWorkflowCoordinator({
        store,
        resolveWorkspace,
        executeStep: async (params) => {
          await params.beforeInputAdmission();
          return { kind: 'completed', result: 'from-prior-step' };
        },
      });

      const outcome = await coordinator.run({
        runId: 'd1-r6-workspace-steps-run',
        inputs: {},
        definition: {
          version: 1,
          inputs: [],
          defaults: { agentTarget },
          blocks: [
            {
              kind: 'code',
              id: 'fetch',
              code: 'return { outcome: "continue", recordKey: "ci-42" };',
              timeoutMs: 10_000,
              input: [],
            },
            {
              kind: 'code',
              id: 'inspect',
              code: 'return { outcome: "continue", cwd: process.cwd(), priorKey: steps.fetch?.recordKey ?? null };',
              timeoutMs: 10_000,
              input: [],
            },
          ],
          finalOutput: { kind: 'result', producer: { blockId: 'inspect', scope: { kind: 'current' } }, path: [] },
        },
        executionTarget: { kind: 'session' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      });

      expect(outcome.state).toBe('succeeded');
      expect(resolveWorkspace).toHaveBeenCalled();
      if (outcome.state === 'succeeded') {
        expect(outcome.finalOutput).toEqual({
          outcome: 'continue',
          cwd: selectedDir,
          priorKey: 'ci-42',
        });
      }
    } finally {
      await rm(selectedDir, { recursive: true, force: true });
    }
  });

  it('D1-R10: rejects kind: code output that violates its declared JSON output schema with schema_mismatch', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async () => ({ kind: 'completed', result: 'unused' }),
    });

    const outcome = await coordinator.run({
      runId: 'd1-r10-schema-mismatch-run',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'check',
            code: 'return { wrong: true };',
            timeoutMs: 10_000,
            input: [],
            output: {
              kind: 'json',
              schema: {
                type: 'object',
                required: ['mustExist'],
                additionalProperties: false,
                properties: {
                  mustExist: { type: 'string' },
                },
              },
            },
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome).toMatchObject({
      state: 'failed',
      reason: 'schema_mismatch',
    });
  });

  it('D1-R2 & D1-R8: binds canonical requester-scoped Action broker and enforces command-equivalent approval admission on kind: code', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const prepareCalls: Array<{ actionId: string; input: unknown; context: unknown }> = [];
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async () => ({ kind: 'completed', result: 'unused' }),
      action: {
        buildContext: async (ctx) => ({
          surface: 'cli',
          authority: 'account_automation',
          serverId: 'srv-1',
          workflowRunId: ctx.runId,
          workflowAuthorization: ctx.authorization,
        } as never),
        observeRun: async () => { throw new Error('unused'); },
        executor: {
          prepare: async (actionId: string, input: unknown, ctx: unknown) => {
            prepareCalls.push({ actionId, input, context: ctx });
            if (actionId === 'machines.command.run') {
              return { kind: 'ready' as const, invocation: { run: async () => ({ ok: true as const, result: {} }) } };
            }
            if (actionId === 'action.spec.search') {
              return {
                kind: 'ready' as const,
                invocation: {
                  run: async () => ({
                    ok: true as const,
                    result: { actionSpecs: [{ id: 'session.title.set', title: 'Set title' }] },
                  }),
                },
              };
            }
            return { kind: 'settled' as const, result: { ok: false as const, errorCode: 'unknown_action', error: 'unknown' } };
          },
        } as never,
      },
    });

    const allowed = await coordinator.run({
      runId: 'd1-r2-r8-allowed-run',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'check',
            code: 'const found = await happier.action.spec.search({ query: "session.title.set" }); return { outcome: "continue", firstId: found.actionSpecs[0].id };',
            timeoutMs: 10_000,
            input: [],
          },
        ],
        finalOutput: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(allowed.state).toBe('succeeded');
    if (allowed.state === 'succeeded') {
      expect(allowed.finalOutput).toEqual({ outcome: 'continue', firstId: 'session.title.set' });
    }
    expect(prepareCalls.some((c) => c.actionId === 'machines.command.run')).toBe(true);
    expect(prepareCalls.some((c) => c.actionId === 'action.spec.search')).toBe(true);

    // Denied command policy prevents Code execution before spawning the worker.
    const deniedStore = createInMemoryWorkflowCoordinatorStore();
    const deniedCoordinator = createTestWorkflowCoordinator({
      store: deniedStore,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async () => ({ kind: 'completed', result: 'unused' }),
      action: {
        buildContext: async (ctx) => ({
          surface: 'cli',
          authority: 'account_automation',
          serverId: 'srv-1',
          workflowRunId: ctx.runId,
          workflowAuthorization: ctx.authorization,
        } as never),
        observeRun: async () => { throw new Error('unused'); },
        executor: {
          prepare: async (actionId: string) => {
            if (actionId === 'machines.command.run') {
              return {
                kind: 'settled' as const,
                result: { ok: false as const, errorCode: 'policy_denied', error: 'Command execution denied by policy' },
              };
            }
            return { kind: 'ready' as const, invocation: { run: async () => ({ ok: true as const, result: {} }) } };
          },
        } as never,
      },
    });

    const denied = await deniedCoordinator.run({
      runId: 'd1-r8-denied-run',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'blocked-code',
            code: 'return { outcome: "continue" };',
            timeoutMs: 10_000,
            input: [],
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(denied).toMatchObject({
      state: 'failed',
      reason: 'policy_denied',
    });
  });

  it('D1-R1: consumes observationFingerprint via persistent checkpoint handoff (skip unchanged, bypass, revision change, uncommitted on failure)', async () => {
    const definition = {
      version: 1 as const,
      inputs: [],
      defaults: { agentTarget },
      observationFingerprint: {
        kind: 'result' as const,
        producer: { blockId: 'check', scope: { kind: 'current' as const } },
        path: ['fingerprint'],
      },
      blocks: [
        {
          kind: 'code' as const,
          id: 'check',
          code: 'return { outcome: "continue", fingerprint: "sha-abc:fail" };',
          timeoutMs: 10_000,
          input: [],
        },
        {
          kind: 'step' as const,
          id: 'repair',
          document: { text: 'Repair failure', references: [], attachments: [] },
          input: [],
          result: { kind: 'text' as const },
          execution: { conversation: { kind: 'fresh' as const } },
        },
      ],
    };

    const runWith = async (opts: {
      runId: string;
      failRepair?: boolean;
      previousObservationFingerprint?: { fingerprint: string; workflowRevision?: number };
      workflowRevision?: number;
      bypassObservationDedupe?: boolean;
    }) => {
      const store = createInMemoryWorkflowCoordinatorStore();
      const agentCalls: string[] = [];
      const coordinator = createTestWorkflowCoordinator({
        store,
        resolveWorkspace: async () => ({
          ok: true,
          workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        }),
        executeStep: async (params) => {
          agentCalls.push(params.step.id);
          await params.beforeInputAdmission();
          if (opts.failRepair) return { kind: 'failed', code: 'repair_rejected' };
          return { kind: 'completed', result: 'repaired' };
        },
      });
      const outcome = await coordinator.run({
        runId: opts.runId,
        inputs: {},
        definition,
        executionTarget: { kind: 'session' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        ...(opts.previousObservationFingerprint ? { previousObservationFingerprint: opts.previousObservationFingerprint } : {}),
        ...(opts.workflowRevision !== undefined ? { workflowRevision: opts.workflowRevision } : {}),
        ...(opts.bypassObservationDedupe ? { bypassObservationDedupe: true } : {}),
      });
      return { outcome, agentCalls };
    };

    // 1. Interrupted/failed repair does NOT commit observationFingerprint
    const failed = await runWith({ runId: 'd1-r1-failed', failRepair: true, workflowRevision: 1 });
    expect(failed.outcome.state).not.toBe('succeeded');
    expect(failed.outcome.observationFingerprint).toBeUndefined();
    expect(failed.agentCalls).toEqual(['repair']);

    // 2. Retry succeeds and emits observationFingerprint for persistent checkpoint commit
    const succeeded = await runWith({ runId: 'd1-r1-succeeded', workflowRevision: 1 });
    expect(succeeded.outcome.state).toBe('succeeded');
    expect(succeeded.outcome.observationFingerprint).toBe('sha-abc:fail');
    expect(succeeded.agentCalls).toEqual(['repair']);

    // 3. Same revision + committed fingerprint settles skipped/unchanged with 0 Agent steps
    const unchanged = await runWith({
      runId: 'd1-r1-unchanged',
      workflowRevision: 1,
      previousObservationFingerprint: { fingerprint: 'sha-abc:fail', workflowRevision: 1 },
    });
    expect(unchanged.outcome).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    expect(unchanged.agentCalls).toEqual([]);

    // 4. "Run again anyway" bypasses dedupe and runs Agent
    const bypassed = await runWith({
      runId: 'd1-r1-bypass',
      workflowRevision: 1,
      previousObservationFingerprint: { fingerprint: 'sha-abc:fail', workflowRevision: 1 },
      bypassObservationDedupe: true,
    });
    expect(bypassed.outcome.state).toBe('succeeded');
    expect(bypassed.agentCalls).toEqual(['repair']);

    // 5. New workflow revision runs Agent even for same fingerprint
    const newRev = await runWith({
      runId: 'd1-r1-rev2',
      workflowRevision: 2,
      previousObservationFingerprint: { fingerprint: 'sha-abc:fail', workflowRevision: 1 },
    });
    expect(newRev.outcome.state).toBe('succeeded');
    expect(newRev.agentCalls).toEqual(['repair']);
  });
});

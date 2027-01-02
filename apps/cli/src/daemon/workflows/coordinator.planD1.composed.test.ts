import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { Duplex, PassThrough, Writable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import {
  ActionsSettingsV1Schema, createActionExecutor, openWorkflowAcceptedSnapshotStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol';
import { decodeExecutionRunResultObservation } from '@happier-dev/protocol/execution/runs/resultContract';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { isAcceptedCommandExitCodeV1 } from '@happier-dev/protocol/workflows/stepActionsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { renameWorkflowResultField } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { sealWorkflowTriggerEventValuesV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1, type WorkflowResultContract } from '@happier-dev/protocol/workflows/workflowV1';
import { projectWorkflowBlockResultFields } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import type { WorkflowArtifactRevisionV1 } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { openSessionHolderWorkspaceChannel } from '@/subprocess/supervision/sessionHolder';
import { createHolderWorkspaceSource } from '@/workspaces/source/holderWorkspaceSource';
import { runWorkflowCodeStep } from '@/codeMode/runWorkflowCodeStep';
import { createDeferred } from '@/testkit/async/deferred';
import { buildCheckFirstSugar } from '../../../../ui/sources/components/workflows/editor/checkFirstSugar';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, WorkflowRuntimeInterruption } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator, withoutWorkflowStepRole } from './workflowCoordinator.testkit';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { bindAutomationWorkflowInputs, resolveAutomationWorkflowOccurrenceSeed } from './input';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;

describe('PLAN-D1 Daemon Coordinator Composed Wiring (finish(no_work), code step, successExitCodes)', () => {
  it.each([
    { label: 'findings', findings: [{ id: 'issue-1', revision: 'a' }], expectedState: 'succeeded', agentCalls: 1 },
    { label: 'empty', findings: [], expectedState: 'skipped', agentCalls: 0 },
  ] as const)('D1-SUGAR-SINGLE-INPUT: runs the configured Check first sample with one $label list', async ({ findings, expectedState, agentCalls }) => {
    const sugar = buildCheckFirstSugar(new Set());
    const check = sugar.blocks[0];
    if (check?.kind !== 'code') throw new Error('Expected the generated Code check');
    // Configure only the documented placeholder. An old input[0] expression must remain broken in RED.
    const configuredCheck = { ...check, code: check.code.replace('const findings = null;', 'const findings = input;'),
      input: [{ kind: 'input' as const, name: 'findings' }] };
    const definition = { version: 1, defaults: { agentTarget },
      inputs: [{ name: 'findings', valueType: 'json', required: true }],
      blocks: [configuredCheck, ...sugar.blocks.slice(1)], observationFingerprint: sugar.observationFingerprint,
    } satisfies WorkflowDefinitionV1;
    const store = createInMemoryWorkflowCoordinatorStore();
    const executedInputs: unknown[] = [];
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() } }),
      executeStep: async (params) => {
        await params.beforeInputAdmission();
        executedInputs.push(params.input.values);
        return { kind: 'completed', result: 'investigated' };
      },
    });
    const outcome = await coordinator.run({ runId: `d1-sugar-single-${expectedState}`, definition,
      inputs: { findings: [...findings] }, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' } },
    });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: expectedState,
      ...(expectedState === 'skipped' ? { skippedReason: 'no_work' } : {}) });
    expect(executedInputs).toHaveLength(agentCalls);
    expect(store.list().find(row => row.blockId === check.id)).toMatchObject({ lifecycle: 'completed',
      result: { outcome: findings.length ? 'continue' : 'no_work', fingerprint: JSON.stringify(findings) } });
  });

  it.each([
    { state: 'passed', complete: true, expected: 'skipped' },
    { state: 'failed', complete: true, expected: 'succeeded' },
    { state: 'failed', complete: false, expected: 'source_unavailable' },
  ] as const)('runs the CI gallery starter on a GitHub check ($state, complete: $complete)', async ({ state, complete, expected }) => {
    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'check-first-ci-failure')!;
    const event = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-checks-completed-v1' };
    const headSha = 'a'.repeat(40);
    const triggerEventValues = sealWorkflowTriggerEventValuesV1([starter.definition], {
      event,
      payload: { repository: { nameWithOwner: 'acme/widgets' }, checks: {
        pullRequestNumber: 42, headSha, currentHeadSha: headSha, selection: 'required',
        complete, state, passed: state === 'passed',
      } },
    });
    const conversations: unknown[] = [];
    const store = createInMemoryWorkflowCoordinatorStore();
    const definition = withoutWorkflowStepRole(
      { ...starter.definition, defaults: { ...starter.definition.defaults, agentTarget } }, 'investigate-ci',
    );
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() } }),
      executeStep: async (params) => {
        await params.beforeInputAdmission();
        conversations.push(params.input.values);
        return { kind: 'completed', result: 'investigated' };
      },
    });
    const outcome = await coordinator.run({
      runId: `d1-github-ci-${expected}`, inputs: {}, triggerEventValues,
      definition,
      executionTarget: { kind: 'session' }, authorization: { principal: { kind: 'host' } },
    });
    if (expected === 'source_unavailable') {
      expect(outcome).toMatchObject({ state: 'failed', reason: 'source_unavailable' });
      expect(conversations).toEqual([]);
    } else if (expected === 'skipped') {
      expect(outcome).toMatchObject({ state: 'skipped', skippedReason: 'no_work' });
      expect(conversations).toEqual([]);
    } else {
      expect(outcome, JSON.stringify(store.list().map(({ blockId, lifecycle, reason }) => ({ blockId, lifecycle, reason })))).toMatchObject({ state: 'succeeded' });
      expect(conversations).toHaveLength(1);
      expect(JSON.stringify(conversations[0])).toContain('acme/widgets');
      expect(JSON.stringify(conversations[0])).toContain(headSha);
    }
    expect(starter.eventSeed?.eventRef).toEqual(event);
  });

  it.each<{
    starterKey: string;
    inputName: string;
    idField: string;
    agentId: string;
    first: JsonValue;
    changed: JsonValue;
    reordered?: JsonValue;
  }>([
    { starterKey: 'check-first-dependency-advisory', inputName: 'advisories', idField: 'id', agentId: 'assess-advisories',
      first: { package: 'demo', cve: 'CVE-2025-1111', severity: 'high' },
      reordered: { severity: 'high', cve: 'CVE-2025-1111', package: 'demo' },
      changed: { package: 'demo', cve: 'CVE-2025-2222', severity: 'high' } },
    { starterKey: 'check-first-flaky-test-evidence', inputName: 'flakes', idField: 'name', agentId: 'collect-flake-evidence',
      first: { history: [{ job: 'unit', result: 'failed' }, { job: 'unit', result: 'passed' }] },
      reordered: { history: [{ result: 'failed', job: 'unit' }, { result: 'passed', job: 'unit' }] },
      changed: { history: [{ job: 'unit', result: 'passed' }, { job: 'unit', result: 'failed' }] } },
    { starterKey: 'check-first-flaky-test-evidence', inputName: 'flakes', idField: 'name', agentId: 'collect-flake-evidence',
      first: { name: 'renders cart', testId: 'shop/cart' }, changed: { name: 'renders cart', testId: 'admin/cart' } },
  ])('does not skip changed supplied subjects for $starterKey', async ({ starterKey, inputName, idField, agentId, first, reordered, changed }) => {
    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === starterKey);
    if (!starter) throw new Error(`Missing starter ${starterKey}`);
    const definition = withoutWorkflowStepRole(
      { ...starter.definition, defaults: { ...starter.definition.defaults, agentTarget } }, agentId,
    );
    const workflowRevision = { headerVersion: 1, bodyVersion: 1 };
    const handoffs: string[] = [];
    let lastFingerprint: JsonValue | undefined;
    const runOccurrence = async (runId: number, subjects: JsonValue[]) => {
      const inputs = { [inputName]: subjects };
      const coordinator = createTestWorkflowCoordinator({
        store: createInMemoryWorkflowCoordinatorStore(),
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: process.cwd() } }),
        executeStep: async ({ step, beforeInputAdmission }) => {
          await beforeInputAdmission();
          handoffs.push(step.id);
          return { kind: 'completed', result: 'investigated' };
        },
      });
      const outcome = await coordinator.run({
        runId: `${starterKey}-${runId}`, definition, inputs, workflowRevision, executionTarget: { kind: 'session' },
        authorization: { principal: { kind: 'host' } },
        // Simulate the latest successful reservation for this Workflow revision.
        reserveObservation: async fingerprint => fingerprint !== lastFingerprint,
      });
      if (outcome.state === 'succeeded') lastFingerprint = outcome.observationFingerprint;
      return outcome;
    };

    const named = (...subjects: string[]) => subjects.map(subject => ({ [idField]: subject }));
    await expect(runOccurrence(1000, named('alpha,beta'))).resolves.toMatchObject({ state: 'succeeded' });
    await expect(runOccurrence(2000, named('alpha', 'beta'))).resolves.toMatchObject({ state: 'succeeded' });
    await expect(runOccurrence(3000, named('beta', 'alpha'))).resolves.toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    await expect(runOccurrence(4000, [first])).resolves.toMatchObject({ state: 'succeeded' });
    await expect(runOccurrence(5000, [first])).resolves.toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    if (reordered !== undefined) {
      await expect(runOccurrence(5500, [reordered])).resolves.toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    }
    await expect(runOccurrence(6000, [changed])).resolves.toMatchObject({ state: 'succeeded' });
    await expect(runOccurrence(7000, [changed])).resolves.toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    await expect(runOccurrence(8000, [])).resolves.toMatchObject({ state: 'skipped', skippedReason: 'no_work' });
    if (reordered !== undefined) {
      await expect(runOccurrence(8100, [{ ...named('stable')[0], details: first }])).resolves.toMatchObject({ state: 'succeeded' });
      await expect(runOccurrence(8500, [{ ...named('stable')[0], details: changed }])).resolves.toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    }
    expect(handoffs).toEqual(Array(reordered === undefined ? 4 : 5).fill(agentId));
  });

  it('investigates the same pull request when a person runs an unchanged CI event again anyway', async () => {
    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'check-first-ci-failure');
    if (!starter?.eventSeed) throw new Error('Expected the CI gallery starter');
    const definition = withoutWorkflowStepRole(
      { ...starter.definition, defaults: { ...starter.definition.defaults, agentTarget } }, 'investigate-ci',
    );
    const workspace = { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() };
    const headSha = 'a'.repeat(40);
    const materialization = {
      definition,
      context: { source: { kind: 'inline' as const }, inputs: {}, machineId: workspace.machineId,
        executionTarget: { kind: 'session' as const }, workspaceTarget: { project: workspace },
        authorization: { principal: { kind: 'host' as const } } },
      effects: { resolveTargetAvailability: async () => true },
    };
    const original = await materializeWorkflowAcceptedSnapshotV1({ ...materialization, admission: {
      kind: 'trigger', workDepth: 0, admitLeaf: async () => ({ ok: true, stamped: { workDepth: 0 } }),
      eventOccurrence: { event: starter.eventSeed.eventRef,
        payload: { repository: { nameWithOwner: 'acme/widgets' }, checks: {
          pullRequestNumber: 42, headSha, currentHeadSha: headSha, selection: 'required', complete: true, state: 'failed',
        } } },
    } });
    if (!original.ok) throw new Error(JSON.stringify(original.error));
    const conversations: unknown[] = [];
    const run = (input: Parameters<ReturnType<typeof createTestWorkflowCoordinator>['run']>[0]) =>
      createTestWorkflowCoordinator({
        store: createInMemoryWorkflowCoordinatorStore(),
        resolveWorkspace: async () => ({ ok: true, workspace }),
        executeStep: async ({ input, beforeInputAdmission }) => {
          await beforeInputAdmission();
          conversations.push(input.values);
          return { kind: 'completed', result: 'investigated' };
        },
      }).run(input);
    const first = await run({ ...original.snapshot, runId: 'ci-first' });
    const previousFingerprint = JSON.stringify(['acme/widgets', 42, headSha, 'required', 'failed']);
    expect(first, JSON.stringify(first)).toMatchObject({ state: 'succeeded', observationFingerprint: previousFingerprint });
    const skipped = await run({ ...original.snapshot, runId: 'ci-unchanged',
      previousObservationFingerprint: { fingerprint: previousFingerprint } });
    expect(skipped).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    expect(conversations).toHaveLength(1);

    const rerun = await materializeWorkflowAcceptedSnapshotV1({ ...materialization, admission: { kind: 'user' },
      replay: { snapshot: original.snapshot } });
    if (!rerun.ok) throw new Error(JSON.stringify(rerun.error));
    await expect(run({ ...rerun.snapshot, runId: 'ci-run-again' })).resolves.toMatchObject({ state: 'succeeded' });
    expect(conversations).toHaveLength(2);
    expect(conversations[1]).toEqual(conversations[0]);
    expect(conversations[1]).toEqual([JSON.stringify({ repository: 'acme/widgets', pullRequestNumber: 42,
      headSha, selection: 'required' })]);
  });

  it.each([true, false])('settles the selected arm of an engine-less scheduled run (healthy = %s)', async (healthy) => {
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const definition = {
      version: 1,
      inputs: [{ name: 'healthy', valueType: 'boolean', required: true }],
      defaults: {},
      blocks: [{
        kind: 'if', id: 'check', when: { kind: 'compare', operator: 'eq',
          left: { kind: 'input', name: 'healthy' }, right: { kind: 'literal', value: true } },
        then: [{ kind: 'finish', id: 'clear', outcome: 'no_work' }],
        otherwise: [{ kind: 'step', id: 'investigate', execution: { roleId: 'scout', conversation: { kind: 'fresh' } },
          document: { text: 'Investigate the deployment.', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
      }],
    } satisfies WorkflowDefinitionV1;
    const admission = { definition,
      context: { source: { kind: 'inline' as const }, inputs: { healthy }, machineId: workspace.machineId,
        executionTarget: { kind: 'session' as const }, workspaceTarget: { project: workspace }, authorization: { principal: { kind: 'host' as const } } },
      admission: { kind: 'trigger' as const, workDepth: 0, admitLeaf: async () => { throw new Error('No engine can be admitted'); } },
      effects: { resolveTargetAvailability: async () => true },
    };
    const accepted = await materializeWorkflowAcceptedSnapshotV1(admission);
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, snapshot: { requiresMachineStartCapacity: false } });
    if (!accepted.ok) return;
    const replay = await materializeWorkflowAcceptedSnapshotV1({ ...admission, replay: { snapshot: accepted.snapshot },
      effects: { ...admission.effects, readRoleSelection: async () => { throw new Error('Replay must consume the frozen refusal'); } },
    });
    expect(replay).toMatchObject({ ok: true, snapshot: { materializedLeaves: accepted.snapshot.materializedLeaves } });
    if (!replay.ok) return;
    const coordinator = createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('No engine can start'); },
    });
    const run = await coordinator.run({ ...replay.snapshot, runId: `d1-scheduled-check-${healthy}` });
    expect(run).toMatchObject(healthy ? { state: 'skipped', skippedReason: 'no_work' }
      : { state: 'failed', reason: 'engine_unavailable' });
  });

  it('accepts command exit code 1 only when successExitCodes opts in', () => {
    expect(isAcceptedCommandExitCodeV1(0)).toBe(true);
    expect(isAcceptedCommandExitCodeV1(1)).toBe(false);
    expect(isAcceptedCommandExitCodeV1(1, [0, 1])).toBe(true);
    expect(isAcceptedCommandExitCodeV1(2, [0, 1])).toBe(false);
  });

  it('gives Code admitted Event values by qualified path even when another block demands a value first', async () => {
    const event = { pluginId: 'happier.test.workflow-events', localId: 'checks-completed' };
    const workspace = { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() };
    const definition = {
      version: 1,
      defaults: {},
      inputs: [],
      blocks: [
        { kind: 'if', id: 'earlier-branch', when: { kind: 'compare', operator: 'eq',
          left: { kind: 'trigger_event', event, path: ['branch'] }, right: { kind: 'literal', value: 'requires-follow-up' } },
        then: [{ kind: 'finish', id: 'early-end', outcome: 'no_work' }], otherwise: [] },
        { kind: 'code', id: 'check', name: 'Inspect the admitted check',
          input: [{ kind: 'trigger_event', event, path: ['check', 'state'] }, { kind: 'trigger_event', event, path: ['head'] }],
          code: `
            const readValue = (path) => trigger.values.find((item) => JSON.stringify(item.path) === JSON.stringify(path))?.value;
            return { event: trigger.event, state: readValue(['check', 'state']), head: readValue(['head']),
              leaked: readValue(['unselected']) ?? null, original: { path: trigger.path, value: trigger.value } };
          ` },
      ],
      finalOutput: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
    } satisfies WorkflowDefinitionV1;
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: workspace }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'trigger', workDepth: 0,
        eventOccurrence: { event, payload: { branch: 'ordinary', check: { state: 'failed' }, head: 'head-2', unselected: 'keep-sealed-out' } },
        admitLeaf: async () => ({ ok: true, stamped: { workDepth: 0 } }) },
      effects: { resolveTargetAvailability: async () => true },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('No Agent step expected'); } });
    const outcome = await coordinator.run({ ...accepted.snapshot, runId: 'd1-code-qualified-trigger' });
    expect(outcome).toMatchObject({ state: 'succeeded',
      finalOutput: { event, state: 'failed', head: 'head-2', leaked: null, original: { path: ['branch'], value: 'ordinary' } } });
  });

  it.each([
    { source: 'recorded', field: 'state', expected: 'failed' },
    { source: 'recorded', field: 'renamed', expected: undefined },
    { source: 'direct', field: 'state', expected: undefined },
  ])('runs a repository Code Test with $source Event input $field', async ({ source, field, expected }) => {
    const event = { pluginId: 'happier.test.workflow-events', localId: 'checks-completed' };
    const workspace = { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() };
    const accountId = 'account-1';
    const sourceRunId = 'c0fa0b0a-71e2-46cd-8489-b86d081a4773';
    const runId = 'a0626160-172d-49b2-8b05-2a5489ab37f9';
    const references = [['state'], ['obsolete']].map(path => ({ kind: 'trigger_event' as const, event, path }));
    const code = { kind: 'code' as const, id: 'check', input: references, code: 'return { input, event: trigger.event, values: trigger.values };' };
    const definition = { version: 1, defaults: {}, inputs: [], blocks: [code],
      finalOutput: { kind: 'result', producer: { blockId: code.id, scope: { kind: 'current' } }, path: [] },
    } satisfies WorkflowDefinitionV1;
    const original = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'repo', workflow: 'repo:.happier/workflows/test-with-event.yaml', digest: 'a'.repeat(64) },
        inputs: {}, machineId: workspace.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: workspace }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'trigger', workDepth: 0, eventOccurrence: { event, payload: { state: 'failed', obsolete: 'omit' } },
        admitLeaf: async () => ({ ok: true, stamped: { workDepth: 0 } }) },
      effects: { resolveTargetAvailability: async () => true },
    });
    if (!original.ok) throw new Error(JSON.stringify(original.error));
    const binding = { v: 1, purpose: 'accepted_snapshot', accountId } as const;
    const origin = { kind: 'direct' } as const;
    const sourceRun = createWorkflowRunStorageTestkit({ runId: sourceRunId, machineId: workspace.machineId, accountId, origin,
      state: 'succeeded', acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { ...binding, runId: sourceRunId }, acceptedSnapshot: original.snapshot,
      })) });
    const destination = createWorkflowRunStorageTestkit({ runId, machineId: workspace.machineId, accountId, origin });
    const owner = createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => accountId,
      storage: { execute: (operation, options) => (operation.runId === sourceRunId ? sourceRun : destination).execute(operation, options) },
      definitions: { get: async () => { throw new Error('Expected an inline draft'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      normalizeAbsolutePath: path => path,
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: workspace } }),
      randomBytes: () => { throw new Error('Plain Runs do not need a data key'); },
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const edited = { ...definition, blocks: [{ ...code, input: [{ kind: 'trigger_event' as const, event, path: [field] }] }] };
    await expect(owner.execute({ actionId: 'workflow.run.start',
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace } },
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: edited,
        testStep: { fromOccurrencePath: { blockId: code.id, scope: [] },
          ...(source === 'recorded' ? { eventSourceRunId: sourceRunId } : {}) } } }),
    })).resolves.toMatchObject({ admission: 'created' });
    const envelope = destination.acceptedEnvelope();
    if (!envelope) throw new Error('Expected the admitted Test');
    const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { ...binding, runId }, envelope: parseWorkflowStoredContentEnvelopeV1(envelope),
    });
    if (accepted.kind !== 'available') throw new Error('Expected to open the admitted Test');
    const values = expected === undefined ? [] : [{ event, path: [field], value: expected }];
    expect(accepted.content.triggerEventValues ?? []).toEqual(values);
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('No Agent step expected'); } });
    const outcome = await coordinator.run({ ...accepted.content, runId });
    if (expected === undefined) {
      expect(outcome).toMatchObject({ state: 'failed', reason: 'workflow_test_event_value_missing' });
      expect(store.list().find(row => row.blockId === code.id)).toMatchObject({
        lifecycle: 'failed', reason: 'workflow_test_event_value_missing',
      });
    } else {
      expect(outcome).toMatchObject({ state: 'succeeded' });
      expect(store.list().find(row => row.blockId === code.id)?.result).toEqual({ input: expected, event, values });
    }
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

  it.each([true, false])('uses an exact agent turn witness before a quiet settlement (observed = %s)', async (observed) => {
    const coordinator = createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
      executeStep: async (params) => {
        await params.beforeInputAdmission();
        if (observed) {
          params.onAgentTurnStarted?.('session-1', 'turn-1');
          params.onAgentTurnStarted?.('session-1', 'turn-1');
        }
        return { kind: 'completed', result: 'checked' };
      },
    });
    const run = await coordinator.run({
      runId: 'd1-observed-agent-then-finish', observesRunFromStart: true, inputs: {}, executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      definition: { version: 1, inputs: [], defaults: { agentTarget }, blocks: [
        { kind: 'step', id: 'check', document: { text: 'Check pending changes', references: [], attachments: [] },
          input: [], result: { kind: 'text' }, execution: { conversation: { kind: 'fresh' } } },
        { kind: 'finish', id: 'finish', outcome: 'no_work' },
      ] },
    });
    expect(run).toMatchObject({ state: 'skipped', skippedReason: 'no_work' });
    if (observed) expect(run).toHaveProperty('observedAgentTurns', 1);
    else expect(run).not.toHaveProperty('observedAgentTurns');
  });

  it('gives nested Code only earlier sibling results and does not read later slots', async () => {
    const persisted = createInMemoryWorkflowCoordinatorStore();
    const readBlocks: string[] = [];
    let nestedOutput: unknown;
    const coordinator = createTestWorkflowCoordinator({
      store: { ...persisted, readCurrent: (address) => {
        readBlocks.push(address.blockId);
        return persisted.readCurrent(address);
      } },
      onInvocationSettled: async ({ invocation }) => {
        if (invocation.blockId !== 'inspect') return;
        nestedOutput = invocation.result;
        expect(readBlocks).not.toContain('outer-later');
        expect(readBlocks).not.toContain('middle-later');
        expect(readBlocks).not.toContain('inner-later');
      },
      resolveWorkspace: async () => ({
        ok: true, workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async () => ({ kind: 'completed', result: 'unused' }),
    });
    const value = (id: string) => ({
      kind: 'code' as const, id, code: 'return { value: ' + JSON.stringify(id) + ' };', input: [],
    });
    const definition = {
      version: 1, inputs: [], defaults: { agentTarget },
      blocks: [
        value('outer-earlier'),
        { kind: 'group', id: 'outer-group', body: [
          value('middle-earlier'),
          { kind: 'group', id: 'inner-group', body: [
            value('inner-earlier'),
            { kind: 'code', id: 'inspect', code: 'return { visible: steps };', input: [] },
            value('inner-later'),
          ] },
          value('middle-later'),
        ] },
        value('outer-later'),
      ],
    } satisfies WorkflowDefinitionV1;
    await expect(coordinator.run({
      runId: 'nested-code-slots', definition, inputs: {}, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' } },
    })).resolves.toMatchObject({ state: 'succeeded' });
    expect(nestedOutput).toEqual({ visible: {
      'outer-earlier': { value: 'outer-earlier' },
      'middle-earlier': { value: 'middle-earlier' },
      'inner-earlier': { value: 'inner-earlier' },
    } });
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
      observesRunFromStart: true,
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(firstOutcome).toMatchObject({
      state: 'skipped',
      skippedReason: 'no_work',
      skippedSummary: 'All checks green',
      observedAgentTurns: 0,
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
    expect(replayedOutcome).not.toHaveProperty('observedAgentTurns');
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

  it('N2-F4: starts prior Code result reads across frames before either settles', async () => {
    const persisted = createInMemoryWorkflowCoordinatorStore();
    const firstRead = Promise.withResolvers<void>();
    const releaseReads = Promise.withResolvers<void>();
    const reads: string[] = [];
    let inspectWorkspaceResolved = false;
    const coordinator = createTestWorkflowCoordinator({
      store: {
        ...persisted,
        readCurrent: async (address) => {
          if (inspectWorkspaceResolved && (address.blockId === 'inner-step' || address.blockId === 'outer-step')) {
            reads.push(address.blockId);
            firstRead.resolve();
            await releaseReads.promise;
          }
          return persisted.readCurrent(address);
        },
      },
      resolveWorkspace: async ({ step }) => {
        if (step.id === 'inspect') inspectWorkspaceResolved = true;
        return {
          ok: true,
          workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        };
      },
      executeStep: async (params) => {
        await params.beforeInputAdmission();
        return { kind: 'completed', result: `result:${params.step.id}` };
      },
    });
    const priorStep = (id: string) => ({
      id, kind: 'step' as const, execution: { conversation: { kind: 'fresh' as const } },
      document: { text: 'Read one result.', references: [], attachments: [] },
      input: [], result: { kind: 'text' as const },
    });
    const running = coordinator.run({
      runId: 'n2-f4-code-result-reads',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          priorStep('outer-step'),
          { kind: 'group', id: 'group', body: [
            priorStep('inner-step'),
            { kind: 'code', id: 'inspect', timeoutMs: 10_000, input: [],
              code: 'return { outcome: "continue", entries: Object.entries(steps) };' },
          ] },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' } },
    });
    let readsBeforeSettlement: string[];
    try {
      await Promise.race([firstRead.promise, running]);
      await setImmediate();
      readsBeforeSettlement = [...reads].sort();
    } finally {
      releaseReads.resolve();
    }

    expect(await running).toMatchObject({ state: 'succeeded' });
    expect(persisted.list().find(row => row.blockId === 'inspect')?.result).toEqual({
      outcome: 'continue',
      entries: [['inner-step', 'result:inner-step'], ['outer-step', 'result:outer-step']],
    });
    expect(readsBeforeSettlement).toEqual(['inner-step', 'outer-step']);
  });

  const decisionOutput = { kind: 'decision', decisions: ['continue', 'stop'] } satisfies WorkflowResultContract;

  it.each([
    { decision: 'continue', state: 'succeeded' },
    { decision: 'stop', state: 'skipped' },
  ] as const)('branches on the declared Code decision $decision', async ({ decision, state }) => {
    const code = { kind: 'code', id: 'check', code: 'return ' + JSON.stringify({ decision, reason: 'checked' }),
      timeoutMs: 10_000, input: [], output: decisionOutput } satisfies WorkflowDefinitionV1['blocks'][number];
    const projection = projectWorkflowBlockResultFields(code);
    const decisionPath = projection?.kind === 'fields' ? projection.fields.find(field => field.name === 'decision')?.path ?? [] : [];
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, inputs: [], defaults: {},
      blocks: [code, { kind: 'if', id: 'route', when: { kind: 'compare', operator: 'eq',
        left: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: decisionPath },
        right: { kind: 'literal', value: 'stop' },
      }, then: [{ kind: 'finish', id: 'finish', outcome: 'no_work' }], otherwise: [] }],
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() } }),
      executeStep: async () => { throw new Error('No Agent step in this workflow'); },
    });

    const outcome = await coordinator.run({ runId: 'declared-code-decision', definition, inputs: {},
      executionTarget: { kind: 'session' }, authorization: { principal: { kind: 'host' } } });

    expect(outcome).toMatchObject({ state, ...(state === 'skipped' ? { skippedReason: 'no_work' } : {}) });
    expect(store.list().find(row => row.blockId === 'check')?.result).toEqual({ decision, reason: 'checked' });
  });

  it('compares a whole Code decision with a word by what it decided', async () => {
    const saved = WorkflowDefinitionV1Schema.parse({
      version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'code', id: 'check', code: 'return { decision: "stop" };', input: [], output: decisionOutput },
        { kind: 'if', id: 'route', when: { kind: 'compare', operator: 'eq',
          left: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
          right: { kind: 'literal', value: 'stop' },
        }, then: [{ kind: 'finish', id: 'finish', outcome: 'no_work' }], otherwise: [] }],
    });

    expect(validateWorkflowDefinition(saved).issues).toEqual([]);

    const coordinator = createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() } }),
      executeStep: async () => { throw new Error('No Agent step in this workflow'); },
    });
    await expect(coordinator.run({ runId: 'saved-code-comparison', definition: saved, inputs: {},
      executionTarget: { kind: 'session' }, authorization: { principal: { kind: 'host' } } }))
      .resolves.toMatchObject({ state: 'skipped' });
  });

  const jsonOutput = {
    kind: 'json',
    schema: {
      type: 'object',
      required: ['mustExist'],
      additionalProperties: false,
      properties: { mustExist: { type: 'string' } },
    },
  } satisfies WorkflowResultContract;

  it.each([
    { name: 'allowed decision', code: 'return { decision: "continue" };', output: decisionOutput, result: { decision: 'continue' } },
    { name: 'unexpected decision', code: 'return { decision: "unexpected" };', output: decisionOutput, reason: 'schema_mismatch' },
    { name: 'missing decision', code: 'return {};', output: decisionOutput, reason: 'schema_mismatch' },
    { name: 'legacy Text declaration with object output', code: 'return { mustExist: "value" };', output: { kind: 'text' }, result: { mustExist: 'value' } },
    { name: 'Text with JSON contract', code: 'return "value";', output: jsonOutput, reason: 'invalid_code_step_output' },
    { name: 'matching JSON object', code: 'return { mustExist: "value" };', output: jsonOutput, result: { mustExist: 'value' } },
    { name: 'mismatched JSON object', code: 'return { wrong: true };', output: jsonOutput, reason: 'schema_mismatch' },
  ] as ReadonlyArray<{ name: string; code: string; output: WorkflowResultContract; result?: JsonValue; reason?: string }>)(
    'handles the imported Code output contract for $name',
    async ({ code, output, result, reason }) => {
      const store = createInMemoryWorkflowCoordinatorStore();
      const coordinator = createTestWorkflowCoordinator({
        store,
        resolveWorkspace: async () => ({
          ok: true,
          workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        }),
        executeStep: async () => ({ kind: 'completed', result: 'unused' }),
      });

      const definition = WorkflowDefinitionV1Schema.parse(JSON.parse(JSON.stringify({
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [{ kind: 'code', id: 'check', code, timeoutMs: 10_000, input: [], output }],
      })));
      const outcome = await coordinator.run({
        runId: 'code-output-contract',
        inputs: {},
        definition,
        executionTarget: { kind: 'session' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      });

      const check = store.list().find(row => row.blockId === 'check');
      if (reason) {
        expect(outcome).toMatchObject({ state: 'failed', reason });
        expect(check).toMatchObject({ lifecycle: 'failed', reason });
        expect(check?.result).toBeUndefined();
      } else {
        expect(outcome).toMatchObject({ state: 'succeeded' });
        expect(check).toMatchObject({ lifecycle: 'completed', result });
      }
    },
  );

  it('D1-R2 & D1-R8: admits the Code step once, runs its calls through the requester-scoped Action broker and waits for the last nested approval', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const prepareCalls: Array<{ actionId: string; input: unknown; context: Record<string, unknown> }> = [];
    const observedApprovals: Array<{ artifactId: string; actionRequestId: string; actionId?: string; lifecycleWhileWaiting?: string }> = [];
    const waitForNewWorkAdmission = vi.fn(async () => undefined);
    const approveFirst = createDeferred();
    const approveSecond = createDeferred();
    const bothWaiting = createDeferred();
    const firstCallReturned = createDeferred();
    const codeBudgetMs = 10_000;
    let secondApprovalSignal: AbortSignal | undefined;
    const coordinator = createTestWorkflowCoordinator({
      store,
      waitForNewWorkAdmission,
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
        observeApproval: async ({ artifactId, actionRequestId, actionId, signal }) => {
          const current = store.list().find((row) => row.blockId === 'check');
          observedApprovals.push({ artifactId, actionRequestId, actionId, lifecycleWhileWaiting: current?.lifecycle });
          if (observedApprovals.length === 2) bothWaiting.resolve();
          const first = artifactId === 'first-title';
          if (!first) secondApprovalSignal = signal;
          await (first ? approveFirst.promise : approveSecond.promise);
          return { ok: true, result: { updated: true, title: first ? 'First title' : 'Second title' } };
        },
        executor: {
          prepare: async (actionId: string, input: unknown, ctx: Record<string, unknown>) => {
            prepareCalls.push({ actionId, input, context: ctx });
            if (actionId === 'machines.command.run') {
              return { kind: 'ready' as const, invocation: { run: async () => { throw new Error('The admission is never run as a command'); } } };
            }
            if (actionId === 'action.spec.search') {
              firstCallReturned.resolve();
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
            if (actionId === 'session.title.set') {
              return {
                kind: 'settled' as const,
                result: {
                  ok: true as const,
                  result: {
                    kind: 'approval_request_created',
                    artifactId: (input as { sessionId: string }).sessionId,
                    actionId: 'session.title.set',
                  },
                },
              };
            }
            return { kind: 'settled' as const, result: { ok: false as const, errorCode: 'unknown_action', error: 'unknown' } };
          },
        } as never,
      },
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const running = coordinator.run({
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
            code: [
              'const first = happier.session.title.set({ sessionId: "first-title", title: "First title" });',
              'const second = happier.session.title.set({ sessionId: "second-title", title: "Second title" });',
              'const titled = await first;',
              'const found = await happier.action.spec.search({ query: "session.title.set" });',
              'return { outcome: "continue", firstId: found.actionSpecs[0].id, titled, second: await second };',
            ].join('\n'),
            timeoutMs: codeBudgetMs,
            input: [],
          },
        ],
        finalOutput: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    try {
      expect(await Promise.race([bothWaiting.promise.then(() => 'waiting'), running])).toBe('waiting');
      expect(store.list().find(row => row.blockId === 'check')?.lifecycle).toBe('waiting_for_approval');
      approveFirst.resolve();
      expect(await Promise.race([firstCallReturned.promise.then(() => 'returned'), running])).toBe('returned');
      expect(store.list().find(row => row.blockId === 'check')?.lifecycle).toBe('waiting_for_approval');
      await vi.advanceTimersByTimeAsync(codeBudgetMs + 1);
      expect(secondApprovalSignal?.aborted).toBe(false);
      expect(store.list().find(row => row.blockId === 'check')?.lifecycle).toBe('waiting_for_approval');
    } finally {
      vi.useRealTimers();
      approveFirst.resolve();
      approveSecond.resolve();
      await running;
    }

    const allowed = await running;
    expect(allowed.state, allowed.reason).toBe('succeeded');
    if (allowed.state === 'succeeded') {
      expect(allowed.finalOutput).toEqual({
        outcome: 'continue',
        firstId: 'session.title.set',
        titled: { updated: true, title: 'First title' },
        second: { updated: true, title: 'Second title' },
      });
    }
    expect(waitForNewWorkAdmission).toHaveBeenCalledTimes(1);
    expect(prepareCalls.map((c) => c.actionId)).toEqual(['machines.command.run', 'session.title.set', 'session.title.set', 'action.spec.search']);
    expect(observedApprovals).toEqual(['first-title', 'second-title'].map((artifactId, index) => ({
      artifactId,
      actionId: 'session.title.set',
      lifecycleWhileWaiting: 'waiting_for_approval',
      actionRequestId: prepareCalls[index + 1]!.context.actionRequestId,
    })));

    // Denied nested approval propagates typed refusal instead of resolving approval_required.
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
        observeApproval: async () => ({
          ok: false,
          errorCode: 'approval_denied',
          error: 'Approval denied by user',
        }),
        executor: {
          prepare: async (actionId: string) => {
            if (actionId === 'session.title.set') {
              return {
                kind: 'settled' as const,
                result: {
                  ok: true as const,
                  result: {
                    kind: 'approval_request_created',
                    artifactId: 'approval-art-denied',
                    actionId: 'session.title.set',
                  },
                },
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
            code: 'await happier.session.title.set({ sessionId: "s-1", title: "Nope" }); return { outcome: "continue" };',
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
      reason: 'approval_denied',
    });
  });

  it('P0-1: routes code step mcp.* calls through real ActionExecutor tools.call and unwraps success and refusal payloads', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const mcpCalls: Array<{ source: string; tool: string; args: unknown }> = [];
    const realExecutor = createActionExecutor({
      sessionToolsCall: async (args) => {
        mcpCalls.push({ source: args.source, tool: args.tool, args: args.args });
        if (args.tool === 'delete_issue') {
          return { ok: false, errorCode: 'policy_denied' };
        }
        return { ok: true, result: { issues: [{ id: 'LIN-1', title: 'Fix tools.call' }] } };
      },
    });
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
          // The Code step's own Ask has its cases below; this one is about its tool calls.
          actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['cli'] } }),
        } as never),
        observeRun: async () => { throw new Error('unused'); },
        executor: realExecutor,
      },
    });

    const outcome = await coordinator.run({
      runId: 'p0-1-mcp-tools-call-run',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'check-mcp',
            code: [
              'const listed = await mcp.linear.search_issues({ query: "tools.call" });',
              'let deniedCode = null;',
              'try {',
              '  await mcp.linear.delete_issue({ id: "LIN-1" });',
              '} catch (err) {',
              '  deniedCode = err && typeof err === "object" && "code" in err ? err.code : String(err);',
              '}',
              'return { outcome: "continue", issues: listed.issues, deniedCode };',
            ].join('\n'),
            timeoutMs: 10_000,
            input: [],
          },
        ],
        finalOutput: { kind: 'result', producer: { blockId: 'check-mcp', scope: { kind: 'current' } }, path: [] },
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome.state, outcome.reason).toBe('succeeded');
    if (outcome.state === 'succeeded') {
      expect(outcome.finalOutput).toEqual({
        outcome: 'continue',
        issues: [{ id: 'LIN-1', title: 'Fix tools.call' }],
        deniedCode: 'policy_denied',
      });
    }
    expect(mcpCalls).toEqual([
      { source: 'linear', tool: 'search_issues', args: { query: 'tools.call' } },
      { source: 'linear', tool: 'delete_issue', args: { id: 'LIN-1' } },
    ]);
  });

  it('settles a Code invocation when its placed workspace disconnects during the runtime probe', async () => {
    const incoming = new PassThrough();
    const probe = Promise.withResolvers<string[]>();
    const outgoing = new Writable({
      write(frame: Buffer, _encoding, done) {
        const request = JSON.parse(frame.subarray(5).toString());
        probe.resolve(request.argv);
        done();
      },
    });
    const channel = Duplex.from({ readable: incoming, writable: outgoing });
    const source = createHolderWorkspaceSource({
      id: 'target:code', rootPath: process.cwd(),
      holder: openSessionHolderWorkspaceChannel(channel), helperPath: '/holder/helper',
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const createCoordinator = (workspaceSource: NonNullable<Parameters<typeof createTestWorkflowCoordinator>[0]['codeModeWorkspaceSource']>) =>
      createTestWorkflowCoordinator({
        store, codeModePlacement: 'sandbox', codeModeWorkspaceSource: workspaceSource,
        resolveWorkspace: async () => ({
          ok: true, workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        }),
        executeStep: async () => ({ kind: 'completed', result: 'unused' }),
      });
    const input = {
      runId: 'sandbox-code-probe', inputs: {}, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' } },
      definition: {
        version: 1, inputs: [], defaults: { agentTarget },
        blocks: [{ kind: 'code', id: 'check', input: [], code: 'return { checked: true };' }],
      },
    } satisfies Parameters<ReturnType<typeof createCoordinator>['run']>[0];
    const running = createCoordinator(source).run(input);
    try {
      expect(await Promise.race([probe.promise, running])).toEqual(['/bin/sh', '-c', expect.any(String)]);
      expect(store.list().find(row => row.blockId === 'check')?.lifecycle).toBe('running');
      channel.destroy(Object.assign(new Error('connection lost'), { rpcErrorCode: 'provider_unavailable' }));

      await expect(running).resolves.toMatchObject({ state: 'interrupted', reason: 'provider_unavailable' });
      const failed = store.readCurrent({ runId: input.runId, blockId: 'check', scope: [], memberOrdinal: '0' });
      expect(failed).toMatchObject({
        lifecycle: 'failed', reason: 'provider_unavailable', reasonMessage: 'The server this folder is on can’t be reached',
        failureCause: { phase: 'workflow.code.runtime_probe', errorCode: 'provider_unavailable' },
      });
      if (!failed) throw new Error('Expected the failed Code invocation');
      const retry = await store.admitReplacement({ kind: 'retry', prior: failed, recordId: 'check-retry' });
      const restored = createCoordinator({
        kind: 'target',
        resolveJavaScriptRuntime: async () => process.execPath,
        spawn: request => {
          const child = spawn(request.command, [...request.args], { cwd: request.cwd, env: request.env, stdio: 'pipe' });
          return Object.assign(child, { terminateTree: async () => { child.kill(); } });
        },
      });
      await expect(restored.run(input)).resolves.toMatchObject({ state: 'succeeded' });
      expect(store.read(retry.key)).toMatchObject({
        lifecycle: 'completed', previousAttemptRecordId: failed.recordId, result: { checked: true },
      });
    } finally {
      channel.destroy();
      await running.catch(() => undefined);
    }
  });

  it.each(['starting', 'registered'] as const)('keeps the workspace reason after a successful probe, with the Code worker %s', async (stage) => {
    const incoming = new PassThrough();
    const reachedWorker = Promise.withResolvers<string>();
    const frame = (kind: string, payload: Buffer) => {
      const header = Buffer.alloc(5);
      header.write(kind);
      header.writeUInt32BE(payload.length, 1);
      incoming.write(Buffer.concat([header, payload]));
    };
    const streamFrame = (kind: string, sequence: number, data: string) => {
      const prefix = Buffer.alloc(12);
      prefix.writeBigUInt64BE(BigInt(sequence));
      prefix.writeUInt32BE(1, 8);
      frame(kind, Buffer.concat([prefix, Buffer.from(data)]));
    };
    const outgoing = new Writable({
      write(bytes: Buffer, _encoding, done) {
        const kind = String.fromCharCode(bytes[0]!);
        if (kind === 'q') {
          const { id, argv } = JSON.parse(bytes.subarray(5).toString());
          if (argv[0] === '/bin/sh') {
            frame('r', Buffer.from(JSON.stringify({ id, ok: true, value: { stream: 1 } })));
            streamFrame('O', 1, '/runtime/node\n');
            streamFrame('X', 2, JSON.stringify({ code: 0, signal: null }));
          } else if (stage === 'starting') {
            reachedWorker.resolve(argv[0]);
          } else {
            frame('r', Buffer.from(JSON.stringify({ id, ok: true, value: { stream: 2 } })));
          }
        } else if (kind === 'I' && bytes.readUInt32BE(5) === 2) {
          reachedWorker.resolve(JSON.parse(bytes.subarray(9).toString()).type);
        }
        done();
      },
    });
    const channel = Duplex.from({ readable: incoming, writable: outgoing });
    const root = '/work/project';
    const source = createHolderWorkspaceSource({
      id: 'target:code', rootPath: root, holder: openSessionHolderWorkspaceChannel(channel), helperPath: '/holder/helper',
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({
      store, codeModePlacement: 'sandbox', codeModeWorkspaceSource: source,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: root, checkoutRootPath: root } }),
      executeStep: async () => ({ kind: 'completed', result: 'unused' }),
    });
    const runId = 'sandbox-code-worker';
    const running = coordinator.run({
      runId, inputs: {}, executionTarget: { kind: 'session' }, authorization: { principal: { kind: 'host' } },
      definition: {
        version: 1, inputs: [], defaults: { agentTarget },
        blocks: [{ kind: 'code', id: 'check', input: [], code: 'return { checked: true };' }],
      },
    });
    try {
      expect(await Promise.race([reachedWorker.promise, running])).toBe(stage === 'starting' ? '/runtime/node' : 'start');
      channel.destroy();
      await expect(running).resolves.toMatchObject({ reason: 'agent_cli_target_unavailable' });
      const step = store.readCurrent({ runId, blockId: 'check', scope: [], memberOrdinal: '0' });
      expect(step).toMatchObject({ lifecycle: 'failed', reason: 'agent_cli_target_unavailable' });
      expect(step?.failureCause?.phase).toBeUndefined();
    } finally {
      channel.destroy();
      await running.catch(() => undefined);
    }
  });

  it('P1-6: honors executionSeed (Test step / Pin output) and reports onInvocationSettled for code and finish blocks', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const settledInvocations: Array<{ blockId: string; blockKind?: string; lifecycle: string }> = [];
    const coordinator = createTestWorkflowCoordinator({
      store,
      onInvocationSettled: async ({ invocation }) => {
        settledInvocations.push({
          blockId: invocation.blockId,
          blockKind: invocation.blockKind,
          lifecycle: invocation.lifecycle,
        });
      },
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async () => ({ kind: 'completed', result: 'unused' }),
    });

    const outcome = await coordinator.run({
      runId: 'p1-6-seed-and-settled-run',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'check',
            code: 'throw new Error("upstream code must not execute when seeded");',
            timeoutMs: 10_000,
            input: [],
          },
          {
            kind: 'finish',
            id: 'done-quiet',
            outcome: 'no_work',
          },
          {
            kind: 'code',
            id: 'transform',
            code: 'return { outcome: "continue", fromInput: input, fromSteps: steps.check?.summary ?? null };',
            timeoutMs: 10_000,
            input: [{ kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['summary'] }],
          },
        ],
        finalOutput: { kind: 'result', producer: { blockId: 'transform', scope: { kind: 'current' } }, path: [] },
      },
      executionSeed: {
        kind: 'test_step',
        fromOccurrencePath: { blockId: 'transform', scope: [] },
        mockOutputs: [
          {
            occurrencePath: { blockId: 'check', scope: [] },
            output: { outcome: 'continue', summary: 'pinned-summary' },
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome.state).toBe('succeeded');
    const transformRow = store.list().find((row) => row.blockId === 'transform');
    expect(transformRow?.result).toEqual({
      outcome: 'continue',
      fromInput: 'pinned-summary',
      fromSteps: 'pinned-summary',
    });
    expect(store.list().map((row) => row.blockId)).toEqual(['transform']);
    expect(settledInvocations).toEqual([
      { blockId: 'transform', blockKind: 'code', lifecycle: 'completed' },
    ]);

    // Also verify onInvocationSettled fires when a code step fails.
    const failStore = createInMemoryWorkflowCoordinatorStore();
    const failedSettled: Array<{ blockId: string; lifecycle: string }> = [];
    const failCoordinator = createTestWorkflowCoordinator({
      store: failStore,
      onInvocationSettled: async ({ invocation }) => {
        failedSettled.push({ blockId: invocation.blockId, lifecycle: invocation.lifecycle });
      },
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async () => ({ kind: 'completed', result: 'unused' }),
    });
    const failed = await failCoordinator.run({
      runId: 'p1-6-code-fail-settled-run',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'boom',
            code: 'throw new Error("kaboom");',
            timeoutMs: 10_000,
            input: [],
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(failed).toMatchObject({ state: 'interrupted', reason: 'code_step_failed' });
    expect(failedSettled).toEqual([{ blockId: 'boom', lifecycle: 'failed' }]);
  });

  it.each(['optional input', 'optional Code output', 'required Code output'] as const)(
    'handles an omitted %s on a saved Workflow schedule', async (reference) => {
      const triggerId = AutomationTriggerIdSchema.parse('7dc5735c-2924-4a63-ae9a-bd025ab40fdd');
      const workflowRevision = { headerVersion: 1, bodyVersion: 1 };
      const automationId = 'head-check-schedule';
      const workspace = { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() };
      const definition: WorkflowDefinitionV1 = {
        version: 1,
        inputs: [{ name: 'head', valueType: 'string', required: false },
          { name: 'scheduledFor', valueType: 'number', required: true }],
        observationFingerprint: reference === 'optional input'
          ? { kind: 'input', name: 'head' }
          : { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } },
              path: ['head'], ...(reference === 'optional Code output' ? { optional: true } : {}) },
        blocks: [
          { kind: 'code', id: 'check', input: [{ kind: 'input', name: 'scheduledFor' }],
            code: 'return input === 2000 ? {} : { head: "a" };' },
          { kind: 'code', id: 'body', input: [], code: 'return { ran: true };' },
        ],
      };
      let lastReading: JsonValue | undefined;
      const runOccurrence = async (scheduledFor: number) => {
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } });
        const cause = { kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 0, occurrenceKey,
          occurredAt: scheduledFor, evidence: { scheduledFor } } as const;
        const evidence = resolveAutomationWorkflowOccurrenceSeed({ automationId, cause, openedEvidence: null });
        const inputs = bindAutomationWorkflowInputs({ definition, evidence,
          ...(scheduledFor === 2000 ? {} : { constants: { head: 'a' } }) });
        const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
          context: { source: { kind: 'automation', automationId, definitionId: 'head-check',
            revision: workflowRevision, savedBy: null }, inputs, machineId: workspace.machineId,
            executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace },
            authorization: { principal: { kind: 'host' } } },
          effects: { resolveTargetAvailability: async () => true },
          admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => ({ ok: true, stamped: { workDepth: 0 } }) },
        });
        if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
        const store = createInMemoryWorkflowCoordinatorStore();
        const coordinator = createTestWorkflowCoordinator({
          store,
          resolveWorkspace: async () => ({ ok: true, workspace }),
          executeStep: async () => { throw new Error('Expected only Code steps'); },
        });
        const result = await coordinator.run({ ...accepted.snapshot, runId: occurrenceKey,
          automationCause: cause, workflowRevision, reserveObservation: async reading => reading !== lastReading });
        if (result.state === 'succeeded' && result.observationFingerprint !== undefined) {
          lastReading = result.observationFingerprint;
        }
        return { result, body: store.list().find(row => row.blockId === 'body') };
      };

      expect(await runOccurrence(1000)).toMatchObject({
        result: { state: 'succeeded', observationFingerprint: 'a' }, body: { lifecycle: 'completed', result: { ran: true } },
      });
      const omitted = await runOccurrence(2000);
      if (reference === 'required Code output') {
        expect(omitted.result).toMatchObject({ state: 'failed', reason: 'invalid_reference_scope' });
        expect(omitted.body).toBeUndefined();
      } else {
        expect(omitted).toMatchObject({ result: { state: 'succeeded' }, body: { lifecycle: 'completed', result: { ran: true } } });
        expect(omitted.result).not.toHaveProperty('observationFingerprint');
      }
      expect(await runOccurrence(3000)).toMatchObject({ result: { state: 'skipped', skippedReason: 'unchanged' } });
    },
  );

  it.each(['east', 'checks'] as const)('quiets unchanged occurrences before follow-up for parallel observation %s', async (producerId) => {
    const triggerId = AutomationTriggerIdSchema.parse('7dc5735c-2924-4a63-ae9a-bd025ab40fdd');
    const workflowRevision = { headerVersion: 1, bodyVersion: 1 };
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const step = (id: string) => ({
      kind: 'step' as const, id, document: { text: id, references: [], attachments: [] },
      input: [], result: { kind: 'text' as const },
    });
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: { agentTarget },
      observationFingerprint: { kind: 'result', producer: { blockId: producerId, scope: { kind: 'current' } }, path: [] },
      blocks: [
        { kind: 'parallel', id: 'checks', failurePolicy: 'collect_outcomes', branches: [
          { id: 'east', blocks: [step('inspect')] },
          { id: 'west', blocks: [step('scan')] },
        ] },
        { ...step('follow-up'), input: [
          { kind: 'result', producer: { blockId: 'east', scope: { kind: 'current' } }, path: ['inspect'] },
        ] },
        { kind: 'parallel', id: 'later', failurePolicy: 'collect_outcomes', branches: [
          { id: 'optional-publish', blocks: [step('publish')] },
        ] },
      ],
    };
    let lastReading: JsonValue | undefined;
    const runOccurrence = async (scheduledFor: number, eastReading: string, interruptAt?: 1 | 3, westUnavailable = false) => {
      const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } });
      const cause = { kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 0, occurrenceKey,
        occurredAt: scheduledFor, evidence: { scheduledFor } } as const;
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
        context: { source: { kind: 'automation', automationId: 'branch-check', definitionId: 'check-branches',
          revision: workflowRevision, savedBy: null }, inputs: {}, machineId: workspace.machineId,
          executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace },
          authorization: { principal: { kind: 'host' } } },
        effects: { resolveTargetAvailability: async () => true },
        admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => ({ ok: true, stamped: { workDepth: 0 } }) },
      });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const store = createInMemoryWorkflowCoordinatorStore();
      const readings: JsonValue[] = [];
      const started: string[] = [];
      const run = (withInterruption = false) => createTestWorkflowCoordinator({
        store: withInterruption ? { ...store, commitFrontier: async (frontier) => {
          await store.commitFrontier(frontier);
          if (frontier.nextBlockOrdinal === interruptAt) throw new WorkflowRuntimeInterruption();
        } } : store,
        resolveWorkspace: async () => ({ ok: true, workspace }),
        executeStep: async ({ step, input, beforeInputAdmission }) => {
          await beforeInputAdmission();
          started.push(step.id);
          if (step.id === 'scan' && westUnavailable) return { kind: 'failed', code: 'source_unavailable' };
          if (step.id === 'publish' && interruptAt === 3) return { kind: 'failed', code: 'publication_unavailable' };
          const result = step.id === 'inspect' ? eastReading : step.id === 'scan' ? 'west-reading' : String(input.values[0]);
          return { kind: 'completed', result };
        },
      }).run({ ...accepted.snapshot, runId: occurrenceKey, automationCause: cause, workflowRevision,
        reserveObservation: async reading => {
          readings.push(reading);
          return !sameStrictJsonValue(reading, lastReading);
        },
      });

      if (interruptAt !== undefined) {
        await expect(run(true)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        if (interruptAt === 1) expect(readings).toEqual([]);
      }
      const result = await run();
      if (result.state === 'succeeded' && result.observationFingerprint !== undefined) lastReading = result.observationFingerprint;
      return { result, readings, started: started.sort(), followup: store.list().find(row => row.blockId === 'follow-up'),
        scan: store.list().find(row => row.blockId === 'scan') };
    };

    const first = await runOccurrence(1000, 'original');
    expect(first.result).toMatchObject({ state: 'succeeded' });
    expect(first.followup).toMatchObject({ lifecycle: 'completed', result: 'original' });
    for (const [scheduledFor, interrupt] of [[2000, undefined], [3000, 1]] as const) {
      const repeat = await runOccurrence(scheduledFor, 'original', interrupt);
      expect(repeat.result).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
      expect(repeat.readings).toEqual([first.result.observationFingerprint]);
      expect(repeat.started).toEqual(['inspect', 'scan']);
      expect(repeat.followup).toBeUndefined();
    }
    for (const [scheduledFor, interrupt, reading] of [
      [3500, undefined, 'original'],
      [3600, 1, 'changed'],
    ] as const) {
      const partial = await runOccurrence(scheduledFor, reading, interrupt, true);
      expect(partial.result).toMatchObject({ state: 'succeeded', completedWithFailures: true });
      expect(partial.result).not.toHaveProperty('observationFingerprint');
      expect(partial.readings).toEqual([]);
      expect(partial.scan).toMatchObject({ lifecycle: 'failed', reason: 'source_unavailable' });
      expect(partial.followup).toMatchObject({ lifecycle: 'completed', result: reading });
    }
    const reclaimedAfterPublicationFailure = await runOccurrence(3800, 'fresh reading', 3);
    expect(reclaimedAfterPublicationFailure.result).toMatchObject({
      state: 'succeeded', completedWithFailures: true, observationFingerprint: expect.anything(),
    });
    const changed = await runOccurrence(4000, 'changed');
    expect(changed.result).toMatchObject({ state: 'succeeded' });
    expect(changed.readings).toEqual([changed.result.observationFingerprint]);
    expect(changed.result.observationFingerprint).not.toEqual(first.result.observationFingerprint);
    expect(changed.followup).toMatchObject({ lifecycle: 'completed', result: 'changed' });
  });

  it.each(['fresh', 'reclaimed'] as const)('compares a workspace observation after its producer (%s)', async (mode) => {
    const workspace = { machineId: 'machine-1', directory: '/worktrees/review/subdir', checkoutRootPath: '/worktrees/review' };
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget },
      observationFingerprint: { kind: 'workspace', producer: { blockId: 'prepare', scope: { kind: 'current' } }, field: 'directory' },
      blocks: ['prepare', 'review'].map(id => ({
        kind: 'step', id, document: { text: id, references: [], attachments: [] },
        input: [], result: { kind: 'text' }, execution: { conversation: { kind: 'fresh' } },
      })),
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const calls: string[] = [];
    let interrupt = mode === 'reclaimed';
    const coordinator = createTestWorkflowCoordinator({
      store: { ...store, commitFrontier: async (frontier) => {
        await store.commitFrontier(frontier);
        if (interrupt && frontier.nextBlockOrdinal === 1) {
          interrupt = false;
          throw new WorkflowRuntimeInterruption();
        }
      } },
      resolveWorkspace: async () => ({ ok: true, workspace, publishWithAdmission: true }),
      executeStep: async ({ step, beforeInputAdmission }) => {
        await beforeInputAdmission();
        calls.push(step.id);
        return { kind: 'completed', result: 'done' };
      },
    });
    const run = () => coordinator.run({
      runId: 'workspace-observation', definition, inputs: {}, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' } },
      reserveObservation: async fingerprint => {
        expect(fingerprint).toBe(workspace.directory);
        calls.push('compare');
        return mode === 'fresh';
      },
    });

    if (mode === 'reclaimed') {
      await expect(run()).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      expect(calls).toEqual(['prepare']);
      await expect(run()).resolves.toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
      expect(calls).toEqual(['prepare', 'compare']);
    } else {
      await expect(run()).resolves.toMatchObject({ state: 'succeeded', observationFingerprint: workspace.directory });
      expect(calls).toEqual(['prepare', 'compare', 'review']);
    }
  });

  it.each(['fresh', 'reclaimed', 'result index'] as const)('compares a completed for-each item fingerprint before downstream work (%s)', async (mode) => {
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const dynamicIndex = mode === 'result index';
    const index = dynamicIndex
      ? { kind: 'result', producer: { blockId: 'selection', scope: { kind: 'current' } }, path: [] }
      : { kind: 'literal', value: 1 };
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget },
      observationFingerprint: { kind: 'result', path: [],
        producer: { blockId: 'check', scope: { kind: 'item', loopBlockId: 'checks', index } } },
      blocks: [
        { kind: 'loop', id: 'checks',
          repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
            items: { kind: 'literal', value: ['first', 'second'] } },
          body: [{ kind: 'step', id: 'check', document: { text: 'Read observation', references: [], attachments: [] },
            input: [{ kind: 'item', field: 'value' }], result: { kind: 'text' } }] },
        ...(dynamicIndex ? [
          { kind: 'step', id: 'selection', document: { text: 'Select which reading', references: [], attachments: [] },
            input: [], result: { kind: 'json', schema: { type: 'number' } } },
        ] : []),
        { kind: 'step', id: 'follow-up', document: { text: 'Use new reading', references: [], attachments: [] },
          input: [], result: { kind: 'text' } },
      ],
    });
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    const store = createInMemoryWorkflowCoordinatorStore();
    const steps: string[] = [];
    const readings: JsonValue[] = [];
    const base = {
      resolveWorkspace: async () => ({ ok: true as const, workspace }),
      executeStep: (async ({ step, input, beforeInputAdmission }) => {
        await beforeInputAdmission();
        steps.push(step.id);
        if (step.id === 'selection') return { kind: 'completed', resultEncoding: 'typed', result: 1 };
        return { kind: 'completed', result: String(input.values[0] ?? 'followed up') };
      }) satisfies Parameters<typeof createTestWorkflowCoordinator>[0]['executeStep'],
    };
    const run = (withInterruption = false) => createTestWorkflowCoordinator({
      ...base,
      store: withInterruption ? { ...store, commitFrontier: async (frontier) => {
        await store.commitFrontier(frontier);
        if (frontier.nextBlockOrdinal === 1) throw new WorkflowRuntimeInterruption();
      } } : store,
    }).run({
      runId: 'for-each-observation', definition, inputs: {}, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' } },
      reserveObservation: async fingerprint => {
        readings.push(fingerprint);
        return fingerprint !== 'second';
      },
    });

    if (mode === 'reclaimed') {
      await expect(run(true)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      expect(readings).toEqual([]);
    }
    await expect(run()).resolves.toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    expect(readings).toEqual(['second']);
    expect(steps).toEqual(['check', 'check', ...(dynamicIndex ? ['selection'] : [])]);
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
      previousObservationFingerprint?: { fingerprint: string; workflowRevision?: WorkflowArtifactRevisionV1 };
      workflowRevision?: WorkflowArtifactRevisionV1;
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
    const failed = await runWith({ runId: 'd1-r1-failed', failRepair: true, workflowRevision: { headerVersion: 1, bodyVersion: 1 } });
    expect(failed.outcome.state).not.toBe('succeeded');
    expect(failed.outcome.observationFingerprint).toBeUndefined();
    expect(failed.agentCalls).toEqual(['repair']);

    // 2. Retry succeeds and emits observationFingerprint for persistent checkpoint commit
    const succeeded = await runWith({ runId: 'd1-r1-succeeded', workflowRevision: { headerVersion: 1, bodyVersion: 1 } });
    expect(succeeded.outcome.state).toBe('succeeded');
    expect(succeeded.outcome.observationFingerprint).toBe('sha-abc:fail');
    expect(succeeded.agentCalls).toEqual(['repair']);

    // 3. Same revision + committed fingerprint settles skipped/unchanged with 0 Agent steps
    const unchanged = await runWith({
      runId: 'd1-r1-unchanged',
      workflowRevision: { headerVersion: 1, bodyVersion: 1 },
      previousObservationFingerprint: { fingerprint: 'sha-abc:fail', workflowRevision: { headerVersion: 1, bodyVersion: 1 } },
    });
    expect(unchanged.outcome).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    expect(unchanged.agentCalls).toEqual([]);

    // 4. "Run again anyway" bypasses dedupe and runs Agent
    const bypassed = await runWith({
      runId: 'd1-r1-bypass',
      workflowRevision: { headerVersion: 1, bodyVersion: 1 },
      previousObservationFingerprint: { fingerprint: 'sha-abc:fail', workflowRevision: { headerVersion: 1, bodyVersion: 1 } },
      bypassObservationDedupe: true,
    });
    expect(bypassed.outcome.state).toBe('succeeded');
    expect(bypassed.agentCalls).toEqual(['repair']);

    // 5. New workflow revision runs Agent even for same fingerprint
    const newRev = await runWith({
      runId: 'd1-r1-rev2',
      workflowRevision: { headerVersion: 1, bodyVersion: 2 },
      previousObservationFingerprint: { fingerprint: 'sha-abc:fail', workflowRevision: { headerVersion: 1, bodyVersion: 1 } },
    });
    expect(newRev.outcome.state).toBe('succeeded');
    expect(newRev.agentCalls).toEqual(['repair']);

    // Older unversioned checkpoints cannot suppress a known accepted revision.
    const unversionedCheckpoint = await runWith({
      runId: 'd1-r1-unversioned-checkpoint',
      workflowRevision: { headerVersion: 1, bodyVersion: 2 },
      previousObservationFingerprint: { fingerprint: 'sha-abc:fail' },
    });
    expect(unversionedCheckpoint.outcome.state).toBe('succeeded');
    expect(unversionedCheckpoint.agentCalls).toEqual(['repair']);

    // 6. D1-C01: A resumed Run whose frontier starts AFTER the observationFingerprint producer
    // must still compare against previousObservationFingerprint (skipping if unchanged) and
    // retain observationFingerprint when it proceeds to succeed.
    const resumedStore = createInMemoryWorkflowCoordinatorStore();
    await resumedStore.ensureIntent({
      key: 'd1-r1-resumed:$root::0',
      recordId: 'root-rec-resumed',
      acceptedAtMs: Date.now(),
      runId: 'd1-r1-resumed',
      blockId: '$root',
      blockKind: 'root',
      path: { blockId: '$root', scope: [] },
      attempt: 0,
      lifecycle: 'running',
      memberOrdinal: '0',
    });
    await resumedStore.ensureIntent({
      key: 'd1-r1-resumed:check::0',
      recordId: 'check-rec-resumed',
      acceptedAtMs: Date.now(),
      runId: 'd1-r1-resumed',
      blockId: 'check',
      blockKind: 'code',
      path: { blockId: 'check', scope: [] },
      attempt: 0,
      lifecycle: 'completed',
      result: { outcome: 'continue', fingerprint: 'sha-abc:fail' },
      memberOrdinal: '0',
    });
    await resumedStore.commitFrontier({ nextBlockOrdinal: 1 });
    const resumedAgentCalls: string[] = [];
    const resumedCoordinator = createTestWorkflowCoordinator({
      store: resumedStore,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async (params) => {
        resumedAgentCalls.push(params.step.id);
        await params.beforeInputAdmission();
        return { kind: 'completed', result: 'repaired' };
      },
    });
    const resumedSkipped = await resumedCoordinator.run({
      runId: 'd1-r1-resumed',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      workflowRevision: { headerVersion: 1, bodyVersion: 1 },
      previousObservationFingerprint: { fingerprint: 'sha-abc:fail', workflowRevision: { headerVersion: 1, bodyVersion: 1 } },
    });
    expect(resumedSkipped).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    expect(resumedAgentCalls).toEqual([]);

    const resumedProceed = await resumedCoordinator.run({
      runId: 'd1-r1-resumed',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      workflowRevision: { headerVersion: 1, bodyVersion: 2 },
      previousObservationFingerprint: { fingerprint: 'sha-abc:fail', workflowRevision: { headerVersion: 1, bodyVersion: 1 } },
    });
    expect(resumedProceed.state).toBe('succeeded');
    expect(resumedProceed.observationFingerprint).toBe('sha-abc:fail');
    expect(resumedAgentCalls).toEqual(['repair']);
  });

  it('skips downstream work when a Code observation returns the same number', async () => {
    const observationFingerprint = {
      kind: 'result' as const,
      producer: { blockId: 'check', scope: { kind: 'current' as const } },
      path: ['fingerprint'],
    };
    const definition = {
      version: 1,
      inputs: [{ name: 'reading', valueType: 'number', required: true }],
      defaults: { agentTarget },
      observationFingerprint,
      blocks: [
        {
          kind: 'code',
          id: 'check',
          code: 'return { fingerprint: input };',
          input: [{ kind: 'input', name: 'reading' }],
          output: {
            kind: 'json',
            schema: { type: 'object', required: ['fingerprint'], properties: { fingerprint: { type: 'number' } } },
          },
        },
        {
          kind: 'step',
          id: 'downstream',
          document: { text: 'Investigate the changed reading.', references: [], attachments: [] },
          input: [observationFingerprint],
          result: { kind: 'text' },
          execution: { conversation: { kind: 'fresh' } },
        },
      ],
    } satisfies WorkflowDefinitionV1;
    const executedInputs: unknown[] = [];
    const workflowRevision = { headerVersion: 1, bodyVersion: 1 };
    const run = (runId: string, reading: number, previous?: JsonValue) => createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async ({ input, beforeInputAdmission }) => {
        await beforeInputAdmission();
        executedInputs.push(input.values);
        return { kind: 'completed', result: 'investigated' };
      },
    }).run({
      runId, definition, inputs: { reading }, workflowRevision,
      executionTarget: { kind: 'session' }, authorization: { principal: { kind: 'host' } },
      ...(previous !== undefined ? { previousObservationFingerprint: { fingerprint: previous, workflowRevision } } : {}),
    });

    const first = await run('numeric-first', 0);
    expect(first).toMatchObject({ state: 'succeeded', observationFingerprint: 0 });
    expect(await run('numeric-unchanged', 0, first.observationFingerprint))
      .toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    expect(await run('numeric-changed', 1, first.observationFingerprint))
      .toMatchObject({ state: 'succeeded', observationFingerprint: 1 });
    expect(executedInputs).toEqual([[0], [1]]);
  });

  it('D1-C02: binds openCodeModeMcpBroker for MCP discovery/calls, forwards frozen profile/role, and enforces command-class admission before JS launch', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const buildContextCalls: Array<Record<string, unknown>> = [];
    const preparedCommands: Array<{ actionId: string; input: unknown; approvalProfileId?: string | null }> = [];
    const mcpCalls: Array<{ source: string; toolName: string; args: Record<string, unknown> }> = [];
    let brokerClosed = false;

    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        buildContext: async (params) => {
          buildContextCalls.push(params as unknown as Record<string, unknown>);
          return {
            surface: 'agent',
            authority: 'account_automation',
            expectedAccountId: 'acct-requester',
            ...(params.approvalProfileId !== undefined ? { approvalProfileId: params.approvalProfileId } : {}),
            ...(params.role ? { role: params.role } : {}),
          } as never;
        },
        executor: {
          prepare: async (actionId, input, context) => {
            if (actionId === 'machines.command.run') {
              const { WorkflowMachineCommandInputV1Schema } = await import('@happier-dev/protocol/workflows/stepActionsV1');
              const parsedInput = WorkflowMachineCommandInputV1Schema.parse(input);
              preparedCommands.push({
                actionId,
                input: parsedInput,
                approvalProfileId: context.approvalProfileId,
              });
              return { kind: 'ready', invocation: { run: async () => ({ ok: true, result: null }) } };
            }
            if (actionId === 'action.spec.search') {
              return { kind: 'ready', invocation: { run: async () => ({ ok: true, result: { actionSpecs: [] } }) } };
            }
            return { kind: 'settled', result: { ok: false, errorCode: 'unknown_action', error: actionId } };
          },
        } as never,
        openCodeModeMcpBroker: async () => ({
          bridge: {
            list: async () => ({
              tools: [{ source: 'sentry', name: 'list_issues', description: 'List Sentry issues' }],
              warnings: [],
            }),
            describe: async (source, tool) => source === 'sentry' && tool === 'list_issues'
              ? { name: 'list_issues', description: 'List Sentry issues', inputSchema: { type: 'object' } }
              : null,
            call: async (req) => {
              mcpCalls.push({ source: req.source, toolName: req.toolName, args: req.args });
              return { ok: true, result: { count: 2 } };
            },
          },
          close: () => {
            brokerClosed = true;
          },
        }),
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });

    const outcome = await coordinator.run({
      runId: 'd1-c02-mcp-authority',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget, approvalProfileId: 'profile-strict' },
        blocks: [
          {
            kind: 'code',
            id: 'check-mcp',
            code: `
              const found = await tools.search({ source: 'sentry', query: 'sentry' });
              const desc = await tools.describe({ source: 'sentry', tool: 'list_issues' });
              const res = await mcp.sentry.list_issues({ project: 'web' });
              return { outcome: 'continue', data: { foundCount: found.tools.length, descId: desc.id, count: res.count } };
            `,
            timeoutMs: 10_000,
            input: [],
          },
        ],
        finalOutput: { kind: 'result', producer: { blockId: 'check-mcp', scope: { kind: 'current' } }, path: [] },
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome.state).toBe('succeeded');
    expect(outcome.finalOutput).toEqual({
      outcome: 'continue',
      data: { foundCount: 1, descId: 'sentry/list_issues', count: 2 },
    });
    expect(buildContextCalls[0]?.approvalProfileId).toBe('profile-strict');
    expect(preparedCommands).toEqual([
      {
        actionId: 'machines.command.run',
        // The Ask carries what the person has to read before allowing it.
        input: { command: 'happier-workflow-code:check-mcp',
          stdin: { runId: expect.any(String), step: 'check-mcp', code: expect.stringContaining('list_issues') } },
        approvalProfileId: 'profile-strict',
      },
    ]);
    expect(mcpCalls).toEqual([{ source: 'sentry', toolName: 'list_issues', args: { project: 'web' } }]);
    expect(brokerClosed).toBe(true);
  });

  it('D1-W2: preserves Code step succeeded result and typed failure when owned broker close() throws (cleanup never replaces result)', async () => {
    const successStore = createInMemoryWorkflowCoordinatorStore();
    const successCoordinator = createTestWorkflowCoordinator({
      store: successStore,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        buildContext: async () => ({
          surface: 'agent',
          authority: 'account_automation',
          expectedAccountId: 'acct-requester',
        } as never),
        executor: {
          prepare: async (actionId: string) => {
            if (actionId === 'machines.command.run') {
              return { kind: 'ready', invocation: { run: async () => ({ ok: true, result: null }) } };
            }
            return { kind: 'settled', result: { ok: false, errorCode: 'unknown_action', error: actionId } };
          },
        } as never,
        openCodeModeMcpBroker: async () => ({
          bridge: {
            list: async () => ({ tools: [], warnings: [] }),
            call: async () => ({ ok: true, result: { value: 42 } }),
          },
          close: async () => {
            throw new Error('EACCES: unlink runtime config failed');
          },
        }),
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });

    const successOutcome = await successCoordinator.run({
      runId: 'd1-w2-cleanup-after-success',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'code-success',
            code: `
              const res = await mcp.fixture.ping({});
              return { outcome: 'continue', value: res.value };
            `,
            timeoutMs: 10_000,
            input: [],
          },
        ],
        finalOutput: { kind: 'result', producer: { blockId: 'code-success', scope: { kind: 'current' } }, path: [] },
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(successOutcome.state, JSON.stringify(successOutcome)).toBe('succeeded');
    expect(successOutcome.finalOutput).toEqual({ outcome: 'continue', value: 42 });
    const successInvocations = await successStore.listByLifecycle({
      runId: 'd1-w2-cleanup-after-success',
      lifecycles: ['completed'],
    });
    const successRow = successInvocations.find((row) => row.path.blockId === 'code-success');
    // Cleanup failures stay in the daemon log: these details accept one published shape only.
    expect(successRow?.reasonDetails).toBeUndefined();

    const failureStore = createInMemoryWorkflowCoordinatorStore();
    const failureCoordinator = createTestWorkflowCoordinator({
      store: failureStore,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        buildContext: async () => ({
          surface: 'agent',
          authority: 'account_automation',
          expectedAccountId: 'acct-requester',
        } as never),
        executor: {
          prepare: async (actionId: string) => {
            if (actionId === 'machines.command.run') {
              return { kind: 'ready', invocation: { run: async () => ({ ok: true, result: null }) } };
            }
            return { kind: 'settled', result: { ok: false, errorCode: 'unknown_action', error: actionId } };
          },
        } as never,
        openCodeModeMcpBroker: async () => ({
          bridge: {
            list: async () => ({ tools: [], warnings: [] }),
            call: async () => ({ ok: false, errorCode: 'permission_denied', error: 'Denied by policy' }),
          },
          close: async () => {
            throw new Error('EACCES: unlink runtime config failed');
          },
        }),
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });

    const failureOutcome = await failureCoordinator.run({
      runId: 'd1-w2-cleanup-after-failure',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'code-fail',
            code: `
              await mcp.fixture.ping({});
              return { outcome: 'continue' };
            `,
            timeoutMs: 10_000,
            input: [],
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(failureOutcome.state, JSON.stringify(failureOutcome)).toBe('failed');
    const failedInvocations = await failureStore.listByLifecycle({
      runId: 'd1-w2-cleanup-after-failure',
      lifecycles: ['failed'],
    });
    const failedRow = failedInvocations.find((row) => row.path.blockId === 'code-fail');
    expect(failedRow?.reason).not.toContain('EACCES');
    expect(failedRow?.reasonDetails).toBeUndefined();
  });

  it('D1-R6/R10: resolves outer-scope producers in their owning frame and supports pauseForReview on kind: code', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const reviewsEntered: string[] = [];
    let reviewedResult: unknown;
    let decodedReview: unknown;
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      onReviewEntered: async ({ invocation }) => {
        reviewsEntered.push(invocation.blockId);
        reviewedResult = invocation.result;
        if (invocation.result !== undefined) {
          decodedReview = decodeExecutionRunResultObservation(
            { encoding: 'typed', value: invocation.result },
            invocation.resultContract,
          );
        }
        await store.commitFact({
          key: invocation.key,
          lifecycle: 'completed',
          review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } },
          result: invocation.result,
        });
      },
    });

    const outcome = await coordinator.run({
      runId: 'd1-r6-outer-scope-review',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'outer-check',
            code: 'return { outcome: "continue", value: 41 };',
            timeoutMs: 10_000,
            input: [],
          },
          {
            kind: 'group',
            id: 'nested-group',
            body: [
              {
                kind: 'code',
                id: 'inner-code',
                code: 'return { outcome: "continue", doubled: (steps["outer-check"]?.value ?? 0) + 1 };',
                timeoutMs: 10_000,
                input: [],
                pauseForReview: true,
              },
            ],
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome.state).toBe('succeeded');
    expect(reviewsEntered).toEqual(['inner-code']);
    expect(reviewedResult).toEqual({ outcome: 'continue', doubled: 42 });
    expect(decodedReview).toEqual({ ok: true, value: reviewedResult });
  });

  it('D3-C1-R003: routes approval-held stale attention receipts through the canonical stale mapper (skipped/stale, not failed)', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async () => ({ kind: 'completed', result: 'unused' }),
      action: {
        buildContext: async () => ({
          surface: 'agent',
          authority: 'account_automation',
          serverId: 'home-1',
        }),
        executor: {
          prepare: async () => ({
            kind: 'ready',
            invocation: {
              run: async () => ({
                ok: true,
                result: {
                  kind: 'approval_request_created',
                  artifactId: 'art-stale-1',
                  actionId: 'session.user_action.answer',
                },
              }),
            },
          }),
        } as never,
        observeApproval: async () => ({
          ok: false,
          errorCode: 'permission_request_not_found',
          error: 'Already resolved by user',
        }),
        observeRun: async () => { throw new Error('unexpected observeRun'); },
      },
    });

    const outcome = await coordinator.run({
      runId: 'd3-c1-r003-approval-stale',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: {},
        blocks: [
          {
            kind: 'action',
            id: 'answer',
            actionId: 'session.user_action.answer',
            input: {
              sessionId: { kind: 'literal', value: 'sess-1' },
              requestId: { kind: 'literal', value: 'req-1' },
              turnId: { kind: 'literal', value: 'turn-1' },
              answers: { kind: 'literal', value: [{ question: 'Pick?', values: ['A'] }] },
            },
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      automationCause: {
        kind: 'trigger',
        triggerId: 'trig-1',
        triggerRevision: 1,
        triggerKind: 'sessionLifecycle',
        occurrenceKey: 'A'.repeat(43),
        occurredAt: 1_000,
        evidence: {
          event: 'userActionRequired',
          sourceSessionId: 'sess-1',
          sourceTurnId: 'turn-1',
          requestId: 'req-1',
          requestKind: 'user_action',
          attentionKind: 'decision',
          policy: { kind: 'everyMatch' },
        },
      },
    });

    expect(outcome).toMatchObject({
      state: 'skipped',
      skippedReason: 'stale',
    });
  });

  it('D3-C1-R003: abstain notification failure is recorded beside (never replaces) the abstain outcome', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async () => ({ kind: 'completed', result: 'unused' }),
      action: {
        buildContext: async () => ({
          surface: 'agent',
          authority: 'account_automation',
          serverId: 'home-1',
        }),
        executor: {
          prepare: async () => ({
            kind: 'ready',
            invocation: {
              run: async () => ({
                ok: false,
                errorCode: 'notification_delivery_failed',
                error: 'Push channel unavailable',
              }),
            },
          }),
        } as never,
        observeRun: async () => { throw new Error('unexpected observeRun'); },
      },
    });

    const outcome = await coordinator.run({
      runId: 'd3-c1-r003-abstain-notify-fail',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: {},
        blocks: [
          {
            kind: 'action',
            id: 'notify-abstain',
            actionId: 'notifications.notify_me',
            input: {
              title: { kind: 'literal', value: 'Decision needs your input' },
              message: { kind: 'literal', value: 'High risk' },
            },
          },
          {
            kind: 'finish',
            id: 'finish-abstain',
            outcome: 'abstain',
            runWhen: 'always',
            summary: { kind: 'literal', value: 'High risk' },
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome).toMatchObject({
      state: 'skipped',
      skippedReason: 'abstain',
      skippedSummary: 'High risk',
    });
    const notifyRow = await store.readCurrent({
      runId: 'd3-c1-r003-abstain-notify-fail',
      blockId: 'notify-abstain',
      scope: [],
      memberOrdinal: '0',
    });
    expect(notifyRow?.lifecycle).toBe('failed');
    expect(notifyRow?.reason).toBe('notification_delivery_failed');
  });

  it('D1-R5-APPROVAL: blocks and waits for configured Ask approval BEFORE launching the Code worker even when readApprovedOperation is wired', async () => {
    const { createActionExecutor, ActionsSettingsV1Schema } = await import('@happier-dev/protocol');
    const store = createInMemoryWorkflowCoordinatorStore();
    const events: string[] = [];
    let approvalCreatedCount = 0;
    const executor = createActionExecutor({
      readApprovedOperation: async () => null,
      approvalsCreate: async () => {
        approvalCreatedCount += 1;
        events.push('approval_created');
        return { artifactId: 'code-ask-artifact-1' };
      },
      machineCommandRun: async () => {
        events.push('unexpected_machine_command_run');
        return { ok: true, stdout: '', stderr: '', exitCode: 0 };
      },
    } as never);

    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        executor,
        buildContext: async (execution) => ({
          surface: 'agent',
          authority: 'account_automation',
          serverId: 'home-1',
          runtimeAccountId: 'acct-1',
          executionRunTargetMachineId: execution.workspace.machineId,
          executionRunWorkflowRunId: execution.runId,
          actionCaller: {
            kind: 'workflowRun',
            runId: execution.runId,
            authorization: execution.authorization,
            authenticatedStarterV1: {
              requestRef: 'authenticated-start',
              requester: { serverId: 'home-1', accountId: 'acct-1' },
            },
          },
          actionsSettings: ActionsSettingsV1Schema.parse({
            v: 1,
            actions: {
              'machines.command.run': { approvalRequiredSurfaces: ['agent'] },
            },
          }),
        }),
        observeApproval: async ({ artifactId }) => {
          events.push(`observe:${artifactId}`);
          return { ok: true, result: { approved: true } };
        },
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });

    const outcome = await coordinator.run({
      runId: 'd1-r5-code-ask-run',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'guarded-code',
            code: 'return { outcome: "continue", summary: "ran-after-approval" };',
            timeoutMs: 10_000,
            input: [],
          },
        ],
        finalOutput: { kind: 'result', producer: { blockId: 'guarded-code', scope: { kind: 'current' } }, path: [] },
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome.state, JSON.stringify(outcome)).toBe('succeeded');
    expect(approvalCreatedCount).toBe(1);
    expect(events).toEqual(['approval_created', 'observe:code-ask-artifact-1']);
  });

  it.each(['stop', 'sibling failure', 'restart', 'timeout', 'script failure'] as const)(
    'settles a running Code step according to its cause (%s)', async (cause) => {
      const store = createInMemoryWorkflowCoordinatorStore();
      const workerEntered = Promise.withResolvers<void>();
      const controller = new AbortController();
      const code: WorkflowDefinitionV1['blocks'][number] = {
        kind: 'code',
        id: 'check',
        code: cause === 'script failure'
          ? 'throw Object.assign(new Error("Check failed"), { code: "check_failed" });'
          : 'await happier.action.spec.search({ query: "x" });',
        input: [],
        timeoutMs: cause === 'timeout' ? 100 : 10_000,
      };
      const definition: WorkflowDefinitionV1 = {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: cause === 'sibling failure' ? [{
          kind: 'parallel', id: 'checks', failurePolicy: 'fail_stop', branches: [
            { id: 'code-branch', blocks: [code] },
            { id: 'agent-branch', blocks: [{
              kind: 'step', id: 'sibling', document: { text: 'Run sibling check', references: [], attachments: [] },
              input: [], result: { kind: 'text' }, execution: { conversation: { kind: 'fresh' } },
            }] },
          ],
        }] : [code],
      };
      const coordinator = createTestWorkflowCoordinator({
        store,
        resolveWorkspace: async () => ({
          ok: true,
          workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        }),
        codeModeConnection: {
          execute: async (_operation, _input, signal) => {
            workerEntered.resolve();
            if (!signal.aborted) {
              await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            }
            return { ok: false, errorCode: 'cancelled', error: 'The tool call was cancelled.' };
          },
          close: () => undefined,
        },
        executeStep: async ({ beforeInputAdmission, signal }) => {
          await beforeInputAdmission();
          if (!signal?.aborted) {
            await Promise.race([workerEntered.promise, new Promise<void>(resolve =>
              signal?.addEventListener('abort', () => resolve(), { once: true }))]);
          }
          return { kind: 'failed', code: 'sibling_failed' };
        },
      });
      const run = {
        runId: 'code-step-settlement', definition, inputs: {}, executionTarget: { kind: 'session' } as const,
        authorization: { principal: { kind: 'host' } } as const,
      };
      const running = coordinator.run({ ...run, signal: controller.signal });
      if (cause === 'stop' || cause === 'restart') {
        await Promise.race([workerEntered.promise, running.then(outcome => {
          throw new Error(`Code settled before reaching the tool: ${JSON.stringify(outcome)}`);
        })]);
        controller.abort(cause === 'stop' ? WORKFLOW_CANCEL_REQUESTED_ABORT_REASON : new Error('Daemon exited'));
      }

      if (cause === 'restart') {
        await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        expect(store.list().find(row => row.blockId === 'check')).toMatchObject({ lifecycle: 'running' });
        await expect(coordinator.run(run)).resolves.toEqual({
          state: 'outcome_uncertain', reason: 'outcome_uncertain',
        });
        expect(store.list().find(row => row.blockId === 'check')).toMatchObject({ lifecycle: 'outcome_uncertain' });
      } else {
        const reason = cause === 'timeout' ? 'code_step_timeout' : 'check_failed';
        if (cause === 'stop') {
          await expect(running).resolves.toMatchObject({ state: 'cancelled' });
        } else if (cause === 'sibling failure') {
          await expect(running).resolves.toEqual({ state: 'interrupted', reason: 'sibling_failed' });
          expect(store.list().find(row => row.blockId === 'sibling')).toMatchObject({ lifecycle: 'failed', reason: 'sibling_failed' });
        } else {
          await expect(running).resolves.toEqual({ state: 'failed', reason });
        }
        expect(store.list().find(row => row.blockId === 'check')).toMatchObject(
          cause === 'sibling failure'
            ? { lifecycle: 'cancelled', reason: expect.stringMatching(/^container_fail_stop:/) }
            : cause === 'stop' ? { lifecycle: 'cancelled', reason: 'cancelled' } : { lifecycle: 'failed', reason },
        );
      }
    },
  );

  it('D1-R5-RECOVERY: settles a reclaimed running Code invocation as outcome_uncertain instead of relaunching side effects', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const { workflowInvocationKey } = await import('./coordinator');
    const runId = 'd1-r5-reclaim-code-run';
    await store.ensureIntent({
      key: workflowInvocationKey({ runId, blockId: 'side-effect-code', scope: [], attempt: 0 }),
      recordId: 'inv-code-reclaimed-1',
      acceptedAtMs: Date.now(),
      runId,
      blockId: 'side-effect-code',
      blockKind: 'code',
      path: { blockId: 'side-effect-code', scope: [] },
      attempt: 0,
      lifecycle: 'running',
      memberOrdinal: '0',
    });

    const toolCalls: string[] = [];
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      codeModeConnection: {
        execute: async (operation) => {
          toolCalls.push(operation);
          return { ok: true, result: null };
        },
        close: () => undefined,
      },
    });

    const outcome = await coordinator.run({
      runId,
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'side-effect-code',
            code: 'await happier.action.spec.search({ query: "x" }); return { outcome: "continue" };',
            timeoutMs: 10_000,
            input: [],
          },
        ],
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(outcome.state).toBe('outcome_uncertain');
    expect(toolCalls).toEqual([]);
    const settled = await store.readCurrent({ runId, blockId: 'side-effect-code', scope: [], memberOrdinal: '0' });
    expect(settled?.lifecycle).toBe('outcome_uncertain');
  });

  it.each([
    { kind: 'legacy text', first: '42', same: '42', changed: 42, previous: '42' },
    { kind: 'number', first: 42, same: 42, changed: 43, previous: undefined },
    { kind: 'JSON', first: { build: 42, passed: true }, same: { passed: true, build: 42 },
      changed: { passed: false, build: 42 }, previous: undefined },
    { kind: 'false', first: false, same: false, changed: true, previous: undefined },
  ])('compares $kind observations before downstream work and lets a manual Run through', async ({ first, same, changed, previous }) => {
    const executedSteps: string[] = [];
    const createCoordinator = () => createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async (params) => {
        executedSteps.push(params.step.id);
        await params.beforeInputAdmission();
        return { kind: 'completed', result: 'done' };
      },
    });

    const definition = {
      version: 1 as const,
      inputs: [{ name: 'snapshot', valueType: 'json' as const, required: true }],
      defaults: { agentTarget },
      observationFingerprint: { kind: 'input' as const, name: 'snapshot' },
      blocks: [
        {
          kind: 'step' as const,
          id: 'downstream',
          document: { text: 'Should be skipped when unchanged.', references: [], attachments: [] },
          input: [],
          result: { kind: 'text' as const },
          execution: { conversation: { kind: 'fresh' as const } },
        },
      ],
    };

    const run = (runId: string, snapshot: JsonValue, fingerprint: JsonValue | undefined, bypassObservationDedupe = false) => createCoordinator().run({
      runId,
      inputs: { snapshot },
      definition,
      ...(fingerprint !== undefined ? { previousObservationFingerprint: { fingerprint } } : {}),
      bypassObservationDedupe,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    const baseline = previous ?? (await run('first', first, undefined)).observationFingerprint;
    executedSteps.length = 0;
    expect(await run('unchanged', same, baseline)).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    expect(executedSteps).toEqual([]);

    const updated = await run('changed', changed, baseline);
    expect(updated.state).toBe('succeeded');
    expect(executedSteps).toEqual(['downstream']);
    expect(await run('unchanged-after-change', changed, updated.observationFingerprint))
      .toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    expect(executedSteps).toEqual(['downstream']);

    expect(await run('manual', changed, updated.observationFingerprint, true)).toMatchObject({ state: 'succeeded' });
    expect(executedSteps).toEqual(['downstream', 'downstream']);
  });

  it('D1: rechecks an equal claim snapshot after a newer handoff', async () => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const definition = {
      version: 1,
      inputs: [{ name: 'snapshot', valueType: 'string', required: true }],
      defaults: { agentTarget },
      observationFingerprint: { kind: 'input', name: 'snapshot' },
      blocks: [{
        kind: 'step', id: 'repair',
        document: { text: 'Repair the failing check', references: [], attachments: [] },
        input: [], result: { kind: 'text' }, execution: { conversation: { kind: 'fresh' } },
      }],
    } satisfies WorkflowDefinitionV1;
    const handoffs: string[] = [];
    let lastAccepted = 'B';
    const run = (runId: string) => createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({
        ok: true, workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      executeStep: async ({ beforeInputAdmission }) => {
        await beforeInputAdmission();
        handoffs.push(runId);
        return { kind: 'completed', result: 'repaired' };
      },
    }).run({
      runId, definition, inputs: { snapshot: 'A' }, workflowRevision: revision,
      previousObservationFingerprint: { fingerprint: 'A', workflowRevision: revision },
      reserveObservation: async fingerprint => fingerprint !== lastAccepted,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    await expect(run('returning-a')).resolves.toMatchObject({ state: 'succeeded', observationFingerprint: 'A' });
    lastAccepted = 'A';
    await expect(run('repeated-a')).resolves.toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    expect(handoffs).toEqual(['returning-a']);
  });

  it('seals an Event used only to select the observed loop item and reuses it on Run again', async () => {
    const event = { pluginId: 'example.events', localId: 'review-requested' };
    const position = { kind: 'trigger_event', event, path: ['position'] } as const;
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget },
      observationFingerprint: { kind: 'result', path: [],
        producer: { blockId: 'check', scope: { kind: 'item', loopBlockId: 'checks', index: position } } },
      blocks: [
        { kind: 'loop', id: 'checks',
          repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
            items: { kind: 'literal', value: ['blue', 'green'] } },
          body: [{ kind: 'step', id: 'check', document: { text: 'Read observation', references: [], attachments: [] },
            input: [{ kind: 'item', field: 'value' }], result: { kind: 'text' } }] },
        { kind: 'step', id: 'follow-up', document: { text: 'Use new reading', references: [], attachments: [] },
          input: [], result: { kind: 'text' } },
      ],
    });
    const materialization = {
      definition,
      context: { source: { kind: 'inline' as const }, inputs: {}, machineId: workspace.machineId,
        executionTarget: { kind: 'session' as const }, workspaceTarget: { project: workspace },
        authorization: { principal: { kind: 'host' as const } } },
      effects: { resolveTargetAvailability: async () => true },
    };
    const accept = async (payload: JsonValue) => {
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ ...materialization, admission: {
        kind: 'trigger', workDepth: 0, eventOccurrence: { event, payload },
        admitLeaf: async () => ({ ok: true, stamped: { workDepth: 0 } }),
      } });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      return WorkflowAcceptedSnapshotV1Schema.parse(JSON.parse(JSON.stringify(accepted.snapshot)));
    };
    const followUps: string[] = [];
    const run = (
      runId: string,
      snapshot: Awaited<ReturnType<typeof accept>>,
      previousObservationFingerprint?: { fingerprint: JsonValue },
      bypassObservationDedupe?: boolean,
    ) => createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async ({ step, input, beforeInputAdmission }) => {
        await beforeInputAdmission();
        if (step.id === 'follow-up') followUps.push(step.id);
        return { kind: 'completed', result: String(input.values[0] ?? 'reviewed') };
      },
    }).run({ ...snapshot, runId, previousObservationFingerprint, bypassObservationDedupe });

    const original = await accept({ position: 1, unselected: 'outside the reference' });
    await expect(run('event-item-first', original)).resolves.toMatchObject({ state: 'succeeded', observationFingerprint: 'green' });
    expect(original.triggerEventValues).toEqual([{ event, path: ['position'], value: 1 }]);

    const previous = { fingerprint: 'green' };
    const repeated = await accept({ position: 1 });
    await expect(run('event-item-repeat', repeated, previous)).resolves.toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    const absent = await accept({ unselected: 'outside the reference' });
    await expect(run('event-item-absent', absent, previous)).resolves.toMatchObject({ state: 'failed', reason: 'missing_reference' });
    expect(followUps).toEqual(['follow-up']);

    const replay = await materializeWorkflowAcceptedSnapshotV1({ ...materialization, admission: { kind: 'user' },
      replay: { snapshot: original } });
    if (!replay.ok) throw new Error(JSON.stringify(replay.error));
    await expect(run('event-item-replay', replay.snapshot, previous, true)).resolves.toMatchObject({
      state: 'succeeded', observationFingerprint: 'green',
    });
    expect(followUps).toEqual(['follow-up', 'follow-up']);
  });

  it.each(['original', 'renamed'] as const)('starts and replays a nested Event selector from the %s definition', async (version) => {
    const event = { pluginId: 'example.events', localId: 'review-requested' };
    const position = { kind: 'trigger_event', event, path: ['position'] } as const;
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const selector = { kind: 'result', path: [],
      producer: { blockId: 'check', scope: { kind: 'item', loopBlockId: 'checks', index: {
        kind: 'result', path: ['choice'],
        producer: { blockId: 'read-index', scope: { kind: 'item', loopBlockId: 'indices', index: position } },
      } } } };
    const authored = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget },
      blocks: [
        { kind: 'loop', id: 'indices',
          repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
            items: { kind: 'literal', value: [1, 0] } },
          body: [{ kind: 'step', id: 'read-index', document: { text: 'Read position', references: [], attachments: [] },
            input: [{ kind: 'item', field: 'value' }], result: { kind: 'json', schema: {
              type: 'object', properties: { choice: { type: 'number' } }, required: ['choice'], additionalProperties: false,
            } } }] },
        { kind: 'loop', id: 'checks',
          repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
            items: { kind: 'literal', value: ['blue', 'green'] } },
          body: [{ kind: 'step', id: 'check', document: { text: 'Read observation', references: [], attachments: [] },
            input: [{ kind: 'item', field: 'value' }], result: { kind: 'text' } }] },
        { kind: 'step', id: 'follow-up', document: { text: 'Use new reading', references: [], attachments: [] },
          input: [selector], result: { kind: 'text' } },
      ],
    });
    const renamed = version === 'renamed' ? renameWorkflowResultField(authored, 'read-index', 'choice', 'position') : authored;
    const definition = WorkflowDefinitionV1Schema.parse(JSON.parse(JSON.stringify(renamed)));
    const materialization = {
      definition,
      context: { source: { kind: 'inline' as const }, inputs: {}, machineId: workspace.machineId,
        executionTarget: { kind: 'session' as const }, workspaceTarget: { project: workspace },
        authorization: { principal: { kind: 'host' as const } } },
      effects: { resolveTargetAvailability: async () => true },
    };
    const accept = async (payload: JsonValue) => {
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ ...materialization, admission: {
        kind: 'trigger', workDepth: 0, eventOccurrence: { event, payload },
        admitLeaf: async () => ({ ok: true, stamped: { workDepth: 0 } }),
      } });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      return WorkflowAcceptedSnapshotV1Schema.parse(JSON.parse(JSON.stringify(accepted.snapshot)));
    };
    const followUps: unknown[] = [];
    const run = (runId: string, snapshot: Awaited<ReturnType<typeof accept>>) => createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async ({ step, input, beforeInputAdmission }) => {
        await beforeInputAdmission();
        if (step.id === 'read-index') {
          return { kind: 'completed', resultEncoding: 'typed', result: { [version === 'renamed' ? 'position' : 'choice']: input.values[0]! } };
        }
        if (step.id === 'follow-up') followUps.push(input.values[0]);
        return { kind: 'completed', result: String(input.values[0]) };
      },
    }).run({ ...snapshot, runId });

    const original = await accept({ position: 1, unselected: 'outside the reference' });
    expect(original.triggerEventValues).toEqual([{ event, path: ['position'], value: 1 }]);
    await expect(run('event-item-first', original)).resolves.toMatchObject({ state: 'succeeded' });

    const replay = await materializeWorkflowAcceptedSnapshotV1({ ...materialization, admission: { kind: 'user' },
      replay: { snapshot: original } });
    if (!replay.ok) throw new Error(JSON.stringify(replay.error));
    await expect(run('event-item-replay', replay.snapshot)).resolves.toMatchObject({ state: 'succeeded' });
    expect(followUps).toEqual(['blue', 'blue']);

    const absent = await accept({ unselected: 'outside the reference' });
    await expect(run('event-item-absent', absent)).resolves.toMatchObject({ state: 'failed', reason: 'missing_reference' });
    expect(followUps).toEqual(['blue', 'blue']);
  });

  it.each([true, false])('uses a root-only Event fingerprint for the selected Event (%s)', async (matching) => {
    const event = { pluginId: 'example.events', localId: 'review-requested' };
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const fingerprint = 'head-42';
    const definition = {
      version: 1,
      inputs: [],
      defaults: { agentTarget },
      observationFingerprint: { kind: 'trigger_event', event, path: ['head'] },
      blocks: [{
        kind: 'step', id: 'review', input: [], result: { kind: 'text' },
        document: { text: 'Review the new head.', references: [], attachments: [] },
      }],
    } satisfies WorkflowDefinitionV1;
    const materialize = () => materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId,
        executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace },
        authorization: { principal: { kind: 'host' } } },
      effects: { resolveTargetAvailability: async () => true },
      admission: { kind: 'trigger', workDepth: 0,
        eventOccurrence: { event: matching ? event : { ...event, localId: 'other-review' },
          payload: { head: fingerprint, unselected: 'outside the reference' } },
        admitLeaf: async () => ({ ok: true, stamped: { workDepth: 0 } }) },
    });
    const dispatched: string[] = [];
    const reservations: JsonValue[] = [];
    const createCoordinator = () => createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async ({ step, beforeInputAdmission }) => {
        await beforeInputAdmission();
        dispatched.push(step.id);
        return { kind: 'completed', result: 'reviewed' };
      },
    });
    const acceptedFingerprints = new Set<JsonValue>();
    const reserveObservation = async (value: JsonValue) => {
      reservations.push(value);
      if (acceptedFingerprints.has(value)) return false;
      acceptedFingerprints.add(value);
      return true;
    };
    const runOccurrence = async (runId: string) => {
      const accepted = await materialize();
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const result = await createCoordinator().run({ ...accepted.snapshot, runId, reserveObservation });
      return { result, sealedValues: accepted.snapshot.triggerEventValues ?? [] };
    };
    const first = await runOccurrence('d1-root-event-first');
    const repeat = await runOccurrence('d1-root-event-repeat');
    expect(first.result).toMatchObject(matching ? { state: 'succeeded' } : { state: 'failed', reason: 'missing_reference' });
    expect(repeat.result).toMatchObject(matching
      ? { state: 'skipped', skippedReason: 'unchanged' }
      : { state: 'failed', reason: 'missing_reference' });
    expect(dispatched).toEqual(matching ? ['review'] : []);
    expect(reservations).toEqual(matching ? [fingerprint, fingerprint] : []);
    const expectedValues = matching ? [{ event, path: ['head'], value: fingerprint }] : [];
    expect(first.sealedValues).toEqual(expectedValues);
    expect(repeat.sealedValues).toEqual(expectedValues);
  });

  it('D1-R5-BROKER: fails closed for foreign requester without live RequesterAccountActionContext (never falling back to installed Account)', async () => {
    const { openWorkflowCodeModeMcpBroker } = await import('./daemonRuntime');
    await expect(openWorkflowCodeModeMcpBroker({
      directory: process.cwd(),
      context: {
        surface: 'agent',
        authority: 'account_automation',
        runtimeAccountId: 'acct-foreign',
        externalActionCredential: { accountId: 'acct-foreign', principalId: 'acct-foreign', credentialId: 'tok-1', grant: {} as never },
      },
      signal: new AbortController().signal,
      installedAccountId: 'acct-installed',
      installedCredentials: { token: 'installed-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
      machineId: 'machine-1',
      serverId: 'home-1',
      isAcceptedAuthorizationCurrent: async () => true,
    })).rejects.toMatchObject({
      code: 'requester_account_context_unavailable',
    });
  });

  it('W6B-D1-PRESPAWN-RECOVERY: reclaims a pre-spawn Code waiting_for_approval hold without settling outcome_uncertain and launches once approved', async () => {
    const { createActionExecutor, ActionsSettingsV1Schema } = await import('@happier-dev/protocol');
    const store = createInMemoryWorkflowCoordinatorStore();
    let approvalCreatedCount = 0;
    const firstObserveAbort = new AbortController();
    let firstObserveStarted!: () => void;
    const firstObserveReady = new Promise<void>((resolve) => { firstObserveStarted = resolve; });

    const makeAction = (observeApproval: NonNullable<Parameters<typeof createTestWorkflowCoordinator>[0]['action']>['observeApproval']) => ({
      executor: createActionExecutor({
        readApprovedOperation: async () => null,
        approvalsCreate: async () => {
          approvalCreatedCount += 1;
          return { artifactId: `code-prespawn-art-${approvalCreatedCount}` };
        },
        machineCommandRun: async () => {
          throw new Error('placeholder command must not execute');
        },
      } as never),
      buildContext: async (execution: any) => ({
        surface: 'agent' as const,
        authority: 'account_automation' as const,
        serverId: 'home-1',
        runtimeAccountId: 'acct-1',
        executionRunTargetMachineId: execution.workspace.machineId,
        executionRunWorkflowRunId: execution.runId,
        actionCaller: {
          kind: 'workflowRun' as const,
          runId: execution.runId,
          authorization: execution.authorization,
          authenticatedStarterV1: {
            requestRef: 'authenticated-start',
            requester: { serverId: 'home-1', accountId: 'acct-1' },
          },
        },
        actionsSettings: ActionsSettingsV1Schema.parse({
          v: 1,
          actions: { 'machines.command.run': { approvalRequiredSurfaces: ['agent'] } },
        }),
      }),
      observeApproval,
      observeRun: async () => ({ kind: 'outcome_uncertain' as const, code: 'unused' }),
    });

    const definition = {
      version: 1 as const,
      inputs: [],
      defaults: { agentTarget },
      blocks: [
        {
          kind: 'code' as const,
          id: 'guarded-code',
          code: 'return { outcome: "continue", summary: "launched-after-reclaim" };',
          timeoutMs: 10_000,
          input: [],
        },
      ],
      finalOutput: { kind: 'result' as const, producer: { blockId: 'guarded-code', scope: { kind: 'current' as const } }, path: [] },
    };

    // First coordinator enters pre-spawn waiting_for_approval, then gets interrupted/reclaimed before worker launch.
    const firstCoordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: makeAction(async ({ signal }) => {
        firstObserveStarted();
        return await new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ ok: false, errorCode: 'cancelled', error: 'cancelled' }), { once: true });
        });
      }),
    });

    const firstRunPromise = firstCoordinator.run({
      runId: 'w6b-d1-prespawn-reclaim',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      signal: firstObserveAbort.signal,
    });
    await firstObserveReady;
    firstObserveAbort.abort();
    await expect(firstRunPromise).rejects.toThrow();
    expect(approvalCreatedCount).toBe(1);

    // Second coordinator reclaims the same durable store while still in pre-spawn waiting_for_approval.
    const observedArtifacts: string[] = [];
    const secondCoordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: makeAction(async ({ artifactId }) => {
        observedArtifacts.push(artifactId);
        return { ok: true, result: { exitCode: 0, stdout: '', stderr: '' } };
      }),
    });

    const reclaimedOutcome = await secondCoordinator.run({
      runId: 'w6b-d1-prespawn-reclaim',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(reclaimedOutcome.state, JSON.stringify(reclaimedOutcome)).toBe('succeeded');
    expect(approvalCreatedCount).toBe(1);
    expect(observedArtifacts).toEqual(['code-prespawn-art-1']);
    if (reclaimedOutcome.state === 'succeeded') {
      expect(reclaimedOutcome.finalOutput).toEqual({ outcome: 'continue', summary: 'launched-after-reclaim' });
    }
  });

  it('W6B-D1-DEFERRED-APPROVAL: resolves deferred Code approval via approval.request.decide without executing placeholder shell command', async () => {
    const { createActionExecutor, ActionsSettingsV1Schema } = await import('@happier-dev/protocol');
    const store = createInMemoryWorkflowCoordinatorStore();
    const storedApprovals = new Map<string, any>();
    const machineCommandCalls: unknown[] = [];

    const executor = createActionExecutor({
      readApprovedOperation: async () => null,
      approvalsCreate: async ({ request }) => {
        const artifactId = 'code-deferred-art-1';
        storedApprovals.set(artifactId, request);
        return { artifactId };
      },
      approvalsGet: async ({ artifactId }) => storedApprovals.get(artifactId) ?? null,
      approvalsUpdate: async ({ artifactId, request }) => {
        storedApprovals.set(artifactId, request);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
      machineCommandRun: async (input) => {
        machineCommandCalls.push(input);
        return { ok: false, errorCode: 'command_failed', error: 'placeholder command should never run' };
      },
    } as never);

    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        executor,
        buildContext: async (execution) => ({
          surface: 'agent',
          authority: 'account_automation',
          serverId: 'home-1',
          serverIdentityId: 'home-1',
          runtimeAccountId: 'acct-1',
          executionRunTargetMachineId: execution.workspace.machineId,
          executionRunWorkflowRunId: execution.runId,
          actionCaller: {
            kind: 'workflowRun',
            runId: execution.runId,
            authorization: execution.authorization,
            authenticatedStarterV1: {
              requestRef: 'authenticated-start',
              requester: { serverId: 'home-1', accountId: 'acct-1' },
            },
          },
          actionsSettings: ActionsSettingsV1Schema.parse({
            v: 1,
            actions: { 'machines.command.run': { approvalRequiredSurfaces: ['agent'] } },
          }),
        }),
        observeApproval: async ({ artifactId }) => {
          // Real human approval decision through canonical approval.request.decide!
          const decided = await executor.execute(
            'approval.request.decide',
            { artifactId, decision: 'approve' },
            {
              surface: 'ui',
              authority: 'present_user',
              serverId: 'home-1',
              serverIdentityId: 'home-1',
              runtimeAccountId: 'acct-1',
            },
          );
          if (!decided.ok) return decided;
          const updated = storedApprovals.get(artifactId);
          return updated?.execution?.ok
            ? { ok: true, result: updated.execution.result }
            : { ok: false, errorCode: updated?.execution?.errorCode ?? 'approval_execution_missing', error: 'missing execution receipt' };
        },
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });

    const outcome = await coordinator.run({
      runId: 'w6b-d1-deferred-approval',
      inputs: {},
      definition: {
        version: 1,
        inputs: [],
        defaults: { agentTarget },
        blocks: [
          {
            kind: 'code',
            id: 'guarded-code',
            code: 'return { outcome: "continue", summary: "ran-cleanly" };',
            timeoutMs: 10_000,
            input: [],
          },
        ],
        finalOutput: { kind: 'result', producer: { blockId: 'guarded-code', scope: { kind: 'current' } }, path: [] },
      },
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });

    expect(machineCommandCalls).toEqual([]);
    expect(outcome.state, JSON.stringify(outcome)).toBe('succeeded');
    if (outcome.state === 'succeeded') {
      expect(outcome.finalOutput).toEqual({ outcome: 'continue', summary: 'ran-cleanly' });
    }
  });

  it('AUDIT-W7A-D1: interruption during Code approval preparation or reclaim-before-rejoin keeps pre-spawn lifecycle and never settles outcome_uncertain', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const definition = {
      version: 1 as const,
      inputs: [],
      defaults: { agentTarget },
      blocks: [
        {
          kind: 'code' as const,
          id: 'guarded-code',
          code: 'return { outcome: "continue", summary: "ok-after-two-interrupts" };',
          timeoutMs: 10_000,
          input: [],
        },
      ],
      finalOutput: { kind: 'result' as const, producer: { blockId: 'guarded-code', scope: { kind: 'current' as const } }, path: [] },
    };

    // 1. Interrupt during approval preparation (executor.prepare aborts before any approval artifact or worker exists).
    const prepAbort = new AbortController();
    let prepStarted!: () => void;
    const prepReady = new Promise<void>((r) => { prepStarted = r; });
    const firstCoordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        buildContext: async () => ({ surface: 'agent', authority: 'account_automation', serverId: 'home-1' }),
        executor: {
          prepare: async () => {
            prepStarted();
            return await new Promise((_resolve, reject) => {
              prepAbort.signal.addEventListener('abort', () => reject(new Error('interrupted_during_prepare')), { once: true });
            });
          },
        } as never,
        observeApproval: async () => ({ ok: true, result: {} }),
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });

    const firstRun = firstCoordinator.run({
      runId: 'w7a-d1-interrupt-windows',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      signal: prepAbort.signal,
    });
    await prepReady;
    prepAbort.abort();
    await expect(firstRun).rejects.toThrow();

    // Persisted row MUST still be `pending`, never `running`!
    const afterPrepInterrupt = await store.readCurrent({
      runId: 'w7a-d1-interrupt-windows',
      blockId: 'guarded-code',
      scope: { kind: 'current' },
      memberOrdinal: '0',
    });
    expect(afterPrepInterrupt?.lifecycle).toBe('pending');

    // 2. Reclaim creates approval wait, then aborts while waiting; next reclaim aborts during buildContext BEFORE observeApproval rejoins.
    const waitAbort = new AbortController();
    let waitStarted!: () => void;
    const waitReady = new Promise<void>((r) => { waitStarted = r; });
    const secondCoordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        buildContext: async () => ({ surface: 'agent', authority: 'account_automation', serverId: 'home-1' }),
        executor: {
          prepare: async () => ({
            kind: 'settled' as const,
            result: {
              ok: true as const,
              result: {
                kind: 'approval_request_created',
                artifactId: 'art-w7a-1',
                actionId: 'machines.command.run',
              },
            },
          }),
        } as never,
        observeApproval: async ({ signal }) => {
          waitStarted();
          return await new Promise((resolve) => {
            signal.addEventListener('abort', () => resolve({ ok: false, errorCode: 'cancelled', error: 'cancelled' }), { once: true });
          });
        },
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });
    const secondRun = secondCoordinator.run({
      runId: 'w7a-d1-interrupt-windows',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      signal: waitAbort.signal,
    });
    await waitReady;
    waitAbort.abort();
    await expect(secondRun).rejects.toThrow();

    // Reclaim #3 interrupts in buildContext BEFORE observeApproval is even called.
    const thirdCoordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        buildContext: async () => { throw new Error('interrupted_before_rejoin'); },
        executor: { prepare: async () => { throw new Error('should not re-prepare'); } } as never,
        observeApproval: async () => { throw new Error('should not reach observeApproval'); },
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });
    await expect(thirdCoordinator.run({
      runId: 'w7a-d1-interrupt-windows',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    })).rejects.toThrow('interrupted_before_rejoin');

    // Persisted row MUST still be `waiting_for_approval`, NOT `running`!
    const afterReclaimInterrupt = await store.readCurrent({
      runId: 'w7a-d1-interrupt-windows',
      blockId: 'guarded-code',
      scope: { kind: 'current' },
      memberOrdinal: '0',
    });
    expect(afterReclaimInterrupt?.lifecycle).toBe('waiting_for_approval');

    // 4. Final reclaim rejoins observeApproval cleanly and completes without outcome_uncertain.
    const observedArtifacts: string[] = [];
    const fourthCoordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        buildContext: async () => ({ surface: 'agent', authority: 'account_automation', serverId: 'home-1' }),
        executor: { prepare: async () => { throw new Error('should not re-prepare'); } } as never,
        observeApproval: async ({ artifactId }) => {
          observedArtifacts.push(artifactId);
          return { ok: true, result: { exitCode: 0, stdout: '', stderr: '' } };
        },
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });
    const finalOutcome = await fourthCoordinator.run({
      runId: 'w7a-d1-interrupt-windows',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(finalOutcome.state, JSON.stringify(finalOutcome)).toBe('succeeded');
    expect(observedArtifacts).toEqual(['art-w7a-1']);
    if (finalOutcome.state === 'succeeded') {
      expect(finalOutcome.finalOutput).toEqual({ outcome: 'continue', summary: 'ok-after-two-interrupts' });
    }
  });

  it('AUDIT-W7B-D1: workspace unavailable before pre-spawn approval rejoin writes needs_attention and next reclaim rejoins approval instead of settling outcome_uncertain', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const definition: WorkflowDefinition = {
      version: 1,
      inputs: [],
      defaults: { agentTarget },
      blocks: [
        {
          kind: 'code',
          id: 'guarded-code-ws',
          code: 'return { outcome: "continue", summary: "ok-after-workspace-unavailable" };',
          timeoutMs: 10_000,
          input: [],
        },
      ],
      finalOutput: { kind: 'result', producer: { blockId: 'guarded-code-ws', scope: { kind: 'current' } }, path: [] },
    };

    // 1. First run creates pre-spawn approval and aborts while waiting for approval.
    const waitAbort = new AbortController();
    let waitStarted!: () => void;
    const waitReady = new Promise<void>((r) => { waitStarted = r; });
    const firstCoordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        buildContext: async () => ({ surface: 'agent', authority: 'account_automation', serverId: 'home-1' }),
        executor: {
          prepare: async () => ({
            kind: 'settled' as const,
            result: {
              ok: true as const,
              result: {
                kind: 'approval_request_created',
                artifactId: 'art-w7b-ws-1',
                actionId: 'machines.command.run',
              },
            },
          }),
        } as never,
        observeApproval: async ({ signal }) => {
          waitStarted();
          return await new Promise((resolve) => {
            signal.addEventListener('abort', () => resolve({ ok: false, errorCode: 'cancelled', error: 'cancelled' }), { once: true });
          });
        },
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });
    const firstRun = firstCoordinator.run({
      runId: 'w7b-d1-ws-unavailable',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      signal: waitAbort.signal,
    });
    await waitReady;
    waitAbort.abort();
    await expect(firstRun).rejects.toThrow();

    // 2. Reclaim while retained workspace is temporarily unavailable -> commits needs_attention (no Code worker ever launched).
    const unavailableCoordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: false, code: 'workspace_unavailable' }),
      action: {
        buildContext: async () => { throw new Error('should not buildContext when workspace is unavailable'); },
        executor: { prepare: async () => { throw new Error('should not re-prepare'); } } as never,
        observeApproval: async () => { throw new Error('should not reach observeApproval'); },
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });
    const unavailableOutcome = await unavailableCoordinator.run({
      runId: 'w7b-d1-ws-unavailable',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(unavailableOutcome.state).toBe('interrupted');

    const rowAfterWsUnavailable = await store.readCurrent({
      runId: 'w7b-d1-ws-unavailable',
      blockId: 'guarded-code-ws',
      scope: { kind: 'current' },
      memberOrdinal: '0',
    });
    expect(rowAfterWsUnavailable?.lifecycle).toBe('needs_attention');

    // 3. Reclaim once workspace is available again -> must rejoin persisted pre-spawn approval and succeed, NOT settle outcome_uncertain!
    const observedArtifacts: string[] = [];
    const recoveredCoordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
      action: {
        buildContext: async () => ({ surface: 'agent', authority: 'account_automation', serverId: 'home-1' }),
        executor: { prepare: async () => { throw new Error('should not re-prepare'); } } as never,
        observeApproval: async ({ artifactId }) => {
          observedArtifacts.push(artifactId);
          return { ok: true, result: { exitCode: 0, stdout: '', stderr: '' } };
        },
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });
    const finalOutcome = await recoveredCoordinator.run({
      runId: 'w7b-d1-ws-unavailable',
      inputs: {},
      definition,
      executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    expect(finalOutcome.state, JSON.stringify(finalOutcome)).toBe('succeeded');
    expect(observedArtifacts).toEqual(['art-w7b-ws-1']);
    if (finalOutcome.state === 'succeeded') {
      expect(finalOutcome.finalOutput).toEqual({ outcome: 'continue', summary: 'ok-after-workspace-unavailable' });
    }
  });
});

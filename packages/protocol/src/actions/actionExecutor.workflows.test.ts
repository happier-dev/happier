import { describe, expect, it, vi } from 'vitest';

import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { createWorkflowActionExecutor } from './executor/workflowAccountActions.js';
import { createActionAutomationHttpPortV1, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from './executor/actionAutomationAdmission.js';
import { createWorkflowDefinitionActions } from './executor/workflowDefinitions.js';
import { createWorkflowAccountRunActionOwner } from './executor/workflowRunActions.js';
import { resolveWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionResolverV1.js';
import { getBuiltinWorkflowCatalogV1 } from '../workflows/builtins/catalog.js';
import { getActionSpec } from './actionSpecs.js';
import { resolveActionCatalogSurfaceProjection } from './actionCatalog.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { ApprovalRequestV2Schema, type ApprovalRequest, type StoredApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { createBlockingApprovalCoordinator } from './blockingApprovalCoordinator.js';
import { ActionExecuteFailureSchema } from './actionExecutionResult.js';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpError, projectExternalActionHttpFailureV1 } from './externalActionHttpError.js';
import { createPqAccountForeignMachineFailure } from '../sessions/creation/sessionMachineEncryptionAdmission.js';
import { WorkflowActionFailureV1Schema } from '../workflows/workflowProgressV1.js';
import { PLAN_WITH_A_PANEL_WORKFLOW_V1 } from '../workflows/builtins/planWithAPanel.js';
import { workflowDefinitionPreviewStepsV1 } from '../workflows/workflowStepLabel.js';
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, ActionIdSchema, WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from './actionIds.js';
import { resolveExternalActionTargetFromInputV1 } from './externalActionTargetSelectors.js';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from './workflowTriggerActionIds.js';
import { evaluateMetricAnomaly } from '../workflows/workflowMetricAnomalyV1.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { prepareApprovalRequest } from './executor/approvalPreparation.js';
import { bindPresentUserActionConfirmationV1 } from './executor/approvalReview.js';
import { computeActionInputApprovalDigestV1, computeActionReviewDigestV1 } from './decisionAuthority.js';
import { ExternalActionExecutionAuthorizationV1Schema } from './externalActionApi.js';
import { WorkflowRunStartRequestV1Schema, WorkflowRunStartResultV1Schema } from '../workflows/actionsV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import type { ActionExecutorContext } from './executor/types.js';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from './actionCatalog.js';

function workflowWithIngressBoundary(resolveIngressContext: NonNullable<Parameters<typeof createWorkflowActionExecutor>[0]['resolveIngressContext']>) {
  const unexpected = (): never => { throw new Error('unexpected_workflow_effect'); };
  const definitions = createWorkflowDefinitionActions({
    artifactStore: { list: unexpected, read: unexpected, create: unexpected, update: unexpected, delete: unexpected },
    encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unexpected,
  });
  return createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions, resolveIngressContext,
    runs: createWorkflowAccountRunActionOwner({ definitions, storage: { execute: unexpected },
      resolveAccountId: unexpected, resolveEncryption: unexpected, normalizeAbsolutePath: () => null, randomBytes: unexpected }),
  });
}

describe('createActionExecutor (Workflow family)', () => {
  it('backtests the selected plugin depot once and preserves the binding through refusal and retry', async () => {
    const day = 86_400_000;
    const previewTo = 80 * day;
    const action = { pluginId: 'example.dispatch-board', localId: 'read-series' };
    const calls: unknown[] = [];
    let access = true;
    let unit = 'parcels';
    const executor = createActionExecutor({ invokeContributedAction: async request => {
      calls.push(request.input);
      if (!access) return { ok: false, errorCode: 'plugin_action_unavailable', error: 'plugin_action_unavailable' };
      const { depot } = readRecord(request.input);
      return { ok: true, result: {
        kind: 'series', measure: 'dispatched', unit, subject: depot,
        period: { from: 44 * day, to: previewTo },
        series: {
          periods: [{ period: { from: 78 * day, to: 79 * day }, value: depot === 'east' ? 45 : 12 }],
          missingPeriods: [{ from: 77 * day, to: 78 * day }],
          ...(depot === 'west' ? { truncatedTail: { from: 79 * day, to: previewTo } } : {}),
          provenance: { queryRef: depot, completeness: { complete: true } },
        },
      } };
    } });
    const read = (depot: string) => executor.execute(WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, {
      source: { action, inputs: { depot }, measure: 'dispatched', unit: 'parcels', subject: depot,
        granularity: 'day', rangeInput: 'window' },
      previewTo, kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 25,
    }, { surface: 'cli', authority: 'account_automation', runtimeAccountId: 'requester',
      actionCaller: { kind: 'host' }, bypassApprovals: true });

    await expect(read('east')).resolves.toMatchObject({ ok: true, result: { kind: 'available',
      points: [{ evaluation: { kind: 'anomaly' } }], source: { missingPeriods: [{ from: 77 * day, to: 78 * day }] } } });
    await expect(read('west')).resolves.toMatchObject({ ok: true, result: { kind: 'available',
      source: { truncatedTail: { from: 79 * day, to: previewTo } } } });
    unit = 'boxes';
    await expect(read('east')).resolves.toMatchObject({ ok: true, result: { kind: 'unavailable', reason: 'unit_changed' } });
    unit = 'parcels';
    access = false;
    await expect(read('east')).resolves.toMatchObject({ ok: false, errorCode: 'plugin_action_unavailable' });
    access = true;
    await expect(read('east')).resolves.toMatchObject({ ok: true, result: { kind: 'available' } });
    expect(calls).toEqual(['east', 'west', 'east', 'east', 'east'].map(depot => ({
      depot, window: { from: 44 * day, to: previewTo },
    })));
  });

  it('keeps the selected read live until the person approves and invokes it with the original input', async () => {
    const coordinator = createBlockingApprovalCoordinator();
    const approvals = new Map<string, ApprovalRequest>();
    const invokes: Parameters<NonNullable<ActionExecutorDeps['invokeContributedAction']>>[0][] = [];
    const day = 86_400_000;
    const action = { pluginId: 'example.dispatch-board', localId: 'read-series' };
    const from = 44 * day;
    const to = 80 * day;
    const privateOperand = 'synthetic-selected-reading-custody';
    const input = {
      source: { action, inputs: { depot: 'east', connection: { password: privateOperand } },
        measure: 'dispatched', unit: 'parcels', subject: 'east', granularity: 'day', rangeInput: 'window' },
      previewTo: to, kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 25,
    };
    const artifactId = 'selected-read-approval';
    const executor = createActionExecutor({
      approvalsCreate: async ({ request }) => { approvals.set(artifactId, request); return { artifactId }; },
      approvalsGet: async () => approvals.get(artifactId) ?? null,
      approvalsUpdate: async ({ request }) => { approvals.set(artifactId, request); return { ok: true }; },
      approvalsWaitForDecision: coordinator.waitForDecision,
      isApprovalExecutionOriginCurrent: async () => true,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
        actions: { [WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } },
      }),
      invokeContributedAction: async request => {
        invokes.push(request);
        return { ok: true, result: { kind: 'series', measure: 'dispatched', unit: 'parcels', subject: 'east',
          period: { from, to }, series: { periods: [{ period: { from: to - day, to }, value: 40 }],
            provenance: { queryRef: 'east', completeness: { complete: true } } } } };
      },
    });
    try {
      const pending = executor.execute(WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, input, {
        surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
        serverId: 'home', runtimeAccountId: 'requester', defaultSessionMachineId: 'originating-agent-machine',
        actionRequestId: 'selected-reading-attempt',
      });
      await Promise.race([
        vi.waitFor(() => expect(coordinator.getLiveWaiterCount(artifactId)).toBe(1)),
        pending.then(result => { throw new Error(`Action settled before approval: ${JSON.stringify(result)}`); }),
      ]);
      const request = approvals.get(artifactId);
      if (!request) throw new Error('Expected the stored approval');
      expect(request.actionArgs).not.toHaveProperty('source.inputs');
      expect(JSON.stringify(request)).not.toContain(privateOperand);
      expect(invokes).toEqual([]);

      await coordinator.resolveBlockingDecision({ artifactId, request, decision: 'approve', decisionAuthority: 'present_user' });

      const result = await pending;
      expect(result, result.ok ? undefined : JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'available' } });
      expect(invokes).toHaveLength(1);
      expect(invokes[0]).toMatchObject({ action, input: { ...input.source.inputs, window: { from, to } },
        context: { runtimeAccountId: 'requester' } });
      expect(JSON.stringify(approvals.get(artifactId))).not.toContain(privateOperand);
    } finally { coordinator.dispose(); }
  });

  it('previews the notices from an ordered threshold condition with a severe limit', async () => {
    const day = 86_400_000;
    const readings = [8, 8, 4, 3, 10, 4, 4];
    const periods = readings.map((value, index) => ({
      period: { from: (30 + index) * day, to: (31 + index) * day },
      value,
    }));
    const executor = createActionExecutor({ invokeContributedAction: async () => ({
      ok: true, result: { periods, missingPeriods: [], provenance: { queryRef: { rowId: 'metric' },
        completeness: { complete: true } } },
    }) });
    const result = await executor.execute(WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, {
      viewRef: { artifactId: 'view-1', revision: { headerVersion: 1, bodyVersion: 2 } },
      previewTo: 37 * day, granularity: 'day', seasonality: 'none',
      kind: 'threshold', direction: 'below', threshold: 9, severeThreshold: 5, consecutiveReadings: 2,
    }, { surface: 'cli', authority: 'account_automation', runtimeAccountId: 'requester',
      serverId: 'home', actionCaller: { kind: 'host' }, bypassApprovals: true });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error('backtest failed');
    const output = getActionSpec(WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1).outputSchema?.parse(result.result);
    expect(output).toMatchObject({ kind: 'available' });
    const { points } = output as { points: { notice?: string }[] };
    expect(points.map(point => point.notice)).toEqual([
      undefined, 'breach', 'severe', undefined, 'recovery', 'severe', undefined,
    ]);
  });

  it.each([['cli', 'anomaly'], ['mcp', 'anomaly'], ['cli', 'percent_change']] as const)(
    'backtests %s %s through one admitted Data View series Action with an interior gap', async (surface, kind) => {
    const day = 86_400_000;
    const previewTo = 80 * day;
    const viewRef = { artifactId: 'view-1', revision: { headerVersion: 1, bodyVersion: 2 } };
    const periods = Array.from({ length: 36 }, (_, index) => ({ period: {
      from: (44 + index) * day, to: (45 + index) * day },
    value: index === 35 ? 40 : kind === 'percent_change' && index === 8 ? 0 : 10 }));
    const missingPeriod = periods[10]!.period;
    const measuredPeriods = periods.filter(point => point.period !== missingPeriod);
    const calls: Parameters<NonNullable<ActionExecutorDeps['invokeContributedAction']>>[0][] = [];
    const executor = createActionExecutor({ invokeContributedAction: async request => {
      calls.push(request);
      return { ok: true, result: { periods: measuredPeriods,
        missingPeriods: [missingPeriod], provenance: { queryRef: { rowId: 'query-1' },
        completeness: { complete: true } } } };
    } });
    const context = { surface, authority: 'account_automation' as const,
      runtimeAccountId: 'requester', serverId: 'home', actionCaller: { kind: 'host' as const }, bypassApprovals: true };
    const input = {
      viewRef, previewTo, granularity: 'day', seasonality: 'none' as const,
      ...(kind === 'anomaly' ? { robustScoreThreshold: 3 } : { kind, direction: 'increase' as const, percentThreshold: 200 }),
      minAbsoluteChange: 5, minPercentChange: 10,
      ...(surface === 'mcp' ? { machineId: 'executing-machine' } : {}),
    };
    if (surface === 'mcp') {
      expect(resolveExternalActionTargetFromInputV1(WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, input, context))
        .toEqual({ kind: 'machine', machineId: 'executing-machine' });
    }
    const result = await executor.execute(WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, input, context);
    expect(result).toMatchObject({ ok: true, result: { kind: 'available',
      previewRange: { from: 50 * day, to: previewTo } } });
    expect(result.ok && (result.result as { points: unknown[] }).points).toHaveLength(29);
    expect(result.ok && (result.result as { points: unknown[] }).points[0]).toMatchObject({
      period: { from: 50 * day, to: 51 * day }, evaluation: { kind: 'normal' },
    });
    const liveEvaluation = evaluateMetricAnomaly(measuredPeriods, input);
    expect(liveEvaluation.kind).toBe('anomaly');
    expect(result.ok && (result.result as { points: { evaluation: unknown }[] }).points.at(-1)?.evaluation).toEqual(liveEvaluation);
    if (kind === 'percent_change' && result.ok) {
      const output = getActionSpec(WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1).outputSchema?.parse(result.result);
      expect(output).toMatchObject({ kind: 'available' });
      expect((result.result as { points: unknown[] }).points[3]).toMatchObject({
        period: { from: 53 * day, to: 54 * day }, evaluation: { kind: 'no_comparable_baseline' },
      });
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ action: { pluginId: 'happier.analytics-views', localId: 'read-series' },
      input: { viewRef, range: { from: 44 * day, to: previewTo } },
      context: { runtimeAccountId: 'requester', actionCaller: { kind: 'host' } } });
  });
  it('discovers the bundled Workflow roster without accessing the Account library', async () => {
    const workflowAction = workflowWithIngressBoundary(() => { throw new Error('bundled_roster_needs_no_account'); });
    const executor = createActionExecutor({ workflowAction } as ActionExecutorDeps);
    const request = { optionsSourceId: 'workflows.builtins.available' };
    const ui = await executor.execute(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, request, { surface: 'ui' });

    expect(ui).toMatchObject({
      ok: true,
      result: { options: getBuiltinWorkflowCatalogV1().map(entry => ({ value: entry.id })) },
    });
    for (const surface of ['agent', 'cli', 'mcp'] as const) {
      await expect(executor.execute(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, request, { surface })).resolves.toEqual(ui);
    }
  });

  it('returns declared Workflow input names so discovery can recover and resolve a real consuming field', async () => {
    const consumer = { kind: 'workflow', workflow: 'builtin:plan-with-a-panel' } as const;
    const targetKey = 'agent:example.agent/planner';
    // Only the installed Agent inventory is a host boundary. Built-in lookup,
    // consumer-field admission and options-source dispatch remain real.
    const executor = createActionExecutor({ agentsBackendsList: async () => ({
      items: [{ targetKey, title: 'Planner' }],
    }) } as unknown as ActionExecutorDeps);
    const context = { surface: 'agent', authority: 'account_automation' } as const;

    expect(getActionSpec('action.options.resolve').inputSchema.safeParse({ consumer }).success).toBe(false);
    const refused = ActionExecuteFailureSchema.parse(await executor.execute('action.options.resolve', {
      consumer, fieldPath: 'inputs',
    }, context));
    expect(refused).toMatchObject({ errorCode: 'input_type_consumer_unavailable', details: {
      fieldPath: 'inputs', availableFields: PLAN_WITH_A_PANEL_WORKFLOW_V1.inputs.map(input => input.name),
    } });
    const fields = (refused.details as { availableFields: string[] }).availableFields;
    const fieldPath = fields.find(name => name === 'engines');
    expect(fieldPath).toBeDefined();
    const request = getActionSpec('action.options.resolve').inputSchema.parse({ consumer, fieldPath });
    const result = await executor.execute('action.options.resolve', request, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(result.errorCode);
    expect(getActionSpec('action.options.resolve').outputSchema!.parse(result.result)).toMatchObject({ fieldPath: 'engines',
      optionsSourceId: 'execution.backends.enabled', options: [{ value: targetKey, label: 'Planner' }] });
    await expect(executor.execute('action.options.resolve', {
      consumer: { ...consumer, workflow: 'builtin:missing' }, fieldPath: 'inputs',
    }, context)).resolves.toEqual({ ok: false, errorCode: 'input_type_consumer_unavailable', error: 'input_type_consumer_unavailable' });
  });
  it('discovers builtins and every Account library page through the real workflow owner', async () => {
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    // Only the Account Artifact transport is substituted; catalog, definition
    // filtering, paging and Action discovery stay real.
    const definitions = createWorkflowDefinitionActions({
      readPluginWorkflows: () => [{ workflow: 'plugin:example.recipe/check', pluginId: 'example.recipe',
        version: '1.2.3', title: 'Check changes', definition: getBuiltinWorkflowCatalogV1()[0]!.definition }],
      artifactStore: {
        list: async ({ cursor }) => {
          const index = cursor ? 1 : 0;
          return { items: [{ artifactId: ids[index]!, headerVersion: 1, bodyVersion: 1, updatedAt: 1,
            header: { kind: 'workflow-definition.v1', definitionId: ids[index],
              revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: index ? 'Shared recipe' : 'Own recipe' },
              previewSteps: workflowDefinitionPreviewStepsV1(getBuiltinWorkflowCatalogV1()[0]!.definition.blocks) },
            body: JSON.stringify({ kind: 'workflow-definition.v1', definition: getBuiltinWorkflowCatalogV1()[0]!.definition }),
            access: index ? 'view' : 'owner', ownerAccountId: index ? 'other-account' : 'account' }],
            ...(index ? {} : { nextCursor: ids[0] }) };
        },
        read: async () => { throw new Error('discovery_uses_listed_bodies'); },
        create: async () => { throw new Error('discovery_is_read_only'); },
        update: async () => { throw new Error('discovery_is_read_only'); },
        delete: async () => { throw new Error('discovery_is_read_only'); },
      },
      readWorkflowTriggerSummaries: async () => new Map(),
      encodeListCursor: (row) => row.artifactId,
      assertDefinitionWriteAllowed: () => { throw new Error('discovery_is_read_only'); },
    });
    let workflowEnabled = true;
    const executor = createActionExecutor({ workflowAction: createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: () => workflowEnabled, definitions,
      runs: createWorkflowAccountRunActionOwner({ definitions,
        storage: { execute: async () => { throw new Error('discovery_starts_no_run'); } },
        resolveAccountId: async () => 'account', resolveEncryption: async () => ({ kind: 'available',
          witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: () => null, randomBytes: () => { throw new Error('discovery_needs_no_keys'); } }),
    }) } as unknown as ActionExecutorDeps);
    for (const [actionId, fieldPath] of [['workflow.trigger.add', 'workflow'],
      ['workflow.run.start', 'source.workflow']] as const) {
      const result = await executor.execute('action.options.resolve', { actionId, fieldPath, draftInput: {} }, { surface: 'agent' });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { options: expect.arrayContaining([
        ...(actionId === 'workflow.run.start' ? [] : [{ value: ids[0], label: 'Own recipe' }, { value: ids[1], label: 'Shared recipe' }]),
        expect.objectContaining({ value: 'builtin:keep-going' }),
        expect.objectContaining({ value: 'builtin:plan-with-a-panel' }),
        { value: 'plugin:example.recipe/check', label: 'Check changes' },
      ]) } });
      if (actionId === 'workflow.run.start') expect(result).not.toMatchObject({ result: { options: expect.arrayContaining([
        expect.objectContaining({ value: ids[0] }),
      ]) } });
      expect(await resolveWorkflowDefinitionRefV1('builtin:plan-with-a-panel')).toMatchObject({ kind: 'catalog' });
    }
    workflowEnabled = false;
    const optionsRequest = { actionId: WORKFLOW_TRIGGER_ADD_ACTION_ID, fieldPath: 'workflow', draftInput: {} };
    const refusal = ActionExecuteFailureSchema.parse(await executor.execute(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1,
      optionsRequest, { surface: 'ui' }));
    expect(refusal).toMatchObject({ errorCode: 'content_unavailable' });
    await expect(executor.execute(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, optionsRequest, { surface: 'agent' })).resolves.toEqual(refusal);
  });
  it('routes a strict normalized input through the single Workflow dependency', async () => {
    const workflowAction = vi.fn(async () => ({
      valid: true,
      normalizedDefinition: {
        version: 1,
        inputs: [],
        defaults: {},
        blocks: [{
          kind: 'step',
          id: 'step-1',
          document: { text: 'Summarize', references: [], attachments: [] },
          input: [],
          result: { kind: 'text' },
        }],
      },
      issues: [],
      targetValidation: 'not_requested',
    }));
    const executor = createActionExecutor({
      workflowAction,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('workflow.validate', {
      definition: { blocks: ['Summarize'] },
    }, { surface: 'ui' })).resolves.toMatchObject({ ok: true });
    expect(workflowAction).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'workflow.validate',
      input: { definition: { blocks: ['Summarize'] } },
    }));
  });

  it.each(['mcp', 'voice'] as const)('reads Habits writing here through the shared Workflow owner on %s', async (surface) => {
    const unavailable = async (): Promise<never> => { throw new Error('destination_read_uses_no_artifacts'); };
    const definitions = createWorkflowDefinitionActions({
      artifactStore: { list: unavailable, read: unavailable, create: unavailable, update: unavailable, delete: unavailable },
      encodeListCursor: row => row.artifactId,
      assertDefinitionWriteAllowed: unavailable,
    });
    // Only storage and Account identity/material are boundaries. Surface
    // admission, family dispatch and destination filtering use the real owners.
    const requests: unknown[] = [];
    const runs = createWorkflowAccountRunActionOwner({
      definitions, resolveAccountId: async () => 'account',
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: () => null, randomBytes: () => { throw new Error('plain_read_needs_no_keys'); },
      storage: { execute: async operation => {
        if (operation.operation !== 'list') throw new Error('destination_read_only');
        requests.push(operation.request);
        return { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} };
      } },
    });
    const executor = createActionExecutor({
      workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions, runs }),
    } as unknown as ActionExecutorDeps);

    // Both surfaces read the same admitted destination history through Actions.
    const result = await executor.execute('workflow.run.list', { targetSessionId: 'destination' }, { surface });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { runs: [], metadataByRunId: {} } });
    expect(requests).toEqual([{ targetSessionId: 'destination' }]);
  });

  it('routes Workflow run summaries through the canonical host port', async () => {
    // The dependency is the external host port; the real Action admission and
    // dispatch below remain exercised.
    const summaries = { summaries: [], remainingSourceArtifactIds: [] };
    const input = { sourceArtifactIds: ['definition-1'], recent: 3 };
    const executor = createActionExecutor({
      workflowAction: async (args: Parameters<NonNullable<ActionExecutorDeps['workflowAction']>>[0]) => {
        if (args.actionId !== 'workflow.run.summaries') throw new Error('unexpected_workflow_host_dispatch');
        expect(args.input).toEqual(input);
        return summaries;
      },
    } as unknown as ActionExecutorDeps);
    await expect(executor.execute('workflow.run.summaries', input, { surface: 'mcp' }))
      .resolves.toEqual({ ok: true, result: summaries });
  });

  it('fails closed before execution when the Workflow dependency is absent', async () => {
    const executor = createActionExecutor({
    } as unknown as ActionExecutorDeps);
    await expect(executor.execute('workflow.validate', {
      definition: { blocks: ['Summarize'] },
    }, { surface: 'ui' })).resolves.toEqual({
      ok: false,
      errorCode: 'unsupported_action',
      error: 'unsupported_action:workflow.validate',
    });
  });

  it('rejects caller-supplied Workflow authorization before the Workflow owner runs', async () => {
    const workflowAction = vi.fn();
    const executor = createActionExecutor({
      workflowAction,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('workflow.run.start', {
      runId: '11111111-1111-4111-8111-111111111111',
      source: {
        kind: 'inline',
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'wait',
          document: { text: 'Continue', references: [], attachments: [] } }] },
      },
      authorization: {
        admittedPermissionCeiling: 'yolo',
        principal: { kind: 'host' },
      },
    }, {
      surface: 'api',
      authority: 'account_automation',
      actionCaller: { kind: 'host' },
      externalActionCredential: {
        accountId: 'account-1',
        principalId: 'principal-1',
        credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1,
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
      details: { issues: [expect.objectContaining({ code: 'unrecognized_keys', path: [] })] },
    });
    expect(workflowAction).not.toHaveBeenCalled();
  });

  it.each(['mcp', 'voice'] as const)('gives a start from %s its Run id, and keeps one that was given', async surface => {
    const started: string[] = [];
    const executor = createActionExecutor({ workflowAction: async (args: Parameters<NonNullable<ActionExecutorDeps['workflowAction']>>[0]) => {
      started.push(WorkflowRunStartRequestV1Schema.parse(args.input).runId);
      return { ok: false, errorCode: 'invalid_input', error: 'invalid_input' };
    } } as unknown as ActionExecutorDeps);
    const source = { kind: 'catalog', workflow: 'builtin:plan-with-a-panel' };
    const runId = '11111111-1111-4111-8111-111111111111';

    await executor.execute('workflow.run.start', { source }, { surface });
    await executor.execute('workflow.run.start', { source }, { surface });
    await executor.execute('workflow.run.start', { runId, source }, { surface });
    expect(started).toEqual([expect.any(String), expect.any(String), runId]);
    expect(new Set(started).size).toBe(3);

    // An id that is none stays refused, and a person's own client names its Run itself.
    await expect(executor.execute('workflow.run.start', { runId: 'mine', source }, { surface })).resolves.toMatchObject({ errorCode: 'invalid_parameters' });
    await expect(executor.execute('workflow.run.start', { source }, { surface: 'ui' })).resolves.toMatchObject({ errorCode: 'invalid_parameters' });
    expect(started).toHaveLength(3);
    expect(resolveActionCatalogSurfaceProjection(getActionSpec('workflow.run.start'), surface).inputHints?.fields.find(field => field.path === 'runId')?.required).not.toBe(true);
  });

  it('starts the approved Run under the id its approval was made with', async () => {
    let stored: StoredApprovalRequestV2 | null = null;
    const started: string[] = [];
    // Artifact persistence, its currentness and the Workflow owner are the boundaries.
    const executor = createActionExecutor({
      approvalsCreate: async ({ request }: { request: unknown }) => { stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request))); return { artifactId: 'start-approval' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }: { request: unknown }) => { stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request))); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      actionAutomations: createEmptyActionAutomationPortV1(),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { 'workflow.run.start': { approvalRequiredSurfaces: ['mcp'] } } }),
      workflowAction: async (args: Parameters<NonNullable<ActionExecutorDeps['workflowAction']>>[0]) => {
        started.push(WorkflowRunStartRequestV1Schema.parse(args.input).runId);
        return { ok: false, errorCode: 'invalid_input', error: 'invalid_input' };
      },
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('workflow.run.start', { source: { kind: 'catalog', workflow: 'builtin:plan-with-a-panel' } }, {
      surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' }, serverId: 'home-1', runtimeAccountId: 'account-1', actionRequestId: 'tool-start',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo' } },
    })).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const { runId } = WorkflowRunStartRequestV1Schema.parse(stored!.actionArgs);
    await executor.execute('approval.request.decide', { artifactId: 'start-approval', decision: 'approve' }, {
      surface: 'ui', authority: 'present_user', serverId: 'home-1', runtimeAccountId: 'account-1',
    });
    expect(started).toEqual([runId]);
  });

  it('host-stamps the effective controller permission for a direct start', async () => {
    // The ingress host reads plugin-owned schemas after the real family has
    // normalized authenticated permission context.
    const readIngress = vi.fn(async () => { throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' }); });
    const workflowAction = workflowWithIngressBoundary(readIngress);
    const executor = createActionExecutor({
      workflowAction,
      actionAutomations: createActionAutomationHttpPortV1({
        accountId: 'account-1',
        request: async (path, { method }) => {
          if (path !== AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 || method !== 'GET') throw new Error('Unexpected Automation request');
          return { v: 1, rows: [] };
        },
      }),
    } as unknown as ActionExecutorDeps);

    await executor.execute('workflow.run.start', {
      runId: '11111111-1111-4111-8111-111111111111',
      source: { kind: 'inline', definition: { blocks: ['Summarize'] } },
    }, {
      surface: 'api',
      authority: 'account_automation',
      actionCaller: { kind: 'host' },
      externalActionCredential: {
        accountId: 'account-1',
        principalId: 'principal-1',
        credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1,
      },
      externalActionTarget: {
        kind: 'machine',
        machineId: 'machine-1',
        project: { machineId: 'machine-1', directory: '/repo' },
      },
    });

    expect(readIngress).toHaveBeenCalledWith(expect.objectContaining({
      context: expect.objectContaining({ callerPermissionMode: 'yolo' }),
    }));
  });

  it('preserves a Workflow Run mediated source in the canonical Action permission context', async () => {
    // The ingress host reads plugin-owned schemas after the real family has
    // normalized authenticated permission context.
    const readIngress = vi.fn(async () => { throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' }); });
    const workflowAction = workflowWithIngressBoundary(readIngress);
    const executor = createActionExecutor({
      workflowAction,
    } as unknown as ActionExecutorDeps);

    await executor.execute('workflow.validate', { definition: { blocks: ['Summarize'] } }, {
      surface: 'agent',
      authority: 'account_automation',
      actionCaller: {
        kind: 'workflowRun',
        runId: 'run-parent',
        authorization: {
          admittedPermissionCeiling: 'read-only',
          principal: { kind: 'host' },
          sourceAuthority: {
            mediatorPluginId: 'happier.channels',
            sourceRef: 'channels:binding:binding-1',
            sourceRevisionOrEpoch: '4:7',
            remoteApprovalMaxScope: 'session',
          },
        },
      },
    });

    expect(readIngress).toHaveBeenCalledWith(expect.objectContaining({
      context: expect.objectContaining({
        callerPermissionMode: 'read-only',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'read-only',
          sourceAuthority: {
            kind: 'mediatedExternal',
            mediatorPluginId: 'happier.channels',
            sourceRef: 'channels:binding:binding-1',
            sourceRevisionOrEpoch: '4:7',
            admittedPermissionCeiling: 'read-only',
            remoteApprovalMaxScope: 'session',
          },
        },
      }),
    }));
  });

  it('forwards the host-stamped Action context separately from normalized Workflow input', async () => {
    const context = {
      surface: 'agent' as const,
      authority: 'account_automation' as const,
      actionCaller: { kind: 'host' as const },
      callerPermissionMode: 'yolo',
      causalPermissionAuthority: {
        kind: 'admittedSessionInputV1' as const,
        admittedPermissionCeiling: 'default',
      },
      sessionInputSource: {
        sourceSessionId: 'session-1',
        sourceTurnId: 'turn-1',
        via: 'mcp' as const,
      },
    };
    const readIngress = vi.fn<NonNullable<Parameters<typeof createWorkflowActionExecutor>[0]['resolveIngressContext']>>(async (args) => {
      expect(args.context).toMatchObject({
        ...context,
        callerPermissionMode: 'default',
      });
      expect(args.input).toEqual({
        definition: { blocks: ['Summarize'] },
      });
      expect(args.input).not.toHaveProperty('authorization');
      throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
    });
    const executor = createActionExecutor({
      workflowAction: workflowWithIngressBoundary(readIngress),
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('workflow.validate', {
      definition: { blocks: ['Summarize'] },
    }, context)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
    expect(readIngress).toHaveBeenCalledOnce();
  });

  it('admits a Home-confirmed foreign saved Workflow Start with the App-only credential disclosure', async () => {
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const input = WorkflowRunStartRequestV1Schema.parse({
      runId: '11111111-1111-4111-8111-111111111111',
      source: { kind: 'saved', definitionId: 'saved-workflow', revision: { headerVersion: 1, bodyVersion: 2 } },
    });
    const target = { kind: 'machine', machineId: 'controller',
      project: { machineId: 'controller', directory: '/workflow-project' } } as const;
    const context = {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      actionRequestId: 'start-press', serverId: 'home', runtimeAccountId: 'requester', externalActionTarget: target,
    } satisfies ActionExecutorContext;
    const requesterDisclosure = { custodianAccountId: 'custodian', effectiveAccessClass: 'full' } as const;
    const requesterDisclosureSummary = 'This Workflow signs in on the custodian’s Machine.';
    // Supply the App-specific presentation port and the already verified Home transport boundary.
    // Preparation, binding, comparison and dispatch use the real Action owners.
    const appReview = await prepareApprovalRequest({
      actionId, input, actionArgs: input, context,
      deps: {
        buildApprovalPreview: async ({ defaultPreview }) => ({
          ...defaultPreview,
          requesterCredentialDisclosure: {
            custodian: { accountId: requesterDisclosure.custodianAccountId, displayName: 'Custodian' },
            effectiveAccessClass: requesterDisclosure.effectiveAccessClass,
          },
          requesterDisclosureSummary,
          summary: [defaultPreview.summary, requesterDisclosureSummary].join('\n\n'),
        }),
      },
    });
    if (!appReview || 'ok' in appReview) throw new Error('Expected the App to prepare the Workflow review');
    const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'home-verified', binding: {
        serverIdentityId: 'home', accountId: 'requester', custodianAccountId: 'custodian',
        authentication: { kind: 'account', tokenEpoch: 0 },
        machineId: target.machineId, installationId: 'installed', actionId, requestId: context.actionRequestId,
        target, accountEncryptionMode: 'plain', admittedMachineRole: 'use', requestEnvelopeDigest: 'A'.repeat(43),
        workflowRequesterConfirmation: {
          runId: input.runId, inputDigest: computeActionInputApprovalDigestV1(actionId, input), requesterDisclosure,
        },
      },
    });
    const admitted = WorkflowRunStartResultV1Schema.parse({
      admission: 'created',
      run: {
        id: input.runId, machineId: target.machineId, sourceArtifactId: 'saved-workflow',
        ownerAccountId: 'requester', visibleTeamId: null, origin: { kind: 'direct' }, state: 'queued',
        revision: 0, workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        finishedAt: null, attentionSeenFailureAt: null, failureUnseen: false,
        invocationAttentionRequired: false, attentionRequired: false,
        availability: { pause: true, resumeBoundary: false, restoreWorkspace: false,
          cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    const workflowAction = vi.fn(async () => admitted);
    const receiver = createActionExecutor({ workflowAction,
      actionAutomations: createEmptyActionAutomationPortV1(context.runtimeAccountId) });
    const execute = (review: typeof appReview) => receiver.execute(actionId, input, {
      ...bindPresentUserActionConfirmationV1(actionId, input, context, computeActionReviewDigestV1(actionId, review)),
      externalActionExecutionAuthorization, interactivePresentation: 'unavailable',
    });
    const changedReview = {
      ...appReview,
      preview: { ...readRecord(appReview.preview), hostReviewedContent: { repositoryDigest: 'a'.repeat(64) } },
    };
    await expect(execute(changedReview)).resolves.toMatchObject({
      ok: false, errorCode: 'action_interactive_review_required',
    });
    expect(workflowAction).not.toHaveBeenCalled();

    const result = await execute(appReview);
    expect(result, result.ok ? undefined : JSON.stringify(result)).toMatchObject({
      ok: true, result: { run: { id: input.runId }, admission: 'created' },
    });
    expect(workflowAction).toHaveBeenCalledOnce();
  });

  // On another person's computer the App shows the window before it sends the start, and the App doesn't work out the
  // steps' Actions. The computer does, and has no window, so asking again there would end the start.
  it.each([
    ['another person\'s computer', 'custodian', undefined], ['another person\'s computer', 'custodian', 'ask'],
    ['their own computer', 'requester', undefined],
  ] as const)('starts a pressed Workflow with a message step on %s (custodian %s, message set to %s)', async (_where, custodianAccountId, choice) => {
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const runId = '11111111-1111-4111-8111-111111111111';
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'tell', name: 'Send a message to a Session', actionId: 'session.message.send', input: {
        sessionId: { kind: 'literal', value: 'own-session' }, message: { kind: 'literal', value: 'Done' } } },
    ] } } });
    const target = { kind: 'machine', machineId: 'controller', project: { machineId: 'controller', directory: '/repo' } } as const;
    const admitted: unknown[] = [];
    const unexpected = (): never => { throw new Error('unexpected_workflow_effect'); };
    const definitions = createWorkflowDefinitionActions({
      artifactStore: { list: unexpected, read: unexpected, create: unexpected, update: unexpected, delete: unexpected },
      encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unexpected });
    // The Home's Run storage and the computer's folder are outside this process; the Run owner and the Action executor are real.
    const workflowAction = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions,
      runs: createWorkflowAccountRunActionOwner({ definitions, resolveAccountId: async () => 'requester',
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        storage: { execute: async operation => {
          if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          if (operation.operation !== 'admit') return unexpected();
          admitted.push(operation);
          return { kind: 'created', run: { sourceArtifactId: null, ownerAccountId: 'requester', visibleTeamId: null, id: runId,
            origin: { kind: 'direct' }, state: 'queued', revision: 0, attentionRequired: false, failureUnseen: false,
            invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null, machineId: target.machineId,
            workflowCustodyState: 'pending', originDeliveryAckRevision: null, availability: { pause: true, resumeBoundary: false,
              restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
            createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } };
        } },
        normalizeAbsolutePath: path => path, randomBytes: unexpected,
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
          readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: target.machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      }) });
    const receiver = createActionExecutor({ workflowAction, actionAutomations: createEmptyActionAutomationPortV1('requester'),
      prepareHostReviewedChildren: async request => await workflowAction.prepareStartApproval({ actionId,
        input: WorkflowRunStartRequestV1Schema.parse(request.input), context: request.context }, {}) });
    const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-verified', binding: {
      serverIdentityId: 'home', accountId: 'requester', custodianAccountId, authentication: { kind: 'account', tokenEpoch: 0 },
      machineId: target.machineId, installationId: 'installed', actionId, requestId: 'start-press', target,
      accountEncryptionMode: 'plain', requestEnvelopeDigest: 'A'.repeat(43),
      ...(custodianAccountId === 'requester' ? {} : { admittedMachineRole: 'use', workflowRequesterConfirmation: { runId,
        inputDigest: computeActionInputApprovalDigestV1(actionId, input),
        requesterDisclosure: { custodianAccountId, effectiveAccessClass: 'full' } } }),
    } });
    const press = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'start-press',
      serverId: 'home', runtimeAccountId: 'requester', callerPermissionMode: 'default', externalActionTarget: target } satisfies ActionExecutorContext;
    const window = await prepareApprovalRequest({ actionId, input, actionArgs: input, context: press, deps: {} });
    if (!window || 'ok' in window) throw new Error('Expected the App to prepare its window');
    const result = await receiver.execute(actionId, input, { ...(custodianAccountId === 'requester' ? press
      : bindPresentUserActionConfirmationV1(actionId, input, press, computeActionReviewDigestV1(actionId, window))),
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: choice ? { 'session.message.send': { approvalRequiredSurfaces: ['ui'] } } : {} }),
      externalActionExecutionAuthorization, interactivePresentation: 'unavailable' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created', run: { id: runId } } });
    expect(admitted).toHaveLength(1);
  });

  it('preserves a receiving host review before Workflow admission', async () => {
    const input = { runId: '11111111-1111-4111-8111-111111111111', source: { kind: 'inline', definition: {
      version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'command', actionId: 'machines.command.run',
        input: { command: { kind: 'literal', value: 'printf reviewed' } } }],
    } } };
    const refusal = { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
      details: { reviewDigest: 'MSCiAiJh1KrPkLmLYAEwdx9rcQxLEgmAQPyiZmgnvfU', review: { actionArgs: input,
        preview: { actionId: 'workflow.run.start', actionArgs: input, hostReviewedChildren: {
          children: [{ action: 'machines.command.run', role: 'command', input: { command: 'printf reviewed' } }],
        } },
      } },
    };
    // Only the external Workflow host port is substituted. The shared Action
    // admission and failure-envelope classification remain real.
    const executor = createActionExecutor({ workflowAction: async () => refusal } as unknown as ActionExecutorDeps);
    await expect(executor.execute('workflow.run.start', input, { surface: 'ui' })).resolves.toMatchObject(refusal);
  });

  it('preserves the Home Machine admission refusal on Workflow Start', async () => {
    const refusal = createPqAccountForeignMachineFailure();
    const http = projectExternalActionHttpError(refusal.errorCode, undefined, undefined, undefined, undefined, undefined, refusal.failureCause);
    const projected = projectExternalActionHttpFailureV1(ExternalActionHttpErrorSchema.parse(http.payload));
    const executor = createActionExecutor({ workflowAction: async () => projected } as unknown as ActionExecutorDeps);

    const result = await executor.execute('workflow.run.start', {
      runId: '11111111-1111-4111-8111-111111111111', source: { kind: 'catalog', workflow: 'builtin:plan-with-a-panel' },
    }, { surface: 'ui' });
    expect(result).toEqual({ ok: false, errorCode: refusal.errorCode, error: refusal.error,
      effectAttempted: false, failureCause: refusal.failureCause });
    expect(WorkflowActionFailureV1Schema.parse(result)).toEqual(result);
  });

  it('preserves a Workflow sign-in refusal before dispatch', async () => {
    const refusal = {
      ok: false, errorCode: 'connected_account_own_machine_required',
      error: 'Use an API key to run on another computer.',
      details: { service: { pluginId: 'happier.agent.claude', localId: 'claude' } }, effectAttempted: false,
    };
    const executor = createActionExecutor({ workflowAction: async () => refusal } as unknown as ActionExecutorDeps);
    await expect(executor.execute('workflow.run.start', {
      runId: '11111111-1111-4111-8111-111111111111', source: { kind: 'catalog', workflow: 'builtin:plan-with-a-panel' },
    }, { surface: 'ui' })).resolves.toEqual(refusal);
  });

  it.each([
    { error: 'invalid_token', authorizationRefusal: 'effect_family' },
    { error: 'credential_scope_denied', details: { reason: 'action_not_granted' } },
  ])('preserves the typed Home refusal for $error on Workflow Start', async (http) => {
    const failure = { ...projectExternalActionHttpFailureV1(ExternalActionHttpErrorSchema.parse(http)), effectAttempted: false };
    const executor = createActionExecutor({ workflowAction: async () => failure } as unknown as ActionExecutorDeps);
    await expect(executor.execute('workflow.run.start', {
      runId: '11111111-1111-4111-8111-111111111111', source: { kind: 'catalog', workflow: 'builtin:plan-with-a-panel' },
    }, { surface: 'ui' })).resolves.toEqual(failure);
  });

  it('does not publish an unrecognized Workflow operation error', async () => {
    const executor = createActionExecutor({
      workflowAction: vi.fn(async () => ({
        ok: false,
        errorCode: 'workflow_private_internal_failure',
        error: 'private detail',
      })),
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('workflow.validate', {
      definition: { blocks: ['Summarize'] },
    }, { surface: 'ui' })).resolves.toEqual({
      ok: false,
      errorCode: 'action_failed',
      error: 'action_failed',
    });
  });

  it('does not publish details for Workflow failures that do not define them', async () => {
    const executor = createActionExecutor({
      workflowAction: vi.fn(async () => ({
        ok: false,
        errorCode: 'run_not_found',
        error: 'private lookup detail',
        details: { storageKey: 'private-key' },
      })),
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('workflow.run.get', {
      runId: 'missing-run',
    }, { surface: 'ui' })).resolves.toEqual({
      ok: false,
      errorCode: 'action_failed',
      error: 'action_failed',
    });
  });

  it('preserves a closed Workflow operation error and its details', async () => {
    const executor = createActionExecutor({
      workflowAction: vi.fn(async () => ({
        ok: false,
        errorCode: 'workflow_wait_self_dependency',
        error: 'The current Session is an execution target',
        details: { runId: 'run-1' },
      })),
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('workflow.validate', {
      definition: { blocks: ['Summarize'] },
    }, { surface: 'ui' })).resolves.toEqual({
      ok: false,
      errorCode: 'workflow_wait_self_dependency',
      error: 'The current Session is an execution target',
      details: { runId: 'run-1' },
    });
  });

  it('fails closed when a self-dependency failure omits its required Run handle', async () => {
    const executor = createActionExecutor({
      workflowAction: vi.fn(async () => ({
        ok: false,
        errorCode: 'workflow_wait_self_dependency',
        error: 'The current Session is an execution target',
      })),
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('workflow.validate', {
      definition: { blocks: ['Summarize'] },
    }, { surface: 'ui' })).resolves.toEqual({
      ok: false,
      errorCode: 'action_failed',
      error: 'action_failed',
    });
  });
});

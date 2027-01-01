import { agentTarget, engine, otherEngine, workspace, accepted, harness, authoredEmptyReviewFixture } from './builtins.composed.testkit';
import axios from 'axios';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from './workflowRunStorageClient';
import { freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { normalizePluginWorkflowContributionV1, projectWorkflowPluginSourceV1, type WorkflowDefinitionV1, type WorkflowStep, WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { readWorkflowTriggerActorConsentSteps } from '@happier-dev/protocol/actions/executor/workflowTriggerConsent';
import { FeaturesResponseSchema } from '@happier-dev/protocol';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it('dispatches input-bound scalar engines and replays the accepted selections after authored defaults change', async () => {
    const alternateTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const choices = {
      answerer: { agentTarget, modelSelection: { v: 1 as const, updatedAt: 0,
        ref: { agentTargetKey: engine, providerConnectionId: null, modelId: 'answer-model' } } },
      reviewer: { agentTarget: alternateTarget, modelSelection: { v: 1 as const, updatedAt: 0,
        ref: { agentTargetKey: otherEngine, providerConnectionId: null, modelId: 'review-model' } } },
    };
    const definition: WorkflowDefinitionV1 = { version: 1,
      inputs: [{ name: 'choices', valueType: 'json', required: true }],
      defaults: { agentTarget: alternateTarget }, blocks: ['answerer', 'reviewer'].map((name): WorkflowStep => ({
        kind: 'step', id: name, document: { text: `Ask ${name}`, references: [], attachments: [] }, input: [], result: { kind: 'text' },
        execution: { engine: { kind: 'input', name: 'choices', path: [name] }, executionTarget: { kind: 'detached_run' },
          conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
      })) };
    const snapshot = await accepted(definition, { choices });
    // Mutable authoring data is not restart authority. Each coordinator instance
    // consumes the admitted snapshot while the native transport keeps its runs.
    choices.answerer.modelSelection.ref.modelId = 'changed-after-admission';
    definition.defaults.agentTarget = agentTarget;
    const h = harness({ agentResult: 'An independent answer' });
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'succeeded' });
    expect(h.launches.map(({ request, sessionId }) => ({ sessionId, target: request.backendTarget,
      model: request.modelId }))).toEqual([
      { sessionId: null, target: agentTarget, model: 'answer-model' },
      { sessionId: null, target: alternateTarget, model: 'review-model' },
    ]);
    const executionIds = h.store.list().filter(row => row.execution).map(row => row.recordId);
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'succeeded' });
    expect(h.store.list().filter(row => row.execution).map(row => row.recordId)).toEqual(executionIds);
    expect(h.launches).toHaveLength(2);
  });
  it('dispatches every item-bound engine to its own native target through the accepted loop binding', async () => {
    const alternateTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const definition: WorkflowDefinitionV1 = { version: 1,
      inputs: [{ name: 'engines', valueType: 'json', required: true }], defaults: { agentTarget },
      blocks: [{ kind: 'loop', id: 'opinions', repetition: { kind: 'items', items: { kind: 'input', name: 'engines' },
        execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [{
        kind: 'step', id: 'opinion', document: { text: 'Give an independent opinion', references: [], attachments: [] },
        input: [], result: { kind: 'text' }, execution: { engine: { kind: 'item', field: 'value' },
          executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
      }] }] };
    const h = harness({ agentResult: 'An independent opinion' });
    expect(await h.run(definition, { engines: [{ agentTarget }, { agentTarget: alternateTarget }] }))
      .toMatchObject({ state: 'succeeded' });
    expect(h.launches.map(({ request, sessionId }) => ({ sessionId, target: request.backendTarget })))
      .toEqual(expect.arrayContaining([{ sessionId: null, target: agentTarget }, { sessionId: null, target: alternateTarget }]));
    expect(h.launches).toHaveLength(2);
    expect(h.store.list().filter(row => row.blockId === 'opinion').map(row => row.lifecycle)).toEqual(['completed', 'completed']);
  });

  it('preserves Account-mode rate limiting while reading a Workflow Run', async () => {
    const credentials = createRequesterHopFixture({ installed: { accountId: 'installed' },
      requester: { accountId: 'rate-limited-workflow-reader', storedSession: true },
      foreign: { accountId: 'foreign' }, sessionId: 'origin' }).requester.credentials;
    const cli = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'cli-global', mode: 'plain',
      ctx: null, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://rate-limited-home.test',
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true }, automations: { enabled: true } } }) }),
    });
    const rateLimit = Object.assign(new Error('Too many requests'), { response: { status: 429, headers: { 'retry-after': '5' } } });
    const httpGet = vi.spyOn(axios, 'get').mockRejectedValue(rateLimit);
    const runId = '00000000-0000-4000-8000-000000000ec0';
    const h = harness({ accountId: 'rate-limited-workflow-reader' });
    h.retainSnapshot(runId, await accepted({ version: 1, defaults: {}, inputs: [],
      blocks: [{ kind: 'action', id: 'check', actionId: 'machines.command.run',
        input: { command: { kind: 'literal', value: './latency-suite' } } }] }));
    const httpPost = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(url).toBe('https://rate-limited-home.test' + WORKFLOW_RUN_STORAGE_HTTP_PATH);
      return { status: 200, data: await h.executeHomeStorage(typeof body === 'string' ? JSON.parse(body) : body) };
    });
    onTestFinished(() => { httpGet.mockRestore(); httpPost.mockRestore(); });
    const { classifyServerEndpointError } = await import('@/api/client/classifyServerEndpointError');
    const outcome = await cli.workflowAction!({ actionId: 'workflow.run.get',
      input: { runId, includeUsage: false },
      context: { surface: 'cli', authority: 'present_user' },
    });
    expect(outcome).toMatchObject({ ok: false, errorCode: 'storage_unavailable', failureCause: { httpStatus: 429 } });
    if ('failureCause' in outcome) {
      expect(classifyServerEndpointError(outcome.failureCause)).toMatchObject({ kind: 'rate_limited', statusCode: 429, retryable: true });
    }
  });

  it.each([false, true])('runs plugin catalog handlers on their own path (main fails=%s)', async (fail) => {
    const pluginId = 'com.acme.workflows';
    const version = '1.0.0';
    const action = ActionDefinitionV1Schema.parse({
      kindVersion: 1, id: 'com.acme.workflows/actions/record', title: 'Record', description: null, safety: 'safe',
      placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
      inputSchema: { type: 'object', properties: { phase: { type: 'string' } },
        required: ['phase'], additionalProperties: false },
      outputSchema: { type: 'object', additionalProperties: false },
    });
    const record = (phase: string) => ({
      kind: 'action' as const, id: phase, actionId: 'record', input: { phase: { kind: 'literal' as const, value: phase } },
    });
    const document = { text: 'Review the cleanup in read-only mode', references: [], attachments: [] };
    const calls: unknown[] = [];
    const h = harness({
      agentResult: 'Cleanup reviewed',
      readPluginWorkflows: () => [projectWorkflowPluginSourceV1({ pluginId, pluginVersion: version,
        definition: normalizePluginWorkflowContributionV1({ id: 'with-handlers', title: 'With handlers',
          definition: { version: 1, blocks: [record('main')], onRunFailure: [record('failure')],
            alwaysAtEnd: [record('cleanup'), { kind: 'step', id: 'agent-check', document, result: { kind: 'text' },
              execution: { agentTarget, permissionMode: 'read-only', executionTarget: { kind: 'detached_run' },
                conversation: { kind: 'fresh' } } }],
          },
        }, pluginId),
      })],
      contributedActions: [action],
      invokeContributedAction: async ({ action: identity, input }) => {
        calls.push({ identity, input });
        return fail && input && typeof input === 'object' && 'phase' in input && input.phase === 'main'
          ? { ok: false, errorCode: 'record_failed', error: 'Could not record main phase' } : { ok: true, result: {} };
      },
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'read-only', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace },
    } as const;
    const runId = '00000000-0000-4000-8000-000000000bef';
    const start = await h.executeAction('workflow.run.start', {
      runId, source: { kind: 'catalog', workflow: 'plugin:com.acme.workflows/with-handlers', pluginVersion: version },
    }, context);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    const snapshot = h.openRetainedSnapshot(runId);
    const consent = await readWorkflowTriggerActorConsentSteps({ definition: snapshot.authoredDefinition,
      context: { executionTarget: { kind: 'detached_run' } }, project: workspace, placement: { project: workspace },
      triggerId: 'cleanup-trigger', resolveWorkflow: async () => { throw new Error('Unexpected child Workflow'); },
      materializer: { effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => id === action.id ? freezeWorkflowActionContractV1(action) : null,
      } },
    });
    expect(consent.agentSteps).toMatchObject([{ sourceKey: '$root', blockId: 'agent-check', document,
      selection: { agentTarget, permissionMode: 'read-only' }, executionTarget: { kind: 'detached_run' } }]);
    expect(await h.runRetained(runId)).toMatchObject({ state: fail ? 'failed' : 'succeeded' });
    expect(calls).toEqual((fail ? ['main', 'failure', 'cleanup'] : ['main', 'cleanup']).map(phase => ({
      identity: { pluginId, localId: 'record' }, input: { phase },
    })));
    expect(h.store.list().find(row => row.blockId === 'agent-check')).toMatchObject({
      lifecycle: 'completed', result: 'Cleanup reviewed',
    });
  });

  it('passes the previous Run handler result to the next round', async () => {
    const { step } = authoredEmptyReviewFixture();
    const h = harness({ session: (id) => id === 'record-failure'
      ? 'The first failure handler found an empty repository.' : 'Cleanup finished.' });
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, blocks: [{ ...step('check'), result: { kind: 'json', schema: { type: 'object' } } }],
      inputs: [ { name: 'previousRoundContext', valueType: 'json', required: false }],
      onRunFailure: [{ ...step('record-failure'), name: 'Record failure' }],
      alwaysAtEnd: [{ ...step('cleanup'), name: 'Clean up',
        input: [{ kind: 'input', name: 'previousRoundContext' }] }],
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'read-only',
      serverId: 'home', defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace },
    } as const;
    const runId = '00000000-0000-4000-8000-000000000bef';
    const nextRunId = '00000000-0000-4000-8000-000000000bee';
    const start = await h.executeAction('workflow.run.start', {
      runId, source: { kind: 'inline', definition }, inputs: { previousRoundContext: { outcomes: [] } },
    }, context);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    expect(await h.runRetained(runId)).toMatchObject({ state: 'failed', reason: 'invalid_result_contract' });
    expect(h.sessionInputs.map(input => input.stepId)).toEqual(['check', 'record-failure', 'cleanup']);

    const repeat = await h.executeAction('workflow.run.start', {
      runId: nextRunId, source: { kind: 'inline', definition, replay: { runId, intent: 'another_round' } },
    }, context);
    expect(repeat, JSON.stringify(repeat)).toMatchObject({ ok: true, result: { admission: 'created' } });
    await h.store.commitFrontier({ nextBlockOrdinal: 0 });
    expect(await h.runRetained(nextRunId)).toMatchObject({ state: 'failed', reason: 'invalid_result_contract' });
    const [first, second] = h.sessionInputs.filter(input => input.stepId === 'cleanup');
    expect(first?.text).not.toContain('The first failure handler found an empty repository.');
    expect(second?.text).toContain('The first failure handler found an empty repository.');
    expect(h.openRetainedSnapshot(nextRunId).authoredDefinition).toMatchObject({
      onRunFailure: [{ name: 'Record failure' }], alwaysAtEnd: [{ name: 'Clean up' }],
    });
  });
});

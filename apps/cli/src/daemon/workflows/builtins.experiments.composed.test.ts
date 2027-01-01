import { agentTarget, engine, otherAgentTarget, otherEngine, workspace, builtin, accepted, harness, firingGoalFixture } from './builtins.composed.testkit';
import { supportsWorkflowAnotherRoundV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import axios from 'axios';
import { WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 } from '@happier-dev/protocol/workflows/workflowEffectActionIdsV1';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from './workflowRunStorageClient';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import { type WorkflowJsonValue } from './input';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { workflowExperimentCheckBlocks } from '@happier-dev/protocol/workflows/workflowExperimentV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each(['sentence', 'trigger', 'unreachable', 'neither'] as const)('settles an opinion for %s', async (edit) => {
    const { rows, removals, firing, workflowAction } = await firingGoalFixture();
    const h = harness({ happierGoal: true, checks: [{ verdict: 'done' }], workflowAction,
      completeGoalUnavailable: edit === 'unreachable',
      observeNativeStart: async (_sessionId, request) => {
        if (typeof request.instructions !== 'string' || !request.instructions.includes('Before this goal')) return;
        if (edit === 'sentence') {
          expect(await h.saveGoal({ objective: 'Finish the revised objective' }))
            .toMatchObject({ workState: { items: [{ title: 'Finish the revised objective' }] } });
        }
        if (edit === 'trigger') {
          const row = rows.get(firing.automationId)!;
          rows.set(row.id, { ...row, templateVersion: row.templateVersion + 1,
            triggers: row.triggers.map(trigger => ({ ...trigger, revision: trigger.revision + 1 })) });
        }
      },
    });
    expect(await h.run(builtin('keep-going'), { automationId: firing.automationId, triggerId: firing.triggerId,
      firingTrigger: { automationId: firing.automationId, triggerId: firing.triggerId, expectedRevision: 0 },
      secondOpinion: true }, true, 'first-occurrence'))
      .toMatchObject({ state: 'succeeded' });
    expect(h.store.list().find(row => row.blockId === 'second-opinion' && row.lifecycle === 'completed')?.result)
      .toMatchObject({ verdict: 'agree' });
    expect(await h.readGoal()).toMatchObject({ workState: { items: [{
      title: edit === 'sentence' ? 'Finish the revised objective' : 'Finish the objective',
      status: edit === 'neither' ? 'complete' : 'active',
    }] } });
    expect(removals).toEqual(edit === 'neither' ? [firing.triggerId] : []);
    if (edit !== 'neither') {
      expect(h.store.list().find(row => row.blockId === 'complete-goal')).toMatchObject({
        lifecycle: 'failed',
        reason: { sentence: 'goal_revision_conflict', trigger: 'currentness_conflict', unreachable: 'target_unavailable' }[edit],
      });
      expect(h.store.list()).not.toContainEqual(expect.objectContaining({ blockId: 'detach', lifecycle: 'completed' }));
    }
    expect(rows.get(firing.automationId)?.triggers.map(trigger => trigger.revision))
      .toEqual(edit === 'neither' ? [] : [edit === 'trigger' ? 1 : 0]);
  });

  it('keeps four experiment invocation reads open through the same Account-mode outage', async () => {
    const accountId = 'experiment-starter';
    const credentials = createRequesterHopFixture({ installed: { accountId: 'installed' },
      requester: { accountId, storedSession: true }, foreign: { accountId: 'foreign' }, sessionId: 'origin' }).requester.credentials;
    const readers = ['peer-lessons', 'settle-candidate', 'independent-check', 'confirm'];
    const failCurrentnessRequests = Promise.withResolvers<void>();
    const controller = new AbortController();
    const readersAtHome = new Set<string>();
    let homeAway = true;
    let measurements = 0;
    type Connection = ReturnType<HomeReadConnection['read']>;
    let connection: Connection = { phase: 'online', failure: null, lastConnectedAt: 1 };
    const listeners = new Set<(state: Connection) => void>();
    const publishConnection = (state: Connection) => {
      connection = state;
      listeners.forEach(listener => listener(state));
    };
    const homeReadConnection: HomeReadConnection = {
      read: () => connection,
      subscribe(listener) {
        listeners.add(listener);
        listener(connection);
        if (connection.phase === 'offline') {
          setImmediate(() => {
            homeAway = false;
            publishConnection({ phase: 'online', failure: null, lastConnectedAt: 2 });
          });
        }
        return () => { listeners.delete(listener); };
      },
    };
    const cli = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'cli-global', mode: 'plain',
      ctx: null, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://walk7.test',
      workflowHomeReadConnection: homeReadConnection,
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true }, automations: { enabled: true } } }) }),
    });
    const fixtures = new Map<string, ReturnType<typeof harness>>();
    const httpGet = vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(url).toBe('https://walk7.test/v1/account/encryption/currentness');
      if (homeAway) {
        await failCurrentnessRequests.promise;
        // The actual Account transport wraps a request that gives up while the Home is away.
        throw Object.assign(new Error('Account-mode HTTP request timed out'), { code: 'ECONNABORTED' });
      }
      return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 1 } };
    });
    const httpPost = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(url).toBe('https://walk7.test' + WORKFLOW_RUN_STORAGE_HTTP_PATH);
      const operation = typeof body === 'string' ? JSON.parse(body) : body;
      const h = fixtures.get(operation.runId);
      if (!h) throw new Error('Unrecognized Run: ' + operation.runId);
      return { status: 200, data: await h.executeHomeStorage(operation) };
    });
    onTestFinished(() => { controller.abort(); httpGet.mockRestore(); httpPost.mockRestore(); });
    const phases = [
      { phase: 'peer_lessons' },
      { phase: 'settle_candidate', plan: { revision: 'a'.repeat(40), conditions: [] } },
      { phase: 'collect_compared_check', index: 0 },
      { phase: 'confirm', selection: { conditions: [], repeats: 1, command: './latency-suite', reset: '',
        samples: [], explicitlyChosen: false, measurementSource: 'agreed',
        incumbent: { readings: [], round: 0, verdict: { revision: 'experiment', status: 'not_known', conditions: [] } },
        baseline: [] } },
    ] satisfies WorkflowJsonValue[];
    const runs = await Promise.all(readers.map(async (id, index) => {
      const runId = '00000000-0000-4000-8000-000000000ec' + index;
      const snapshot = await accepted({
        version: 1, defaults: {}, inputs: [],
        blocks: [
          ...(index === 0 ? [{ kind: 'action' as const, id: 'baseline', actionId: 'machines.command.run',
            input: { command: { kind: 'literal' as const, value: './latency-suite' } } }] : []),
          { kind: 'action', id, actionId: WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1,
            input: Object.fromEntries(Object.entries(phases[index]!).map(([key, value]) => [key, { kind: 'literal', value }])) },
        ],
      });
      const h = harness({ accountId, bypassCommandApprovals: true, homeReadConnection,
        readWorkflowAction: async args => {
          expect(args.actionId).toBe('workflow.run.invocations.list');
          if (!readersAtHome.has(id) && readersAtHome.add(id).size === readers.length) {
            publishConnection({ phase: 'offline', failure: null });
            failCurrentnessRequests.resolve();
          }
          return await cli.workflowAction!(args);
        },
        machineCommandRun: async () => {
          measurements++;
          return { exitCode: 0, stdout: '100 ms', stderr: '' };
        },
      });
      fixtures.set(runId, h);
      h.retainSnapshot(runId, snapshot);
      return { h, id, run: h.runRetained(runId, controller) };
    }));
    const settled = await Promise.all(runs.map(async ({ h, id, run }) => ({
      id, result: await run, row: h.store.list().find(row => row.blockId === id),
    })));
    expect([...readersAtHome].sort()).toEqual([...readers].sort());
    expect(httpGet).toHaveBeenCalled();
    expect(settled.map(({ id, result, row }) => [id, result.state, row?.lifecycle])).toEqual(
      readers.map(id => [id, 'succeeded', 'completed']));
    expect(runs[0]!.h.store.list().find(row => row.blockId === 'baseline')).toMatchObject({ lifecycle: 'completed' });
    expect(measurements).toBe(1);
  });

  it.each(['chosen', 'fixed', 'missing agents'])('starts a catalog experiment without a Session (%s)', async (scenario) => {
    const selected = scenario !== 'missing agents';
    const fixed = scenario === 'fixed';
    const accountId = 'experiment-starter';
    const h = harness({ accountId, noDefaultAgent: true, readWorkflowManagedDefaults: async () => ({
      memberDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 9 } } },
      projectDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } },
      ...(fixed ? { teamName: 'Engineering', teamDefaults: {
        team: { fixedSettings: { coordinationHelperQuietReport: { afterMinutes: 15 } } }, groups: {},
      } } : {}),
    }) });
    const quiet = { value: { afterMinutes: fixed ? 15 : 2 }, source: fixed ? 'team' : 'request' };
    const runId = '00000000-0000-4000-8000-000000000ec0';
    const requestId = 'experiment-start';
    const target = { kind: 'machine', machineId: workspace.machineId,
      project: { machineId: workspace.machineId, directory: workspace.directory } } as const;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
      binding: { serverIdentityId: 'home', accountId, custodianAccountId: accountId,
        authentication: { kind: 'account', tokenEpoch: 0 }, machineId: target.machineId, installationId: 'installation',
        requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
        target, admittedMachineRole: 'manage', actionId: WORKFLOW_RUN_START_ACTION_ID_V1 } });
    const start = await h.executeAction(WORKFLOW_RUN_START_ACTION_ID_V1, {
      runId, source: { kind: 'catalog', workflow: 'builtin:improve-through-experiments' },
      inputs: { objective: 'Reduce price page latency', conditions: [{ kind: 'measure', id: 'speed', name: 'Price page latency',
        measure: 'p95', unit: 's', subject: 'price', comparator: 'lt', target: '2', precision: 2,
        mustStay: false, proof: 'self' }], measurement: 'npm run bench -- --json',
        mode: 'keep_trying', boldness: 'careful', maxTries: 2, maxElapsedMs: 3_600_000 },
      ...(selected ? { settings: { coordinationHelperQuietReport: { afterMinutes: 2 } }, roleOverrides: [
        { roleId: 'builder', engine: { agentTargetKey: otherEngine } },
        { roleId: 'second_opinion', engine: { agentTargetKey: engine } },
      ] } : {}),
    }, { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', actionCaller: { kind: 'host' },
      runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home', actionRequestId: requestId,
      externalActionTarget: target, externalActionContinuation: true,
      externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
        accountId, serverId: 'home', accountEncryptionMode: 'plain',
        projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null,
          randomBytes: () => { throw new Error('Plain Account needs no keys'); } }),
        isCurrent: async () => true, readArtifact: async () => null,
      } },
    });
    if (!selected) {
      expect(start, JSON.stringify(start)).toMatchObject({ ok: false, effectAttempted: false,
        errorCode: 'target_unavailable', details: { reason: 'engine_unavailable' } });
      expect(() => h.openRetainedSnapshot(runId)).toThrow('Missing admitted Workflow');
      return;
    }
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    const snapshot = h.openRetainedSnapshot(runId);
    expect(snapshot.origin).toMatchObject({ kind: 'direct' });
    expect(snapshot.origin).not.toHaveProperty('originSessionId');
    expect(supportsWorkflowAnotherRoundV1(snapshot.authoredDefinition)).toBe(true);
    expect(snapshot.materializedLeaves.find(leaf => leaf.blockId === 'build')).toMatchObject({
      role: { roleId: 'builder' }, selection: { agentTarget: otherAgentTarget,
        helperQuietReport: quiet },
    });
    for (const blockId of Object.values(workflowExperimentCheckBlocks)) {
      expect(snapshot.materializedLeaves.find(leaf => leaf.blockId === blockId)).toMatchObject({
        role: { roleId: 'second_opinion' }, executionTarget: { kind: 'detached_run' },
        selection: { agentTarget, conversation: { kind: 'fresh' }, permissionMode: 'read-only',
          helperQuietReport: quiet },
      });
    }
  });

  it.each(['keep-going', 'review-and-converge'])('refuses %s without an origin before native effects', async (id) => {
    const h = harness();
    await expect(h.run(builtin(id), { reviewers: [{ kind: 'engine', engineId: engine }] }, false)).rejects.toThrow('invalid_input');
    expect(h.launches).toEqual([]); expect(h.goals).toEqual([]);
  });
});

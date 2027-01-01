import { workspace, harness } from './builtins.composed.testkit';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { describe, expect, it, vi } from 'vitest';
import { type ActionExecutorDeps } from '@happier-dev/protocol';
import { readWorkflowTriggerActionConsent } from '@happier-dev/protocol/actions/executor/workflowTriggerConsent';
import { projectSessionAwarenessV1 } from '@happier-dev/protocol/sessions/awareness/projectV1';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it('reads Inbox decisions and exact Session helpers after pressing Run on a private morning brief', async () => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'morning-digest')!;
    const leads = ['project-one-lead', 'project-two-lead'];
    const accountId = 'brief-owner';
    const appShellAction = vi.fn<NonNullable<ActionExecutorDeps['appShellAction']>>(async () => ({
      status: 'decisions', sources: leads.map(sessionId => ({ sessionId, status: 'read', rows: [] })),
    }));
    const sessionList = vi.fn<NonNullable<ActionExecutorDeps['sessionList']>>(async () => ({
      view: 'awareness', projectionVersion: 1, sessions: [], nextCursor: null,
      hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    }));
    const h = harness({ accountId, appShellAction, sessionList });
    const runId = '00000000-0000-4000-8000-000000000ec3';
    const requestId = 'press-morning-brief';
    const target = { kind: 'machine', machineId: workspace.machineId,
      project: { machineId: workspace.machineId, directory: workspace.directory } } as const;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
      binding: { serverIdentityId: 'home', accountId, custodianAccountId: accountId,
        authentication: { kind: 'account', tokenEpoch: 0 }, machineId: target.machineId, installationId: 'installation',
        requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
        target, admittedMachineRole: 'manage', actionId: WORKFLOW_RUN_START_ACTION_ID_V1 } });
    const start = await h.executeAction(WORKFLOW_RUN_START_ACTION_ID_V1, {
      runId, source: { kind: 'inline', definition: starter.definition },
      inputs: { leads: leads.map(sessionId => ({ serverId: 'home', sessionId })) },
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
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    expect(h.openRetainedSnapshot(runId).origin).toMatchObject({
      kind: 'direct', authenticatedStarterV1: { requester: { accountId, serverId: 'home' } }, actionPolicy: { surface: 'ui' },
    });
    await expect(h.runRetained(runId)).resolves.toMatchObject({ state: 'succeeded' });
    const steps = h.store.list().filter(row => row.blockId === 'decisions' || row.blockId === 'helpers');
    const failures = JSON.stringify(steps.map(({ blockId, lifecycle, reason }) => ({ blockId, lifecycle, reason })));
    expect.soft(steps.filter(row => row.blockId === 'decisions').at(-1), failures).toMatchObject({ lifecycle: 'completed' });
    expect.soft(steps.filter(row => row.blockId === 'helpers' && row.lifecycle === 'completed'), failures).toHaveLength(leads.length);
    expect(appShellAction.mock.calls.map(([request]) => request.input))
      .toEqual([{ projection: 'decisions', sources: leads }]);
    expect(sessionList.mock.calls.map(([request]) => request.query?.underSessionId)).toEqual(leads);
    expect(h.launches).toEqual([]);
  });

  it.each([2, 20])('approves exact reads of %s chosen leads and retains the brief without waking them', async count => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'morning-digest')!;
    const leads = Array.from({ length: count }, (_, index) => `project-${index % 2}-lead-${index}`);
    const selectedSessions = leads.map(sessionId => ({ serverId: 'home', sessionId }));
    const { steps } = await readWorkflowTriggerActionConsent({ definition: starter.definition,
      project: workspace, context: { inputs: { leads: selectedSessions } }, triggerId: 'digest',
      resolveWorkflow: async () => { throw new Error('Unexpected child Workflow'); } });
    expect(steps.filter(step => step.actionId === 'session.activity.get').map(step => step.input)).toEqual([
      ...leads.map(sessionId => ({ sessionId, view: 'awareness' })),
      ...leads.map(sessionId => ({ sessionId, view: 'recap' })),
    ]);
    expect(steps.filter(step => step.actionId === 'session.list').map(step => step.input))
      .toEqual(leads.map(underSessionId => ({ underSessionId, view: 'awareness' })));
    expect(steps.filter(step => step.actionId === 'workflow.run.list').map(step => step.input))
      .toEqual(leads.map(underSessionId => ({ underSessionId })));
    expect(steps.find(step => step.actionId === 'artifact.list')?.input).toEqual({ returned: { sessionIds: leads } });
    expect(steps.find(step => step.actionId === 'inbox.get')?.input).toEqual({ projection: 'decisions', sources: leads });
    const readActivity = vi.fn<NonNullable<ActionExecutorDeps['sessionActivityGet']>>(async ({ sessionId, view }) => {
      if (sessionId === leads[1]) return { ok: false, errorCode: 'session_not_found', error: 'session_not_found' };
      if (view === 'recap') return { view: 'recap', sessionId, status: 'empty', recap: null };
      return projectSessionAwarenessV1({ sessionId, nowMs: 40, lifecycle: {},
        runtime: { active: false, presence: 'offline' }, pending: {}, content: { mode: 'plain' },
        currentness: { lifecycle: 'observed', runtime: 'observed', pending: 'observed' } });
    });
    const h = harness({ sessionActivityGet: readActivity });
    const run = await h.run(starter.definition, { leads: selectedSessions }, false, 'morning-brief');
    expect(run.finalOutput).toMatchObject([
      { index: 0, status: 'completed', results: { awareness: { sessionId: leads[0], runtime: 'offline' },
        recap: { sessionId: leads[0], status: 'empty' } } },
      { index: 1, status: 'completed', results: {} },
      ...leads.slice(2).map((sessionId, index) => ({ index: index + 2, status: 'completed',
        results: { awareness: { sessionId, runtime: 'offline' }, recap: { sessionId, status: 'empty' } } })),
    ]);
    expect(readActivity.mock.calls.map(([request]) => [request.sessionId, request.view, request.peerWakeVersion]))
      .toEqual(leads.flatMap(sessionId => [[sessionId, 'awareness', undefined], [sessionId, 'recap', undefined]]));
    expect(h.launches).toEqual([]);
  });
});

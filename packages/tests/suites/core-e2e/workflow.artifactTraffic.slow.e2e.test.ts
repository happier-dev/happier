import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRequestOrigin, REQUEST_ORIGIN_HEADER } from '@happier-dev/protocol/telemetryRequestOrigin';
import { WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'workflow-artifact-traffic' });
const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const commandOutput = 'wf-approved-step';
const definition: WorkflowDefinitionV1 = {
  version: 1,
  inputs: [{ name: 'mode', valueType: 'string', required: true }],
  defaults: {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
  },
  blocks: [
    {
      kind: 'if', id: 'branch-check',
      when: {
        kind: 'compare', operator: 'eq', left: { kind: 'input', name: 'mode' },
        right: { kind: 'literal', value: 'full' },
      },
      then: [
        {
          kind: 'action', id: 'approved-cmd', actionId: 'machines.command.run',
          input: { command: { kind: 'literal', value: `echo ${commandOutput}` } },
        },
        {
          kind: 'step', id: 'agent-step',
          document: { text: 'Summarize the command output.', references: [], attachments: [] },
          input: [{ kind: 'result', producer: { blockId: 'approved-cmd', scope: { kind: 'current' } }, path: ['stdout'] }],
          result: { kind: 'text' },
        },
        { kind: 'action', id: 'followup-read', actionId: 'machines.list', input: {} },
      ],
      otherwise: [],
    },
    {
      kind: 'action', id: 'skipped-step', actionId: 'machines.list', input: {},
      onlyWhen: {
        kind: 'compare', operator: 'eq', left: { kind: 'input', name: 'mode' },
        right: { kind: 'literal', value: 'never' },
      },
    },
  ],
};

it('batches Approval identity reads while keeping encrypted consent and execution durable through a four-step Workflow', async () => {
  const home = await startFinJourneyFixture({
    testDir: run.testDir('home'),
    serverEnv: features,
    requestObservation: { captureRequestBody: request => request.method === 'POST' && request.path.startsWith('/v1/artifacts') },
  });
  try {
    const account = await home.createAccount('workflow-owner');
    await home.claimHomeOwner(account);
    const machine = await home.enrollDaemon(account, { env: features, recoverMachineContentRoot: true });
    const proxy = home.requestProxy;
    if (!proxy) throw new Error('Artifact request recording did not start');
    const project = { machineId: machine.target.machineId, directory: machine.workspaceDir };
    const invoke = async (id: ActionId, input: unknown, target?: typeof project) => {
      const result = await account.execute(id, input, {
        presentUserConfirmation: { actionId: id },
        ...(target ? { externalActionTarget: { kind: 'machine', machineId: target.machineId, project: target } } : {}),
      });
      if (!result.ok) throw createActionExecuteFailureError(result);
      return result.result;
    };

    const runId = randomUUID();
    const start = proxy.entries().length;
    const started = await invoke('workflow.run.start', {
      runId, executionTarget: { kind: 'session' }, source: { kind: 'inline', definition }, inputs: { mode: 'full' },
    }, project);
    const approval = ActionApprovalRequestCreatedResultSchema.parse(started);
    expect(approval.actionId).toBe('workflow.run.start');
    const { artifactId } = approval;
    await invoke('approval.request.decide', { artifactId, decision: 'approve' });
    expect(WorkflowRunWaitResultV1Schema.parse(await invoke('workflow.run.wait', {
      runId, conditions: ['terminal'],
    }))).toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded' } });

    const approvalPath = `/v1/artifacts/${encodeURIComponent(artifactId)}`;
    const requests = proxy.entries().slice(start).flatMap(entry => {
      const path = entry.path.split('?')[0];
      if (path !== '/v1/artifacts' && !/^\/v1\/artifacts\/[^/]+$/.test(path)) return [];
      const target = path === '/v1/artifacts' ? 'collection' : path === '/v1/artifacts/read' ? 'batch' : 'by-id';
      let payload: { expectedBodyVersion?: number; artifactIds?: string[]; idScope?: { sourceId: string } } | undefined;
      if (entry.method === 'POST') {
        if (!entry.body?.complete || entry.body.truncated) throw new Error('Artifact request body was not captured');
        expect(entry.body.text).not.toContain(commandOutput);
        payload = JSON.parse(entry.body.text);
      }
      const origin = readRequestOrigin(entry.headers[REQUEST_ORIGIN_HEADER]);
      return [{ key: `${origin?.process} ${entry.method} ${target} ${entry.statusCode}`, isApproval: path === approvalPath, target, payload }];
    });
    const sourceId = requests.find(row => row.target === 'collection' && row.payload)?.payload?.idScope?.sourceId;
    expect(sourceId).toBeTypeOf('string');
    // The Workflow's own requests: every exact read and write, and the batch that also asks for the identity it is created under.
    // Lists are read by whoever starts or watches on this computer, not by the Workflow.
    const observed = requests.filter(row => row.target === 'by-id' || row.target === 'collection' && row.payload
      || row.payload?.artifactIds?.includes(sourceId!));
    // Each write is announced to the computer's readers: two ask for the header and one for the body, never more.
    const announced = requests.filter(row => row.target === 'batch' && row.payload?.artifactIds?.includes(artifactId) && !observed.includes(row));
    expect(announced.length).toBeLessThanOrEqual(3 * observed.filter(row => row.payload && row.target !== 'batch').length);

    const opened = WorkflowRunGetResultV1Schema.parse(await invoke('workflow.run.get', { runId }));
    expect(opened.run.state).toBe('succeeded');
    const roots = WorkflowInvocationListResultV1Schema.parse(await invoke('workflow.run.invocations.list', { runId, includeContent: true }));
    const branch = roots.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'branch-check');
    if (!branch) throw new Error('Workflow history did not retain the selected branch');
    const children = WorkflowInvocationListResultV1Schema.parse(await invoke('workflow.run.invocations.list', {
      runId, includeContent: true, parentRecordId: branch.index.id,
    }));
    const command = children.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'approved-cmd');
    expect(command?.index.lifecycle).toBe('completed');
    expect(command?.progress.result).toMatchObject({ stdout: expect.stringContaining(commandOutput) });
    expect(observed.map(row => row.key).sort()).toEqual([
      'cli GET by-id 200',
      'cli POST by-id 200',
      'daemon GET by-id 200',
      'daemon POST batch 200',
      'daemon POST by-id 200',
      'daemon POST by-id 200',
      'daemon POST collection 200',
    ]);
    const receipt = await invoke('approval.request.get', { artifactId });
    expect(receipt).toMatchObject({ artifactId, request: { status: 'executed', execution: { ok: true } } });
    expect(observed.filter(row => row.key.includes(' by-id ')).every(row => row.isApproval)).toBe(true);
    expect(observed.find(row => row.key === 'daemon POST batch 200')?.payload?.artifactIds).toEqual([artifactId, sourceId]);
    expect(observed.filter(row => row.isApproval && row.key.includes(' POST ')).map(row => row.payload?.expectedBodyVersion))
      .toEqual([1, 2, 3]);
  } finally {
    await home.stop();
  }
});

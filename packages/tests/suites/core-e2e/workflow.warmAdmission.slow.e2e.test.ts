import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ActionApprovalRequestCreatedResultSchema, projectExternalActionExecutionResultV1 } from '@happier-dev/protocol/actions';
import { WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, PluginCollectionQueryRequestV1Schema } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { createRunDirs } from '../../src/testkit/runDir';

const flags = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const dirs = createRunDirs({ runLabel: 'workflow-warm-admission' });
const verifyPath = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(WORKFLOW_RUN_START_ACTION_ID_V1);

it('verifies Workflow start and its later approval once each without unbound Channels queries', async () => {
  const fixture = await startFinJourneyFixture({ testDir: dirs.testDir('unbound'), serverEnv: flags, requestObservation: { captureRequestBody: ({ path }) => path === PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1 } });
  try {
    const account = await fixture.createAccount('workflow-warm-owner');
    await fixture.claimHomeOwner(account);
    const machine = await fixture.enrollDaemon(account, { env: flags, recoverMachineContentRoot: true });
    const project = { machineId: machine.target.machineId, directory: machine.workspaceDir };
    async function act(actionId: ActionId, input: unknown, useProject = true) {
      const result = await account.execute(actionId, input, {
        presentUserConfirmation: { actionId },
        ...(useProject ? { externalActionTarget: { kind: 'machine', machineId: project.machineId, project } } : {}),
      });
      if (!result.ok) throw new Error(`${actionId} failed with ${result.errorCode}`);
      return result.result;
    }
    const definition = {
      version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [
        { kind: 'action', id: 'command', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'echo warm-admission' } } },
        { kind: 'step', id: 'agent', document: { text: 'Summarize the command output.', references: [], attachments: [] },
          input: [{ kind: 'result', producer: { blockId: 'command', scope: { kind: 'current' } }, path: ['stdout'] }],
          result: { kind: 'text' } },
        { kind: 'action', id: 'read', actionId: 'machines.list', input: {} },
      ],
    };

    const proxy = fixture.requestProxy!;
    const counts = [];
    for (const phase of ['cold', 'warm']) {
      const lastRequestId = proxy.entries().at(-1)?.id ?? 0;
      const runId = randomUUID();
      const start = ActionApprovalRequestCreatedResultSchema.parse(await act(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId, executionTarget: { kind: 'session' }, source: { kind: 'inline', definition },
      }));
      const endOfStart = proxy.entries().at(-1)?.id ?? lastRequestId;
      const decision = await act('approval.request.decide', { artifactId: start.artifactId, decision: 'approve' }, false);
      const execution = decision && typeof decision === 'object' && 'execution' in decision
        ? projectExternalActionExecutionResultV1(decision.execution) : null;
      if (!execution?.ok) throw new Error('Expected the Workflow approval to settle with a successful execution');
      expect(WorkflowRunStartResultV1Schema.parse(execution.result).run.id).toBe(runId);
      const endOfDecision = proxy.entries().at(-1)?.id ?? endOfStart;
      const startRequests = proxy.entries().filter(entry => entry.id > lastRequestId && entry.id <= endOfStart && entry.method === 'POST');
      expect(await act('workflow.run.wait', { runId, conditions: ['terminal'] }, false))
        .toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded' } });
      counts.push({
        phase,
        executionAuthorization: startRequests.filter(entry => entry.path === verifyPath).length,
        approvalAuthorization: proxy.entries().filter(entry => entry.id > endOfStart && entry.id <= endOfDecision
          && entry.method === 'POST' && entry.path === verifyPath).length,
        synchronousMachineAdmission: startRequests.filter(entry => entry.path === `/v1/machines/${project.machineId}/admission/verify`).length,
        pluginQueries: proxy.entries().filter(entry => entry.id > lastRequestId && entry.method === 'POST'
          && entry.path === PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1 && entry.body?.complete
          && PluginCollectionQueryRequestV1Schema.parse(JSON.parse(entry.body.text)).pluginId === 'happier.channels').length,
      });
    }
    expect(counts).toEqual([
      { phase: 'cold', executionAuthorization: 1, approvalAuthorization: 1, synchronousMachineAdmission: 0, pluginQueries: 0 },
      { phase: 'warm', executionAuthorization: 1, approvalAuthorization: 1, synchronousMachineAdmission: 0, pluginQueries: 0 },
    ]);
  } finally {
    await fixture.stop();
  }
}, 360_000);

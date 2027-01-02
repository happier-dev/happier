import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';

import { WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { MachinePoolResolveResultV1Schema, machinePoolActionEndpointPathV1 } from '@happier-dev/protocol/machines/pools';
import { WorkflowInvocationListResultV1Schema, WorkflowRunStartResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { placeWorkflowPoolRunV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';

import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'workflow-pool-shutdown' });

it('moves the same manually started Group step to the free Pool computer after its first choice shuts down', async () => {
  const features = { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' };
  const resolvePath = machinePoolActionEndpointPathV1('machines.pools.resolve');
  const choices: string[] = [];
  let stopFirst: (() => Promise<void>) | undefined;
  let firstStopped = false;
  const home = await startFinJourneyFixture({ testDir: run.testDir('manual'), serverEnv: features,
    requestObservation: { rewriteResponseBody: {
      when: request => request.method === 'POST'
        && request.path === resolvePath,
      async rewrite(request, body) {
        if (request.path === resolvePath) {
          const selection = MachinePoolResolveResultV1Schema.safeParse(JSON.parse(body));
          if (selection.success && selection.data.kind === 'resolved') choices.push(selection.data.machineId);
          if (stopFirst && choices.length === 1) {
            const stop = stopFirst;
            stopFirst = undefined;
            await stop();
            firstStopped = true;
          }
        }
        return body;
      },
    } },
  });
  onTestFinished(home.stop);
  const account = await home.createAccount('workflow-owner');
  await home.claimHomeOwner(account);
  const first = await home.enrollDaemon({ ...account, name: 'first-computer' }, { env: features, recoverMachineContentRoot: true });
  const free = await home.enrollDaemon({ ...account, name: 'free-computer' }, { env: features, recoverMachineContentRoot: true });
  const ui = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, addressAnchorUrl: home.server.baseUrl, accountSecret: account.auth.accountSigningSeed });
  onTestFinished(ui.close);
  await waitFor(() => ui.isAccountReady() && ui.isMachineActive(first.target.machineId) && ui.isMachineActive(free.target.machineId));
  const act = async (actionId: ActionId, input: unknown, onComputer = false) => {
    const result = await ui.executeConfirmed(actionId, input, { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, serverId: ui.serverId, serverIdentityId: home.serverId, actionRequestId: randomUUID(),
      ...(onComputer ? { externalActionTarget: { kind: 'machine', machineId: free.target.machineId,
        project: placeWorkflowPoolRunV1({ serverId: ui.serverId, machineId: free.target.machineId }, {}) } } : {}) });
    if (!result.ok) throw new Error(JSON.stringify({ actionId, errorCode: result.errorCode, failureCause: result.failureCause }));
    return result.result;
  };

  const poolId = randomUUID();
  await act('machines.pools.create', { poolId, name: 'Workflow Pool', members: [
    { machineId: first.target.machineId, priorityTier: 0, enabled: true },
    { machineId: free.target.machineId, priorityTier: 1, enabled: true },
  ] });
  stopFirst = first.daemon.stop;
  const runId = randomUUID();
  const started = WorkflowRunStartResultV1Schema.parse(await act(WORKFLOW_RUN_START_ACTION_ID_V1, {
    runId, executionTarget: { kind: 'session' }, newSessionPlacement: { kind: 'pool', homeId: home.serverId, poolId },
    source: { kind: 'inline', definition: { version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'fresh', input: [],
        document: { text: 'Reply with a short greeting.', references: [], attachments: [] }, result: { kind: 'text' },
        execution: { conversation: { kind: 'fresh' } },
      }],
    } },
  }, true));
  expect(started.admission).toBe('created');
  expect(started.run.machineId).toBe(free.target.machineId);
  await waitFor(() => firstStopped, { context: 'the first choice has stopped before releasing the selection reply', timeoutMs: 120_000 });
  expect(choices[0]).toBe(first.target.machineId);
  const terminal = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
    runId, conditions: ['terminal', 'attention'], timeoutSeconds: 120,
  }));
  const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', { runId, includeContent: true }));
  expect(terminal, JSON.stringify(history)).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
  const leaves = history.invocationDetails?.filter(detail => detail.progress.invocationPath.blockId === 'fresh');
  expect(leaves).toHaveLength(1);
  expect(leaves?.[0]?.progress).toMatchObject({
    workspace: { descriptor: { machineId: free.target.machineId } },
    execution: { kind: 'session', sessionId: expect.any(String) },
  });
}, 600_000);

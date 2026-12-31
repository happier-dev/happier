import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';

import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { postEncryptedSessionMessage } from '../../src/testkit/memoryRpc';
import { createRunDirs } from '../../src/testkit/runDir';
import { prepareRetainedEncryptedSession } from '../../src/testkit/retainedEncryptedSession';
import { waitFor } from '../../src/testkit/timing';

const dirs = createRunDirs({ runLabel: 'workflow-empty-session-transcript-cost' });

it('does not probe empty Session transcripts during daemon enrollment and a manual Workflow run', async () => {
  const flags = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  const fixture = await startFinJourneyFixture({
    testDir: dirs.testDir('manual-run'),
    serverEnv: { ...flags, HAPPIER_SQL_TELEMETRY: '1' },
    requestObservation: {},
  });
  try {
    const account = await fixture.createAccount('workflow-cost-owner');
    await fixture.claimHomeOwner(account);
    const baseUrl = fixture.actionServerApiUrl;
    const { token, accountSigningSeed: secret } = account.auth;
    const seedSession = await prepareRetainedEncryptedSession(baseUrl, account.credentials);
    const emptyPaths = new Set<string>();
    const createRetainedSession = (machineId: string) => seedSession({ path: '/retained', host: 'fixture', machineId });
    const machine = await fixture.enrollDaemon(account, {
      env: flags,
      recoverMachineContentRoot: true,
      async beforeDaemonStart(machineId) {
        for (let index = 0; index < 38; index += 1) {
          const { sessionId } = await createRetainedSession(machineId);
          emptyPaths.add(`/v1/sessions/${sessionId}/messages`);
        }
      },
    });
    const proxy = fixture.requestProxy!;
    const ui = await connectUiPersonActionClient({ serverUrl: baseUrl, accountSecret: secret });
    try {
      await waitFor(() => ui.isAccountReady() && ui.isMachineActive(machine.target.machineId));
      async function act(actionId: ActionId, input: unknown) {
        const output = await ui.executeConfirmed(actionId, input, {
          surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
          serverId: ui.serverId, serverIdentityId: fixture.serverId, actionRequestId: randomUUID(),
          externalActionTarget: {
            kind: 'machine', machineId: machine.target.machineId,
            project: { machineId: machine.target.machineId, directory: machine.workspaceDir },
          },
        });
        if (!output.ok) throw new Error(`${actionId}: ${output.errorCode}`);
        return output.result;
      }

      const runId = randomUUID();
      const definition = { version: 1, blocks: [{ kind: 'action', id: 'read-machine', actionId: 'machines.list', input: {} }] };
      expect(WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
        runId, executionTarget: { kind: 'session' }, source: { kind: 'inline', definition },
      })).run.id).toBe(runId);
      expect(await act('workflow.run.wait', { runId, conditions: ['terminal'] }))
        .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });

      // Only the daemon and its Memory worker consume these transcripts. Refresh all
      // local Sessions and wait for a real read of the nonempty control.
      const { sessionId: controlId, dataKey: controlKey } = await createRetainedSession(machine.target.machineId);
      await postEncryptedSessionMessage({
        baseUrl, token, sessionId: controlId, secret: controlKey, encryptionVariant: 'dataKey',
        localId: 'control-message', messageRole: 'user',
        payload: { role: 'user', content: { type: 'text', text: 'Control message' } },
      });
      await act('memory.ensure_up_to_date', { machineId: machine.target.machineId });
      // Address the control directly as well: under new_only, a recent inventory
      // page can end at the enablement boundary before a just-created Session arrives.
      await act('memory.ensure_up_to_date', { machineId: machine.target.machineId, sessionId: controlId });
      const reads = () => proxy.entries().filter(entry => entry.method === 'GET');
      const controlPath = `/v1/sessions/${controlId}/messages`;
      const controlReads = () => reads().filter(entry => entry.path.split('?')[0] === controlPath && entry.statusCode === 200);
      await waitFor(() => controlReads().length > 0, { context: 'Memory refresh reads the nonempty control transcript' });
      expect(controlReads().length).toBeGreaterThanOrEqual(1);
      expect(reads().filter(entry => emptyPaths.has(entry.path.split('?')[0]!)).length).toBe(0);
    } finally {
      await ui.close();
    }
  } finally {
    await fixture.stop();
  }
});

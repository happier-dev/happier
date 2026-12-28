import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { readRequestOrigin, REQUEST_ORIGIN_HEADER } from '@happier-dev/protocol/telemetryRequestOrigin';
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
    const createRetainedSession = () => seedSession({ path: '/retained', host: 'fixture' });
    const emptyPaths = new Set<string>();
    for (let index = 0; index < 38; index += 1) {
      const { sessionId } = await createRetainedSession();
      emptyPaths.add(`/v1/sessions/${sessionId}/messages`);
    }
    // The later change is a positive control for the same daemon consumer.
    const { sessionId: controlId, dataKey: controlKey } = await createRetainedSession();
    await postEncryptedSessionMessage({
      baseUrl, token, sessionId: controlId, secret: controlKey, encryptionVariant: 'dataKey',
      localId: 'control-event', messageRole: 'event',
      payload: { role: 'agent', content: { type: 'text', text: 'Control event' } },
    });

    const proxy = fixture.requestProxy!;
    const machine = await fixture.enrollDaemon(account, { env: flags });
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

      const isDaemonGet = (entry: ReturnType<typeof proxy.entries>[number]) =>
        entry.method === 'GET' && readRequestOrigin(entry.headers[REQUEST_ORIGIN_HEADER])?.process === 'daemon';
      const controlPath = `/v1/sessions/${controlId}/messages`;
      await waitFor(() => proxy.entries().some(entry => isDaemonGet(entry)
        && entry.path.split('?')[0] === controlPath && entry.statusCode === 200));
      const entries = proxy.entries().filter(isDaemonGet);
      const controlReads = entries.filter(entry => entry.path.split('?')[0] === controlPath);
      expect(controlReads).toHaveLength(1);
      expect(entries.filter(entry => emptyPaths.has(entry.path.split('?')[0]!)).length).toBe(0);
    } finally {
      await ui.close();
    }
  } finally {
    await fixture.stop();
  }
});

import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';

import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  ApprovalQueueListResultV1Schema,
  ApprovalRequestGetResultV1Schema,
} from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { AccountApiTokensCreateActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import {
  HomeSettingsProjectionV1Schema,
  type HomeSettingsSetInputV1,
} from '@happier-dev/protocol/home/governance/settings';
import { connect, HappierActionError } from '../../../sdk/src/index';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { connectExternalMcp, parseMcpActionExecuteResult } from '../../src/testkit/externalMcp';
import { FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { createRunDirs } from '../../src/testkit/runDir';
import { startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const actionId = 'home.settings.set';
const settingKey = 'HAPPIER_HOME_DISPLAY_NAME';
const run = createRunDirs({ runLabel: 'home-settings-approval-parity' });

function unwrap(result: ActionExecuteResult, step: string): unknown {
  if (!result.ok) throw new Error(`${step} refused (${result.errorCode})`);
  return result.result;
}

it('applies one Home settings revision on approval and none on rejection from CLI, SDK and both MCP carriers', async () => {
  const testDir = run.testDir('home-settings-approval-parity');
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', advertiseRequestObservationEndpoint: true,
  });
  onTestFinished(() => home.stop());
  const owner = await home.createAccount('home-settings-owner');
  await home.claimHomeOwner(owner);

  const cliEnv: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: home.sourceOptions };
  delete cliEnv.HAPPIER_TOKEN;
  const cliLaunch = await resolveCliTestLaunchSpec({ testDir, env: cliEnv });
  onTestFinished(() => cliLaunch.cleanup?.());
  const machine = await home.enrollDaemon(owner, { cliLaunchSpec: cliLaunch, env: cliEnv });

  async function readSettings() {
    const response = await fetchJson<unknown>(`${home.actionServerApiUrl}/v1/home/settings/get`, {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.auth.token}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status, 'Owner Home settings readback').toBe(200);
    const settings = HomeSettingsProjectionV1Schema.parse(response.data);
    return { revision: settings.revision, name: settings.entries.find(entry => entry.key === settingKey)?.value };
  }

  await owner.withPersonActionClient(async executeAsPerson => {
    const agent = await startSessionMcpAgent({
      testDir, directory: machine.workspaceDir, daemonState: machine.daemon.state, executeAsPerson,
    });
    const externalMcp = await connectExternalMcp({
      cliLaunch, sessionId: agent.sessionId, cliHome: machine.homeDir, serverBaseUrl: home.actionServerApiUrl,
    });
    onTestFinished(() => externalMcp.client.close());
    const issued = AccountApiTokensCreateActionOutputV1Schema.parse(unwrap(await executeAsPerson(
      'account.apiTokens.create', { tokenId: randomUUID(), label: 'Home settings SDK parity' },
    ), 'Create SDK API token'));
    const sdk = connect({ endpoint: home.actionServerApiUrl, token: issued.token });
    onTestFinished(() => sdk.close());

    const carriers: ReadonlyArray<{
      label: string;
      invoke(input: HomeSettingsSetInputV1, requestId: string): Promise<ActionExecuteResult>;
    }> = [
      {
        label: 'CLI Action invoke',
        async invoke(input, requestId) {
          const cli = await runCliJson({
            testDir, cliHomeDir: machine.homeDir, serverUrl: home.actionServerApiUrl,
            webappUrl: home.actionServerApiUrl, env: cliEnv, cliLaunchSpec: cliLaunch,
            label: `home-settings-${requestId}`, acceptedExitCodes: [1, 2, 3],
            args: ['actions', 'invoke', actionId, '--server-id', machine.cliServerId,
              '--request-id', requestId, '--input-json', JSON.stringify(input), '--json'],
          });
          expect(cli.kind).toBe('actions_invoke');
          if (cli.ok) return { ok: true, result: cli.data };
          if (!cli.error || typeof cli.error !== 'object' || !('code' in cli.error)
            || typeof cli.error.code !== 'string') throw new Error('CLI refused without a typed Action error');
          return { ok: false, errorCode: cli.error.code, error: cli.error.code };
        },
      },
      {
        label: 'SDK',
        async invoke(input, requestId) {
          try {
            const result = await sdk.actions.execute(actionId, input, {
              requestId, target: { kind: 'machine', machineId: machine.target.machineId },
            });
            return { ok: true, result };
          } catch (error) {
            if (!(error instanceof HappierActionError)) throw error;
            expect(error.requestId).toBe(requestId);
            return { ok: false, errorCode: error.code, error: error.message };
          }
        },
      },
      { label: 'Session MCP', invoke: input => agent.execute(actionId, input) },
      {
        label: 'external MCP',
        async invoke(input) {
          return parseMcpActionExecuteResult(await externalMcp.client.callTool({
            name: 'action_execute', arguments: { actionId, input },
          }));
        },
      },
    ];

    async function readApproval(artifactId: string) {
      return ApprovalRequestGetResultV1Schema.parse(unwrap(
        await executeAsPerson('approval.request.get', { artifactId }), 'Read matching approval',
      )).request;
    }

    for (const carrier of carriers) {
      for (const decision of ['approve', 'reject'] as const) {
        const step = `${carrier.label} ${decision}`;
        const before = await readSettings();
        const requestId = randomUUID();
        const name = `QA ${step} ${requestId.slice(0, 8)}`;
        home.takeRequestObservations();
        const startedAt = performance.now();
        let finished = false;
        const invocation = carrier.invoke({ expectedRevision: before.revision, values: { [settingKey]: name } }, requestId)
          .then(result => {
            finished = true;
            return result;
          }, (error: unknown) => {
            finished = true;
            throw error;
          });
        void invocation.catch(() => undefined);
        let artifactId: string | undefined;
        await waitFor(async () => {
          if (finished) {
            const early = await invocation;
            throw new Error(`${step} completed before owner review (${early.ok ? 'success' : early.errorCode})`);
          }
          const queue = ApprovalQueueListResultV1Schema.parse(unwrap(
            await executeAsPerson('approval.request.list', { actionId, status: 'open' }), 'List open Home settings approvals',
          ));
          expect(queue.items.length, step).toBeLessThanOrEqual(1);
          artifactId = queue.items[0]?.artifactId;
          return artifactId !== undefined;
        }, { context: step, failFast: true, timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
        if (!artifactId) throw new Error(`${step} did not create an approval`);
        const approvalMs = Math.round(performance.now() - startedAt);
        expect(await readApproval(artifactId), step).toMatchObject({ status: 'open' });
        expect(await readSettings(), `${step} before decision`).toEqual(before);
        unwrap(await executeAsPerson('approval.request.decide', { artifactId, decision }), step);
        const result = await invocation;

        if (decision === 'approve') {
          expect(HomeSettingsProjectionV1Schema.parse(unwrap(result, step)).revision, step).toBe(before.revision + 1);
          expect(await readSettings(), step).toEqual({ revision: before.revision + 1, name });
          expect(await readApproval(artifactId), step).toMatchObject({ status: 'executed' });
        } else {
          expect(result, step).toMatchObject({ ok: false, errorCode: 'approval_rejected' });
          expect(await readSettings(), step).toEqual(before);
          expect(await readApproval(artifactId), step).toMatchObject({ status: 'rejected' });
        }
        const requests = home.takeRequestObservations();
        console.info('[home-settings-parity]', {
          step, approvalMs, elapsedMs: Math.round(performance.now() - startedAt), requests: requests.length,
          settingsWrites: requests.filter(request => request.method === 'POST' && request.path === '/v1/home/settings/set').length,
        });
      }
    }
  });
}, 0);

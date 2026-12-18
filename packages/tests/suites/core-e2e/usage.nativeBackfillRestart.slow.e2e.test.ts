import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SESSION_MANAGER_NOTICE_HTTP_PATH_V1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { UsageSourcesActionListV1Schema, UsageSourceResultV1Schema } from '@happier-dev/protocol/usage/usageSources';
import {
  USAGE_SOURCE_CONSENT_SET_ACTION_ID, USAGE_SOURCE_DISCOVER_ACTION_ID, USAGE_SOURCE_GET_ACTION_ID,
} from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { expect, it } from 'vitest';

import { CODEX_NATIVE_ACCOUNTING_SOURCE } from '../../../plugins/codex/src/agent/usage/nativeAccounting';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

it('publishes the next native Usage event after daemon restart while unrelated recovery awaits Home', async () => {
  const { runDir: testDir } = createRunDirs({ runLabel: 'usage-native-backfill-restart' });
  const unrelatedRecovery = Promise.withResolvers<void>();
  let restarting = false;
  let observedRecovery = false;
  const fixture = await startProjectDaemonFixture({
    testDir,
    dbProvider: 'sqlite',
    daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
    advertiseRequestObservationEndpoint: true,
    async beforeHttpRequest(request) {
      if (restarting && request.method === 'GET'
        && new URL(request.path, 'http://localhost').pathname === SESSION_MANAGER_NOTICE_HTTP_PATH_V1) {
        observedRecovery = true;
        await unrelatedRecovery.promise;
      }
    },
  });
  try {
    const account = await fixture.createAccount('native-usage-owner', { encryptionMode: 'plain' });
    const codexHome = join(testDir, 'codex');
    const sessions = join(codexHome, 'sessions');
    await mkdir(sessions, { recursive: true });
    const nativeLog = join(sessions, 'rollout-native-usage.jsonl');
    const observedAt = Date.now();
    const vendorRecord = (responseId: string, tokens: number, time: number) => JSON.stringify({
      type: 'token_usage_record', timestamp: new Date(time).toISOString(),
      payload: {
        thread_id: 'usage-native-restart', response_id: responseId, model: 'gpt-5.4',
        usage: { input_tokens: tokens - 1, output_tokens: 1, total_tokens: tokens },
      },
    }) + '\n';
    const session = JSON.stringify({
      type: 'session_meta', timestamp: new Date(observedAt).toISOString(), payload: { id: 'usage-native-restart' },
    });
    await writeFile(nativeLog, session + '\n' + vendorRecord('before-restart', 64, observedAt));
    const machine = await fixture.enrollDaemon(account, { env: { CODEX_HOME: codexHome } });
    const { execute } = await account.actionsFromEnrolledCli(machine);
    const target = machine.target;
    const discovery = await execute(USAGE_SOURCE_DISCOVER_ACTION_ID, target);
    if (!discovery.ok) throw new Error(`Source discovery refused: ${discovery.errorCode}`);
    const codex = UsageSourcesActionListV1Schema.parse(discovery.result).sources.find(source => source.accountingSources?.includes(CODEX_NATIVE_ACCOUNTING_SOURCE));
    if (!codex) throw new Error('Daemon did not discover the fixture Codex source');
    const selection = { ...target, sourceId: codex.sourceId };
    const source = async () => {
      const result = await execute(USAGE_SOURCE_GET_ACTION_ID, selection);
      if (!result.ok) throw new Error(`Source Get refused: ${result.errorCode}`);
      return UsageSourcesActionListV1Schema.parse(result.result).sources.find(row => row.sourceId === codex.sourceId);
    };
    const totals = async () => {
      const response = await fetchJson(`${fixture.server.baseUrl}/v2/usage/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${account.auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateRange: { startMs: observedAt - 1000, endMs: Date.now() + 1000 } }),
      });
      expect(response.status).toBe(200);
      const { totals } = UsageAnalyticsQueryResponseSchema.parse(response.data);
      return { eventCount: totals.eventCount, tokens: totals.tokens.total };
    };

    const consent = await runCliJson({
      testDir,
      cliHomeDir: machine.homeDir,
      serverUrl: fixture.actionServerApiUrl,
      webappUrl: fixture.server.baseUrl,
      env: process.env,
      label: 'native-usage-consent',
      args: ['actions', 'invoke', USAGE_SOURCE_CONSENT_SET_ACTION_ID, '--machine-id', target.machineId,
        '--yes', '--json', '--input-json', JSON.stringify({ ...selection, enabled: true })],
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    });
    expect(consent.ok).toBe(true);
    expect(UsageSourceResultV1Schema.parse(consent.data).source.consent).toBe('enabled');
    await waitFor(async () => (await totals()).tokens === 64, { context: 'first signed native import' });
    expect(await totals()).toEqual({ eventCount: 1, tokens: 64 });

    const first = machine.daemon;
    await first.stop();
    await appendFile(nativeLog, vendorRecord('after-restart', 3, Date.now()));
    expect(await totals()).toEqual({ eventCount: 1, tokens: 64 });
    restarting = true;
    await machine.restart();
    expect(machine.daemon.state.pid).not.toBe(first.state.pid);
    await waitFor(() => observedRecovery, { context: 'real manager notice recovery request after restart' });
    expect((await source())?.consent).toBe('enabled');
    await waitFor(async () => (await source())?.pendingCount === 1,
      { context: 'new native record retained behind delayed recovery' });
    expect(await totals()).toEqual({ eventCount: 1, tokens: 64 });

    unrelatedRecovery.resolve();
    await expect.poll(async () => {
      const current = await source();
      return {
        status: current?.status, pendingCount: current?.pendingCount, errorCode: current?.errorCode,
        totals: await totals(),
      };
    }, { timeout: 15_000 }).toEqual({
      status: 'ready', pendingCount: 0, errorCode: undefined, totals: { eventCount: 2, tokens: 67 },
    });
  } finally {
    unrelatedRecovery.resolve();
    await fixture.stop();
  }
}, 0);

// @happier-test-preparation host-native
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';

import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'usage-native-turn' });

it.each(['sqlite', 'postgres'] as const)('reads exact native turn usage from Home on %s and on a fresh CLI connection', async dbProvider => {
  const testDir = run.testDir(dbProvider);
  const requestLogPath = join(testDir, 'native-requests.jsonl');
  // The fake emits only vendor JSON-RPC. The real runtime creates the
  // usage-observed event, and daemon accounting creates the Home ingest request.
  const nativeExecutable = await writeFakeCodexAppServerScript({
    dir: testDir, requestLogPath, turnResponseUsage: { inputTokens: 17, outputTokens: 7, totalTokens: 24 },
  });
  const postgres = dbProvider === 'postgres' ? await startDatabaseWorkbenchPostgres({ preloadStatistics: false }) : undefined;
  if (postgres) onTestFinished(() => postgres.stop());
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider, advertiseRequestObservationEndpoint: true,
    serverEnv: postgres ? { DATABASE_URL: postgres.homeDatabaseUrl } : undefined,
  });
  onTestFinished(() => fixture.stop());
  const account = await fixture.createAccount('native-turn-usage');
  const machine = await fixture.enrollDaemon(account, { env: {
    HAPPIER_CODEX_PATH: nativeExecutable, HAPPIER_CODEX_APP_SERVER_BIN: nativeExecutable,
    HAPPIER_CODEX_BACKEND_MODE: 'appServer',
  } });
  const { execute } = await account.actionsFromEnrolledCli(machine);
  const spawn = await execute('session.spawn_new', {
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    terminal: { mode: 'plain' }, connectedServices: { v: 2, bindingsByServiceId: {} },
  });
  if (!spawn.ok) {
    const cause = ActionFailureCauseV1Schema.safeParse(spawn.failureCause);
    const reason = cause.success ? [cause.data.phase, cause.data.errorCode].filter(Boolean).join(' ') : '';
    throw new Error(`Session spawn refused (${[spawn.errorCode, reason].filter(Boolean).join(', ')})`);
  }
  const session = SessionSpawnNewActionResultV1Schema.parse(spawn.result);
  if (session.type !== 'success') throw new Error(`Session spawn returned ${session.type}`);

  expect(await execute('session.message.send', {
    sessionId: session.sessionId, message: 'Count this turn.', reply: 'none',
  })).toMatchObject({ ok: true, result: { status: 'accepted' } });
  const query = { queries: [{
    session: session.sessionId, breakdown: ['project'], includeComparison: false, includeQuota: false, includeQuotaHistory: false,
    includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false,
  }] };
  const read = async (execute: typeof account.execute) => {
    const action = await execute(USAGE_QUERY_ACTION_ID_V1, query);
    if (!action.ok) throw new Error(`Usage query refused (${action.errorCode})`);
    return UsageQueryBatchResultSchema.parse(action.result).results[0]?.accounting;
  };
  const expected = { eventCount: 1, tokens: { input: 17, output: 7, reasoning: null, cacheRead: null, cacheWrite: null, total: 24 } };
  await waitFor(async () => (await read(execute))?.totals.eventCount === 1,
    { timeoutMs: 45_000, context: 'Home exposes one native accounting event through usage.query' });
  const accounting = await read(execute);
  expect(accounting?.totals).toMatchObject(expected);
  // The Session runs in a folder that is no Git checkout, so only the live publisher can say where its usage belongs.
  const projects = accounting?.breakdowns?.project;
  expect(projects).toEqual([expect.objectContaining({ eventCount: 1, tokens: expect.objectContaining({ total: 24 }) })]);
  expect(projects?.[0]?.key).not.toBe('unknown');
  expect((await readFakeCodexAppServerRequestLog(requestLogPath)).filter(row => row.method === 'turn/start')).toHaveLength(1);

  // The Account's second terminal hasn't queried this Session. Its first read
  // must come from Home, independently of the enrolled terminal above.
  fixture.takeRequestObservations();
  expect((await read(account.execute))?.totals).toMatchObject(expected);
  expect(fixture.takeRequestObservations().filter(row => row.method === 'POST' && /^\/v2\/usage\/(query|query-batch)(\?|$)/u.test(row.path)))
    .toHaveLength(1);
});

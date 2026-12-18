import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { recordRequesterMachineNotice, requesterMachineNoticeKey } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { formatMcpToolWireNameV1, normalizeMcpServerWireKeyV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { UsageCoachApplyResultSchema } from '@happier-dev/protocol/usage/coach/coachActions';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';

import { createCliAccountKvJsonTransport } from '../../../../apps/cli/src/api/client/accountKvJsonTransport';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startPluginHostedMcpLoopbackServer } from '../../../../apps/cli/src/mcp/hosted/startPluginHostedMcpLoopbackServer';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../src/testkit/fakeClaude';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'usage-coach-requester' });

it.each(['sqlite', 'postgres'] as const)('uses the requester’s Coach evidence and MCP catalog on another Account’s Machine (%s)', async dbProvider => {
  const testDir = run.testDir(dbProvider);
  const postgres = dbProvider === 'postgres' ? await startDatabaseWorkbenchPostgres({ preloadStatistics: false }) : undefined;
  if (postgres) onTestFinished(() => postgres.stop());
  const fixture = await startTeamSetupFFixture({
    testDir, dbProvider, personActionSurface: 'coreAction', daemonAuthentication: 'existing-terminal',
    serverEnv: {
      ...(postgres ? { DATABASE_URL: postgres.homeDatabaseUrl } : {}),
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  });
  onTestFinished(() => fixture.stop());
  const [installed, requester] = await Promise.all([
    fixture.createAccount('machine-owner', { encryptionMode: 'plain' }),
    fixture.createAccount('coach-requester', { encryptionMode: 'plain' }),
  ]);
  const installedId = readAccountIdFromToken(installed.credentials.token);
  const requesterId = readAccountIdFromToken(requester.credentials.token);
  if (!installedId || !requesterId || installedId === requesterId) throw new Error('Coach needs two signed Accounts');
  async function act(account: typeof requester, id: ActionId, input: unknown) {
    const result = await account.executeAsPerson(id, input);
    if (!result.ok) throw new Error(`Action ${id} refused (${result.errorCode})`);
    return result.result;
  }
  expect((await fixture.claimHomeOwner(installed)).result.status).toBe('claimed');
  const team = TeamSummaryV1Schema.parse(await act(installed, 'teams.create', {
    v: 1, name: 'Coach Machine use', initialOwnerAccountId: installedId, requestKey: randomUUID(),
  }));
  await act(installed, 'teams.members.add', { v: 1, teamId: team.id, accountId: requesterId,
    role: 'member', historyAccess: 'all_existing' });
  const mcpName = 'docs';
  const mcpTool = 'ext.coach-fixture.find';
  const vendor = await createIsolatedFakeClaudeControlShim({
    testDir, captureEnvironmentKeys: [], logFullStdin: false,
    scenario: 'permission-prompt-mcp',
    mcpAskTool: formatMcpToolWireNameV1(normalizeMcpServerWireKeyV1(mcpName), mcpTool),
  });
  const machine = await fixture.enrollDaemon(installed, { env: {
    HAPPIER_CLAUDE_PATH: vendor.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: vendor.configDir,
  } });
  await act(installed, 'machines.access.grant.set', {
    ...machine.target, principal: { kind: 'account', accountId: requesterId }, level: 'view', accessClass: 'full',
  });
  expect(await act(requester, 'machines.access.grants.list', machine.target))
    .toMatchObject({ access: { accessState: 'ready', resourceMode: 'plain' } });
  // This is the persisted answer to the same first-use prompt the app presents.
  const notice = createCliAccountKvJsonTransport({ credentials: requester.credentials, serverBaseUrl: fixture.server.baseUrl,
    key: requesterMachineNoticeKey(machine.target.machineId),
    resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${requester.credentials.token}` }) });
  expect(await recordRequesterMachineNotice(notice.compareAndSet)).toBe(true);

  const endpoint = await startPluginHostedMcpLoopbackServer({ pluginId: 'coach-fixture', spec: {
    id: mcpName, name: 'Docs', transport: { kind: 'hosted', exposure: { kind: 'loopbackHttp', requested: true } },
    hosted: { tools: [{ name: mcpTool, inputSchema: { type: 'object' },
      handler: async () => ({ content: [{ type: 'text' as const, text: 'Documentation' }] }) }] },
  } });
  onTestFinished(() => endpoint.dispose());
  const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(await act(requester, 'mcp.servers.list', {}));
  if (catalog.status !== 'ready') throw new Error('Requester MCP catalog unavailable');
  const mcpServerId = randomUUID();
  await act(requester, 'mcp.servers.create', { expectedRevision: catalog.revision, entries: [{
    entry: { id: mcpServerId, name: mcpName, title: 'Docs', transport: 'http', env: {}, createdAt: Date.now(), updatedAt: Date.now(),
      remote: { url: endpoint.endpoint.url, headers: { authorization: { t: 'literal', v: endpoint.endpoint.headers.authorization } } },
      tools: { default: 'allow_all', overrides: {} } },
    where: { kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] },
  }] });
  const readBinding = async () => {
    const result = await requester.execute('mcp.servers.read', { serverId: mcpServerId });
    if (!result.ok) throw new Error(`Requester binding refused (${result.errorCode})`);
    const value = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.read'].parse(result.result);
    if (value.status !== 'present' || value.bindings.length !== 1) throw new Error('Expected one persisted MCP binding');
    return value.bindings[0]!;
  };
  const binding = await readBinding();
  expect(binding.enabled).toBe(true);
  const born = SessionSpawnNewActionResultV1Schema.parse(await act(requester, 'session.spawn_new', {
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    terminal: { mode: 'plain' }, connectedServices: { v: 2, bindingsByServiceId: {} },
  }));
  if (born.type !== 'success') throw new Error(`Requester Session spawn returned ${born.type}`);
  const { sessionId } = born;
  const send = await fixture.resolveSessionControlExecute(requester, machine);
  let previousTurn: string | null | undefined;
  for (const prompt of ['Reply ready without calling any tools.', 'Reply again without calling any tools.']) {
    expect(await send('session.message.send', { sessionId, message: prompt, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    await waitFor(async () => {
      const session = await fetchSessionV2(fixture.server.baseUrl, requester.auth.token, sessionId);
      if (session.latestTurnStatus !== 'completed' || !session.latestTurnId || session.latestTurnId === previousTurn) return false;
      previousTurn = session.latestTurnId;
      return true;
    }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'requester’s separate native turn reached Home' });
  }

  // The fake emits vendor init/result messages. The Agent supplies the binding
  // witness and Coach supplies the evidence key, target, and reversal.
  const query = { session: sessionId, includeComparison: false, includeQuota: false, includeQuotaHistory: false, includeWorkEvidence: false };
  const read = async () => UsageQueryBatchResultSchema.parse(await act(requester, 'usage.query', { queries: [query] }))
    .results[0]?.coach?.findings.find(row => row.detectorId === 'mcp_overhead');
  let finding: Awaited<ReturnType<typeof read>>;
  await waitFor(async () => {
    finding = await read();
    return finding !== undefined;
  }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Coach detects the unused advertised binding', failFast: true });
  if (!finding || finding.remedy?.kind !== 'mcp_binding') throw new Error('Coach did not offer an MCP binding remedy');
  expect(finding.remedy).toMatchObject({ serverId: mcpServerId, bindingId: binding.id, enabled: false });
  const apply = { query, evidenceKey: finding.evidenceKey };
  const refusal = await installed.executeAsPerson('usage.coach.apply', apply);
  expect(refusal, 'installed Account cannot act on requester Coach evidence').toMatchObject({ ok: false, errorCode: 'coach_evidence_not_current' });
  expect(await readBinding()).toEqual(binding);
  const receipt = UsageCoachApplyResultSchema.parse(await act(requester, 'usage.coach.apply', apply));
  if (receipt.kind !== 'applied' || !receipt.reversal) throw new Error('Coach Apply did not return its reversal');
  expect(await readBinding()).toMatchObject({ id: binding.id, enabled: false });
  await act(requester, 'usage.coach.undo', { ...apply, reversal: receipt.reversal });
  expect(await readBinding()).toMatchObject({ id: binding.id, target: binding.target, enabled: true });
}, 0);

import { expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { readMuseRecord } from './events.js';
import { createAgentSessionRuntimeHarness } from '@happier-dev/plugin-sdk/testing';
import { accountSettingsParse, FeaturesResponseSchema } from '@happier-dev/protocol';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import { createAdmittedMuseSessionFixture } from './testkit/admittedSession.test-support.js';

it.each([
  ['create', true],
  ['resume', true],
  ['fork', true],
  ['create', false],
] as const)('opens a %s Session with the negotiated MCP call policy grant %s', async (kind, granted) => {
  const capture = readMuseRecord(JSON.parse(await readFile(new URL('./testkit/fixtures/fork-mcp.json', import.meta.url), 'utf8')));
  if (!Array.isArray(capture.rows)) throw new Error('Expected recorded native session lifecycle');
  const rows = capture.rows.map(readMuseRecord);
  const sessionIdAt = (row: number): string => {
    const id = readMuseRecord(readMuseRecord(readMuseRecord(rows[row]?.message).result).session).sessionId;
    if (typeof id !== 'string') throw new Error('Missing recorded native Session ID');
    return id;
  };
  const initialize = readMuseRecord(rows[1]?.message);
  const result = readMuseRecord(initialize.result);
  if (!Array.isArray(result.grantedCapabilities)) throw new Error('Missing recorded native capability grants');
  if (granted) {
    // Schema-derived addition at the native process boundary. The older capture stays intact otherwise.
    rows[1] = { ...rows[1], message: { ...initialize,
      result: { ...result, grantedCapabilities: [...result.grantedCapabilities, 'sessionMcpCallPolicy'] } } };
  }
  const resume = { requestRow: 14, receiveUntilRow: 16 };
  const pendingRequestRow = rows.length;
  if (kind === 'resume') {
    const pending = readMuseRecord(JSON.parse(await readFile(new URL('./testkit/fixtures/isolated-empty-pending.json', import.meta.url), 'utf8')));
    if (!Array.isArray(pending.rows)) throw new Error('Expected captured pending interaction rows');
    rows.push(...pending.rows.map(readMuseRecord));
  }
  const playbackSteps = kind === 'create' ? [{ requestRow: 2, receiveUntilRow: 5 }] : kind === 'resume' ? [resume]
    : [{ requestRow: 5, receiveUntilRow: 9 }, { requestRow: 9, receiveUntilRow: 14 }, resume];
  if (kind === 'resume') playbackSteps.push({ requestRow: pendingRequestRow, receiveUntilRow: rows.length });
  const bridge = { command: '/fixture/happier-bridge' };
  const personServer = { command: '/fixture/person-tools' };
  const fixture = await createAdmittedMuseSessionFixture({ native: {
    recording: { ...capture, rows }, playbackSteps,
    expectedMcpServers: { happier: { transport: 'stdio', ...bridge, mode: 'required', ...(granted ? { toolTimeoutSec: 86400 } : {}) },
      // A person's own server keeps Muse's ordinary call limit.
      personTools: { transport: 'stdio', ...personServer, mode: 'required' } },
  } });
  try {
    const base = { sessionId: fixture.context.session.id, cwd: process.cwd(), mcpServers: { happier: bridge, personTools: personServer } };
    await fixture.open(kind === 'create' ? { ...base, kind }
      : kind === 'resume' ? { ...base, kind, providerSessionId: sessionIdAt(15) }
      : { ...base, kind, source: { sessionId: 'fork-source-host', providerSessionId: sessionIdAt(4), cwd: base.cwd } });
    const audit = await fixture.readAudit();
    expect(audit.requestedCapabilities).toEqual(['sessionMcp', 'sessionMcpCallPolicy']);
    expect(audit.methods.filter(method => method.startsWith('session/'))).toEqual(
      kind === 'create' ? ['session/start'] : kind === 'resume' ? ['session/resume'] : ['session/fork', 'session/leave', 'session/resume']);
  } finally { await fixture.dispose(); }
});

it('advertises Direct Workflow Start on the Session MCP server registered with native Muse', async () => {
  vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
  const expectedMcpServers: Record<string, JsonValue> = {};
  let enabled = true;
  const fixture = await createAdmittedMuseSessionFixture({
    readServerFeatures: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
      features: { workflows: { enabled } }, capabilities: {},
    }) }),
    native: { recordingPath: fileURLToPath(new URL('./testkit/fixtures/mcp.json', import.meta.url)), expectedMcpServers },
  });
  const client = new Client({ name: 'muse-selected-happier-contract', version: '1' });
  let prepared: Awaited<ReturnType<typeof fixture.resolveMcp>> | undefined;
  try {
    const settings = accountSettingsParse({
      actionsSettingsV1: { v: 1, actions: { 'workflow.run.start': { enabled: true, toolExposureModes: { agent: 'direct' } } } },
    });
    const actionSettingsProvider = createActionSettingsProvider({ getAccountSettings: () => settings, allowEnvironmentOverride: false });
    expect(actionSettingsProvider.getActionsSettings().actions?.['workflow.run.start']).toMatchObject({
      enabled: true, toolExposureModes: { agent: 'direct' },
    });
    expect(resolveCliFeatureDecision({ featureId: 'workflows', serverSnapshot: fixture.host.getServerFeaturesSnapshot() })).toMatchObject({ state: 'enabled' });
    prepared = await fixture.resolveMcp(actionSettingsProvider);
    expect(Object.keys(prepared.mcpServers)).toContain('happier');
    const selected = prepared.mcpServers.happier;
    if (!selected) throw new Error('The authored Muse declaration omitted Happier MCP');
    Object.assign(expectedMcpServers, { happier: { transport: 'stdio', command: selected.command,
      ...(selected.args ? { args: [...selected.args] } : {}), ...(selected.env ? { env: { ...selected.env } } : {}), mode: 'required' } });
    // Exercise the real selected stdio bridge; only the native model process is
    // captured playback, which checks the same launch config before replaying MCP events.
    await client.connect(new StdioClientTransport({ command: selected.command, args: selected.args, env: selected.env }));
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['action_spec_get', 'workflow_run_start']));
    await fixture.open({ kind: 'create', sessionId: 'host-admitted-muse', cwd: process.cwd(),
      mcpServers: prepared.mcpServers });
    await fixture.waitForAudit(audit => audit.methods.includes('session/start'));
    enabled = false;
    expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('workflow_run_start');
  } finally {
    await client.close();
    await prepared?.happierMcpServer.stop();
    await fixture.dispose();
    vi.unstubAllEnvs();
  }
});

async function assertSelectedMcp(strictMode: boolean) {
  // Exact captured sessionMcp grant and PEBBLE tool events; the harmless selected
  // command/environment and selected startup mode are schema-derived bindings.
  const fixture = await createAdmittedMuseSessionFixture({ sessionId: 'host-muse-selected-mcp', native: {
    recordingPath: fileURLToPath(new URL('./testkit/fixtures/mcp.json', import.meta.url)),
    expectedMcpServers: { probe: { transport: 'stdio', command: '/fixture/mcp-probe',
      args: ['--fixture'], env: { MUSE_FIXTURE_VALUE: 'PEBBLE' }, mode: strictMode ? 'required' : 'optional' } },
  } });
  const events = createAgentSessionRuntimeHarness();
  try {
    const session = await fixture.open({ kind: 'create', sessionId: 'host-muse-selected-mcp', cwd: process.cwd(),
      mcpServers: { probe: { command: '/fixture/mcp-probe', args: ['--fixture'], env: { MUSE_FIXTURE_VALUE: 'PEBBLE' } } },
      mcpServersStrictMode: strictMode });
    session.watch(events.recordRuntimeEvent);
    await session.send({ inputIds: ['mcp-input'], input: { text: 'Call the retained native MCP tool.' },
      delivery: { kind: 'newTurn', turnId: 'mcp-turn' } });
    await events.until('turn-complete');
    expect(events.canonicalEvents()).toContainEqual(expect.objectContaining({ kind: 'tool-result',
      isError: false }));
    expect(JSON.stringify(events.canonicalEvents().filter(event => event.kind === 'tool-result'))).toContain('PEBBLE');
    events.expectExactlyOneTerminalEvent({ turnId: 'mcp-turn' });
    await fixture.closeSession();
    const audit = await fixture.readAudit();
    // Muse 1.4.15 withholds even session-configured servers unless the stdio
    // host trusts the workspace. Approval mode alone does not start them.
    expect(audit.args).toContain('--trust-workspace');
    expect(audit).toMatchObject({ initializeCount: 1, initializedCount: 1 });
    expect(audit.methods.filter(method => method === 'session/start')).toHaveLength(1);
    expect(audit.methods.filter(method => method === 'turn/start')).toHaveLength(1);
    expect(fixture.launchCount).toBe(1);
  } finally { events.dispose(); await fixture.dispose(); }
}

it('configures the selected MCP binding once and preserves the captured native tool result', async () => {
  await assertSelectedMcp(false);
});
it('configures required MCP startup once and preserves the captured native tool result', async () => {
  await assertSelectedMcp(true);
});

it('refuses a missing native sessionMcp grant before starting the configured Session', async () => {
  // Constructed grant refusal at the real native process boundary. The rest of
  // the observed native initialization/result frames remain unchanged.
  const source = readMuseRecord(JSON.parse(await readFile(new URL('./testkit/fixtures/mcp.json', import.meta.url), 'utf8')));
  if (!Array.isArray(source.rows)) throw new Error('Native MCP recording has no rows');
  const recording = { ...source, rows: source.rows.map(value => {
    const row = readMuseRecord(value);
    const message = readMuseRecord(row.message);
    const result = readMuseRecord(message.result);
    return Array.isArray(result.grantedCapabilities)
      ? { ...row, message: { ...message, result: { ...result, grantedCapabilities: [] } } } : row;
  }) };
  const fixture = await createAdmittedMuseSessionFixture({ native: { recording } });
  try {
    await expect(fixture.open({ kind: 'create', sessionId: 'host-muse-missing-mcp-grant', cwd: process.cwd(),
      mcpServers: { probe: { command: '/fixture/mcp-probe' } } })).rejects.toMatchObject({ code: 'unsupported' });
    expect(fixture.launchCount).toBe(1);
    const audit = await fixture.readAudit();
    expect(audit.initializeCount).toBe(1);
    expect(audit.methods.filter(method => method === 'session/start' || method === 'turn/start')).toEqual([]);
  } finally { await fixture.dispose(); }
});

it.each([{ enabledTools: [] }, { enabledTools: ['pebble'] }])('refuses filtered native MCP tools $enabledTools before any native effect', async ({ enabledTools }) => {
  const fixture = await createAdmittedMuseSessionFixture();
  try {
    await expect(fixture.open({ kind: 'create', sessionId: 'host-muse-filtered-mcp', cwd: process.cwd(),
      mcpServers: { probe: { command: '/fixture/mcp-probe', enabledTools } } })).rejects.toMatchObject({ code: 'unsupported' });
    expect(fixture.launchCount).toBe(0);
  } finally { await fixture.dispose(); }
});

it('refuses explicit native MCP tool policy before any native effect', async () => {
  const fixture = await createAdmittedMuseSessionFixture();
  try {
    await expect(fixture.open({ kind: 'create', sessionId: 'host-muse-policy-mcp', cwd: process.cwd(),
      mcpServers: { probe: { command: '/fixture/mcp-probe' } },
      mcpToolPolicy: { probe: { unlisted: 'deny', tools: { pebble: 'allow' } } } })).rejects.toMatchObject({ code: 'unsupported' });
    expect(fixture.launchCount).toBe(0);
  } finally { await fixture.dispose(); }
});

it.each(['required', 'optional'] as const)('preserves observed %s MCP startup failure policy at its owning turn', async mode => {
  // Exact native built-in echo failure/continuation frames. The harmless
  // unavailable command pathname is substituted at the process boundary.
  const fixture = await createAdmittedMuseSessionFixture({ native: {
    recordingPath: fileURLToPath(new URL(`./testkit/fixtures/isolated-mcp-${mode}-failure.json`, import.meta.url)),
    expectedMcpServers: { missing: { transport: 'stdio', command: '/fixture/unavailable-mcp', mode } },
  } });
  const events = createAgentSessionRuntimeHarness();
  try {
    const session = await fixture.open({ kind: 'create', sessionId: `host-muse-${mode}-mcp-failure`, cwd: process.cwd(),
      mcpServers: { missing: { command: '/fixture/unavailable-mcp' } }, mcpServersStrictMode: mode === 'required' });
    session.watch(events.recordRuntimeEvent);
    await session.send({ inputIds: ['mcp-failure-input'], input: { text: 'PEBBLE' },
      delivery: { kind: 'newTurn', turnId: 'mcp-failure-turn' } });
    await events.until(mode === 'required' ? 'turn-failed' : 'turn-complete');
    events.expectExactlyOneTerminalEvent({ turnId: 'mcp-failure-turn' });
    if (mode === 'required') {
      const capture = readMuseRecord(JSON.parse(await readFile(new URL('./testkit/fixtures/isolated-mcp-required-failure.json', import.meta.url), 'utf8')));
      const rows = Array.isArray(capture.rows) ? capture.rows.map(readMuseRecord) : [];
      const terminal = rows.map(row => readMuseRecord(row.message)).find(message => message.method === 'turn/completed');
      const nativeError = readMuseRecord(readMuseRecord(terminal?.params).error);
      if (typeof nativeError.message !== 'string') throw new Error('The native required-MCP failure has no message');
      expect(events.canonicalEvents()).toContainEqual(expect.objectContaining({ kind: 'turn-failed',
        diagnostic: expect.objectContaining({ code: 'PLUGIN_EXEC_FAILED', severity: 'error', message: nativeError.message }) }));
      expect(events.canonicalEvents().filter(event => event.kind === 'message-delta')).toEqual([]);
    } else {
      expect(events.canonicalEvents().filter(event => event.kind === 'message-delta').map(event => event.text).join('')).toBe('echo: PEBBLE');
    }
    await fixture.closeSession();
    const audit = await fixture.readAudit();
    expect(audit.initializeCount).toBe(1);
    expect(audit.methods.filter(method => method === 'session/start')).toHaveLength(1);
    expect(audit.methods.filter(method => method === 'turn/start')).toHaveLength(1);
  } finally { events.dispose(); await fixture.dispose(); }
});

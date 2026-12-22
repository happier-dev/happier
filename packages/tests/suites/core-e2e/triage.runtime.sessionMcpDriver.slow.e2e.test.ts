import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CallToolResultSchema } from '@modelcontextprotocol/core';
import { ActionSpecGetResultSchema } from '@happier-dev/protocol/actions/specs/catalog';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import {
  createIsolatedFakeClaudeControlShim,
  FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
  readFakeClaudeSessionMcpToolOutcome,
  waitForFakeClaudeInvocation,
} from '../../src/testkit/fakeClaude';
import { startFinJourneyFixture, type FinJourneyFixture } from '../../src/testkit/finJourney';
import { redactHarnessLogText } from '../../src/testkit/process/harnessLogRedaction';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'session-mcp-driver' });

let fixture: FinJourneyFixture | undefined;
let machine: Awaited<ReturnType<FinJourneyFixture['enrollDaemon']>> | undefined;
let client: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
let accountSecret: Uint8Array;
let machineId: string;
let testDir: string;

beforeAll(async () => {
  testDir = run.testDir(`session-mcp-driver-${randomUUID()}`);
  fixture = await startFinJourneyFixture({ testDir, dbProvider: 'postgres' });
  const account = await fixture.createAccount('session-mcp-owner', { enrollPqRecovery: true });
  accountSecret = account.auth.accountSigningSeed;
  // Machine control and the encrypted launch's signed content-root acknowledgement are distinct.
  machine = await fixture.enrollDaemon(account, { recoverMachineContentRoot: true });
  machineId = machine.target.machineId;
});

afterAll(async () => {
  const failures: unknown[] = [];
  for (const close of [() => client?.close(), () => fixture?.stop()]) {
    try { await close(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Session MCP driver fixture cleanup failed');
});

it('drives the native MCP relay through a Session vendor turn and observes its scoped result', async () => {
  if (!fixture || !machine) throw new Error('Session MCP driver runtime unavailable');
  const { daemon } = machine;
  const person = await connectUiPersonActionClient({ serverUrl: fixture.server.baseUrl, accountSecret,
    withAppShellActions: false, withCurrentUiActionPort: false, withAccountLifecycle: false });
  client = person;
  await waitFor(() => person.isAccountReady() && person.isMachineControlReady(machineId),
    { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Person and Session Machine readiness' });

  const invocationId = 'session-mcp-driver';
  const workspace = join(testDir, 'workspace');
  await mkdir(workspace);
  const vendor = await createIsolatedFakeClaudeControlShim({ testDir: workspace, invocationId,
    scenario: 'session-mcp-tool', captureEnvironmentKeys: [], logFullStdin: false });
  const spawned = await daemonControlPostJson<{ success: boolean; sessionId?: string; error?: string; errorCode?: string }>({
    port: daemon.state.httpPort, controlToken: daemon.state.controlToken, path: '/spawn-session',
    body: { directory: workspace, backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, terminal: { mode: 'plain' },
      environmentVariables: { HAPPIER_CLAUDE_PATH: vendor.executablePath } },
  });
  expect(spawned, redactHarnessLogText(JSON.stringify({ errorCode: spawned.data.errorCode, error: spawned.data.error })))
    .toMatchObject({ status: 200, data: { success: true, sessionId: expect.any(String) } });
  const sessionId = spawned.data.sessionId;
  if (!sessionId) throw new Error('Session MCP driver Session was not created');
  const context = { surface: 'ui' as const, authority: 'present_user' as const,
    actionCaller: { kind: 'host' as const }, serverId: person.serverId, defaultSessionId: sessionId };

  try {
    const commandId = randomUUID();
    const actionId = 'session.status.get';
    // The request omits the Session ID. Discovery can only report it if the
    // native relay supplies the actual invoking Session context.
    const message = JSON.stringify({ id: commandId, name: 'action_spec_get', arguments: { id: actionId, includeOutputSchema: false } });
    expect(await person.executeConfirmed('session.message.send', { sessionId, message }, context)).toMatchObject({ ok: true });
    const invocation = await waitForFakeClaudeInvocation(vendor.logPath, event => event.invocationId === invocationId);
    expect(invocation.argv.length).toBe(0);
    expect(Object.hasOwn(invocation, 'mcpConfigs')).toBe(false);
    expect(Object.hasOwn(invocation, 'mergedMcpServers')).toBe(false);

    let outcome: Awaited<ReturnType<typeof readFakeClaudeSessionMcpToolOutcome>>;
    await waitFor(async () => {
      outcome = await readFakeClaudeSessionMcpToolOutcome(vendor.logPath, commandId);
      return Boolean(outcome);
    }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Session MCP action discovery' });
    if (outcome?.failure) throw new Error(`Session MCP driver failed (${JSON.stringify(outcome.failure)})`);
    expect(outcome?.invocationId).toBe(invocationId);
    const response = CallToolResultSchema.parse(outcome?.result);
    expect(response.isError).toBe(false);
    const text = response.content.find(block => block.type === 'text');
    if (!text || text.type !== 'text') throw new Error('Session MCP discovery returned no text result');
    expect(ActionSpecGetResultSchema.parse(JSON.parse(text.text))).toMatchObject({
      actionSpec: { id: actionId }, invocationContext: { sessionId },
    });
  } finally {
    expect(await person.executeConfirmed('session.stop', { sessionId }, context)).toMatchObject({ ok: true });
  }
});

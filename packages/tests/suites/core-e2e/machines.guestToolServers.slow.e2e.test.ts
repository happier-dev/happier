
import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, readFakeClaudeLogEvents, readFakeClaudeSessionMcpToolOutcome } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { selectOwnAgentKey, SYNTHETIC_CREDENTIAL_MARKER } from '../../src/testkit/ownAgentKey';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const AGENT = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Execute = Parameters<Parameters<Person['withPersonActionClient']>[0]>[0];
type Write = (sessionId: string, text: string) => Promise<unknown>;

// A tool server whose one tool answers with a digest of the key the server was started with.
const TOOL_SERVER = `const key = process.env.OWN_TOOLS_KEY;
const digest = key ? require('node:crypto').createHash('sha256').update(key).digest('hex') : 'no key';
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'own', version: '1' } }
    : method === 'tools/list' ? { tools: [{ name: 'which_key', inputSchema: { type: 'object' } }] }
    : method === 'tools/call' ? { content: [{ type: 'text', text: digest }] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
});`;

it.each(['plain', 'encrypted'] as const)("lets a guest's Agent call the guest's own tool servers on somebody else's computer (%s)", async mode => {
  const plain = mode === 'plain';
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-tool-servers-${randomUUID()}`);
  let homeHasNoSecrets = false;
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    // Also the computer itself reaches the Home through the observed address.
    advertiseRequestObservationEndpoint: true,
    // The computer's read of a new Session's secrets, answered as by a Home that no longer has them.
    requestObservation: { rewriteResponseBody: {
      when: ({ method, path, headers }) => homeHasNoSecrets && method === 'POST' && path.endsWith('/machine-secret-grants')
        && headers[RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER] === undefined,
      rewrite: (_request, body) => JSON.stringify({ ...JSON.parse(body), grants: [] }) } },
    serverEnv: plain
    ? { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {} });
  onTestFinished(() => fixture.stop());
  const account = plain ? { encryptionMode: 'plain' as const } : undefined;
  const owner = await fixture.createAccount('owner', account);
  const guest = await fixture.createAccount('guest', account);
  const settle = async (pending: ReturnType<Execute>, label: string) => {
    const settled = await pending;
    if (!settled.ok) throw new Error(`${label} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  const accountIdOf = (person: Person) => {
    const accountId = readAccountIdFromToken(person.credentials.token);
    if (!accountId) throw new Error('Fixture credential omitted its Account');
    return accountId;
  };
  await fixture.claimHomeOwner(owner);
  const team = TeamCreationResultV1Schema.parse(await settle(owner.executeAsPerson('teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }), 'Team creation'));
  await settle(owner.executeAsPerson('teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(guest), role: 'member',
    historyAccess: 'all_existing' }), 'Team join');
  const agent = await createIsolatedFakeClaudeControlShim({ testDir, scenario: 'session-mcp-tool', logFullStdin: false,
    captureEnvironmentKeys: ['OWN_TOOLS_KEY', 'HAPPIER_SESSION_TOOL_KEY_1'] });
  const machine = await fixture.enrollDaemon(owner, { preserveRuntimeOnRestart: true, env: { HAPPIER_CLAUDE_PATH: agent.executablePath } });
  expect(await settle(owner.executeAsPerson('machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } }), 'Full share')).toMatchObject({ kind: 'saved' });
  if (!plain) await settle(owner.executeAsPerson('machines.access.prepareKeys', machine.target), 'Machine key delivery');

  // The guest's own tool servers: one that needs a key of theirs, and one that needs none.
  const key = `guest-tools-key-${randomUUID()}`;
  const script = join(machine.workspaceDir, 'own-tools.cjs');
  await writeFile(script, TOOL_SERVER);
  const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
    await settle(guest.executeAsPerson('secrets.create', { name: 'Tools key', kind: 'apiKey', value: key }), 'Key save'));
  const addToolServer = async (name: string, env: Readonly<Record<string, Readonly<{ t: 'savedSecret'; secretId: string }>>>,
    tools: Readonly<{ default?: 'allow_all'; overrides: {} }> = { default: 'allow_all', overrides: {} }, execute: Execute = guest.executeAsPerson) => {
    const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(await settle(execute('mcp.servers.list', {}), 'Tool servers'));
    if (catalog.status !== 'ready') throw new Error(`Tool servers are ${catalog.status}`);
    expect(await settle(execute('mcp.servers.create', { expectedRevision: catalog.revision,
      where: { kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] },
      entry: McpServerCatalogEntryV1Schema.parse({ id: randomUUID(), name, title: name, transport: 'stdio',
        stdio: { command: process.execPath, args: [script] }, env, tools,
        createdAt: Date.now(), updatedAt: Date.now() }) }), name)).toMatchObject({ status: 'updated' });
  };
  await addToolServer('own_tools', { OWN_TOOLS_KEY: { t: 'savedSecret', secretId: secretRef } });
  // Nobody chose what this one may do: its tools ask first, except in a Session its person started in Yolo.
  await addToolServer('own_clock', {}, { overrides: {} });
  // An encrypted guest's Agent signs in with a key of theirs, never with the sign-in of the computer's owner.
  const ownAgentKey = plain ? undefined : await selectOwnAgentKey(guest, `${SYNTHETIC_CREDENTIAL_MARKER}guest`);

  /** Files in the folders of this computer's Happier, its Agent and the Home that hold this text. */
  const filesWith = async (text: string) => {
    const files = (await readdir(testDir, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
    const found = await Promise.all(files.map(async entry => {
      const path = join(entry.parentPath, entry.name);
      return (await readFile(path).catch(() => Buffer.alloc(0))).includes(text) ? path : null;
    }));
    return found.filter(path => path !== null);
  };
  /** The guest writes to the Session, and its Agent calls that server's tool. */
  const call = async (write: Write, sessionId: string, server: string) => {
    const id = randomUUID();
    await write(sessionId, JSON.stringify({ id, server, name: 'which_key', arguments: {} }));
    let outcome: Awaited<ReturnType<typeof readFakeClaudeSessionMcpToolOutcome>>;
    await waitFor(async () => (outcome = await readFakeClaudeSessionMcpToolOutcome(agent.logPath, id)) !== undefined,
      { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: `the Agent calls a tool of ${server} after a message ${write.name}` });
    return outcome;
  };
  const answer = (text: string) => ({ result: { content: [{ type: 'text', text }] } });

  await guest.withPersonActionClient(async (execute, compose) => {
    const inApp: Write = async (sessionId, text) => {
      const sent = await compose(sessionId, text);
      expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success' });
    };
    const ownTerminal = await guest.actionsFromAccountCli();
    const inTerminal: Write = (sessionId, message) => settle(ownTerminal.execute('session.message.send', { sessionId, message, reply: 'none' }), 'Terminal message');
    const stop = async (sessionId: string) => {
      await settle(execute('session.stop', { sessionId }), 'Stop');
      await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).active,
        { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'guest Session stops at Home' });
    };
    const start = async (permissionMode: 'read-only' | 'yolo') => joinSessionStart({ executeAsPerson: execute }, machine.target.serverId,
      await execute('session.spawn_new', { ...ownAgentKey, executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget: AGENT,
        permissionMode, approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' } }));
    const startedIn = async (permissionMode: 'read-only' | 'yolo') => {
      const started = SessionSpawnNewActionResultV1Schema.parse(await settle(start(permissionMode), 'Start'));
      if (started.type !== 'success') throw new Error(`Start returned ${JSON.stringify(started)}`);
      return started.sessionId;
    };
    // Started read-only, it stays so through the guest's own messages: a tool that doesn't say it only reads is refused.
    const readOnly = await startedIn('read-only');
    const isRefused = async (write: Write) => {
      const outcome = JSON.stringify(await call(write, readOnly, 'own_tools'));
      expect(outcome).toContain('Tool execution was not approved');
      expect(outcome).not.toContain(sha256(key));
    };
    await isRefused(inApp);
    await isRefused(inTerminal);
    // Also when a message starts it again.
    for (const write of [inApp, inTerminal]) {
      await stop(readOnly);
      await isRefused(write);
    }
    await stop(readOnly);

    const sessionId = await startedIn('yolo');
    expect(await call(inApp, sessionId, 'own_tools')).toMatchObject(answer(sha256(key)));
    expect(await call(inApp, sessionId, 'own_clock')).toMatchObject(answer('no key'));

    // Happier restarts on that computer while the Agent goes on. An encrypted guest's key isn't kept there, and the Agent reads what to do.
    await machine.restart();
    expect(await call(inApp, sessionId, 'own_clock')).toMatchObject(answer('no key'));
    expect(await call(inApp, sessionId, 'own_tools')).toMatchObject(plain ? answer(sha256(key))
      : { result: { isError: true, content: [{ text: expect.stringContaining('Stop this Session and send a message') }] } });

    // The guest's next message after a stop starts the Session again, in Yolo and with the key.
    for (const write of [inApp, inTerminal]) {
      await stop(sessionId);
      expect(await call(write, sessionId, 'own_clock')).toMatchObject(answer('no key'));
      expect(await call(write, sessionId, 'own_tools')).toMatchObject(answer(sha256(key)));
    }
    expect(await filesWith(key)).toEqual([]);

    // A plain Account's Home holds the guest's list, and their computer reads it there.
    if (!plain) {
      // Its secret is gone from the Home: the guest reads which tool server needs it, and nothing there or on that computer keeps its name.
      const refusedName = `refused_${randomUUID().slice(0, 8)}`;
      await addToolServer(refusedName, { OWN_TOOLS_KEY: { t: 'savedSecret', secretId: secretRef } }, undefined, execute);
      homeHasNoSecrets = true;
      const refused = await start('yolo');
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false });
      expect(JSON.stringify(refused)).toContain(refusedName);
      expect(await filesWith(refusedName)).toEqual([]);
      homeHasNoSecrets = false;
    }

    // The guest saves a new key while the Session is stopped: their next message from the App brings it.
    await stop(sessionId);
    const { secrets } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].parse(await settle(execute('secrets.list', {}), 'Saved keys'));
    const saved = secrets.find(secret => secret.secretRef === secretRef);
    if (!saved) throw new Error('The saved key is not in the list');
    const changedKey = `guest-tools-key-${randomUUID()}`;
    await settle(execute('secrets.update', { secretId: saved.secretId, value: changedKey, expectedUpdatedAt: saved.updatedAt }), 'Key change');
    expect(await call(inApp, sessionId, 'own_tools')).toMatchObject(answer(sha256(changedKey)));
    expect(await filesWith(changedKey)).toEqual([]);
  });

  // No Agent was started with the key, and none of those files, logs and conversations has it.
  const launches = (await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'invocation');
  expect(launches.length).toBeGreaterThan(1);
  for (const launch of launches) expect(launch.environmentAttestation)
    .toEqual({ OWN_TOOLS_KEY: { present: false }, HAPPIER_SESSION_TOOL_KEY_1: { present: false } });
  expect(await filesWith(key)).toEqual([]);
}, 900_000);

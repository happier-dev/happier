import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';
import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import { MachineAccessGrantsListResponseV1Schema, MachineAccessMutationResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { recordRequesterMachineNotice, requesterMachineNoticeKey } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { ApiClient } from '../../../../apps/cli/src/api/api';
import { createCliAccountKvJsonTransport } from '../../../../apps/cli/src/api/client/accountKvJsonTransport';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { storeConnectedServiceCredentialForAccount } from '../../../../apps/cli/src/cloud/connectedServices/storeConnectedServiceCredentialForAccount';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { SYNTHETIC_CREDENTIAL_MARKER as MARKER } from '../../src/testkit/ownAgentKey';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { fetchJson } from '../../src/testkit/http';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionsV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

// Every credential below is synthetic and exists only in this fixture.
const ownerNative = `${MARKER}owner-native`;
const ownerConnected = `${MARKER}owner-connected`;
const fullConnected = `${MARKER}full-connected`;
const ownerMcpServer = 'owner_private_journal';
/** How the fake Agent runs the real `happier` CLI, written once the owner's Happier home exists. */
const HAPPIER_COMMAND_FILE = 'agent-happier-command.json';

/** `happierCommand`: how `happier auth api-tokens create`, run by the Agent the ordinary way, ended. */
type ProviderCall = Readonly<{ credential: string | null; source: string; mcpServers: readonly string[]; happierCommand?: string }>;

/** Local model provider: it records which synthetic credential each Agent process presents. */
async function startCredentialRecordingProvider() {
  const calls: ProviderCall[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', () => {
      const facts = JSON.parse(body) as Pick<ProviderCall, 'source' | 'mcpServers' | 'happierCommand'>;
      const bearer = request.headers.authorization?.replace(/^Bearer /u, '') || null;
      // A value this fixture did not create is reported by kind only.
      calls.push({ ...facts, credential: bearer === null || bearer.startsWith(MARKER) ? bearer : 'not-a-fixture-value' });
      response.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return { calls, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/messages`,
    stop: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}

/** Resolve a sign-in like Claude Code does, present it to the provider, then run the shared fake Agent. */
async function writeCredentialPresentingClaude(params: Readonly<{ testDir: string; fixtureRoot: string; providerUrl: string; vendorPath: string }>) {
  const executablePath = join(params.testDir, 'credential-presenting-claude.mjs');
  await writeFile(executablePath, `
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
const argv = process.argv.slice(2);
const roots = ${JSON.stringify([params.testDir, params.fixtureRoot])}.map(root => realpathSync(root) + sep);
function signIn() {
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']) {
    if (process.env[name]) return { source: name, credential: process.env[name] };
  }
  const configDir = process.env.CLAUDE_CONFIG_DIR || process.env.HAPPIER_CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  try {
    const file = realpathSync(join(configDir, '.credentials.json'));
    if (!roots.some(root => file.startsWith(root))) return { source: 'outside-fixture', credential: null };
    const credential = JSON.parse(readFileSync(file, 'utf8')).claudeAiOauth?.accessToken;
    if (credential) return { source: 'native-home', credential };
  } catch {}
  return { source: 'none', credential: null };
}
const { source, credential } = signIn();
/** Run \`happier auth api-tokens create\` with this Agent's own environment and report how it ended. */
function runHappierCommand() {
  let cli;
  try { cli = JSON.parse(readFileSync(${JSON.stringify(join(params.testDir, HAPPIER_COMMAND_FILE))}, 'utf8')); } catch { return undefined; }
  const run = spawnSync(cli.command, [...cli.args, 'auth', 'api-tokens', 'create', '--json', '--yes'], { cwd: cli.cwd,
    env: { ...process.env, ...cli.env, HAPPIER_HOME_DIR: cli.happierHome }, encoding: 'utf8', timeout: 120_000,
    stdio: ['ignore', 'pipe', 'pipe'] });
  for (const line of String(run.stdout ?? '').trim().split('\\n').reverse()) {
    try { const envelope = JSON.parse(line); return envelope.ok ? 'created' : envelope.error?.code ?? 'no-code'; } catch {}
  }
  return 'no-envelope:' + (run.error?.code ?? run.signal ?? run.status);
}
if (argv[0] === 'auth' && argv[1] === 'status') {
  process.stdout.write(JSON.stringify({ loggedIn: credential !== null }));
  process.exit(credential === null ? 1 : 0);
}
if (argv.includes('--output-format') || argv.includes('--input-format')) {
  const mcpServers = argv.flatMap((value, index) => {
    if (argv[index - 1] !== '--mcp-config') return [];
    try { return Object.keys(JSON.parse(value.trim().startsWith('{') ? value : readFileSync(value, 'utf8')).mcpServers ?? {}); }
    catch { return ['unreadable-config']; }
  });
  const happierCommand = runHappierCommand();
  await fetch(${JSON.stringify(params.providerUrl)}, { method: 'POST', body: JSON.stringify({ source, mcpServers, happierCommand }),
    headers: { 'content-type': 'application/json', ...(credential === null ? {} : { authorization: 'Bearer ' + credential }) } });
}
await import(${JSON.stringify(pathToFileURL(params.vendorPath).href)});
`, { encoding: 'utf8', mode: 0o600 });
  return executablePath;
}

it('runs another person\'s Session on their own connected account, never on the Machine owner\'s Account', async () => {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`restricted-account-isolation-${randomUUID()}`);
  const ownerHome = await createTempDirHandle({ prefix: 'restricted-isolation-owner-home-' });
  onTestFinished(() => ownerHome.cleanup());
  const workspace = await createTempDirHandle({ prefix: 'restricted-isolation-workspace-' });
  onTestFinished(() => workspace.cleanup());
  const claudeConfigDir = join(ownerHome.path, '.claude');
  await mkdir(claudeConfigDir, { recursive: true });
  // Claude Code's own sign-in file shape.
  await writeFile(join(claudeConfigDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: {
    accessToken: ownerNative, refreshToken: `${ownerNative}-refresh`, expiresAt: Date.now() + 86_400_000,
    scopes: ['user:inference', 'user:profile'], subscriptionType: 'max',
  } }), { mode: 0o600 });

  const provider = await startCredentialRecordingProvider();
  onTestFinished(() => provider.stop());
  const suppliedDatabaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
  const database = suppliedDatabaseUrl ? undefined : await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  if (database) onTestFinished(() => database.stop());
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'postgres', personActionSurface: 'coreAction',
    serverEnv: { DATABASE_URL: suppliedDatabaseUrl ?? database!.homeDatabaseUrl,
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } });
  onTestFinished(() => fixture.stop());
  const vendor = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: true });
  const claude = await writeCredentialPresentingClaude({ testDir, fixtureRoot: await realpath(ownerHome.path),
    providerUrl: provider.url, vendorPath: vendor.executablePath });

  type Person = Awaited<ReturnType<typeof fixture.createAccount>>;
  const accountIdOf = (person: Person) => {
    const accountId = readAccountIdFromToken(person.credentials.token);
    if (!accountId) throw new Error('Fixture credential omitted its Account');
    return accountId;
  };
  const accept = async (result: ReturnType<Person['executeAsPerson']>, label: string) => {
    const settled = await result;
    if (!settled.ok) throw new Error(`${label} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };

  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  const full = await fixture.createAccount('full', { encryptionMode: 'plain' });
  await fixture.claimHomeOwner(owner);
  const team = TeamCreationResultV1Schema.parse(await accept(owner.executeAsPerson('teams.create', { v: 1, name: 'Isolation journey',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }), 'Team creation'));
  await accept(owner.executeAsPerson('teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(full),
    role: 'member', historyAccess: 'all_existing' }), 'Team join');

  // The owner's MCP server and connected account live only in the owner's Account.
  // The app may save this Account's first, empty catalog after a read; a conflict is answered by reading again.
  for (let attempt = 1; ; attempt += 1) {
    const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(
      await accept(owner.executeAsPerson('mcp.servers.list', {}), 'MCP catalog'));
    if (catalog.status !== 'ready') throw new Error(`MCP catalog is ${catalog.status}`);
    const created = await owner.executeReviewed('mcp.servers.create', { expectedRevision: catalog.revision, entry: {
      id: randomUUID(), name: ownerMcpServer, transport: 'stdio', env: {}, createdAt: Date.now(), updatedAt: Date.now(),
      stdio: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }, tools: { default: 'ask', overrides: {} },
    } });
    if (created.ok) break;
    if (created.errorCode !== 'mcp_catalog_conflict' || attempt === 3) throw new Error(`MCP server creation refused: ${JSON.stringify(created)}`);
  }
  const connectedBinding = { serviceId: 'claude-subscription', profileId: 'work' } as const;
  for (const [person, token] of [[owner, ownerConnected], [full, fullConnected]] as const) {
    await runWithServerHttpBaseUrl(fixture.server.baseUrl, async () => storeConnectedServiceCredentialForAccount({
      api: await ApiClient.create(person.credentials), credentials: person.credentials,
      record: buildConnectedServiceCredentialRecord({ ...connectedBinding, now: Date.now(), kind: 'token',
        token: { token, providerAccountId: token, providerEmail: null } }),
    }));
  }

  const fullApiKey = `${MARKER}full-api-key`;
  await runWithServerHttpBaseUrl(fixture.server.baseUrl, async () => storeConnectedServiceCredentialForAccount({
    api: await ApiClient.create(full.credentials), credentials: full.credentials,
    record: buildConnectedServiceCredentialRecord({ serviceId: 'anthropic', profileId: 'work', now: Date.now(), kind: 'token',
      token: { token: fullApiKey, providerAccountId: fullApiKey, providerEmail: null } }),
  }));

  const cleanCredentialEnvironment = Object.fromEntries(Object.keys(process.env)
    .filter(name => /^(?:ANTHROPIC|CLAUDE|AWS|GOOGLE|OPENAI|CODEX)/u.test(name)).map(name => [name, undefined]));
  const machine = await fixture.enrollDaemon(owner, { workspaceDir: workspace.path, env: {
    ...cleanCredentialEnvironment, HOME: ownerHome.path, HAPPIER_CLAUDE_CONFIG_DIR: claudeConfigDir, HAPPIER_CLAUDE_PATH: claude,
  } });
  // A `happier` command run by an Agent on this Machine finds the owner's sign-in in ~/.happier under the owner's HOME.
  // The Agent's environment doesn't carry HAPPIER_HOME_DIR, so the fixture names the owner's Happier home in its place.
  const cli = await resolveCliTestLaunchSpec({ testDir, env: process.env });
  if (cli.cleanup) onTestFinished(cli.cleanup);
  await writeFile(join(testDir, HAPPIER_COMMAND_FILE), JSON.stringify({ command: cli.command, args: cli.args, cwd: cli.cwd,
    env: cli.env ?? {}, happierHome: machine.homeDir }), { mode: 0o600 });
  // A refused share comes back as a successful Action result.
  expect(MachineAccessMutationResultV1Schema.parse(await accept(owner.executeAsPerson('machines.access.grant.set', { ...machine.target,
    principal: { kind: 'account', accountId: accountIdOf(full) }, level: 'view', accessClass: 'full' }), 'Share'))).toMatchObject({ kind: 'saved' });
  expect(MachineAccessGrantsListResponseV1Schema.parse((await fetchJson<unknown>(
    `${fixture.server.baseUrl}/v1/machines/${encodeURIComponent(machine.target.machineId)}/access?includeAccessClass=1`,
    { headers: { Authorization: `Bearer ${full.auth.token}` } })).data).access).toMatchObject({ accessState: 'ready', effectiveAccessClass: 'full' });

  // Before a first Full start on someone else's Machine the app asks and waits. This person answered it on another device.
  expect(await recordRequesterMachineNotice(createCliAccountKvJsonTransport({ credentials: full.credentials,
    serverBaseUrl: fixture.server.baseUrl, key: requesterMachineNoticeKey(machine.target.machineId),
    resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${full.credentials.token}` }) }).compareAndSet)).toBe(true);

  /** Sessions in the person's own Account; one that only reaches them through a share isn't theirs. */
  const ownSessionIds = async (person: Person) =>
    (await fetchSessionsV2(fixture.server.baseUrl, person.auth.token)).sessions.filter(session => !session.share).map(session => session.id);

  type Outcome = Readonly<{ sessionId?: string; started: boolean; code: string | null; message: string | null; cause?: unknown; births: number; ownerBirths: number; calls: readonly ProviderCall[] }>;
  const refusal = (value: unknown): Pick<Outcome, 'code' | 'message' | 'cause'> => {
    const facts = value as { errorCode?: string; error?: string; errorMessage?: string; details?: unknown;
      failureCause?: { errorCode?: string } } | null | undefined;
    const details = facts?.details as { errorCode?: string; errorMessage?: string;
      launchError?: { code: string; message: string } } | undefined;
    return { code: details?.launchError?.code ?? details?.errorCode ?? facts?.failureCause?.errorCode ?? facts?.errorCode ?? null,
      message: details?.launchError?.message ?? details?.errorMessage ?? facts?.errorMessage ?? (typeof facts?.error === 'string' ? facts.error : null),
      ...(facts?.failureCause ?? facts?.details ? { cause: facts?.failureCause ?? facts?.details } : {}) };
  };
  const reachesProvider = (firstCall: number, timeoutMs: number) => waitFor(() => provider.calls.length > firstCall,
    { timeoutMs, context: 'The Agent reaches its model provider' }).then(() => true, () => false);
  /** One start through the person's real app, then one Send so the Agent reaches its provider. */
  async function start(person: Person, selection: Record<string, unknown> = {}): Promise<Outcome> {
    const [before, ownerBefore] = [new Set(await ownSessionIds(person)), new Set(await ownSessionIds(owner))];
    const firstCall = provider.calls.length;
    const spawned = await joinSessionStart(person, machine.target.serverId, await person.executeAsPerson('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      permissionMode: 'read-only', approvalProfileId: null, terminal: { mode: 'plain' },
      connectedServices: { v: 2, bindingsByServiceId: {} }, ...selection,
    }));
    const result = spawned.ok ? spawned.result as { type: string; sessionId?: string } : undefined;
    const started = result?.type === 'success' && typeof result.sessionId === 'string';
    const births = (await ownSessionIds(person)).filter(id => !before.has(id)).length;
    const ownerBorn = person === owner ? [] : (await ownSessionIds(owner)).filter(id => !ownerBefore.has(id));
    let sent: Awaited<ReturnType<Person['execute']>> | undefined;
    if (started || ownerBorn.length) {
      // A Session that wrongly lands in the owner's Account answers the owner; its Agent then shows whose values it got.
      sent = await (ownerBorn.length ? owner : person).executeAsPerson('session.message.send',
        { sessionId: ownerBorn[0] ?? result!.sessionId, message: 'Reply ready.' });
      await reachesProvider(firstCall, 120_000);
    }
    return { ...(started ? { sessionId: result.sessionId } : {}), started, births, ownerBirths: ownerBorn.length,
      calls: provider.calls.slice(firstCall),
      ...(!started ? refusal(spawned.ok ? spawned.result : spawned) : sent && !sent.ok ? refusal(sent) : { code: null, message: null }) };
  }

  /** One Send to a Session whose Agent is no longer running: the Machine either reopens it or refuses. */
  async function reopen(person: Person, sessionId: string): Promise<Outcome> {
    const firstCall = provider.calls.length;
    const sent = await person.executeAsPerson('session.message.send', { sessionId, message: 'Reply ready again.' });
    const started = await reachesProvider(firstCall, 60_000);
    const answered = sent.ok ? refusal(sent.result) : refusal(sent);
    // A Send can be accepted first and refused when the Machine is asked: its cause is then kept with the queued message.
    const queued = started || answered.code ? undefined : (await listPendingQueueV2({ baseUrl: fixture.server.baseUrl,
      token: person.auth.token, sessionId, includeDiscarded: true })).data as { pending?: readonly Readonly<{
        failure?: Readonly<{ code: string; errorDetail?: Readonly<{ code?: string }> }> }>[] };
    const failure = queued?.pending?.map(row => row.failure).filter(value => value !== undefined).at(-1);
    return { sessionId, started, births: 0, ownerBirths: 0, calls: provider.calls.slice(firstCall), message: answered.message,
      code: answered.code ?? failure?.errorDetail?.code ?? failure?.code ?? null };
  }

  // Observe every start before judging any, so one run records the whole matrix.
  const observed: Record<string, Outcome | string> = {};
  const observe = async (label: string, run: () => Promise<Outcome>) => {
    observed[label] = await run().catch(error => String(error instanceof Error ? error.message : error).slice(0, 600));
    console.info(JSON.stringify({ scopedStart: label, observed: observed[label] }));
  };
  const connectedSelection = { connectedServices: { v: 2, bindingsByServiceId: {
    'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'work' } } } };
  const sessionIdOf = (label: string) => {
    const outcome = observed[label];
    return typeof outcome === 'object' ? outcome.sessionId : undefined;
  };
  await observe('owner', () => start(owner));
  await observe('full, no sign-in', () => start(full));
  await observe('full, subscription', () => start(full, connectedSelection));
  await observe('full, API key', () => start(full, { connectedServices: { v: 2, bindingsByServiceId: {
    'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId: 'work' },
  } } }));

  const ownerSessionId = sessionIdOf('owner');
  if (ownerSessionId) {
    await observe('owner, reopened after a stop', async () => {
      await accept(owner.executeAsPerson('session.stop', { sessionId: ownerSessionId }), 'Owner Stop');
      return reopen(owner, ownerSessionId);
    });
    await machine.restart();
    await observe('owner, reopened after the daemon was replaced', () => reopen(owner, ownerSessionId));
  }

  // The owner and the guest each have a subscription; the guest can use their own API key here.
  expect(observed.owner).toMatchObject({ started: true, calls: [{ credential: ownerNative, source: 'native-home',
    mcpServers: expect.arrayContaining([ownerMcpServer]) }] });
  // The owner's own Agent still reaches the owner's sign-in with `happier`.
  const ownerCommand = typeof observed.owner === 'object' ? observed.owner.calls[0]?.happierCommand : undefined;
  expect(ownerCommand).toMatch(/^(?!not_authenticated$|no-envelope:)/u);
  expect(observed['full, subscription']).toMatchObject({
    started: false, births: 0, ownerBirths: 0, code: 'connected_account_own_machine_required', calls: [],
  });
  expect(observed['full, API key']).toMatchObject({
    started: true, births: 1, ownerBirths: 0, calls: [{ credential: fullApiKey }],
  });
  // A Full start runs as its person: the owner's Agent settings don't reach it (their MCP server marks them).
  const fullStart = observed['full, API key'];
  for (const call of typeof fullStart === 'object' ? fullStart.calls : []) expect(call.mcpServers).not.toContain(ownerMcpServer);
  for (const moment of ['after a stop', 'after the daemon was replaced']) {
    expect(observed[`owner, reopened ${moment}`]).toMatchObject({ started: true, calls: [{ credential: ownerNative }] });
  }
});

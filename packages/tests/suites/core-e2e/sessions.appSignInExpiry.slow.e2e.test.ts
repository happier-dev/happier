import { randomBytes, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { connectUiActionClient, TokenStorage } from '@happier-tests/ui-action-client';
import { createPersistentTokenGenerator } from 'privacy-kit';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, AccountRefreshCredentialResponseV1Schema } from '@happier-dev/protocol/auth/refreshCredential';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { requesterSessionCredentialPath } from '../../../../apps/cli/src/daemon/sessionEncryption/requesterSessionCustody';
import { readDaemonState } from '../../src/testkit/daemon/daemon';
import { createTempDirHandle, type TempDirHandle } from '../../src/testkit/fs/tempDir';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { sleep, waitFor } from '../../src/testkit/timing';

/** The app renews its own token with under five minutes left (`refreshStoredCredentials.ts`). */
const APP_RENEWS_BEFORE_EXPIRY_MS = 5 * 60_000;
const APP_TOKEN_LIFETIME_SECONDS = 600;

let fixture: TeamSetupFFixture | undefined;
let workspace: TempDirHandle | undefined;
let app: Awaited<ReturnType<typeof connectUiActionClient>> | undefined;
afterEach(async () => {
  try { await app?.close(); } finally {
    app = undefined;
    try { await fixture?.stop(); } finally { await workspace?.cleanup(); }
  }
}, 0);

type TokenPayload = Readonly<Record<string, unknown> & { sub: string; sid: string; exp?: number }>;
const readPayload = (token: string) =>
  JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as TokenPayload;

it('a Session the app starts on the person’s own computer keeps working after the app’s token expires', async () => {
  // Each step names itself, so a run that fails early shows where it stopped.
  const step = (name: string) => console.info(`[app-sign-in-expiry:own] step: ${name}`);
  const invocationId = randomUUID();
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`app-sign-in-expiry-own-${invocationId}`);
  const vendor = await createIsolatedFakeClaudeControlShim({ testDir, invocationId, captureEnvironmentKeys: [], logFullStdin: true });
  const signingKey = { id: randomBytes(12).toString('hex'), secret: randomBytes(32).toString('base64url') };
  step('start the Home');
  const bed = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite',
    advertiseRequestObservationEndpoint: true,
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: signingKey, previous: [] }),
    },
  });
  fixture = bed;
  step('create the Account');
  const owner = await bed.createAccount('owner', { encryptionMode: 'plain' });
  await bed.claimHomeOwner(owner);
  step('first action in the owner app');
  // The owner's app is signed in to this Home before it approves the computer, so it knows the Home allows plain Accounts.
  expect(await owner.executeAsPerson('teams.create', { v: 1, name: 'App sign-in expiry',
    initialOwnerAccountId: readAccountIdFromToken(owner.credentials.token), requestKey: randomUUID() })).toMatchObject({ ok: true });
  workspace = await createTempDirHandle({ prefix: 'app-sign-in-expiry-' });
  step('pair the computer and start its daemon');
  const machine = await bed.enrollDaemon(owner, { workspaceDir: workspace.path,
    env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });

  step('sign the app in');
  // The Home issues the app's renewable sign-in. Only its first access token's end is brought forward, signed by this Home's own key.
  const issued = await fetchJson<unknown>(`${bed.server.baseUrl}${ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1}`, { method: 'POST',
    headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' }, body: '{}' });
  const signIn = AccountRefreshCredentialResponseV1Schema.parse(issued.data);
  const { sub, iss: _iss, iat: _iat, nbf: _nbf, exp: _exp, jti: _jti, ...extras } = readPayload(signIn.token);
  const generator = await createPersistentTokenGenerator({ service: 'handy', seed: signingKey.secret, keyId: signingKey.id });
  const launchToken = await generator.new({ user: sub, extras, expiresInSeconds: APP_TOKEN_LIFETIME_SECONDS });
  const launch = readPayload(launchToken);
  const ui = await connectUiActionClient({ serverUrl: bed.actionServerApiUrl, addressAnchorUrl: bed.server.baseUrl,
    credentials: { token: launchToken, refreshCredential: signIn.refreshCredential } });
  app = ui;
  await waitFor(() => ui.isAccountReady() && ui.isMachineActive(machine.target.machineId), { timeoutMs: 60_000, context: 'the app to see the computer' });
  const press = (actionId: ActionId, input: unknown) => ui.executeConfirmed(actionId, input, { surface: 'ui', authority: 'present_user',
    actionCaller: { kind: 'host' }, serverId: ui.serverId, serverIdentityId: bed.serverId, actionRequestId: randomUUID() });

  step('start the Session in the app');
  const updatedAtMs = Date.now();
  const spawned = await press('session.spawn_new', {
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    permissionMode: 'default', approvalProfileId: null, terminal: { mode: 'plain' },
    configuration: { mode: { value: null, updatedAtMs }, model: { value: null, updatedAtMs, selectionSource: 'explicit' },
      permissionIntent: { value: 'default', updatedAtMs }, options: {} },
    connectedServices: { v: 2, bindingsByServiceId: {} },
  });
  if (!spawned.ok) throw new Error(`The app's start was refused: ${spawned.errorCode}`);
  const started = SessionSpawnNewActionResultV1Schema.parse(spawned.result);
  if (started.type !== 'success') throw new Error(`The app's start failed: ${started.type}`);
  const { sessionId } = started;
  // The app had not renewed yet, so it started the Session on the token whose end this test follows.
  expect(Date.now()).toBeLessThan(launch.exp! * 1000 - APP_RENEWS_BEFORE_EXPIRY_MS);

  // The Session must not keep a private copy of the app's expiring sign-in.
  const custodyPath = requesterSessionCredentialPath({
    happyHomeDir: machine.homeDir, sessionId, attribution: { serverId: machine.cliServerId },
  });
  const says = async (text: string) => {
    const sent = await press('session.message.send', { sessionId, message: text, reply: 'none' });
    if (!sent.ok) throw new Error(`Send refused: ${sent.errorCode}`);
    await waitForFakeClaudeUserText(vendor.logPath, received => received.includes(text), { timeoutMs: 60_000 });
  };
  const exercise = async (phase: 'before' | 'after') => {
    step(`${phase} Agent call`);
    const call = await bed.executeSessionMcpAction(owner, { sessionId, logPath: vendor.logPath }, 'session.list', {},
      { sendPrompt: press });
    expect(call.ok).toBe(true);
    step(`${phase} Run`);
    const localInputId = randomUUID();
    const begun = await press('execution.run.start', { sessionId, intent: 'agent',
      backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      instructions: `${phase} Run ${localInputId}`, permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'request_response', localInputId });
    if (!begun.ok) throw new Error(`Run refused: ${begun.errorCode}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(begun.result);
    const observed = await press('execution.run.get', { sessionId, runId, waitForInputId: localInputId });
    if (!observed.ok) throw new Error(`Run read refused: ${observed.errorCode}`);
    const { run } = ExecutionRunGetResponseSchema.parse(observed.result);
    if (run.inputTurns?.last?.state !== 'completed') throw new Error(`Run turn ${run.inputTurns?.last?.state ?? 'absent'} (${run.error?.code ?? run.status})`);
    expect((await press('execution.run.stop', { sessionId, runId })).ok).toBe(true);
    step(`${phase} message`);
    await says(`${phase} message ${randomUUID()}`);
    step(`${phase} reconnect`);
    const daemonPid = machine.daemon.state.pid;
    bed.requestProxy!.dropConnections();
    // An upgrade starts before Home has accepted a socket and need not belong to this daemon.
    // Observe this daemon losing control and completing registration again before the one Send.
    let lostControl = false;
    await waitFor(async () => {
      const state = await readDaemonState(machine.homeDir);
      if (!state || state.pid !== daemonPid) return false;
      if (state.machineControlReady === false) lostControl = true;
      return lostControl && state.machineControlReady === true;
    }, { context: 'the same daemon to lose and regain Machine control', timeoutMs: 60_000 });
    await says(`${phase} message after reconnect ${randomUUID()}`);
    await expect(stat(custodyPath)).rejects.toMatchObject({ code: 'ENOENT' });
  };

  await expect(stat(custodyPath)).rejects.toMatchObject({ code: 'ENOENT' });
  await exercise('before');
  expect(launch.exp! * 1000).toBeGreaterThan(Date.now());

  step('wait for the app token to expire');
  await sleep(Math.max(0, launch.exp! * 1000 - Date.now()) + 5_000);
  await exercise('after');
  const renewed = await TokenStorage.getCredentialsForServerUrl(bed.server.baseUrl, { serverId: ui.serverId });
  if (!renewed || renewed.token === launchToken) throw new Error('The app did not renew its sign-in');
  const current = readPayload(renewed.token);
  expect(current.sid === launch.sid && current.sub === launch.sub && (current.exp ?? 0) * 1000 > Date.now()).toBe(true);
}, 30 * 60_000);

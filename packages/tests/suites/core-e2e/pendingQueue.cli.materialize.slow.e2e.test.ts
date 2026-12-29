import { describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { createTestAuth } from '../../src/testkit/auth';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { createSessionWithCiphertexts, fetchAllMessages, fetchSessionV2 } from '../../src/testkit/sessions';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { writeCliSessionAttachFile } from '../../src/testkit/cliAttachFile';
import { writeTestManifestForServer } from '../../src/testkit/manifestForServer';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { spawnLoggedProcess } from '../../src/testkit/process/spawnProcess';
import { repoRootDir } from '../../src/testkit/paths';
import { sleep, waitForApi } from '../../src/testkit/timing';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { stopDaemonFromHomeDir } from '../../src/testkit/daemon/daemon';
import { enqueuePendingQueueV2, listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { seedCliAuthForServer } from '../../src/testkit/cliAuth';
import { prepareRetainedEncryptedSession } from '../../src/testkit/retainedEncryptedSession';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: CLI materializes server pending queue v2', () => {
  it('drains pending queue into transcript for an existing session', async ({ onTestFinished }) => {
    const testDir = run.testDir('pending-queue-v2-cli-materialize');
    const startedAt = new Date().toISOString();

    const fixture = await startFinJourneyFixture({ testDir });
    onTestFinished(() => fixture.stop());
    const home = fixture.server;
    const account = await fixture.createAccount('pending-queue');
    const { auth, credentials } = account;
    const machine = await fixture.enrollDaemon(account);
    const cliHome = machine.homeDir;
    // Keep provider discovery out of the repository under test.
    const workspace = await createTempDirHandle({ prefix: 'pending-queue-cli-' });
    onTestFinished(() => workspace.cleanup());
    const workspaceDir = workspace.path;

    const seedSession = await prepareRetainedEncryptedSession(home.baseUrl, credentials);
    const { sessionId, dataKey } = await seedSession({
      path: workspaceDir,
      host: 'e2e',
      machineId: machine.target.machineId,
      flavor: 'claude',
      name: 'pending-queue-cli-materialize',
    });
    const attachFile = await writeCliSessionAttachFile({
      cliHome, sessionId, secret: dataKey, encryptionVariant: 'dataKey',
    });

    writeTestManifestForServer({
      testDir,
      server: home,
      startedAt,
      runId: run.runId,
      testName: 'pending-queue-v2-cli-materialize',
      sessionIds: [sessionId],
      env: {},
    });

    const fakeClaudePath = fakeClaudeFixturePath();

    const cliEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_HOME_DIR: cliHome,
      HAPPIER_SERVER_URL: home.baseUrl,
      HAPPIER_WEBAPP_URL: home.baseUrl,
      HAPPIER_STACK_INVOKED_CWD: workspaceDir,
      HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
      NODE_OPTIONS: fixture.sourceOptions,
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_CLAUDE_PATH: fakeClaudePath,
    };

    const launch = await resolveCliTestLaunchSpec({ testDir, env: cliEnv }, { preferSourceEntrypoint: true });
    const proc = spawnLoggedProcess({
      command: launch.command,
      args: [...launch.args, 'claude', '--existing-session', sessionId, '--cd', workspaceDir, '--started-by', 'terminal', '--happy-starting-mode', 'remote'],
      cwd: launch.cwd ?? repoRootDir(),
      env: { ...cliEnv, ...launch.env, HAPPIER_SESSION_ATTACH_FILE: attachFile },
      stdoutPath: resolve(join(testDir, 'cli.stdout.log')),
      stderrPath: resolve(join(testDir, 'cli.stderr.log')),
    });

    try {
      await waitForApi(async () => {
        if (proc.child.exitCode != null || proc.child.signalCode != null) {
          throw new Error('Foreground CLI exited before activating the retained Session');
        }
        const snap = await fetchSessionV2(home.baseUrl, auth.token, sessionId);
        return snap.active === true;
      }, { timeoutMs: 30_000, failFast: true, context: 'foreground CLI activates the retained Session' });

      const mkPrompt = (text: string) => {
        const localId: string = randomUUID();
        const msg = { role: 'user', content: { type: 'text', text }, localId, meta: { source: 'ui', sentFrom: 'e2e' } };
        return { localId, ciphertext: encryptDataKeyBase64(msg, dataKey) };
      };

      const a = mkPrompt('pending-a');
      const b = mkPrompt('pending-b');
      const c = mkPrompt('pending-c');
      const expected = [a.localId, b.localId, c.localId];

      for (const item of [a, b, c]) {
        const res = await enqueuePendingQueueV2({ baseUrl: home.baseUrl, token: auth.token, sessionId, localId: item.localId, ciphertext: item.ciphertext });
        expect(res.status).toBe(200);
      }

      await waitForApi(async () => {
        const messages = await fetchAllMessages(home.baseUrl, auth.token, sessionId);
        const present = new Set(expected);
        const matched = messages.filter((m) => typeof m.localId === 'string' && present.has(m.localId)).length;
        return matched >= expected.length;
      }, { timeoutMs: 60_000 });

      const messages = await fetchAllMessages(home.baseUrl, auth.token, sessionId);
      const present = new Set(expected);
      const observed = messages
        .map((m) => m.localId)
        .filter((localId): localId is string => typeof localId === 'string' && present.has(localId));
      expect(observed).toEqual(expected);

      await waitForApi(async () => {
        const pending = await listPendingQueueV2({ baseUrl: home.baseUrl, token: auth.token, sessionId });
        return pending.status === 200 && Array.isArray(pending.data?.pending) && pending.data.pending.length === 0;
      }, { timeoutMs: 60_000 });
    } finally {
      await proc.stop().catch(() => {});
    }
  }, 240_000);

  it('stops after terminal auth failure before session socket binding without retry storms or accidental materialization', async ({ onTestFinished }) => {
    const testDir = run.testDir('pending-queue-v2-cli-auth-invalid-stops');
    const startedAt = new Date().toISOString();

    const fixture = await startFinJourneyFixture({ testDir, requestObservation: {} });
    onTestFinished(() => fixture.stop());
    const { server, requestProxy: proxy } = fixture;
    if (!proxy) throw new Error('Pending queue refusal requires HTTP request observation');
    const auth = await createTestAuth(proxy.baseUrl);

    const cliHome = resolve(join(testDir, 'cli-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    await mkdir(cliHome, { recursive: true });
    await mkdir(workspaceDir, { recursive: true });

    const secret = Uint8Array.from(randomBytes(32));
    await seedCliAuthForServer({
      cliHome,
      serverUrl: proxy.baseUrl,
      token: 'invalid-cli-token',
      secret,
    });

    const metadataCiphertextBase64 = encryptLegacyBase64(
      {
        path: workspaceDir,
        host: 'e2e',
        name: 'pending-queue-cli-auth-invalid',
        createdAt: Date.now(),
      },
      secret,
    );

    const { sessionId } = await createSessionWithCiphertexts({
      baseUrl: server.baseUrl,
      token: auth.token,
      tag: `e2e-pending-queue-cli-auth-invalid-${randomUUID()}`,
      metadataCiphertextBase64,
      agentStateCiphertextBase64: null,
    });

    const attachFile = await writeCliSessionAttachFile({
      cliHome,
      sessionId,
      secret,
      encryptionVariant: 'legacy',
    });

    writeTestManifestForServer({
      testDir,
      server,
      startedAt,
      runId: run.runId,
      testName: 'pending-queue-v2-cli-auth-invalid-stops',
      sessionIds: [sessionId],
      env: {},
    });

    const localId = randomUUID();
    const ciphertext = encryptLegacyBase64(
      {
        role: 'user',
        content: { type: 'text', text: 'pending-auth-invalid' },
        localId,
        meta: { source: 'ui', sentFrom: 'e2e' },
      },
      secret,
    );
    const enqueue = await enqueuePendingQueueV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
      localId,
      ciphertext,
    });
    expect(enqueue.status).toBe(200);
    proxy.clear();

    const fakeClaudePath = fakeClaudeFixturePath();
    const cliEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_HOME_DIR: cliHome,
      NODE_OPTIONS: fixture.sourceOptions,
      HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
      HAPPIER_SERVER_URL: proxy.baseUrl,
      HAPPIER_WEBAPP_URL: proxy.baseUrl,
      HAPPIER_SESSION_AUTOSTART_DAEMON: '1',
      HAPPIER_SESSION_ATTACH_FILE: attachFile,
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_CLAUDE_PATH: fakeClaudePath,
    };

    const launch = await resolveCliTestLaunchSpec({ testDir, env: cliEnv }, { preferSourceEntrypoint: true });
    const proc = spawnLoggedProcess({
      command: launch.command,
      args: [...launch.args, 'claude', '--existing-session', sessionId, '--cd', workspaceDir, '--started-by', 'terminal', '--happy-starting-mode', 'remote'],
      cwd: launch.cwd ?? repoRootDir(),
      env: { ...cliEnv, ...launch.env },
      stdoutPath: resolve(join(testDir, 'cli.stdout.log')),
      stderrPath: resolve(join(testDir, 'cli.stderr.log')),
    });

    try {
      const pathOf = (entry: { path: string }) => entry.path.split('?', 1)[0].replace(/\/$/, '');
      const requestsTo = (path: string) => proxy.entries().filter((entry) => pathOf(entry) === path);
      const refusedRequests = () => proxy.entries().filter((entry) => entry.statusCode === 401);
      await waitForApi(
        () => proc.child.exitCode !== null && refusedRequests().length > 0,
        { timeoutMs: 60_000, context: 'foreground CLI reports a sign-in refusal and exits' },
      );

      await sleep(2_000);

      for (const entry of proxy.entries()) {
        const path = pathOf(entry);
        // Keep the worker evidence to public route names and status codes.
        const recordedPath = /^\/(?:healthz?|v1\/(?:features|updates|machines|account\/encryption\/(?:mode|currentness)|plugins\/availability\/intents\/list)|v2\/account\/settings)$/.test(path)
          ? path : '/other';
        console.info(`CORE-PENDING auth route=${recordedPath} status=${entry.statusCode ?? 'pending'}`);
      }
      console.info(`CORE-PENDING auth cli_exit=${proc.child.exitCode ?? 'pending'}`);

      const refusedPaths = refusedRequests().map(pathOf);
      expect(refusedPaths.length).toBeGreaterThan(0);
      expect.soft(new Set(refusedPaths).size, 'one sign-in refusal per route').toBe(refusedPaths.length);
      expect(requestsTo('/v1/machines')).toHaveLength(0);
      expect(requestsTo('/v1/updates')).toHaveLength(0);
      expect(proc.child.exitCode).toBe(1);
      const stderr = await readFile(resolve(join(testDir, 'cli.stderr.log')), 'utf8');
      expect.soft(stderr.includes('auth login --force'), 'CLI directs the user to sign in again').toBe(true);

      const pending = await listPendingQueueV2({
        baseUrl: server.baseUrl,
        token: auth.token,
        sessionId,
        includeDiscarded: true,
      });
      expect(pending.status).toBe(200);
      expect(pending.data?.pending?.map((item: { localId?: string }) => item.localId)).toContain(localId);

      const messages = await fetchAllMessages(server.baseUrl, auth.token, sessionId);
      expect(messages.some((message) => message.localId === localId)).toBe(false);
    } finally {
      await proc.stop().catch(() => {});
      await stopDaemonFromHomeDir(cliHome).catch(() => {});
    }
  }, 240_000);
});

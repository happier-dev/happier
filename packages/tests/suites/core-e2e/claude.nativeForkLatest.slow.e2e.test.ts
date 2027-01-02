import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { AccountPqEnrollmentMutationResponseV1Schema, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';

import { authGetTokenAtEndpoint } from '../../../../apps/ui/sources/auth/flows/getToken';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { createSkillStore } from '../../../../apps/cli/src/prompts/skills/store/skillStore';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'claude-native-fork-latest' });

// An ordinary Claude Session forked at its latest point through the public CLI command opens
// as a native child: its own copy of the parent conversation, resumed on its first prompt.
describe('an ordinary Claude Session forked at its latest point', () => {
  const secret = randomBytes(32);
  const localDirectory = join(tmpdir(), `happier-claude-native-fork-${randomUUID()}`);
  const cliHomeDir = join(localDirectory, 'cli');
  const workspace = join(localDirectory, 'workspace');
  let home: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
  afterAll(async () => {
    try { await daemon?.stop(); }
    finally {
      try { await home?.stop(); }
      finally {
        secret.fill(0);
        await createSkillStore({ happyHomeDir: cliHomeDir }).retire();
        await rm(localDirectory, { recursive: true, force: true });
      }
    }
  });

  it('opens a native child that continues its own copy of the conversation', async () => {
    const testDir = run.testDir('fork-latest');
    const started = Date.now();
    const stage = (name: string) => console.log(`[fork-latest] ${name} at ${Math.round((Date.now() - started) / 1000)}s`);
    await mkdir(workspace, { recursive: true });
    home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee' } });
    const { serverId, server: { baseUrl }, sourceOptions } = home;
    const { token } = await authGetTokenAtEndpoint({ endpointUrl: baseUrl, serverId, serverIdentityId: serverId,
      secret });
    const request = (path: string, init?: RequestInit) => fetch(new URL(path, baseUrl), { ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
    const { id: accountId } = await (await request('/v1/account/profile')).json() as { id: string };
    await enrollAccountFromRecoverySecretV1({ homeId: serverId, accountId, recoverySecret: secret, randomBytes,
      credentialIsCurrent: async () => true,
      mutate: async body => {
        const response = await request('/v1/account/encryption', { method: 'PATCH', body: JSON.stringify(body) });
        expect(response.status, 'PQ enrollment through Home').toBe(200);
        return AccountPqEnrollmentMutationResponseV1Schema.parse(await response.json());
      },
    });

    const claude = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false });
    // Source-mode CLI starts are slow on a loaded worker; each step still has a bound.
    const cli = (label: string, args: string[], timeoutMs = 300_000) => runCliJson({ testDir, cliHomeDir,
      serverUrl: baseUrl, webappUrl: baseUrl, label, env: { ...process.env, NODE_OPTIONS: sourceOptions },
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1], args, timeoutMs });
    let lastHistory = '';
    const printDiagnostics = async () => {
      const fakeLog = await readFile(claude.logPath, 'utf8').catch(() => '');
      const invocations = fakeLog.split('\n').filter(Boolean).map(line => JSON.parse(line) as { type?: string; argv?: string[] })
        .filter(row => row.type === 'invocation')
        .map(row => (row.argv ?? []).filter(arg => arg === '--resume' || arg === '--fork-session').join(' ') || '(new)');
      console.log(`[fork-latest-diag] fake-claude invocations: ${JSON.stringify(invocations)}`);
      const eventTypes = fakeLog.split('\n').filter(Boolean).map(line => (JSON.parse(line) as { type?: string }).type ?? '?');
      console.log(`[fork-latest-diag] fake-claude events: ${eventTypes.slice(-40).join(' ')}`);
      console.log(`[fork-latest-diag] last history: ${lastHistory.slice(-1500)}`);
      const logsDir = join(cliHomeDir, 'logs');
      for (const entry of await readdir(logsDir).catch(() => [] as string[])) {
        const text = await readFile(join(logsDir, entry), 'utf8').catch(() => '');
        const lines = text.split('\n').filter(Boolean).slice(-40);
        if (lines.length) console.log(`[fork-latest-diag] ${entry}:\n${lines.map(line => line.slice(0, 400)).join('\n')}`);
      }
    };
    // A reply is an agent message after the prompt in the Session's own history.
    const repliedAfter = async (label: string, sessionId: string, promptText: string) => {
      lastHistory = JSON.stringify(await cli(label, ['session', 'history', sessionId, '--json']));
      const messages = (JSON.parse(lastHistory) as { data?: { messages?: Array<{ seq: number; role: string; text?: string }> } })
        .data?.messages ?? [];
      const prompted = messages.find(message => message.role === 'user' && message.text === promptText);
      return Boolean(prompted && messages.some(message => message.role === 'agent' && message.seq > prompted.seq && message.text));
    };
    stage('Home ready');
    expect(await cli('login', ['auth', 'login', '--key', formatRecoveryKey(secret), '--json']))
      .toMatchObject({ ok: true, data: { accountId } });
    daemon = await startTestDaemon({ testDir: join(testDir, 'daemon'), happyHomeDir: cliHomeDir, requireMachineControlReady: true,
      env: { ...process.env, NODE_OPTIONS: sourceOptions, CI: '1', HAPPIER_HOME_DIR: cliHomeDir,
        HAPPIER_SERVER_URL: baseUrl, HAPPIER_WEBAPP_URL: baseUrl, HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_CLAUDE_CONFIG_DIR: claude.configDir, HAPPIER_CLAUDE_PATH: claude.executablePath,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' } });
    stage('daemon ready');
    try {
      const created = await cli('parent-create', ['session', 'create', '--path', workspace, '--agent', 'claude',
        '--permission-mode', 'read-only', '--terminal-json', '{"mode":"plain"}', '--json']);
      const parentId = (created.data as { session?: { id?: string } } | undefined)?.session?.id;
      if (!parentId) throw new Error(`Parent Session was not created: ${JSON.stringify(created)}`);
      const prompt = 'parent message before the fork';
      expect(await cli('parent-send', ['session', 'send', parentId, prompt, '--json'])).toMatchObject({ ok: true });
      await waitFor(() => repliedAfter('parent-history', parentId, prompt), { timeoutMs: 300_000, context: 'parent reply before the fork' });

      stage('parent replied');
      // A Fork that never opens ends on the fork command's own deadline (or this bound).
      const fork = await cli('fork-latest', ['session', 'fork', parentId, '--json'], 240_000)
        .catch((error: unknown) => ({ ok: false, error: String(error) }));
      stage('fork returned');
      expect(fork, 'latest-point Claude fork').toMatchObject({ ok: true });
      const forkJson = JSON.stringify(fork);
      const childSessionId = (forkJson.match(/"childSessionId":"([^"]+)"/) ?? forkJson.match(/"sessionId":"([^"]+)"/))?.[1];
      if (!childSessionId) throw new Error(`Fork returned no child Session: ${JSON.stringify(fork)}`);
      expect(childSessionId).not.toBe(parentId);

      const childPrompt = 'child message after the fork';
      expect(await cli('child-send', ['session', 'send', childSessionId, childPrompt, '--json'])).toMatchObject({ ok: true });
      await waitFor(() => repliedAfter('child-history', childSessionId, childPrompt), { timeoutMs: 300_000, context: 'child reply after the fork' });

      // Native, not a transcript replay: the child resumed a Claude conversation of its own that
      // already held the parent's exchange, and Claude was never asked to fork on a prompt.
      const argvs = (await readFile(claude.logPath, 'utf8')).split('\n').filter(Boolean)
        .map(line => JSON.parse(line) as { type?: string; argv?: string[] })
        .filter(row => row.type === 'invocation').map(row => row.argv ?? []);
      expect(argvs.flat()).not.toContain('--fork-session');
      const resumed = argvs.filter(argv => argv.includes('--resume')).map(argv => argv[argv.indexOf('--resume') + 1]);
      const projectsDir = join(claude.configDir, 'projects');
      type ConversationRow = { type: 'user' | 'assistant'; message?: { content?: unknown }; forkedFrom?: { sessionId: string } };
      const conversations = new Map<string, ConversationRow[]>();
      for (const project of await readdir(projectsDir)) {
        for (const file of await readdir(join(projectsDir, project))) {
          if (!file.endsWith('.jsonl')) continue;
          const transcript = await readFile(join(projectsDir, project, file), 'utf8');
          const rows = transcript.split('\n').filter(Boolean)
            .map(line => JSON.parse(line) as ConversationRow | { type: string })
            .filter((row): row is ConversationRow => row.type === 'user' || row.type === 'assistant');
          conversations.set(file.slice(0, -'.jsonl'.length), rows);
        }
      }
      const hasPrompt = (row: ConversationRow, text: string) => row.type === 'user' && JSON.stringify(row.message?.content)?.includes(text) === true;
      // Background title runs can quote the same prompt. The SDK records the source Session on copied rows.
      const childCopies = [...conversations].flatMap(([id, rows]) => {
        const source = rows.find(row => row.forkedFrom && hasPrompt(row, prompt))?.forkedFrom;
        return source ? [{ id, rows, parentId: source.sessionId }] : [];
      });
      expect(childCopies, 'native copy of the parent conversation').toHaveLength(1);
      const childCopy = childCopies[0]!;
      expect(childCopy.id).not.toBe(childCopy.parentId);
      expect(resumed).toContain(childCopy.id);
      expect(childCopy.rows.some(row => row.type === 'assistant' && row.forkedFrom?.sessionId === childCopy.parentId),
        'the copied conversation already contains an earlier answer').toBe(true);
      expect(childCopy.rows.some(row => !row.forkedFrom && hasPrompt(row, childPrompt)), 'child prompt went to its own copy').toBe(true);
      const parentRows = conversations.get(childCopy.parentId) ?? [];
      expect(parentRows.some(row => hasPrompt(row, prompt)), 'the original conversation retained the parent prompt').toBe(true);
      expect(parentRows.some(row => hasPrompt(row, childPrompt)), 'the original conversation did not receive the child prompt').toBe(false);
    } catch (error) {
      await printDiagnostics();
      throw error;
    }
  }, 1_800_000);
});

import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { createRunDirs } from '../../src/testkit/runDir';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'session-kept-outside-home' });

/** What each Agent brings: the stand-in it runs, the messages that reached it, and the link 0.2 kept to its conversation. */
const agents = {
  codex: async (dir: string) => {
    const requestLogPath = join(dir, 'requests.jsonl');
    const script = await writeFakeCodexAppServerScript({ dir, requestLogPath, persistThreadRollouts: true });
    return {
      env: { CODEX_HOME: join(dir, 'codex'), HAPPIER_CODEX_APP_SERVER_BIN: script, HAPPIER_CODEX_PATH: script, HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '60000' },
      prompts: async () => (await readFakeCodexAppServerRequestLog(requestLogPath)).filter(entry => entry.method === 'turn/start').map(entry => JSON.stringify(entry.params)),
      link: { idField: 'codexSessionId', source: { kind: 'codexHome', home: 'user' } },
    };
  },
  opencode: async (dir: string) => {
    await writeOpenCodeResponsesBoundary(dir, { echo: true });
    return {
      env: { HAPPIER_OPENCODE_BACKEND_MODE: 'server', HAPPIER_OPENCODE_PATH: join(dir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode') },
      prompts: async () => (await readFile(join(dir, 'native-opencode-prompts.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean),
      link: { idField: 'opencodeSessionId', source: { kind: 'opencodeServer' } },
    };
  },
};

/**
 * A Session started as Direct goes on like any other: messages are delivered, turns
 * finish, replies are seen live, it stops, wakes and survives a restart. The Home gets no message row.
 */
describe('a Session whose conversation is kept outside the Home', () => {
  let home: ProjectDaemonFixture | undefined;
  afterEach(async () => { await home?.stop(); home = undefined; });

  // The Home decides the kind of a new Account, so each kind has its own.
  it.each([
    ['codex', 'plain'], ['codex', 'encrypted'], ['opencode', 'plain'], ['opencode', 'encrypted'],
  ] as const)('works with %s on a Home with %s Accounts, and stores no message', async (agentId, encryptionMode) => {
    const testDir = run.testDir(`${agentId}-${encryptionMode}`);
    const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
      // An encrypted Account's computer gets the keys to start a Session only by being paired.
      ...(encryptionMode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}), serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: encryptionMode === 'plain' ? 'plain' : 'e2ee' } });
    home = fixture;
    const { server, sourceOptions } = fixture;
    const database = join(server.dataDir, (await readdir(server.dataDir, { recursive: true })).map(String).find(name => name.endsWith('.sqlite'))!);
    const read = <T>(use: (db: DatabaseSync) => T): T => {
      const db = new DatabaseSync(database, { readOnly: true });
      try { return use(db); } finally { db.close(); }
    };

    const say = (label: string, value: unknown) => console.log(`[kept-outside] ${agentId} ${encryptionMode} ${label}: ${JSON.stringify(value)}`);
    await mkdir(join(testDir, 'agent'), { recursive: true });
    const agent = await agents[agentId](join(testDir, 'agent'));
    const account = await fixture.createAccount(encryptionMode, encryptionMode === 'plain' ? { encryptionMode } : {});
    const machine = await fixture.enrollDaemon(account, { env: agent.env });
    const cli = (label: string, args: string[]) => runCliJson({ testDir, cliHomeDir: machine.homeDir, serverUrl: server.baseUrl,
      webappUrl: server.baseUrl, label: `${encryptionMode}-${label}`, env: { ...process.env, NODE_OPTIONS: sourceOptions },
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1], args, timeoutMs: 900_000 });
    const delivered = async (text: string) => (await agent.prompts()).filter(prompt => prompt.includes(text)).length;

    const created = JSON.stringify(await fixture.createSessionFromArgv(machine, ['--agent', agentId, '--transcript-storage', 'direct', '--message', `ASKED_FIRST_${encryptionMode}`], `create-${encryptionMode}`));
    const sessionId = created.match(/"session":\{"id":"([^"]+)"/)?.[1];
    if (!sessionId) throw new Error(`No Session was created: ${created.slice(0, 400)}`);
    const facts = () => read(db => ({
      ...db.prepare('select currentStorageState as state, encryptionMode, seq, active, latestTurnStatus as turn, latestTurnId as turnId, pendingCount as waiting, pendingActivationStatus as wake, pendingActivationFailureCode as wakeFailure, lastRuntimeIssue as issue from Session where id = ?').get(sessionId),
      rows: db.prepare('select count(*) as n from SessionMessage where sessionId = ?').get(sessionId)?.n,
    }) as Record<string, unknown>);
    const entries = () => read(db => db.prepare('select localId, status, discardedReason, messageRole, content, requestedAction from SessionPendingMessage where sessionId = ?').all(sessionId)) as Array<Record<string, string>>;
    // Every place in the Home's tables that still holds the words.
    const kept = (words: string) => read(db => db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").all()
      .map(({ name }) => String(name)).filter(name => db.prepare(`select * from "${name}"`).all()
        .some(row => Object.values(row).some(value => (value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : String(value)).includes(words)))));
    const settle = async (label: string, ready: () => boolean | Promise<boolean>) => {
      const seen: string[] = []; const started = Date.now();
      const watch = setInterval(() => {
        const { turnId: _turnId, ...line } = facts();
        if (seen.at(-1)?.replace(/^\d+s /, '') !== JSON.stringify(line)) seen.push(`${Math.round((Date.now() - started) / 1_000)}s ${JSON.stringify(line)}`);
      }, 1_000);
      try { await waitFor(ready, { timeoutMs: 420_000, intervalMs: 500, context: `${encryptionMode} ${label}` }); }
      finally { clearInterval(watch); say(label, seen); }
    };
    const live = createUserScopedSocketCollector(server.baseUrl, account.auth.token, { declareCurrentAccountStoredContentCompatibility: true });
    live.connect();
    try {
      await waitFor(() => live.isConnected(), { timeoutMs: 60_000, context: 'person socket' });
      await settle('FIRST', () => facts().turn === 'completed' && facts().waiting === 0);
      expect(facts()).toMatchObject({ state: 'machine_only', issue: null, rows: 0 });
      expect(await delivered(`ASKED_FIRST_${encryptionMode}`)).toBe(1);
      expect(kept(`ASKED_FIRST_${encryptionMode}`)).toEqual([]);
      expect((await cli('stop', ['session', 'stop', sessionId, '--json'])).ok).toBe(true);
      await settle('stopped', () => facts().active === 0);

      const before = facts();
      const sent: Array<{ localId: string; body: Record<string, unknown> }> = [];
      // The first message of a new Session is an entry as well.
      let steps = entries().length;

      const exchange = async (step: string) => {
        const words = `ASKED_${step}_${encryptionMode}`;
        steps += 1;
        // Once into the running and once into the stopped Session, the sender waits for the end of the turn.
        const waits = step === 'SECOND' || step === 'WOKEN';
        const [known, from, { turnId: turnBefore, active }] = [new Set(entries().map(entry => entry.localId)), Date.now(), facts()];
        let waiting: Record<string, string> | undefined;
        const settled = settle(step, async () => {
          waiting ??= entries().find(entry => !known.has(entry.localId) && entry.status === 'queued');
          const now = facts();
          return now.turnId !== turnBefore && now.turn !== 'in_progress' && now.waiting === 0 && await delivered(words) > 0;
        });
        const [answer] = await Promise.all([cli(`send-${step}`, ['session', 'send', sessionId, words, ...(waits ? ['--wait', '--timeout', '180'] : []), '--json']), settled]);
        expect(answer.ok, JSON.stringify(answer)).toBe(true);
        // The sender gets what the Agent said, from the computer: the Home holds none of it.
        if (waits) expect(JSON.stringify(answer), JSON.stringify(answer)).toMatch(/"outcome":\{"kind":"answer","text":"[^"]/);
        expect(facts()).toMatchObject({ state: 'machine_only', turn: 'completed', issue: null, waiting: 0, rows: before.rows, seq: before.seq });
        expect(await delivered(words)).toBe(1);
        const segments = live.getEvents().filter(event => event.kind === 'ephemeral' && event.at >= from && event.payload.sessionId === sessionId
          && String(event.payload.type).startsWith('transcript-stream-segment'));
        say(`${step} live segments`, segments.length);
        expect(segments.length).toBeGreaterThan(0);
        if (encryptionMode === 'plain') expect(JSON.stringify(segments)).toContain(words);
        // Without a row on the Home the finished answer itself makes the Session unread; an encrypted Account's note is sealed.
        if (encryptionMode === 'plain') await waitFor(() => {
          const observedAtMs = String(read(db => db.prepare('select ownerMetadata from Session where id = ?').get(sessionId)?.ownerMetadata))
            .match(/"externalSessionAttentionV1":\{[^}]*"observedAtMs":(\d+)/)?.[1];
          return Number(observedAtMs) >= from;
        }, { timeoutMs: 30_000, context: `${step} counts as a new answer` });
        // The entry stays as proof of the delivery; its text is gone, everywhere on the Home.
        const entry = entries().find(({ localId }) => !known.has(localId));
        expect(entry).toMatchObject({ status: 'discarded' });
        expect(JSON.parse(entry!.content!)).toEqual(encryptionMode === 'plain' ? { t: 'plain', v: null } : { t: 'encrypted', c: '' });
        expect(kept(words)).toEqual([]);
        // A running Session can take it before this looks; a stopped one has to start first.
        if (!waiting) {
          expect(active).toBe(1);
          return;
        }
        const stored = JSON.parse(waiting.content!) as { t: string; c?: string };
        expect(stored.t).toBe(encryptionMode);
        if (stored.c) expect(kept(stored.c)).toEqual([]);
        sent.push({ localId: waiting.localId!, body: { localId: waiting.localId, messageRole: waiting.messageRole,
          content: stored, requestedAction: JSON.parse(waiting.requestedAction!) } });
      };
      const repeat = async (step: string) => {
        const response = await fetchJson<Record<string, unknown>>(`${server.baseUrl}/v2/sessions/${sessionId}/pending`, { method: 'POST',
          headers: { Authorization: `Bearer ${account.auth.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(sent[0]!.body) });
        say(`${step} answer`, { status: response.status, data: response.data });
        expect(response.status).toBe(200);
        expect(facts()).toMatchObject({ waiting: 0 });
        expect(entries()).toHaveLength(steps);
      };

      await exchange('WAKE');
      await repeat('repeated send');
      await exchange('SECOND');
      expect((await cli('stop-again', ['session', 'stop', sessionId, '--json'])).ok).toBe(true);
      await settle('stopped again', () => facts().active === 0);
      await exchange('WOKEN');
      await machine.restart();
      await exchange('RESTARTED');
      await repeat('repeated send after the restart');
      expect(await delivered(`ASKED_WAKE_${encryptionMode}`)).toBe(1);

      // A Session started Direct by 0.2 also keeps a link to its conversation; only a plain Account's can be written from here.
      if (encryptionMode === 'plain') {
        expect((await cli('stop-linked', ['session', 'stop', sessionId, '--json'])).ok).toBe(true);
        await settle('stopped before the link', () => facts().active === 0);
        const owner = JSON.parse(String(read(db => db.prepare('select ownerMetadata from Session where id = ?').get(sessionId)?.ownerMetadata))) as {
          v: { nativeSession: Record<string, unknown>; runtime: Record<string, unknown> } };
        const writeOwner = (value: unknown) => {
          const db = new DatabaseSync(database);
          try {
            db.exec('pragma busy_timeout = 30000');
            expect(db.prepare('update Session set ownerMetadata = ? where id = ?').run(JSON.stringify(value), sessionId).changes).toBe(1);
          } finally { db.close(); }
        };
        expect(owner.v.runtime.startedBy).toBe('daemon');
        owner.v.nativeSession.externalSessionV1 = { v: 1, agentId, machineId: machine.target.machineId,
          remoteSessionId: owner.v.nativeSession[agent.link.idField], source: agent.link.source, linkedAtMs: 1 };
        // The same link without a runner's mark is a conversation begun outside: it needs takeover.
        const { startedBy: _startedBy, ...runtime } = owner.v.runtime;
        writeOwner({ ...owner, v: { ...owner.v, runtime } });
        expect(await cli('send-outside', ['session', 'send', sessionId, 'ASKED_OUTSIDE', '--json']))
          .toMatchObject({ ok: false, error: { code: 'takeover_required' } });
        writeOwner(owner);
        await exchange('LINKED');
        await machine.restart();
        await exchange('LINKED_RESTARTED');
      }
      say('done', facts());
    } catch (error) {
      say('failed with', { error: String(error).slice(0, 1_500), facts: facts(), entries: entries().map(({ content: _content, ...entry }) => entry) });
      say('messages at the Agent', (await agent.prompts()).map(prompt => prompt.match(/ASKED_\w+/)?.[0] ?? ''));
      for (const file of (await readdir(machine.homeDir, { recursive: true })).map(String).filter(file => /logs\/.*\.log$/.test(file))) {
        say(`log ${file}`, (await readFile(join(machine.homeDir, file), 'utf8').catch(() => '')).split('\n')
          .filter(line => /error|fail|exit|refus|reject|resum/i.test(line)).slice(-30).map(line => line.slice(0, 400)));
      }
      throw error;
    } finally { live.close(); }
  }, 7_200_000);
});

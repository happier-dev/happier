import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';

import { createSessionRecordFixture, createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';
import { encodeBase64, encrypt } from '@/api/encryption';
import { openSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';

// The Home's HTTP answers are the boundary; the command, its Action, Session lookup and encryption stay real.
const SESSION_ID = 'c000000000000000000000000';
const KEY = new Uint8Array(32).fill(7);

describe('happier session send, a note that does not wake the Agent', () => {
  const envKeys = ['HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_HOME_DIR'] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server;
  let homeDir = '';
  let mode: 'plain' | 'e2ee' = 'plain';
  let archivedAt: number | null = null;
  let writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  const credentials = () => ({ token: 'token_test',
    encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret: KEY },
    // The encrypted case is this computer's own stored sign-in, which normally hands input to the Session's computer.
    ...(mode === 'plain' ? {} : { credentialProvenance: 'stored_session' as const }) });

  beforeEach(async () => {
    homeDir = await createTempDir('happier-cli-session-notice-');
    mode = 'plain';
    archivedAt = null;
    writes = [];
    server = createServer(async (req, res) => {
      const path = new URL(req.url ?? '/', 'http://home').pathname;
      const answer = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method !== 'GET') {
        let text = '';
        for await (const chunk of req) text += String(chunk);
        const body = JSON.parse(text || '{}') as Record<string, unknown>;
        writes.push({ path, body });
        if (path !== `/v2/sessions/${SESSION_ID}/messages`) return answer(404, {});
        return answer(200, { didWrite: true, message: { id: 'message-1', seq: 2, localId: body.localId, createdAt: 123 } });
      }
      if (path === `/v2/sessions/${SESSION_ID}`) return answer(200, { session: createSessionRecordFixture({
        id: SESSION_ID, active: false, archivedAt, encryptionMode: mode,
        metadata: mode === 'plain' ? JSON.stringify({ path: '/tmp', flavor: 'claude' })
          : encodeBase64(encrypt(KEY, 'legacy', { path: '/tmp', flavor: 'claude' }), 'base64'),
      }) });
      if (path === '/v1/account/encryption/currentness') {
        return answer(200, (await createAccountEncryptionCurrentnessRequestFixture(credentials())()).data);
      }
      if (path === '/v2/account/settings') return answer(200, { content: null, version: 0 });
      return answer(404, {});
    });
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test Home address');
    process.env.HAPPIER_SERVER_URL = `http://127.0.0.1:${address.port}`;
    process.env.HAPPIER_WEBAPP_URL = 'http://127.0.0.1:3000';
    process.env.HAPPIER_HOME_DIR = homeDir;
    (await import('@/configuration')).reloadConfiguration();
  });

  afterEach(async () => {
    await new Promise<void>(resolve => { server.close(() => resolve()); });
    await removeTempDir(homeDir);
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
    (await import('@/configuration')).reloadConfiguration();
  });

  async function sendWithArgs(args: string[]) {
    const { handleSessionCommand } = await import('./index');
    const previousExitCode = process.exitCode;
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['send', ...args, '--json'],
        { readCredentialsFn: async () => credentials() });
      return output.json();
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
  }

  function send(...flags: string[]) {
    return sendWithArgs([SESSION_ID, 'CI failed\nSee the build log.', ...flags]);
  }

  it('retries a JSON note with the same local ID without contacting an Agent', async () => {
    const args = ['--input-json', JSON.stringify({ sessionId: SESSION_ID, message: 'CI failed', kind: 'notice' }),
      '--local-id', 'note-1'];
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await sendWithArgs(args)).toMatchObject({ ok: true, kind: 'session_send',
        data: { sessionId: SESSION_ID, localId: 'note-1', waited: false } });
    }
    const messagePath = `/v2/sessions/${SESSION_ID}/messages`;
    expect(writes.map(write => write.path)).toEqual([messagePath, messagePath]);
    expect(writes[0]!.body).toMatchObject({ localId: 'note-1', messageRole: 'event' });
    expect(writes[1]).toEqual(writes[0]);
  });

  it.each([
    { stored: 'plain', flags: ['--kind', 'notice', '--from', 'hub'], text: 'hub: CI failed\nSee the build log.' },
    { stored: 'e2ee', flags: ['--no-deliver'], text: 'Notice: CI failed\nSee the build log.' },
  ] as const)('keeps a $stored note in a stopped Session and sends the Agent nothing', async ({ stored, flags, text }) => {
    mode = stored;
    expect(await send(...flags, '--local-id', 'note-1')).toMatchObject({ ok: true, kind: 'session_send',
      data: { sessionId: SESSION_ID, localId: 'note-1', waited: false } });
    // The one write is the transcript line: no waiting message, start or call to a computer.
    expect(writes.map(write => write.path)).toEqual([`/v2/sessions/${SESSION_ID}/messages`]);
    expect(writes[0]!.body).toMatchObject({ localId: 'note-1', messageRole: 'event', content: { t: stored === 'plain' ? 'plain' : 'encrypted' } });
    expect(openSessionStoredContent({ content: writes[0]!.body.content,
      ...(stored === 'plain' ? { mode: 'plain' as const, ctx: null }
        : { mode: 'e2ee' as const, ctx: { encryptionKey: KEY, encryptionVariant: 'legacy' as const } }) }))
      .toEqual({ role: 'agent', content: { id: 'note-1', type: 'event', data: { type: 'message', message: text } } });

    // A retry with the same id stores the same bytes, so the Home keeps one line.
    await send(...flags, '--local-id', 'note-1');
    expect(writes[1]).toEqual(writes[0]);
  });

  it('says a note was added, not that a message was sent', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleText();
    try {
      await handleSessionCommand(['send', SESSION_ID, 'CI failed', '--no-deliver'], { readCredentialsFn: async () => credentials() });
      expect(output.text()).toContain('Note added');
    } finally {
      output.restore();
    }
  });

  it.each([
    ['--kind', 'notice', '--wait'],
    ['--no-deliver', '--model', 'sonnet'],
    ['--no-deliver', '--permission-mode', 'yolo'],
    ['--no-deliver', '--run', 'run-1'],
    ['--no-deliver', '--kind', 'user'],
    ['--from', 'hub'],
  ])('refuses %s %s %s and writes nothing', async (...flags) => {
    expect(await send(...flags.filter(flag => flag !== undefined))).toMatchObject({ ok: false });
    expect(writes).toEqual([]);
  });

  it('refuses a note to an archived Session', async () => {
    archivedAt = 5;
    expect(await send('--kind', 'notice')).toMatchObject({ ok: false });
    expect(writes).toEqual([]);
  });
});

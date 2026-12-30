import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';
import { Readable } from 'node:stream';

import { reloadConfiguration } from '@/configuration';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { type AuthTokenProvenanceAny } from '@happier-dev/protocol/auth/authToken';
import { writeCredentialsTokenOnly } from '@/persistence';
import { handleAuthSecurityCommand } from './auth/accountSecurity';
import { handleAuthCommand } from './auth';
import { expandAuthSecretsFromStdin } from './auth/stdinSecrets';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';

// Ink/Yoga is a terminal-rendering system boundary unrelated to these
// non-interactive JSON commands. The full CLI Action dependency graph retains
// the real Account Security logic beneath this renderer boundary.
vi.mock('ink', () => ({ render: vi.fn() }));

function storedSignInFixture(provenance: AuthTokenProvenanceAny, terminalRequestId?: string): string {
  const claims = {
    sub: 'account-1',
    sid: terminalRequestId ?? 'direct-sign-in',
    tokenEpoch: 0,
    provenance,
    ...(terminalRequestId ? { session: terminalRequestId } : {}),
  };
  return `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;
}


describe('trusted interactive CLI Account Security vertical', () => {
  const env = createEnvKeyScope([
    'HAPPIER_HOME_DIR',
    'HAPPIER_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_TOKEN',
    'HAPPIER_ACCOUNT_SETTINGS_MODE',
    'HAPPIER_ACTIONS_SETTINGS_V1',
  ]);
  let home = '';
  beforeEach(async () => {
    home = await createTempDir('happier-account-security-');
    env.patch({
      HAPPIER_HOME_DIR: home,
      HAPPIER_SERVER_URL: 'http://account.localhost',
      HAPPIER_PUBLIC_SERVER_URL: 'http://account.localhost',
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_WEBAPP_URL: 'http://account.localhost',
      HAPPIER_TOKEN: undefined,
      HAPPIER_ACCOUNT_SETTINGS_MODE: 'never',
      HAPPIER_ACTIONS_SETTINGS_V1: undefined,
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: {},
      capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_home' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    reloadConfiguration();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    env.restore();
    reloadConfiguration();
    resetInMemoryAccountSettingsContextForTests();
    process.exitCode = 0;
    await removeTempDir(home);
  });

  it.each(['supported', 'unsupported', 'disabled', 'revoked', 'inconsistent'] as const)(
    'demands only the HTTP reads needed for shared Account security admission (%s)', async scenario => {
    env.patch({ HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' });
    // Each row exercises the first invocation against its own Home.
    const runtimeOrigin = `http://${scenario}.runtime.account.localhost`;
    const release = publishServerHttpRuntimeOrigin(runtimeOrigin, 'iroh');
    const app = fastify();
    const requests: string[] = [];
    app.addHook('onRequest', async request => {
      expect(request.method).toBe('GET');
      expect(request.headers.authorization).toBe('Bearer interactive');
      requests.push(new URL(request.url, runtimeOrigin).pathname);
    });
    app.get('/v1/account/security', async (_request, reply) => {
      // The selected read authenticates after Settings admission; no earlier
      // Account-security observation can stand in for this request.
      if (scenario === 'revoked') return reply.code(401).send({ error: 'not_authenticated' });
      if (scenario === 'inconsistent') return reply.code(409).send({ error: 'credential_inconsistent' });
      return { v: 1, encryptionMode: 'plain',
        nativeEmail: 'ada@example.test',
        password: { status: 'enrolled', revision: 3 } };
    });
    app.get('/v2/account/settings', async (_request, reply) => {
      if (scenario === 'unsupported') return reply.code(404).send({ error: 'not_found' });
      return AccountSettingsV2GetResponseSchema.parse({ version: 1, content: { t: 'plain', v:
        scenario === 'disabled' ? { actionsSettingsV1: { v: 1, actions: { 'account.security.get': { enabled: false } } } } : {} } });
    });
    app.get('/v1/account/settings', async (_request, reply) => reply.code(404).send({ error: 'not_found' }));
    const restore = installAxiosFastifyAdapter({ app, origin: runtimeOrigin });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthSecurityCommand(['get', '--json']);
      const envelope = JSON.parse(output.text());
      const featureRequests = vi.mocked(fetch).mock.calls;
      // No approval/external origin is built for these invocations. Home
      // identity discovery belongs to that consumer rather than every read.
      expect(featureRequests).toHaveLength(0);
      expect(requests).toEqual(scenario === 'unsupported'
        ? ['/v2/account/settings', '/v1/account/settings', '/v1/account/security']
        : scenario === 'disabled' ? ['/v2/account/settings']
        : ['/v2/account/settings', '/v1/account/security']);
      const expectedError = scenario === 'disabled' ? 'action_disabled'
        : scenario === 'revoked' ? 'not_authenticated'
        : scenario === 'inconsistent' ? 'credential_inconsistent'
        : undefined;
      if (expectedError) {
        expect(envelope).toMatchObject({ ok: false, error: { code: expectedError } });
        expect(envelope.data).toBeUndefined();
      } else {
        expect(envelope).toMatchObject({ ok: true, data: { nativeEmail: 'ada@example.test', password: { revision: 3 } } });
      }
      expect(JSON.stringify(envelope)).not.toContain('hash');
      expect(JSON.stringify(envelope)).not.toContain('envelope');
    } finally {
      output.restore();
      restore();
      release();
      await app.close();
    }
  });

  it('reads the safe Account security projection with an authenticated API token', async () => {
    const app = fastify();
    const tokenId = '12345678-1234-4234-8234-123456789abc';
    const apiToken = `hap_v1_${tokenId}_${'A'.repeat(43)}`;
    app.get('/v1/account/security', async (request) => {
      expect(request.headers.authorization).toBe(`Bearer ${apiToken}`);
      return {
        v: 1,
        encryptionMode: 'plain',
        nativeEmail: 'automation@example.test',
        password: { status: 'enrolled', revision: 2 },
      };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.localhost' });
    const output = captureConsoleText();
    try {
      env.patch({ HAPPIER_TOKEN: apiToken });
      await handleAuthSecurityCommand(['get', '--json']);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: true,
        data: { encryptionMode: 'plain', nativeEmail: 'automation@example.test' },
      });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('keeps a slow security read alive until the caller cancels or the Home responds', async () => {
    const app = fastify();
    app.get('/v1/account/security', async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 31_000));
      return {
        v: 1,
        encryptionMode: 'plain',
        nativeEmail: 'automation@example.test',
        password: { status: 'enrolled', revision: 2 },
      };
    });
    // Use Axios's real socket adapter to distinguish a command phase deadline
    // from the lifetime of the caller's operation.
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    env.patch({
      HAPPIER_LOCAL_SERVER_URL: origin,
      HAPPIER_TOKEN: `hap_v1_12345678-1234-4234-8234-123456789abc_${'A'.repeat(43)}`,
    });
    reloadConfiguration();
    const output = captureConsoleText();
    try {
      await handleAuthSecurityCommand(['get', '--json']);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: true,
        data: { nativeEmail: 'automation@example.test' },
      });
    } finally {
      output.restore();
      await app.close();
    }
    // This real 31s response needs a test budget beyond the package's 30s default.
  }, 120_000);

  it.each([404, 405, 501])(
    'reports Account security as unsupported for an API token when an old Home answers HTTP %s',
    async (status) => {
      const app = fastify();
      const tokenId = '12345678-1234-4234-8234-123456789abc';
      const apiToken = `hap_v1_${tokenId}_${'A'.repeat(43)}`;
      app.get('/v1/account/security', async (_request, reply) => reply.code(status).send({
        statusCode: status,
        error: 'Not Found',
        message: 'Account Security is unavailable on this Home.',
      }));
      const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.localhost' });
      const output = captureConsoleText();
      try {
        env.patch({ HAPPIER_TOKEN: apiToken });
        await handleAuthSecurityCommand(['get', '--json']);
        expect(JSON.parse(output.text())).toMatchObject({
          ok: false,
          error: { code: 'unsupported' },
        });
      } finally {
        output.restore();
        restore();
        await app.close();
      }
    },
  );

  it.each([
    { args: ['password', 'change'], path: '/v1/account/password/change' },
    { args: ['email', 'change-request', '--email', 'replacement@example.test'], path: '/v1/account/email/change/request' },
  ])('refuses $args with an API token before contacting Home', async ({ args, path }) => {
    const app = fastify();
    let hits = 0;
    app.post(path, async () => {
      hits += 1;
      return { v: 1, status: 'updated' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.localhost' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      const tokenId = '12345678-1234-4234-8234-123456789abc';
      env.patch({ HAPPIER_TOKEN: `hap_v1_${tokenId}_${'A'.repeat(43)}` });
      await handleAuthCommand([...args, '--json']);
      const envelope = JSON.parse(output.text());
      expect(envelope.ok).toBe(false);
      expect(envelope.error.code).toBe('present_user_required');
      expect(hits).toBe(0);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    { argv: ['password', 'change'], operation: 'change', pairing: 'paired-terminal' },
    { argv: ['password', 'remove'], operation: 'remove' },
    { argv: ['password', 'enroll'], operation: 'enroll', pairing: 'paired-terminal' },
    { argv: ['password', 'enroll-email-request'], operation: 'enroll' },
    { argv: ['email', 'connect'], operation: 'enroll' },
  ])('creates an Inbox request for $argv without reading stdin or mutating Home', async ({ argv, operation, pairing }) => {
    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId: 'account-1', serverId: 'srv_home' });
    const artifacts = registerAccountArtifactRoutes(app, 'account-1', { encryptionMode: 'plain' });
    const mutationRequests: string[] = [];
    const responses: string[] = [];
    app.addHook('onRequest', async request => {
      if (request.url.startsWith('/v1/account/password/') || request.url.startsWith('/v1/auth/password/mutation/')) {
        mutationRequests.push(request.url);
      }
    });
    app.addHook('onResponse', async (request, reply) => {
      responses.push(`${request.method} ${request.url.split('?')[0]} ${reply.statusCode}`);
    });
    app.get('/v1/features', async () => features);
    app.get('/v1/features/authenticated', async () => features);
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    vi.unstubAllGlobals();
    env.patch({ HAPPIER_SERVER_URL: origin, HAPPIER_PUBLIC_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin,
      HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' });
    reloadConfiguration();
    const output = captureConsoleText();
    const password = 'private replacement password';
    const input = Readable.from([JSON.stringify({ v: 1, secrets: { newPassword: password } })]);
    const readStdin = vi.spyOn(process.stdin, Symbol.asyncIterator).mockImplementation(() => input[Symbol.asyncIterator]());
    try {
      await writeCredentialsTokenOnly({
        token: storedSignInFixture(pairing
          ? { v: 1, kind: 'terminal', authority: 'account_automation' }
          : { v: 2, kind: 'terminal', authority: 'account_automation', evidence: [{ kind: 'home_method', methodId: 'email_password' }] },
        pairing),
      });
      await handleAuthCommand([...argv, '--yes', '--json', '--secrets-json-stdin']);
      const result = JSON.parse(output.text());
      expect(result, JSON.stringify({ code: result.error?.code, responses })).toMatchObject({
        ok: true, data: { kind: 'approval_request_created', artifactId: expect.any(String) },
      });
      const stored = artifacts.read(result.data.artifactId);
      expect(stored).toBeDefined();
      const body = decodePlainArtifactStoredContent(stored!.body);
      if (!body || typeof body !== 'object' || !('body' in body) || typeof body.body !== 'string') {
        throw new Error('Missing approval request body');
      }
      expect(ApprovalRequestV2Schema.parse(JSON.parse(body.body))).toMatchObject({
        actionId: ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1,
        status: 'open',
        actionArgs: { v: 1, operation },
      });
      expect(JSON.stringify(body)).not.toContain(password);
      expect(readStdin).not.toHaveBeenCalled();
      expect(mutationRequests).toEqual([]);
    } finally {
      readStdin.mockRestore();
      output.restore();
      await app.close();
    }
  });

  it.each([
    ['email', 'change-request', '--email', 'replacement@example.test'],
    ['email', 'change-complete', '--verification-token', 'V'.repeat(43)],
  ].map(args => ({ args })))('hands terminal Account security changes to the App ($args)', async ({ args }) => {
    const app = fastify();
    const homeRequests: string[] = [];
    app.addHook('onRequest', async request => { homeRequests.push(request.url); });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.localhost' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: storedSignInFixture({
        v: 2, kind: 'terminal', authority: 'account_automation',
        evidence: [{ kind: 'home_method', methodId: 'email_password' }],
      }) });
      await handleAuthCommand([...args, '--json']);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        error: { code: 'present_user_required', message: expect.stringMatching(/happier app/i) },
      });
      expect(homeRequests).toEqual([]);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    { args: ['email', 'change-complete'], secrets: { verificationToken: 'V'.repeat(43) } },
  ])('returns the terminal App handoff with stdin unread ($args)', async ({ args, secrets }) => {
    const app = fastify();
    const homeRequests: string[] = [];
    app.addHook('onRequest', async request => { homeRequests.push(request.url); });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.localhost' });
    const output = captureConsoleText();
    const input = Readable.from([JSON.stringify({ v: 1, secrets })]);
    const readStdin = vi.spyOn(process.stdin, Symbol.asyncIterator).mockImplementation(() => input[Symbol.asyncIterator]());
    try {
      await writeCredentialsTokenOnly({ token: storedSignInFixture({
        v: 2, kind: 'terminal', authority: 'account_automation',
        evidence: [{ kind: 'home_method', methodId: 'email_password' }],
      }) });
      await handleAuthCommand([...args, '--json', '--secrets-json-stdin']);
      expect({ stdinRead: readStdin.mock.calls.length, result: JSON.parse(output.text()) }).toMatchObject({
        stdinRead: 0,
        result: { ok: false, error: { code: 'present_user_required', message: expect.stringMatching(/happier app/i) } },
      });
      expect(homeRequests).toEqual([]);
    } finally {
      readStdin.mockRestore();
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    { setting: 'default', override: {} },
    { setting: 'Ask first', override: { approvalRequiredSurfaces: ['cli'] } },
    { setting: 'Off', override: { enabled: false } },
  ])('handles a typed email change with $setting', async ({ setting, override }) => {
    const actionId = 'account.email.change.request';
    const email = 'replacement@example.test';
    const token = 'interactive';
    const app = fastify();
    const features = registerAccountHomeHttp(app, {
      accountId: 'account-1',
      serverId: 'srv_home',
      settings: { actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: override } }) },
    });
    const artifacts = registerAccountArtifactRoutes(app, 'account-1', { encryptionMode: 'plain' });
    const requests: unknown[] = [];
    app.get('/v1/features', async () => features);
    app.get('/v1/features/authenticated', async () => features);
    app.post('/v1/account/email/change/request', async request => {
      expect(request.headers.authorization).toBe('Bearer ' + token);
      requests.push(request.body);
      return { v: 1, status: 'verification_sent' };
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    vi.unstubAllGlobals();
    env.patch({ HAPPIER_SERVER_URL: origin, HAPPIER_PUBLIC_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin,
      HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' });
    reloadConfiguration();
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token });
      await handleAuthCommand(['email', 'change-request', '--email', email, '--json']);
      const result = JSON.parse(output.text());
      if (setting === 'default') {
        expect(result).toMatchObject({ ok: true, data: { status: 'verification_sent' } });
        expect(requests).toEqual([{ v: 1, email }]);
      } else {
        expect(requests).toEqual([]);
        if (setting === 'Off') {
          expect(result).toMatchObject({ ok: false, error: { code: 'action_disabled' } });
        } else {
          expect(result).toMatchObject({ ok: true, data: { kind: 'approval_request_created', artifactId: expect.any(String) } });
          const stored = artifacts.read(result.data.artifactId);
          if (!stored) throw new Error('Missing approval request');
          const body = decodePlainArtifactStoredContent(stored.body);
          if (!body || typeof body !== 'object' || !('body' in body) || typeof body.body !== 'string') {
            throw new Error('Missing approval request body');
          }
          expect(ApprovalRequestV2Schema.parse(JSON.parse(body.body))).toMatchObject({
            actionId, status: 'open', actionArgs: { v: 1, email },
          });
        }
      }
    } finally {
      output.restore();
      await app.close();
    }
  });

  it('sends an admitted email-change verification token directly to the selected Home', async () => {
    const app = fastify();
    const verificationToken = 'V'.repeat(43);
    app.post('/v1/account/email/change', async request => {
      expect(request.headers.authorization).toBe('Bearer interactive');
      expect(request.body).toEqual({ v: 1, verificationToken });
      return { v: 1, status: 'updated' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.localhost' });
    const output = captureConsoleText();
    const input = Readable.from([JSON.stringify({ v: 1, secrets: { verificationToken } })]);
    const readStdin = vi.spyOn(process.stdin, Symbol.asyncIterator).mockImplementation(() => input[Symbol.asyncIterator]());
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthCommand(['email', 'change-complete', '--json', '--secrets-json-stdin']);
      expect(JSON.parse(output.text())).toMatchObject({ ok: true, data: { status: 'updated' } });
      expect(output.text()).not.toContain(verificationToken);
    } finally {
      readStdin.mockRestore();
      output.restore();
      restore();
      await app.close();
    }
  });

  it('reports pre-dispatch cancellation as typed cancellation with no server effects', async () => {
    const app = fastify();
    let hits = 0;
    app.all('*', async () => {
      hits += 1;
      return { error: 'invalid_request' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.localhost' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      const abort = new AbortController();
      abort.abort();
      await handleAuthCommand([
        'password', 'change', '--current-password', 'current password long',
        '--new-password', 'replacement password long', '--yes', '--json',
      ], abort.signal);
      expect(JSON.parse(output.text())).toMatchObject({ ok: false, error: { code: 'cancelled' } });
      expect(hits).toBe(0);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('reaches the Home recovery challenge with a valid leading-hyphen key from JSON stdin', async () => {
    const app = fastify();
    app.post('/v1/auth/challenge', async (_request, reply) => reply.code(503).send({ error: 'unavailable' }));
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.localhost' });
    const output = captureConsoleText();
    const recoveryKey = Buffer.alloc(32, 0xf8).toString('base64url');
    try {
      const expanded = await expandAuthSecretsFromStdin(
        ['recovery-key', 'login', '--json', '--secrets-json-stdin'],
        Readable.from([JSON.stringify({ v: 1, secrets: { recoveryKey } })]),
      );
      await handleAuthCommand(expanded);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        kind: 'auth_recovery_key_login',
        error: { code: 'unavailable', phase: 'challenge_redemption' },
      });
      expect(output.text()).not.toContain(recoveryKey);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    { input: 'without a terminator', suffix: [] },
    { input: 'with a terminator', suffix: ['--'] },
  ])('rejects unsupported stdin secrets without revealing them ($input)', async ({ suffix }) => {
    const output = captureConsoleText();
    const password = '--synthetic=unsupported-password';
    try {
      const expanded = await expandAuthSecretsFromStdin(
        ['devices', 'list', '--json', '--secrets-json-stdin', ...suffix],
        Readable.from([JSON.stringify({ v: 1, secrets: { password } })]),
      );
      await handleAuthCommand(expanded);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        kind: 'auth_devices_list',
        error: { code: 'invalid_arguments', message: expect.stringContaining('--password') },
      });
      expect(output.text()).not.toContain(password);
    } finally {
      output.restore();
    }
  });

  it('validates recovery keys without revealing secret material', async () => {
    const output = captureConsoleText();
    try {
      await handleAuthCommand(['recovery-key', 'validate', '--key', 'not-a-key', '--json']);
      const envelope = JSON.parse(output.text());
      expect(envelope.ok).toBe(true);
      expect(envelope.data.ok).toBe(false);
      expect(JSON.stringify(envelope)).not.toContain('not-a-key');
    } finally {
      output.restore();
    }
  });

  it('dispatches native email actions exhaustively without mTLS/OAuth fallthrough', async () => {
    const output = captureConsoleText();
    try {
      await handleAuthCommand(['email', 'bogus-action', '--json']);
      expect(process.exitCode).toBe(1);
      expect(output.text()).toContain('Usage');
    } finally {
      output.restore();
      process.exitCode = 0;
    }
  });
});

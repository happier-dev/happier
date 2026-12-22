import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fastify, { type FastifyInstance } from 'fastify';
import { createHash, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import {
  createPasswordCredentialMutationDigestV1,
  createPasswordCredentialTargetDigestV1,
  type E2eeAccountPasswordCredentialV1,
  type PlainAccountPasswordCredentialV1,
} from '@happier-dev/protocol';

import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { type AuthTokenProvenanceAny } from '@happier-dev/protocol/auth/authToken';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import tweetnacl from 'tweetnacl';
import { readStoredCredentials, writeCredentialsDataKey, writeCredentialsTokenOnly, writeCredentialsLegacy } from '@/persistence';
import { handleAuthSecurityCommand } from './auth/accountSecurity';
import { handleAuthCommand } from './auth';
import { expandAuthSecretsFromStdin } from './auth/stdinSecrets';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { addServerProfile } from '@/server/serverProfiles';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

const externalAuthBoundary = vi.hoisted(() => ({
  capture: vi.fn(),
  openBrowser: vi.fn(),
}));
const promptRecoveryKey = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock('@/terminal/prompts/promptInput', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/terminal/prompts/promptInput')>(),
  promptSecretInput: promptRecoveryKey,
}));

vi.mock('@/cloud/loopbackOauthPkce', () => ({
  captureLoopbackOauthRedirect: externalAuthBoundary.capture,
}));
vi.mock('@/ui/openBrowser', () => ({ openBrowser: externalAuthBoundary.openBrowser }));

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

const unboundAccountSignIn = storedSignInFixture({ v: 1, kind: 'account', authority: 'present_user' });

function plainCredentialFixture(): PlainAccountPasswordCredentialV1 {
  return {
    v: 1,
    kind: 'plain_password_hash',
    hash: {
      v: 1,
      algorithm: 'scrypt',
      parameters: { n: 16384, r: 8, p: 5, keyLength: 32 },
      salt: 'AwMDAwMDAwMDAwMDAwMDAw',
      digest: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
    },
  };
}

function plainEnrollmentRequestDigest(targetCredential: PlainAccountPasswordCredentialV1): string {
  return createPasswordCredentialMutationDigestV1({
    v: 1,
    action: 'connect',
    accountId: 'account-1',
    expectedCredentialRevision: null,
    normalizedNativeEmail: 'person@example.test',
    newCredentialDigest: createPasswordCredentialTargetDigestV1(targetCredential),
  });
}

function registerPlainEnrollmentExternalAuth(
  app: FastifyInstance,
  targetCredential: PlainAccountPasswordCredentialV1,
  onPreparation?: (body: unknown) => void,
): void {
  app.get('/v1/account/security', async () => ({
    v: 1,
    encryptionMode: 'plain',
    nativeEmail: null,
    password: { status: 'not_enrolled', revision: null },
  }));
  app.get('/v1/account/profile', async () => ({
    id: 'account-1',
    linkedProviders: [{
      id: 'github',
      login: 'person',
      displayName: 'Person',
      avatarUrl: null,
      profileUrl: null,
      showOnProfile: false,
    }],
  }));
  app.post('/v1/auth/entry', async (request) => {
    expect(request.headers.authorization).toBe('Bearer interactive');
    expect(request.body).toEqual({ v: 1, scope: { kind: 'home' } });
    return {
      v: 1,
      state: 'ready',
      scope: { kind: 'home' },
      autoRedirect: null,
      actions: [{
        kind: 'authenticate',
        methodId: 'github',
        action: 'login',
        mode: 'keyless',
        origin: 'home',
        presentation: { displayName: 'GitHub' },
      }],
    };
  });
  app.post('/v1/auth/password/mutation/challenge', async (request) => {
    onPreparation?.(request.body);
    return { targetCredential };
  });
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
      HAPPIER_SERVER_URL: 'http://account.test',
      HAPPIER_PUBLIC_SERVER_URL: 'http://account.test',
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_WEBAPP_URL: 'http://account.test',
      HAPPIER_TOKEN: undefined,
      HAPPIER_ACCOUNT_SETTINGS_MODE: 'never',
      HAPPIER_ACTIONS_SETTINGS_V1: undefined,
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: {},
      capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    externalAuthBoundary.openBrowser.mockReset();
    externalAuthBoundary.openBrowser.mockResolvedValue(true);
    externalAuthBoundary.capture.mockReset();
    externalAuthBoundary.capture.mockImplementation(async (options: {
      resolveAuthorizationUrl(callbackOrigin: string): Promise<string>;
      openAuthorizationUrl(url: string): Promise<void>;
    }) => {
      const url = await options.resolveAuthorizationUrl('http://127.0.0.1:32109');
      await options.openAuthorizationUrl(url);
      return { flow: 'auth', mode: 'keyless', purpose: 'account_password_enrollment', pending: 'pending-1' };
    });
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

  it.each(['supported', 'unsupported', 'disabled', 'revoked'] as const)(
    'demands only the HTTP reads needed for shared Account security admission (%s)', async scenario => {
    env.patch({ HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' });
    // Each row exercises the first invocation against its own Home.
    const runtimeOrigin = `http://${scenario}.runtime.account.test`;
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
      if (scenario === 'disabled' || scenario === 'revoked') {
        expect(envelope).toMatchObject({ ok: false, error: { code: scenario === 'disabled' ? 'action_disabled' : 'not_authenticated' } });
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
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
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
      const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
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

  it('refuses Account security mutations for API-token callers with present_user_required and no effects', async () => {
    const app = fastify();
    let hits = 0;
    app.post('/v1/account/password/change', async () => {
      hits += 1;
      return { v: 1, status: 'updated' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      const tokenId = '12345678-1234-4234-8234-123456789abc';
      env.patch({ HAPPIER_TOKEN: `hap_v1_${tokenId}_${'A'.repeat(43)}` });
      await handleAuthCommand([
        'password',
        'change',
        '--current-password',
        'fifteen characters here',
        '--new-password',
        'sixteen characters here!',
        '--yes',
        '--json',
      ]);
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

  it('requests first-enrollment mailbox verification at the selected Home through the existing interactive fixture', async () => {
    const app = fastify();
    app.post('/v1/account/password/enroll/email/request', async (request) => {
      expect(request.headers.authorization).toBe('Bearer interactive');
      expect(request.body).toEqual({ v: 1, email: 'Person@Example.Test' });
      return { v: 1, status: 'verification_sent' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthCommand([
        'password', 'enroll-email-request', '--email', 'Person@Example.Test', '--json',
      ]);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: true,
        kind: 'auth_password_enroll_email_request',
        data: { status: 'verification_sent' },
      });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    { entry: 'paired terminal', args: ['password', 'enroll'], pairing: 'paired-terminal' },
    { entry: 'paired terminal', args: ['password', 'enroll-email-request'], pairing: 'paired-terminal' },
    { entry: 'paired terminal', args: ['email', 'connect'], pairing: 'paired-terminal' },
    { entry: 'direct recovery-key CLI', args: ['password', 'enroll'], method: 'key_challenge' },
    { entry: 'direct password CLI', args: ['password', 'enroll-email-request'], method: 'email_password' },
  ])('hands $entry enrollment to the App ($args)', async ({ args, method, pairing }) => {
    const app = fastify();
    let enrollmentRequests = 0;
    app.addHook('onRequest', async request => {
      if (request.url.startsWith('/v1/account/password/')) enrollmentRequests += 1;
    });
    app.post('/v1/account/password/enroll/email/request', async () => ({ v: 1, status: 'verification_sent' }));
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      // Reproduce the signed shape at the persisted-credential boundary:
      // direct native producers carry method evidence and no pairing request.
      const token = storedSignInFixture(method ? {
        v: 2, kind: 'terminal', authority: 'account_automation', evidence: [{ kind: 'home_method', methodId: method }],
      } : { v: 1, kind: 'terminal', authority: 'account_automation' }, pairing);
      await writeCredentialsTokenOnly({ token });
      await handleAuthCommand([...args, '--email', 'person@example.test', '--json']);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        error: { code: 'present_user_required', message: expect.stringMatching(/happier app/i) },
      });
      expect(enrollmentRequests).toBe(0);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    ['password', 'change', '--current-password', 'fixture current password', '--new-password', 'fixture replacement password'],
    ['password', 'remove', '--current-password', 'fixture current password'],
    ['email', 'change-request', '--email', 'replacement@example.test'],
    ['email', 'change-complete', '--verification-token', 'V'.repeat(43)],
  ].map(args => ({ args })))('hands terminal Account security changes to the App ($args)', async ({ args }) => {
    const app = fastify();
    const homeRequests: string[] = [];
    app.addHook('onRequest', async request => { homeRequests.push(request.url); });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: storedSignInFixture({
        v: 2, kind: 'terminal', authority: 'account_automation',
        evidence: [{ kind: 'home_method', methodId: 'email_password' }],
      }) });
      await handleAuthCommand([...args, ...(args[1] === 'change-complete' ? [] : ['--yes']), '--json']);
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
    { args: ['password', 'change'], secrets: { newPassword: 'fixture replacement password' } },
    { args: ['email', 'connect'], secrets: { password: 'fixture new password' } },
    { args: ['email', 'change-complete'], secrets: { verificationToken: 'V'.repeat(43) } },
  ])('returns the terminal App handoff with stdin unread ($args)', async ({ args, secrets }) => {
    const app = fastify();
    const homeRequests: string[] = [];
    app.addHook('onRequest', async request => { homeRequests.push(request.url); });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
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

  it('sends an admitted email-change verification token directly to the selected Home', async () => {
    const app = fastify();
    const verificationToken = 'V'.repeat(43);
    app.post('/v1/account/email/change', async request => {
      expect(request.headers.authorization).toBe('Bearer interactive');
      expect(request.body).toEqual({ v: 1, verificationToken });
      return { v: 1, status: 'updated' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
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

  it('refuses obsolete Account-kind CLI sign-in before enrollment HTTP', async () => {
    const app = fastify();
    let enrollmentRequests = 0;
    app.addHook('onRequest', async () => { enrollmentRequests += 1; });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: unboundAccountSignIn });
      await expect(readStoredCredentials()).rejects.toMatchObject({ code: 'cli_relogin_required' });
      await handleAuthCommand(['password', 'enroll-email-request', '--email', 'person@example.test', '--json']);
      expect(enrollmentRequests).toBe(0);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        kind: 'auth_password_enroll_email_request',
        error: { code: 'cli_relogin_required', message: expect.stringContaining('happier auth login') },
      });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('carries mailbox verification into Plain enrollment with external reauthentication through the existing interactive fixture', async () => {
    const app = fastify();
    const verificationToken = 'V'.repeat(43);
    const targetCredential: PlainAccountPasswordCredentialV1 = {
      v: 1,
      kind: 'plain_password_hash',
      hash: {
        v: 1,
        algorithm: 'scrypt',
        parameters: { n: 16384, r: 8, p: 5, keyLength: 32 },
        salt: 'AwMDAwMDAwMDAwMDAwMDAw',
        digest: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
      },
    };
    const requestDigest = plainEnrollmentRequestDigest(targetCredential);
    let preparedBody: unknown;
    const proofQuery: Record<string, unknown> = {};
    let finalBody: unknown;
    registerPlainEnrollmentExternalAuth(app, targetCredential, (body) => { preparedBody = body; });
    app.get('/v1/auth/external/github/params', async (request) => {
      Object.assign(proofQuery, request.query);
      expect(request.headers.authorization).toBe('Bearer interactive');
      expect(request.headers.origin).toBe('http://127.0.0.1:32109');
      return { url: 'https://github.example/authorize' };
    });
    app.post('/v1/account/password/enroll', async (request) => {
      finalBody = request.body;
      return { v: 1, status: 'enrolled' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthCommand([
        'password', 'enroll', '--email', 'Person@Example.Test',
        '--password', 'new enrollment password', '--verification-token', verificationToken,
        '--yes', '--json',
      ]);
      expect(JSON.parse(output.text())).toMatchObject({ ok: true, data: { status: 'enrolled' } });
      expect(preparedBody).toEqual({
        v: 1,
        action: 'connect',
        expectedCredentialRevision: null,
        normalizedNativeEmail: 'person@example.test',
        newPlainPassword: 'new enrollment password',
      });
      expect(finalBody).toEqual({
        v: 1,
        kind: 'plain',
        email: 'person@example.test',
        targetCredential,
        verificationToken,
        reauthentication: {
          provider: 'github',
          pending: 'pending-1',
          proof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        },
      });
      expect(proofQuery).toMatchObject({
        mode: 'keyless',
        purpose: 'account_password_enrollment',
        requestDigest,
        proofHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      const submittedProof = (finalBody as { reauthentication: { proof: string } }).reauthentication.proof;
      expect(proofQuery.proofHash).toBe(createHash('sha256').update(submittedProof, 'utf8').digest('hex'));
      expect(externalAuthBoundary.openBrowser).toHaveBeenCalledWith('https://github.example/authorize');
      expect(JSON.stringify(finalBody)).not.toContain('new enrollment password');
      expect(output.text()).not.toContain(verificationToken);
      expect(output.text()).not.toContain('new enrollment password');
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  }, 120_000);

  it('uses the Home Account mode rather than local credential shape for password enrollment', async () => {
    const app = fastify();
    let preparations = 0;
    app.get('/v1/account/security', async () => ({
      v: 1,
      encryptionMode: 'e2ee',
      nativeEmail: null,
      password: { status: 'not_enrolled', revision: null },
    }));
    app.post('/v1/auth/password/mutation/challenge', async () => {
      preparations += 1;
      return { targetCredential: plainCredentialFixture() };
    });
    app.get('/v1/account/profile', async () => ({ id: 'account-one', linkedProviders: [] }));
    app.post('/v1/auth/entry', async () => ({
      v: 1,
      state: 'ready',
      scope: { kind: 'home' },
      autoRedirect: null,
      actions: [],
    }));
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthCommand([
        'password', 'enroll', '--email', 'person@example.test',
        '--password', 'new enrollment password', '--yes', '--json',
      ]);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        error: { code: 'invalid_arguments' },
      });
      expect(preparations).toBe(0);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each(['change', 'remove'] as const)(
    'uses the Home Account mode rather than token-only local credentials for password %s',
    async (operation) => {
      const app = fastify();
      let preparations = 0;
      let mutations = 0;
      app.get('/v1/account/security', async () => ({
        v: 1,
        encryptionMode: 'e2ee',
        nativeEmail: 'person@example.test',
        password: { status: 'enrolled', revision: 3 },
      }));
      app.post('/v1/auth/password/mutation/challenge', async () => {
        preparations += 1;
        return { error: 'invalid_request' };
      });
      app.post(`/v1/account/password/${operation}`, async () => {
        mutations += 1;
        return { v: 1, status: operation === 'change' ? 'updated' : 'removed' };
      });
      const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
      const output = captureConsoleText();
      try {
        await writeCredentialsTokenOnly({ token: 'interactive' });
        await handleAuthCommand([
          'password', operation,
          ...(operation === 'change'
            ? ['--current-password', 'current password long', '--new-password', 'replacement password long']
            : ['--current-password', 'current password long']),
          '--yes', '--json',
        ]);
        expect(JSON.parse(output.text())).toMatchObject({
          ok: false,
          error: { code: 'invalid_arguments' },
        });
        expect(preparations).toBe(0);
        expect(mutations).toBe(0);
      } finally {
        output.restore();
        restore();
        await app.close();
      }
    },
    300_000,
  );

  it('rejects a mismatched Plain enrollment callback before the final mutation', async () => {
    const app = fastify();
    let finalMutations = 0;
    const targetCredential: PlainAccountPasswordCredentialV1 = {
      v: 1,
      kind: 'plain_password_hash',
      hash: {
        v: 1,
        algorithm: 'scrypt',
        parameters: { n: 16384, r: 8, p: 5, keyLength: 32 },
        salt: 'AwMDAwMDAwMDAwMDAwMDAw',
        digest: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
      },
    };
    registerPlainEnrollmentExternalAuth(app, targetCredential);
    externalAuthBoundary.capture.mockResolvedValueOnce({
      flow: 'auth', mode: 'keyless', purpose: 'account_encryption_first_key', pending: 'pending-1',
    });
    app.get('/v1/auth/external/github/params', async () => ({ url: 'https://github.example/authorize' }));
    app.post('/v1/account/password/enroll', async () => {
      finalMutations += 1;
      return { v: 1, status: 'enrolled' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthCommand([
        'password', 'enroll', '--email', 'person@example.test',
        '--password', 'new enrollment password',
        '--yes', '--json',
      ]);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        error: { code: 'reauthentication_required' },
      });
      expect(finalMutations).toBe(0);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  }, 120_000);

  it('sends the direct enrollment proof to the verified certificate gateway while Account traffic uses Iroh', async () => {
    const app = fastify();
    const [serverIdentity, clientIdentity] = await Promise.all([
      createEphemeralTlsServerFixture(),
      createEphemeralTlsServerFixture({ usage: 'client' }),
    ]);
    const [key, cert, ca, serverCa, leaf] = await Promise.all([
      readFile(serverIdentity.privateKeyPath),
      readFile(serverIdentity.leafCertificatePath),
      readFile(clientIdentity.caCertificatePath),
      readFile(serverIdentity.caCertificatePath, 'utf8'),
      readFile(clientIdentity.leafCertificatePath),
    ]);
    const expectedFingerprint = new X509Certificate(leaf).fingerprint256;
    const gateway = fastify({ https: { key, cert, ca, requestCert: true, rejectUnauthorized: true }, forceCloseConnections: true });
    gateway.get('/v1/features', async (request) => {
      expect(request.headers.authorization).toBeUndefined();
      return { features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } } };
    });
    const targetCredential = plainCredentialFixture();
    const requestDigest = plainEnrollmentRequestDigest(targetCredential);
    let mtlsBody: unknown;
    let finalBody: unknown;
    let ordinaryProofRequests = 0;
    app.get('/v1/account/security', async () => ({
      v: 1,
      encryptionMode: 'plain',
      nativeEmail: null,
      password: { status: 'not_enrolled', revision: null },
    }));
    app.get('/v1/account/profile', async () => ({
      id: 'account-1',
      linkedProviders: [{
        id: 'mtls', login: 'person@example.test', displayName: 'Person', avatarUrl: null,
        profileUrl: null, showOnProfile: false,
      }],
    }));
    app.post('/v1/auth/entry', async () => ({
      v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
      actions: [{
        kind: 'authenticate', methodId: 'mtls', action: 'login', mode: 'keyless', origin: 'home',
        presentation: { displayName: 'Client certificate' },
      }],
    }));
    app.post('/v1/auth/password/mutation/challenge', async () => ({ targetCredential }));
    app.post('/v1/auth/mtls', async () => {
      ordinaryProofRequests += 1;
      return { success: true, pending: 'wrong-carrier' };
    });
    gateway.post('/v1/auth/mtls', async (request) => {
      const peer = request.raw.socket;
      expect(peer instanceof TLSSocket && peer.getPeerCertificate().fingerprint256).toBe(expectedFingerprint);
      mtlsBody = request.body;
      return { success: true, pending: 'mtls-pending-1' };
    });
    app.post('/v1/account/password/enroll', async (request) => {
      finalBody = request.body;
      return { v: 1, status: 'enrolled' };
    });
    const ordinaryOrigin = 'http://account.test';
    const restore = installAxiosFastifyAdapter({ app, origin: ordinaryOrigin });
    let release: (() => void) | undefined;
    const originalCAs = getCACertificates('default');
    const output = captureConsoleText();
    try {
      const gatewayUrl = await gateway.listen({ host: '127.0.0.1', port: 0 });
      setDefaultCACertificates([...originalCAs, serverCa]);
      env.patch({
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });
      reloadConfiguration();
      const profile = await addServerProfile({
        name: 'Certificate Home',
        serverUrl: gatewayUrl,
        webappUrl: gatewayUrl,
        use: true,
        clientCertificate: {
          origin: gatewayUrl,
          certificatePath: clientIdentity.leafCertificatePath,
          keyPath: clientIdentity.privateKeyPath,
        },
      });
      reloadConfiguration();
      release = publishServerHttpRuntimeOrigin(ordinaryOrigin, 'iroh', undefined, undefined, profile.id);
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthCommand([
        'password', 'enroll', '--email', 'person@example.test',
        '--password', 'new enrollment password', '--yes', '--json',
      ]);
      expect(ordinaryProofRequests).toBe(0);
      expect(JSON.parse(output.text())).toMatchObject({ ok: true, data: { status: 'enrolled' } });
      expect(mtlsBody).toMatchObject({
        purpose: 'account_password_enrollment',
        requestDigest,
        proofHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      expect(finalBody).toMatchObject({
        kind: 'plain', targetCredential,
        reauthentication: {
          provider: 'mtls', pending: 'mtls-pending-1', proof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        },
      });
      expect(externalAuthBoundary.capture).not.toHaveBeenCalled();
    } finally {
      output.restore();
      setDefaultCACertificates(originalCAs);
      release?.();
      restore();
      await Promise.all([app.close(), gateway.close(), serverIdentity.cleanup(), clientIdentity.cleanup()]);
    }
  }, 120_000);

  it('cancels the in-process OAuth enrollment ceremony without a final mutation', async () => {
    const app = fastify();
    let finalMutations = 0;
    registerPlainEnrollmentExternalAuth(app, plainCredentialFixture());
    app.get('/v1/auth/external/github/params', async () => ({ url: 'https://github.example/authorize' }));
    app.post('/v1/account/password/enroll', async () => {
      finalMutations += 1;
      return { v: 1, status: 'enrolled' };
    });
    externalAuthBoundary.capture.mockRejectedValueOnce(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthCommand([
        'password', 'enroll', '--email', 'person@example.test',
        '--password', 'new enrollment password', '--yes', '--json',
      ]);
      expect(JSON.parse(output.text())).toMatchObject({ ok: false, error: { code: 'cancelled' } });
      expect(finalMutations).toBe(0);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  }, 120_000);

  it.each([
    { input: 'surrounding spaces', newPassword: '  replacement password with spaces  ' },
    { input: 'a leading hyphen', newPassword: '--replacement password with spaces  ' },
  ])('preserves exact stdin password bytes with $input', async ({ newPassword }) => {
    const app = fastify();
    const currentPassword = '  current password with spaces  ';
    app.get('/v1/account/security', async () => ({
      v: 1,
      encryptionMode: 'plain',
      nativeEmail: 'person@example.test',
      password: { status: 'enrolled', revision: 4 },
    }));
    app.post('/v1/account/password/change', async (request) => {
      expect(request.headers.authorization).toBe('Bearer interactive');
      expect(request.body).toMatchObject({
        v: 1,
        kind: 'plain',
        expectedCredentialRevision: 4,
        currentPassword,
        newPassword,
      });
      return { v: 1, status: 'updated' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    const input = Readable.from([JSON.stringify({ v: 1, secrets: { currentPassword, newPassword } })]);
    const readStdin = vi.spyOn(process.stdin, Symbol.asyncIterator).mockImplementation(() => input[Symbol.asyncIterator]());
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthCommand(['password', 'change', '--yes', '--json', '--secrets-json-stdin']);
      expect(JSON.parse(output.text())).toMatchObject({ ok: true, data: { status: 'updated' } });
      expect(output.text()).not.toContain(currentPassword);
      expect(output.text()).not.toContain(newPassword);
    } finally {
      readStdin.mockRestore();
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each(['stored', 'stdin', 'prompt'] as const)('changes an E2EE password with a %s recovery key without rotating it', async (source) => {
    env.patch({ HAPPIER_PUBLIC_SERVER_URL: 'https://public.account.test', HAPPIER_LOCAL_SERVER_URL: 'http://account.test' });
    reloadConfiguration();
    const app = fastify();
    const secret = new Uint8Array(32).fill(source === 'stdin' ? 0xf8 : 17);
    let preparedEnvelope: unknown;
    app.get('/v1/account/security', async () => ({
      v: 1,
      encryptionMode: 'e2ee',
      nativeEmail: 'person@example.test',
      password: { status: 'enrolled', revision: 4 },
    }));
    app.get('/v1/account/profile', async () => ({ id: 'account-1' }));
    app.post('/v1/auth/password/mutation/challenge', async (request) => {
      const body = request.body as {
        action: 'change'; expectedCredentialRevision: number; normalizedNativeEmail: string;
        newE2eePassword: { envelope: E2eeAccountPasswordCredentialV1['envelope'] };
      };
      preparedEnvelope = body.newE2eePassword.envelope;
      const targetCredential: E2eeAccountPasswordCredentialV1 = {
        v: 1,
        kind: 'e2ee_password_envelope',
        envelope: body.newE2eePassword.envelope,
        authVerifier: {
          v: 1,
          hash: {
            v: 1,
            algorithm: 'scrypt',
            parameters: { n: 16384, r: 8, p: 5, keyLength: 32 },
            salt: 'AwMDAwMDAwMDAwMDAwMDAw',
            digest: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
          },
        },
      };
      return {
        targetCredential,
        challenge: {
          v: 1,
          challengeId: 'challenge-change',
          nonce: 'nonce',
          issuedAt: '2026-09-08T00:00:00.000Z',
          expiresAt: '2026-09-08T00:05:00.000Z',
          audience: { origin: 'https://public.account.test', serverIdentityId: 'srv_home' },
          expectedAccountId: 'account-1',
          operationKind: 'password_credential_mutation_v1',
          operationDigest: createPasswordCredentialMutationDigestV1({
            v: 1,
            action: body.action,
            accountId: 'account-1',
            expectedCredentialRevision: body.expectedCredentialRevision,
            normalizedNativeEmail: body.normalizedNativeEmail,
            newCredentialDigest: createPasswordCredentialTargetDigestV1(targetCredential),
          }),
        },
      };
    });
    app.post('/v1/account/password/change', async (request) => {
      const body = request.body as Record<string, unknown>;
      expect(body).toMatchObject({ kind: 'e2ee', action: 'change', expectedCredentialRevision: 4 });
      expect((body.targetCredential as { envelope: unknown }).envelope).toEqual(preparedEnvelope);
      expect(JSON.stringify(body)).not.toContain('replacement password');
      return { v: 1, status: 'updated' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      if (source === 'stored') await writeCredentialsLegacy({ token: 'interactive', secret });
      else {
        const machineKey = resolveAccountContentSecretKey({ type: 'legacy', secret });
        await writeCredentialsDataKey({ token: 'interactive', publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey, machineKey });
      }
      const args = ['password', 'change', '--new-password', 'replacement password long', '--yes'];
      const key = Buffer.from(secret).toString('base64url');
      const original = await readStoredCredentials();
      if (source === 'prompt') {
        promptRecoveryKey.mockResolvedValueOnce(key);
        await handleAuthCommand(args);
        expect(JSON.parse(output.text())).toMatchObject({ status: 'updated' });
      } else {
        const expanded = source === 'stored' ? [...args, '--json'] : await expandAuthSecretsFromStdin(
          [...args, '--json', '--recovery-key-stdin'], Readable.from([key + '\n']),
        );
        await handleAuthCommand(expanded);
        expect(JSON.parse(output.text())).toMatchObject({ ok: true, data: { status: 'updated' } });
      }
      expect(output.text()).not.toContain('replacement password long');
      expect(output.text()).not.toContain(key);
      expect(await readStoredCredentials()).toEqual(original);
    } finally {
      secret.fill(0);
      output.restore();
      restore();
      await app.close();
    }
  }, 240_000);

  it('enrolls an E2EE password through the canonical connect preparation and Action input', async () => {
    const app = fastify();
    const secret = new Uint8Array(32).fill(23);
    let preparedEnvelope: unknown;
    app.get('/v1/account/security', async () => ({
      v: 1,
      encryptionMode: 'e2ee',
      nativeEmail: null,
      password: { status: 'not_enrolled', revision: null },
    }));
    app.get('/v1/account/profile', async () => ({ id: 'account-1' }));
    app.post('/v1/auth/password/mutation/challenge', async (request) => {
      const body = request.body as {
        action: 'connect'; normalizedNativeEmail: string;
        newE2eePassword: { envelope: E2eeAccountPasswordCredentialV1['envelope'] };
      };
      expect(body.action).toBe('connect');
      expect(body.normalizedNativeEmail).toBe('person@example.test');
      preparedEnvelope = body.newE2eePassword.envelope;
      const targetCredential: E2eeAccountPasswordCredentialV1 = {
        v: 1,
        kind: 'e2ee_password_envelope',
        envelope: body.newE2eePassword.envelope,
        authVerifier: {
          v: 1,
          hash: {
            v: 1,
            algorithm: 'scrypt',
            parameters: { n: 16384, r: 8, p: 5, keyLength: 32 },
            salt: 'AwMDAwMDAwMDAwMDAwMDAw',
            digest: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
          },
        },
      };
      return {
        targetCredential,
        challenge: {
          v: 1,
          challengeId: 'challenge-connect',
          nonce: 'nonce',
          issuedAt: '2026-09-08T00:00:00.000Z',
          expiresAt: '2026-09-08T00:05:00.000Z',
          audience: { origin: 'http://account.test', serverIdentityId: 'srv_home' },
          expectedAccountId: 'account-1',
          operationKind: 'password_credential_mutation_v1',
          operationDigest: createPasswordCredentialMutationDigestV1({
            v: 1,
            action: 'connect',
            accountId: 'account-1',
            expectedCredentialRevision: null,
            normalizedNativeEmail: body.normalizedNativeEmail,
            newCredentialDigest: createPasswordCredentialTargetDigestV1(targetCredential),
          }),
        },
      };
    });
    const verificationToken = 'V'.repeat(43);
    app.post('/v1/account/password/enroll', async (request) => {
      const body = request.body as Record<string, unknown>;
      expect(body).toMatchObject({ kind: 'e2ee', email: 'person@example.test', verificationToken });
      expect((body.targetCredential as { envelope: unknown }).envelope).toEqual(preparedEnvelope);
      expect(JSON.stringify(body)).not.toContain('new enrollment password');
      return { v: 1, status: 'enrolled' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsLegacy({ token: 'interactive', secret });
      await handleAuthCommand([
        'email', 'connect', '--email', 'Person@Example.Test',
        '--password', 'new enrollment password', '--verification-token', verificationToken,
        '--yes', '--json',
      ]);
      expect(JSON.parse(output.text())).toMatchObject({ ok: true, data: { status: 'enrolled' } });
      expect(output.text()).not.toContain('new enrollment password');
      expect(output.text()).not.toContain(verificationToken);
    } finally {
      secret.fill(0);
      output.restore();
      restore();
      await app.close();
    }
  }, 240_000);

  it('removes an E2EE password wrapper through the canonical signed challenge', async () => {
    const app = fastify();
    const secret = new Uint8Array(32).fill(31);
    app.get('/v1/account/security', async () => ({
      v: 1,
      encryptionMode: 'e2ee',
      nativeEmail: 'person@example.test',
      password: { status: 'enrolled', revision: 9 },
    }));
    app.get('/v1/account/profile', async () => ({ id: 'account-1' }));
    app.post('/v1/auth/password/mutation/challenge', async (request) => {
      expect(request.body).toMatchObject({
        action: 'remove', expectedCredentialRevision: 9, normalizedNativeEmail: 'person@example.test',
      });
      return {
        challenge: {
          v: 1,
          challengeId: 'challenge-remove',
          nonce: 'nonce',
          issuedAt: '2026-09-08T00:00:00.000Z',
          expiresAt: '2026-09-08T00:05:00.000Z',
          audience: { origin: 'http://account.test', serverIdentityId: 'srv_home' },
          expectedAccountId: 'account-1',
          operationKind: 'password_credential_mutation_v1',
          operationDigest: createPasswordCredentialMutationDigestV1({
            v: 1,
            action: 'remove',
            accountId: 'account-1',
            expectedCredentialRevision: 9,
            normalizedNativeEmail: 'person@example.test',
            newCredentialDigest: null,
          }),
        },
      };
    });
    app.post('/v1/account/password/remove', async (request) => {
      expect(request.body).toMatchObject({ kind: 'e2ee', expectedCredentialRevision: 9 });
      expect(JSON.stringify(request.body)).not.toContain('secret');
      return { v: 1, status: 'removed' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsLegacy({ token: 'interactive', secret });
      await handleAuthCommand(['password', 'remove', '--yes', '--json']);
      expect(JSON.parse(output.text())).toMatchObject({ ok: true, data: { status: 'removed' } });
    } finally {
      secret.fill(0);
      output.restore();
      restore();
      await app.close();
    }
  }, 120_000);

  it('reports pre-dispatch cancellation as typed cancellation with no server effects', async () => {
    const app = fastify();
    let hits = 0;
    app.all('*', async () => {
      hits += 1;
      return { error: 'invalid_request' };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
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

  it.each([
    { proof: 'a missing enrollment mailbox proof', homeError: 'reauthentication_required', proofArgs: [] },
    { proof: 'a rejected enrollment mailbox bearer', homeError: 'invalid_token', proofArgs: ['--verification-token', 'W'.repeat(43)] },
  ])('projects $proof as the Home typed failure $homeError', async ({ homeError, proofArgs }) => {
    const app = fastify();
    const targetCredential = plainCredentialFixture();
    registerPlainEnrollmentExternalAuth(app, targetCredential);
    app.get('/v1/auth/external/github/params', async () => ({ url: 'https://github.example/authorize' }));
    app.post('/v1/account/password/enroll', async (_request, reply) => {
      return await reply.code(401).send({ error: homeError });
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthCommand([
        'password', 'enroll', '--email', 'person@example.test',
        '--password', 'new enrollment password', ...proofArgs,
        '--yes', '--json',
      ]);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        error: { code: homeError },
      });
      expect(output.text()).not.toContain('W'.repeat(43));
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('reaches the Home recovery challenge with a valid leading-hyphen key from JSON stdin', async () => {
    const app = fastify();
    app.post('/v1/auth/challenge', async (_request, reply) => reply.code(503).send({ error: 'unavailable' }));
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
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
        error: { code: 'authentication_failed', phase: 'challenge_redemption' },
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

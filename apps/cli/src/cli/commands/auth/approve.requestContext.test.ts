import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import {
  openTerminalProvisioningV3Response,
  parseTerminalConnectLinkV4Parameters,
  sealTerminalProvisioningV3TokenOnlyPayload,
} from '@happier-dev/protocol';
import {
  computeHomeQrBindingProofV2,
  createHomeQrReverseInviteV2,
  openHomeQrProvisioningResponseV2,
  deriveHomeQrRendezvousVerifierV2,
  encodeHomeQrInviteV2Payload,
} from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy,
  openAccountScopedBlobCiphertext,
  resolveAccountContentSecretKey,
  sealAccountScopedBlobCiphertext,
} from '@happier-dev/protocol/crypto/accountScopedCipher';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';

const terminal = vi.hoisted(() => ({ answer: '', question: '' }));
vi.mock('node:readline', async (importOriginal) => {
  const { EventEmitter } = await import('node:events');
  return {
    ...(await importOriginal<typeof import('node:readline')>()),
    createInterface: () => Object.assign(new EventEmitter(), {
      question: (prompt: string, resolve: (answer: string) => void) => {
        terminal.question = prompt;
        resolve(terminal.answer);
      },
      close() {},
    }),
  };
});

describe('auth approve request pairing context', () => {
  const ttyInput = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const ttyOutput = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
  const envKeys = [
    'HAPPIER_HOME_DIR',
    'HAPPIER_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_HOME_CARRIER_POLICY',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_AUTH_METHOD',
    'HAPPIER_AUTH_POLL_INTERVAL_MS',
    'HAPPIER_NO_BROWSER_OPEN',
    'HAPPIER_TAILSCALE_AUTO_PUBLIC_URL',
  ] as const;

  let localHomeDir = '';
  let envScope = createEnvKeyScope(envKeys);

  beforeEach(async () => {
    envScope = createEnvKeyScope(envKeys);
    localHomeDir = await createTempDir('happier-cli-auth-approve-');
  });

  afterEach(async () => {
    envScope.restore();
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (ttyInput) Object.defineProperty(process.stdin, 'isTTY', ttyInput);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
    if (ttyOutput) Object.defineProperty(process.stderr, 'isTTY', ttyOutput);
    else Reflect.deleteProperty(process.stderr, 'isTTY');
    await removeTempDir(localHomeDir);
  });

  it('cancels a pending approval stdin read', async () => {
    const input = new PassThrough();
    const caller = new AbortController();
    const { handleAuthApprove } = await import('./approve');
    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin);
    input.write('{');
    const outcome = handleAuthApprove([
      '--json', '--request-json-stdin', '--home-target-from-request-json', '--check-approval-account',
    ], caller.signal).then(
      () => 'completed',
      (error: unknown) => error,
    );
    try {
      await vi.waitFor(() => expect(input.readableLength).toBe(0));
      caller.abort();
      await expect(Promise.race([outcome, setImmediate('still reading stdin')])).resolves.toMatchObject({ name: 'AbortError' });
    } finally {
      input.destroy();
      stdin.mockRestore();
      await outcome;
    }
  });

  function buildRequestEnvelope() {
    const terminalKeypair = tweetnacl.box.keyPair();
    const pairingSecret = new Uint8Array(32).fill(11);
    const createdAtMs = Date.now() - 60_000;
    const expiresAtMs = Date.now() + 3_600_000;
    const envelope = {
      publicKey: Buffer.from(terminalKeypair.publicKey).toString('base64'),
      publicKeyB64Url: Buffer.from(terminalKeypair.publicKey).toString('base64url'),
      claimSecret: Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'),
      pairing: {
        secretB64Url: Buffer.from(pairingSecret).toString('base64url'),
        createdAtMs,
        expiresAtMs,
      },
      supportsTokenOnly: true,
    };
    return { terminalKeypair, pairingSecret, createdAtMs, expiresAtMs, envelope };
  }

  it.each([
    'status', 'approve', 'other CLI directory', 'other port', 'other origin', 'other Home at the same origin',
  ] as const)('scopes a browser-paired credential for %s after URL selection', async (scenario) => {
    const app = fastify({ logger: false });
    const remoteCliDir = scenario === 'other CLI directory' ? await createTempDir('happier-cli-unpaired-') : null;
    const { envelope } = buildRequestEnvelope();
    const envelopePath = join(localHomeDir, 'remote-auth-request.json');
    await writeFile(envelopePath, JSON.stringify(envelope));
    const token = 'browser-paired-fixture-token';
    let advertisedHomeId = 'srv_browser_paired_home';
    let authenticatedRequests = 0;
    let approvals = 0;
    const consoleOutput = vi.spyOn(console, 'log').mockImplementation(() => {});
    app.addHook('onRequest', async (request, reply) => {
      if (request.headers.authorization === undefined) return;
      authenticatedRequests += 1;
      if (request.headers.authorization !== `Bearer ${token}`) await reply.code(401).send();
    });
    app.get('/v1/features', async () => ({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: advertisedHomeId } } }));
    app.get('/v1/features/authenticated', async () => ({
      features: {},
      capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: home.homeServerIdentityId } },
      homeConnectionDescriptor: home,
    }));
    app.post('/v1/auth/request', async () => ({ state: 'requested' }));
    app.get('/v1/auth/request/status', async () => ({ status: 'authorized' }));
    app.post<{ Body: { publicKey: string } }>('/v1/auth/request/claim', async (request) => {
      const link = consoleOutput.mock.calls.flat().find((value): value is string =>
        typeof value === 'string' && value.startsWith(`${origin}/terminal/connect#`));
      if (!link) throw new Error('Expected the browser pairing link');
      const parameters = new URLSearchParams(new URL(link).hash.slice(1));
      const pairing = parseTerminalConnectLinkV4Parameters(parameters)?.pairing ?? {
        secretB64Url: parameters.get('pairingSecret') ?? '',
        createdAtMs: Number(parameters.get('createdAt')),
        expiresAtMs: Number(parameters.get('expiresAt')),
      };
      const response = sealTerminalProvisioningV3TokenOnlyPayload({
        terminalEphemeralPublicKey: Buffer.from(request.body.publicKey, 'base64'),
        pairingSecret: Buffer.from(pairing.secretB64Url, 'base64url'),
        createdAtMs: pairing.createdAtMs,
        expiresAtMs: pairing.expiresAtMs,
        randomBytes: tweetnacl.randomBytes,
      });
      return { state: 'authorized', token, response: Buffer.from(response).toString('base64'),
        serverIdentityId: home.homeServerIdentityId };
    });
    app.get('/v1/account/profile', async () => ({ id: 'paired-account', username: 'paired-user' }));
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
    app.post('/v1/auth/response', async () => {
      approvals += 1;
      return { success: true };
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const home = {
      v: 1 as const, homeServerIdentityId: advertisedHomeId, canonicalServerUrl: origin,
      revision: 1, endpoints: [{ kind: 'https' as const, url: origin }],
    };

    try {
      envScope.patch({
        HAPPIER_HOME_DIR: localHomeDir, HAPPIER_SERVER_URL: origin,
        HAPPIER_PUBLIC_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_HOME_CARRIER_POLICY: 'standard_only', HAPPIER_AUTH_METHOD: 'web',
        HAPPIER_NO_BROWSER_OPEN: '1', HAPPIER_AUTH_POLL_INTERVAL_MS: '1', HAPPIER_TAILSCALE_AUTO_PUBLIC_URL: '0',
      });
      vi.resetModules();
      const runtime = await import('@/configuration');
      const { applyServerSelectionFromArgs } = await import('@/server/serverSelection');
      const { doAuth } = await import('@/ui/auth');
      const { handleAuthCommand } = await import('../auth');
      const { handleAuthApprove } = await import('./approve');
      await applyServerSelectionFromArgs(['--server-url', origin, '--persist']);
      await expect(doAuth()).resolves.toMatchObject({ token });
      envScope.patch({ HAPPIER_ACTIVE_SERVER_ID: undefined });
      runtime.reloadConfiguration();
      const pairedProfileId = runtime.configuration.activeServerId;
      if (remoteCliDir) {
        envScope.patch({ HAPPIER_HOME_DIR: remoteCliDir });
        runtime.reloadConfiguration();
      }
      if (scenario === 'other Home at the same origin') advertisedHomeId = 'srv_replacement_home';

      const selection = new URL(origin);
      if (scenario === 'other port') selection.port = selection.port === '1' ? '2' : '1';
      if (scenario === 'other origin') selection.hostname = 'localhost';
      const flags = ['--json', '--server-url', selection.href, '--persist'];
      const approvalFlags = [...flags, '--public-key', envelope.publicKey, '--request-json-file', envelopePath];
      const output = captureStdoutJsonOutput();
      const previousExitCode = process.exitCode;
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(process, 'exit').mockImplementation((code): never => { throw new Error(`process.exit:${code}`); });
      try {
        if (scenario === 'approve') {
          await handleAuthApprove(approvalFlags);
          expect(output.json()).toEqual({ success: true });
          expect(approvals).toBe(1);
          expect(runtime.configuration.activeServerId).toBe(pairedProfileId);
        } else {
          const before = authenticatedRequests;
          await handleAuthCommand(['status', ...flags]);
          if (scenario === 'status') {
            expect(output.json()).toMatchObject({
              ok: true, data: { serverId: pairedProfileId, credentialState: 'valid', authenticated: true },
            });
          } else {
            expect(output.json()).toMatchObject({ ok: false, error: { code: 'not_authenticated', credentialState: 'missing' } });
            await expect(handleAuthApprove(approvalFlags)).rejects.toThrow('process.exit:1');
            expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Not authenticated'));
            expect(authenticatedRequests).toBe(before);
            expect(approvals).toBe(0);
          }
        }
      } finally {
        process.exitCode = previousExitCode;
        output.restore();
      }
    } finally {
      await app.close();
      if (remoteCliDir) await removeTempDir(remoteCliDir);
    }
  });

  it.each([
    'interactive approval', 'fallback label', 'explicit confirmation', 'CX56 device link on stdin', 'CX56 present user refusal on stdin', 'keyless', 'rootless data-key',
    'other Account', 'wrong Home', 'decline', 'non-interactive',
    'invalid local invite', 'mismatched pair ID', 'mismatched expiry',
  ] as const)(
    'handles a requester-displayed app invite with %s',
    async (scenario) => {
      const origin = 'https://happier-auth.test';
      const home = {
        v: 1 as const, homeServerIdentityId: 'srv_fixture_home', canonicalServerUrl: origin,
        revision: 1, endpoints: [{ kind: 'https' as const, url: origin }],
      };
      const answeredHome = scenario === 'wrong Home' ? { ...home, homeServerIdentityId: 'srv_other_home' } : home;
      const reverse = await createHomeQrReverseInviteV2({
        recipientProfile: 'xwing-other',
        home,
        nowMs: Date.now(),
        ...(scenario === 'fallback label' ? {} : { requestedDeviceLabel: 'Fixture Browser' }),
      });
      const { invite, qrSecret, requesterPublicKey } = reverse;
      const link = scenario === 'invalid local invite'
        ? 'happier:///pair?v=2&payload=invalid'
        : `happier:///pair?v=2&payload=${encodeHomeQrInviteV2Payload(invite)}`;
      const expiresAt = new Date(invite.expiresAtMs).toISOString();
      const token = 'fixture-account-token';
      const secret = new Uint8Array(32).fill(9);
      const account = { type: 'legacy' as const, secret };
      const key = resolveAccountContentSecretKey(account);
      const contentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(tweetnacl.box.keyPair.fromSecretKey(key).publicKey);
      const payload = { title: 'Existing encrypted Account content' };
      const ciphertext = sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'account_settings', material: account, payload, randomBytes: tweetnacl.randomBytes,
      });
      let started = false;
      let openedContent: unknown;
      const posts: string[] = [];
      const requests: string[] = [];
      terminal.answer = scenario === 'decline' ? 'n' : 'yes';
      terminal.question = '';
      const interactive = ['interactive approval', 'fallback label', 'decline'].includes(scenario);
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: interactive });
      Object.defineProperty(process.stderr, 'isTTY', { configurable: true, value: interactive });
      envScope.patch({
        HAPPIER_HOME_DIR: localHomeDir, HAPPIER_SERVER_URL: origin,
        HAPPIER_PUBLIC_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin,
        HAPPIER_HOME_CARRIER_POLICY: 'standard_only',
      });
      vi.resetModules();
      const { writeCredentialsLegacy, writeCredentialsDataKey, writeCredentialsTokenOnly } = await import('@/persistence');
      const linkOnStdin = scenario.startsWith('CX56') || scenario === 'wrong Home' || scenario === 'other Account';
      if (scenario === 'keyless' || linkOnStdin) await writeCredentialsTokenOnly({ token });
      else if (scenario === 'rootless data-key') {
        await writeCredentialsDataKey({ token, machineKey: key, publicKey: tweetnacl.box.keyPair.fromSecretKey(key).publicKey });
      }
      else await writeCredentialsLegacy({ token, secret });
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
        const target = new URL(String(url));
        expect(target.origin).toBe(origin);
        requests.push(target.pathname);
        const authorization = new Headers(init?.headers).get('Authorization');
        if (target.pathname === '/v1/features') {
          expect(authorization).toBeNull();
          return Response.json({
            features: {},
            capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: answeredHome.homeServerIdentityId } },
          });
        }
        expect(authorization).toBe(`Bearer ${token}`);
        if (target.pathname === '/v1/features/authenticated') {
          return Response.json({
            features: { auth: { pairing: { boundQrV2: { enabled: true } } } },
            capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: answeredHome.homeServerIdentityId } },
            homeConnectionDescriptor: answeredHome,
          });
        }
        if (target.pathname === '/v1/account/profile') return Response.json({ id: 'fixture-account', username: 'fixture-user' });
        if (target.pathname === '/v1/account/encryption/currentness') {
          return Response.json(createAccountEncryptionCurrentnessFixture(linkOnStdin ? { mode: 'plain' } : { mode: 'e2ee', contentKeyFingerprint }));
        }
        if (init?.method === 'POST') posts.push(target.pathname);
        if (target.pathname === '/v1/auth/pairing/start') {
          expect(JSON.parse(String(init?.body))).toEqual({
            direction: 'requester_displays', pairId: invite.pairId, expiresAtMs: invite.expiresAtMs,
            secretHash: Buffer.from(deriveHomeQrRendezvousVerifierV2(qrSecret)).toString('base64url'),
          });
          if (scenario === 'CX56 present user refusal on stdin') return Response.json({ error: 'present_user_required' }, { status: 403 });
          if (scenario === 'other Account') return Response.json({ error: 'pair_id_conflict' }, { status: 409 });
          started = true;
          return Response.json({
            pairId: scenario === 'mismatched pair ID' ? `${invite.pairId}-different` : invite.pairId,
            expiresAt: scenario === 'mismatched expiry' ? new Date(invite.expiresAtMs + 1_000).toISOString() : expiresAt,
          });
        }
        if (target.pathname === '/v1/auth/pairing/status') {
          expect(started).toBe(true);
          expect(target.searchParams.get('pairId')).toBe(invite.pairId);
          return Response.json({
            state: 'requested', pairId: invite.pairId, expiresAt, homeServerIdentityId: home.homeServerIdentityId,
            requestedPublicKey: Buffer.from(requesterPublicKey).toString('base64'),
            bindingProof: computeHomeQrBindingProofV2({
              direction: invite.direction, qrSecret, pairId: invite.pairId,
              homeServerIdentityId: home.homeServerIdentityId, requesterPublicKey, expiresAtMs: invite.expiresAtMs,
            }),
            requestedDeviceLabel: 'Fixture Browser',
          });
        }
        if (target.pathname === '/v1/auth/pairing/consume') {
          expect(JSON.parse(String(init?.body))).toEqual({
            pairId: invite.pairId, intent: scenario === 'rootless data-key' ? 're_link_required' : 'reject',
          });
          return Response.json({ success: true });
        }
        if (target.pathname === '/v1/auth/account/response') {
          const body = JSON.parse(String(init?.body));
          expect(body).toMatchObject({
            pairId: invite.pairId, homeServerIdentityId: home.homeServerIdentityId,
            publicKey: Buffer.from(requesterPublicKey).toString('base64'), responseKind: linkOnStdin ? 'tokenOnly' : 'dataKey',
          });
          const opened = openHomeQrProvisioningResponseV2({
            direction: invite.direction, pairId: invite.pairId, homeServerIdentityId: home.homeServerIdentityId,
            requesterPublicKey, qrSecret, issuedAtMs: invite.issuedAtMs, expiresAtMs: invite.expiresAtMs,
          }, Buffer.from(body.response, 'base64'), Date.now());
          if (opened?.type === 'tokenOnly') openedContent = opened;
          if (opened?.type === 'dataKey') {
            openedContent = openAccountScopedBlobCiphertext({
              kind: 'account_settings', ciphertext, material: { type: 'dataKey', machineKey: opened.key },
            })?.value;
          }
          return Response.json({ success: true });
        }
        throw new Error(`Unexpected fixture route ${target.pathname}`);
      }));
      const { handleAuthApprove } = await import('./approve');
      vi.spyOn(process, 'exit').mockImplementation((code): never => { throw new Error(`process.exit:${code}`); });
      if (linkOnStdin) {
        const input = new PassThrough();
        vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin);
        input.end(`${link}\n`);
      }
      const args = ['--json', ...(linkOnStdin ? ['--request-json-stdin'] : [link]),
        ...(!interactive && scenario !== 'non-interactive' ? ['--confirm'] : [])];
      const refusals: Partial<Record<typeof scenario, string>> = {
        'CX56 present user refusal on stdin': 'present_user_required',
        keyless: 'TERMINAL_PROVISIONING_MATERIAL_INVALID',
        'rootless data-key': 're_link_required',
        'other Account': 'pair_id_conflict',
        'wrong Home': 'HOME_AUTHORITY_MISMATCH',
        decline: 'HOME_QR_APPROVAL_DECLINED',
        'non-interactive': 'HOME_QR_APPROVAL_CONFIRMATION_REQUIRED',
        'invalid local invite': 'HOME_QR_APPROVAL_INVALID_INVITE',
        'mismatched pair ID': 'HOME_QR_APPROVAL_ACKNOWLEDGMENT_MISMATCH',
        'mismatched expiry': 'HOME_QR_APPROVAL_ACKNOWLEDGMENT_MISMATCH',
      };
      const code = refusals[scenario];
      if (scenario === 'CX56 present user refusal on stdin' || scenario === 'non-interactive' || scenario === 'invalid local invite'
        || scenario === 'mismatched pair ID' || scenario === 'mismatched expiry') {
        const { handleAuthCliCommand } = await import('../auth');
        const stdout = captureStdoutJsonOutput();
        const commandArgs = ['auth', 'approve', ...args];
        const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
        await expect(handleAuthCliCommand({ args: commandArgs, rawArgv: commandArgs, terminalRuntime: null }))
          .rejects.toThrow('process.exit:1');
        expect(stdout.json()).toMatchObject({ success: false, error: { code } });
        expect(JSON.stringify(stderr.mock.calls)).not.toContain(link);
        expect(posts).toEqual(scenario === 'CX56 present user refusal on stdin' || scenario === 'mismatched pair ID' || scenario === 'mismatched expiry'
          ? ['/v1/auth/pairing/start'] : []);
      } else if (code) {
        await expect(handleAuthApprove(args)).rejects.toMatchObject({
          code,
          ...(scenario === 'rootless data-key' ? { message: expect.stringContaining('sign this CLI in with the recovery key') } : {}),
        });
        expect(posts).toEqual(scenario === 'other Account' ? ['/v1/auth/pairing/start']
          : scenario === 'keyless' || scenario === 'rootless data-key' ? ['/v1/auth/pairing/start', '/v1/auth/pairing/consume'] : []);
      } else {
        const stdout = captureStdoutJsonOutput();
        await expect(handleAuthApprove(args)).resolves.toBeUndefined();
        expect(stdout.json()).toEqual({ success: true });
        expect(openedContent).toEqual(linkOnStdin ? { type: 'tokenOnly' } : payload);
      }
      if (scenario === 'wrong Home') expect(requests).toEqual(['/v1/features']);
      if (interactive) {
        expect(terminal.question).toContain(scenario === 'fallback label' ? 'Unknown device' : 'Fixture Browser');
        expect(terminal.question).toContain(origin);
        expect(terminal.question).toContain('fixture-user');
      }
    },
  );

  it.each([false, true])('approves a pairing-bound v3 response with unattended Team access explicitly selected: %s', async (authorizeUnattendedTeamAccess) => {
    const { terminalKeypair, pairingSecret, createdAtMs, expiresAtMs, envelope } = buildRequestEnvelope();
    const envelopePath = join(localHomeDir, 'remote-auth-request.json');
    await writeFile(envelopePath, JSON.stringify(envelope, null, 2), 'utf8');

    const postedBodies: Array<Record<string, unknown>> = [];
    const app = fastify({ logger: false });
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
    app.post('/v1/auth/response', async (req, reply) => {
      postedBodies.push(req.body as Record<string, unknown>);
      return reply.send({ success: true });
    });
    await app.ready();
    const restoreAxios = installAxiosFastifyAdapter({ app, origin: 'http://happier-auth.test' });

    try {
      envScope.patch({
        HAPPIER_HOME_DIR: localHomeDir,
        HAPPIER_SERVER_URL: 'http://happier-auth.test',
        HAPPIER_PUBLIC_SERVER_URL: 'http://happier-auth.test',
        HAPPIER_WEBAPP_URL: 'http://webapp.test',
      });
      vi.resetModules();
      const { writeCredentialsTokenOnly } = await import('@/persistence');
      await writeCredentialsTokenOnly({ token: 'local-token' });

      const { handleAuthApprove } = await import('./approve');
      const stdout = captureStdoutJsonOutput();
      await handleAuthApprove([
        '--json',
        '--public-key',
        envelope.publicKey,
        '--request-json-file',
        envelopePath,
        ...(authorizeUnattendedTeamAccess ? ['--authorize-unattended-team-access'] : []),
      ]);
      expect(stdout.json<{ success: boolean }>()).toEqual({ success: true });

      expect(postedBodies).toHaveLength(1);
      const body = postedBodies[0] ?? {};
      expect(body.publicKey).toBe(envelope.publicKey);
      expect(body.responseKind).toBe('tokenOnly');
      if (authorizeUnattendedTeamAccess) {
        expect(body.authorizeUnattendedTeamAccess).toBe(true);
      } else {
        expect(body).not.toHaveProperty('authorizeUnattendedTeamAccess');
      }
      expect(typeof body.response).toBe('string');
      const opened = openTerminalProvisioningV3Response({
        payload: new Uint8Array(Buffer.from(String(body.response), 'base64')),
        recipientSecretKey: terminalKeypair.secretKey,
        terminalEphemeralPublicKey: terminalKeypair.publicKey,
        pairingSecret,
        createdAtMs,
        expiresAtMs,
        nowMs: Date.now(),
      });
      expect(opened).toEqual({ type: 'tokenOnly' });
    } finally {
      restoreAxios();
      await app.close().catch(() => {});
    }
  }, 20_000);

  it('rejects a request envelope whose public key does not match --public-key', async () => {
    const { envelope } = buildRequestEnvelope();
    const envelopePath = join(localHomeDir, 'remote-auth-request.json');
    await writeFile(envelopePath, JSON.stringify(envelope, null, 2), 'utf8');

    const otherKeypair = tweetnacl.box.keyPair();
    const app = fastify({ logger: false });
    const postedBodies: Array<Record<string, unknown>> = [];
    app.post('/v1/auth/response', async (req, reply) => {
      postedBodies.push(req.body as Record<string, unknown>);
      return reply.send({ success: true });
    });
    await app.ready();
    const restoreAxios = installAxiosFastifyAdapter({ app, origin: 'http://happier-auth.test' });
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null | undefined): never => {
      throw new Error(`process.exit:${String(code ?? '')}`);
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      envScope.patch({
        HAPPIER_HOME_DIR: localHomeDir,
        HAPPIER_SERVER_URL: 'http://happier-auth.test',
        HAPPIER_PUBLIC_SERVER_URL: 'http://happier-auth.test',
        HAPPIER_WEBAPP_URL: 'http://webapp.test',
      });
      vi.resetModules();
      const { writeCredentialsTokenOnly } = await import('@/persistence');
      await writeCredentialsTokenOnly({ token: 'local-token' });

      const { handleAuthApprove } = await import('./approve');
      await expect(
        handleAuthApprove([
          '--json',
          '--public-key',
          Buffer.from(otherKeypair.publicKey).toString('base64'),
          '--request-json-file',
          envelopePath,
        ]),
      ).rejects.toThrow('process.exit:2');
      expect(errorSpy.mock.calls.some((args) => String(args[0]).includes('public key'))).toBe(true);
      expect(postedBodies).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
      exitSpy.mockRestore();
      restoreAxios();
      await app.close().catch(() => {});
    }
  }, 20_000);

  it('guides the operator to supply the request envelope when the approval lacks a pairing context', async () => {
    const app = fastify({ logger: false });
    const postedBodies: Array<Record<string, unknown>> = [];
    app.post('/v1/auth/response', async (req, reply) => {
      postedBodies.push(req.body as Record<string, unknown>);
      return reply.send({ success: true });
    });
    await app.ready();
    const restoreAxios = installAxiosFastifyAdapter({ app, origin: 'http://happier-auth.test' });
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null | undefined): never => {
      throw new Error(`process.exit:${String(code ?? '')}`);
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      envScope.patch({
        HAPPIER_HOME_DIR: localHomeDir,
        HAPPIER_SERVER_URL: 'http://happier-auth.test',
        HAPPIER_PUBLIC_SERVER_URL: 'http://happier-auth.test',
        HAPPIER_WEBAPP_URL: 'http://webapp.test',
      });
      vi.resetModules();
      const { writeCredentialsTokenOnly } = await import('@/persistence');
      await writeCredentialsTokenOnly({ token: 'local-token' });

      const terminalKeypair = tweetnacl.box.keyPair();
      const { handleAuthApprove } = await import('./approve');
      await expect(
        handleAuthApprove([
          '--json',
          '--public-key',
          Buffer.from(terminalKeypair.publicKey).toString('base64'),
        ]),
      ).rejects.toThrow('process.exit:1');
      expect(
        errorSpy.mock.calls.some((args) => String(args[0]).includes('--request-json-file')),
      ).toBe(true);
      expect(postedBodies).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
      exitSpy.mockRestore();
      restoreAxios();
      await app.close().catch(() => {});
    }
  }, 20_000);
});

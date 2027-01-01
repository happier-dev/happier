import { afterEach, describe, expect, it, vi } from 'vitest';
import fastify, { type FastifyInstance } from 'fastify';
import {
  CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
  sealTerminalProvisioningV3Payload,
  sealTerminalProvisioningV3TokenOnlyPayload,
} from '@happier-dev/protocol';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createMachineDataEncryptionKeyV1, decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import tweetnacl from 'tweetnacl';

import { encodeBase64, encrypt } from '@/api/encryption';
import { resolveActiveServerAuthReadiness } from '@/auth/resolveActiveServerAuthReadiness';
import { configuration, reloadConfiguration } from '@/configuration';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { readAccountE2eeCustody, readStoredCredentials, writeCredentialsDataKey, writeAccountE2eeCustodyForServerId } from '@/persistence';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { registerMachineWithAuthenticatedHomeRuntime } from '@/ui/auth';
import { handleAuthCliCommand } from '../auth';
import { handleAuthRequest } from './request';
import { handleAuthWait } from './wait';

const HOME = 'https://pair-again-home.test';
const HOME_ID = 'srv_pair_again_home';

/** A Home's terminal bearer: the Account, and the sign-in that one approved pairing created. */
const bearer = (accountId: string, signInId: string) =>
  `header.${Buffer.from(JSON.stringify({ sub: accountId, sid: signInId, session: signInId,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;

type StoredMachine = Record<string, unknown> & { id: string; accountId: string; signInId: string; revoked?: true };

/**
 * The Home's side of pairing, with its registration rule (machineMutations.ts): a Machine answers only the sign-in it is
 * bound to, and moves to another sign-in of its Account only when the same installation asks to pair it again.
 */
function createPairingHome(app: FastifyInstance) {
  const state = {
    homeServerIdentityId: HOME_ID,
    statusReads: 0,
    claimRequests: 0,
    approval: null as null | { token: string; response: string },
    mode: 'plain' as 'plain' | 'e2ee',
    machines: new Map<string, StoredMachine>(),
    retiredSignIns: new Set<string>(),
    rePairRequests: 0,
    refuseRePair: false,
    onRePaired: null as null | (() => void),
  };
  const signInOf = (authorization: unknown) => {
    const payload = JSON.parse(Buffer.from(String(authorization).split('.')[1]!, 'base64url').toString()) as
      { sub: string; sid: string };
    return { accountId: payload.sub, signInId: payload.sid };
  };
  app.post('/v1/auth/request', async () => ({ state: 'requested' }));
  app.get('/v1/auth/request/status', async () => {
    state.statusReads += 1;
    return { status: state.approval ? 'authorized' : 'pending', supportsV2: true };
  });
  app.post('/v1/auth/request/claim', async () => {
    state.claimRequests += 1;
    return { state: 'authorized', ...state.approval!, serverIdentityId: state.homeServerIdentityId };
  });
  app.get('/v1/account/encryption', async () => ({ mode: state.mode, updatedAt: 1 }));
  app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: state.mode }));
  const publicRow = ({ accountId: _account, signInId: _signIn, revoked: _revoked, ...row }: StoredMachine) => row;
  app.get('/v1/machines/:machineId', async (request, reply) => {
    const machine = state.machines.get((request.params as { machineId: string }).machineId);
    return machine && machine.accountId === signInOf(request.headers.authorization).accountId && !machine.revoked
      ? { machine: publicRow(machine) } : reply.code(404).send({ error: 'not_found' });
  });
  app.post('/v1/machines', async (request, reply) => {
    const body = request.body as Record<string, unknown> & { id: string; rePairSignIn?: boolean };
    const { accountId, signInId } = signInOf(request.headers.authorization);
    const incumbent = state.machines.get(body.id);
    if (body.rePairSignIn) {
      state.rePairRequests += 1;
      if (state.refuseRePair || !incumbent || incumbent.accountId !== accountId || incumbent.installationId !== body.installationId) {
        return reply.code(409).send({ error: 'invalid-params', reason: 'machine_sign_in_re_pair_unavailable' });
      }
      state.retiredSignIns.add(incumbent.signInId);
      incumbent.signInId = signInId;
      state.onRePaired?.();
      return { machine: publicRow(incumbent), machineSignInRePair: true };
    }
    if (incumbent?.revoked) return reply.code(410).send({ error: 'machine_revoked' });
    if (incumbent && incumbent.signInId !== signInId) {
      return reply.code(403).send({ error: 'invalid-params', reason: 'machine_registration_sign_in_required' });
    }
    const machine: StoredMachine = incumbent ?? { id: body.id, accountId, signInId, managedMachineRef: null, metadata: body.metadata ?? null,
      metadataVersion: 1, daemonState: null, daemonStateVersion: 0, dataEncryptionKey: body.dataEncryptionKey ?? null,
      installationId: body.installationId ?? null, installationPublicKey: body.installationPublicKey ?? null, installationMlDsa65PublicKey: body.installationMlDsa65PublicKey ?? null,
      contentPublicKeyFingerprint: null, active: true, activeAt: 1, createdAt: 1, updatedAt: 1, seq: 1 };
    state.machines.set(body.id, machine);
    return { machine: publicRow(machine) };
  });
  return state;
}

describe('pairing a computer that is already paired', () => {
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL',
    'HAPPIER_AUTH_POLL_INTERVAL_MS', 'HAPPIER_LOG_LEVEL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_NO_BROWSER_OPEN']);
  afterEach(() => { env.restore(); reloadConfiguration(); resetServerFeaturesClientForTests(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  type PairingHome = ReturnType<typeof createPairingHome>;

  async function onComputer(run: (home: PairingHome) => Promise<void>) {
    await withTempDir('happier-pair-again-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: HOME, HAPPIER_PUBLIC_SERVER_URL: HOME, HAPPIER_WEBAPP_URL: 'http://webapp.test',
        HAPPIER_AUTH_POLL_INTERVAL_MS: '1', HAPPIER_LOG_LEVEL: 'silent', HAPPIER_NO_BROWSER_OPEN: '1' });
      reloadConfiguration();
      const app = fastify({ logger: false });
      const home = createPairingHome(app);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {}, capabilities: {
        serverIdentity: { serverIdentityId: home.homeServerIdentityId },
        accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
          currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1' },
      } }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
      await app.ready();
      const restoreAxios = installAxiosFastifyAdapter({ app, origin: HOME });
      try { await run(home); }
      finally { restoreAxios(); await app.close(); }
    });
  }

  /** This computer asks to pair, and a person approves that request in their App with the given new sign-in. */
  async function approvePairing(home: PairingHome, token: string, keys?: {
    contentPrivateKey: Uint8Array;
    contentRoot: Uint8Array;
  }): Promise<string> {
    home.approval = null;
    const output = captureConsoleLogAndMuteStdout();
    let request: { publicKey: string; pairing: { secretB64Url: string; createdAtMs: number; expiresAtMs: number } };
    try {
      await handleAuthRequest(['--json']);
      request = JSON.parse(output.logs[0] ?? '') as typeof request;
    } finally { output.restore(); }
    const channel = {
      terminalEphemeralPublicKey: new Uint8Array(Buffer.from(request.publicKey, 'base64')),
      pairingSecret: new Uint8Array(Buffer.from(request.pairing.secretB64Url, 'base64url')),
      createdAtMs: request.pairing.createdAtMs, expiresAtMs: request.pairing.expiresAtMs,
      randomBytes: (length: number) => new Uint8Array(length).fill(17),
    };
    const response = keys ? sealTerminalProvisioningV3Payload({ ...channel, ...keys }) : sealTerminalProvisioningV3TokenOnlyPayload(channel);
    home.approval = { token, response: Buffer.from(response).toString('base64') };
    return request.publicKey;
  }

  async function pair(home: PairingHome, token: string, keys?: Parameters<typeof approvePairing>[2]): Promise<{ success: boolean; machineId: string }> {
    const publicKey = await approvePairing(home, token, keys);
    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleAuthWait(['--public-key', publicKey, '--json']);
      // The command's answer is its last line; the Machine owner may log a recovery before it.
      return JSON.parse(output.logs.at(-1) ?? '') as { success: boolean; machineId: string };
    } finally { output.restore(); }
  }

  /** The whole command as a script runs it: its one JSON line and its exit. */
  async function runWaitCommand(publicKey: string): Promise<unknown> {
    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, encodingOrCallback, callback) => {
      chunks.push(String(chunk));
      (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.();
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('test_exit'); });
    try {
      await expect(handleAuthCliCommand({ args: ['auth', 'wait', '--public-key', publicKey, '--json'], rawArgv: [], terminalRuntime: null }))
        .rejects.toThrow('test_exit');
      return JSON.parse(chunks.join(''));
    } finally { vi.mocked(process.stdout.write).mockRestore(); vi.mocked(process.exit).mockRestore(); }
  }

  const storedToken = async () => (await readStoredCredentials())?.token;
  // Only the Home's bearer check is a boundary here: the registration facts come from what this computer stored.
  const readiness = () => resolveActiveServerAuthReadiness({
    validateTokenFn: async () => ({ state: 'valid', httpStatus: 200, accountId: 'account-a' }),
  });

  it('refuses a retained URL-only request before status or claim when another Home answers', async () => {
    await onComputer(async home => {
      const publicKey = await approvePairing(home, bearer('account-a', 'sign-in-1'));
      home.homeServerIdentityId = 'srv_other_home';

      await expect(runWaitCommand(publicKey)).resolves.toMatchObject({
        ok: false, error: { code: 'AUTH_RESPONSE_HOME_MISMATCH' },
      });
      expect({ status: home.statusReads, claim: home.claimRequests }).toEqual({ status: 0, claim: 0 });
    });
  });

  it.each([
    { name: 'while its sign-in still works', retired: false },
    { name: 'after a recovery-key replacement ended its sign-in', retired: true },
  ])('keeps the same Machine and moves it to the newly approved sign-in $name', async ({ retired }) => {
    await onComputer(async home => {
      const first = await pair(home, bearer('account-a', 'sign-in-1'));
      if (retired) home.retiredSignIns.add('sign-in-1');

      const second = await pair(home, bearer('account-a', 'sign-in-2'));

      expect(second).toMatchObject({ success: true, machineId: first.machineId });
      expect(home.machines.get(first.machineId)?.signInId).toBe('sign-in-2');
      expect(home.retiredSignIns).toEqual(new Set(['sign-in-1']));
      expect(await storedToken()).toBe(bearer('account-a', 'sign-in-2'));
      expect(await readiness()).toMatchObject({ machineRegistered: true, machineId: first.machineId });
    });
  });

  it('activates the newly paired sign-in and still opens the older content after the Account re-enables encryption', async () => {
    await onComputer(async home => {
      const oldToken = bearer('account-a', 'sign-in-1');
      const machineKey = new Uint8Array(32).fill(23);
      const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
      const oldContent = createMachineDataEncryptionKeyV1({
        material: { type: 'dataKey', machineKey }, dataKeyPublicKey: publicKey, randomBytes: tweetnacl.randomBytes,
      });

      const first = await pair(home, oldToken);
      await writeCredentialsDataKey({ token: oldToken, publicKey, machineKey });
      expect(await writeAccountE2eeCustodyForServerId(configuration.activeServerId, oldToken, 'historical')).toBe(true);
      const retained = await readStoredCredentials();
      if (!retained) throw new Error('Expected the older Machine key');
      expect(readAccountE2eeCustody(retained)).toBe('historical');

      const newToken = bearer('account-a', 'sign-in-2');
      const contentRoot = new Uint8Array(32).fill(41);
      const machine = home.machines.get(first.machineId);
      if (typeof machine?.metadata !== 'string') throw new Error('Expected the Plain Machine row');
      // The Home publishes encrypted Machine storage when the Account changes mode.
      const currentContent = createMachineDataEncryptionKeyV1({ contentRoot, randomBytes: tweetnacl.randomBytes });
      machine.metadata = encodeBase64(encrypt(currentContent.encryptionKey, 'dataKey', decodePlainMachineStoredContent(machine.metadata)));
      machine.dataEncryptionKey = encodeBase64(currentContent.dataEncryptionKey);
      home.mode = 'e2ee';

      await expect(pair(home, newToken, { contentPrivateKey: machineKey, contentRoot })).resolves
        .toMatchObject({ success: true, machineId: first.machineId });
      expect(home.machines.get(first.machineId)?.signInId).toBe('sign-in-2');

      const current = await readStoredCredentials();
      if (current?.encryption?.type !== 'dataKey') throw new Error('Expected the newly paired Account keys');
      expect(current.token).toBe(newToken);
      expect(readAccountE2eeCustody(current)).toBe('active');
      expect(current.encryption.contentRoot).toEqual(contentRoot);
      expect(openEncryptedDataKeyEnvelopeV1({
        envelope: oldContent.dataEncryptionKey, recipientSecretKeyOrSeed: current.encryption.machineKey,
      })).toEqual(oldContent.encryptionKey);
    });
  });

  it('saves the new sign-in when the pairing is cancelled just after the Home moved the Machine to it', async () => {
    await onComputer(async home => {
      const first = await pair(home, bearer('account-a', 'sign-in-1'));
      const cancelled = new AbortController();
      home.onRePaired = () => cancelled.abort(new Error('test_cancelled'));

      const publicKey = await approvePairing(home, bearer('account-a', 'sign-in-2'));
      await expect(handleAuthWait(['--public-key', publicKey, '--json'], cancelled.signal)).rejects.toThrow('test_cancelled');

      expect(await storedToken()).toBe(bearer('account-a', 'sign-in-2'));
      // The next daemon start registers with what was stored, and the Home accepts it for the same Machine.
      await expect(registerMachineWithAuthenticatedHomeRuntime({ runtimeOrigin: HOME, credentials: (await readStoredCredentials())! }))
        .resolves.toBeDefined();
      expect(home.machines.get(first.machineId)?.signInId).toBe('sign-in-2');
      expect(await readiness()).toMatchObject({ machineRegistered: true, machineId: first.machineId });
    });
  });

  it('leaves the Machine with its own Account when another Account approves the pairing', async () => {
    await onComputer(async home => {
      const first = await pair(home, bearer('account-a', 'sign-in-1'));

      const other = await pair(home, bearer('account-b', 'sign-in-b'));

      expect(other.machineId).not.toBe(first.machineId);
      expect(home.machines.get(first.machineId)).toMatchObject({ accountId: 'account-a', signInId: 'sign-in-1' });
      expect(home.rePairRequests).toBe(0);
    });
  });

  it('gives a removed computer a new Machine instead of reviving the removed one', async () => {
    await onComputer(async home => {
      const first = await pair(home, bearer('account-a', 'sign-in-1'));
      home.machines.get(first.machineId)!.revoked = true;

      const second = await pair(home, bearer('account-a', 'sign-in-2'));

      expect(second.machineId).not.toBe(first.machineId);
      expect(home.machines.get(first.machineId)).toMatchObject({ revoked: true, signInId: 'sign-in-1' });
      expect(home.rePairRequests).toBe(0);
    });
  });

  it('keeps the working sign-in and names the reason and next step when the Home refuses to pair it again', async () => {
    await onComputer(async home => {
      const first = await pair(home, bearer('account-a', 'sign-in-1'));
      home.refuseRePair = true;

      const failure = await runWaitCommand(await approvePairing(home, bearer('account-a', 'sign-in-2')));

      expect(failure).toMatchObject({ ok: false, kind: 'auth_wait', error: {
        code: 'machine_sign_in_re_pair_unavailable', message: expect.any(String) } });
      expect(JSON.stringify(failure)).not.toContain(bearer('account-a', 'sign-in-2'));
      expect(await storedToken()).toBe(bearer('account-a', 'sign-in-1'));
      expect(home.machines.get(first.machineId)?.signInId).toBe('sign-in-1');
      expect(await readiness()).toMatchObject({ machineRegistered: true });
    });
  });

  it('stops calling the Machine registered once the Home refused its stored sign-in, until it is paired again', async () => {
    await onComputer(async home => {
      const first = await pair(home, bearer('account-a', 'sign-in-1'));
      // What a daemon start does with a stored sign-in the Machine is not bound to.
      await expect(registerMachineWithAuthenticatedHomeRuntime({ runtimeOrigin: HOME,
        credentials: { token: bearer('account-a', 'sign-in-elsewhere'), encryption: null } }))
        .rejects.toMatchObject({ code: 'machine_registration_sign_in_required' });
      expect(await readiness()).toMatchObject({ authenticated: true, machineRegistered: false,
        machineRegistrationReason: 'machine_registration_sign_in_required' });

      await expect(pair(home, bearer('account-a', 'sign-in-2'))).resolves.toMatchObject({ success: true, machineId: first.machineId });
      expect(await readiness()).toMatchObject({ machineRegistered: true, machineRegistrationReason: null });
    });
  });
});

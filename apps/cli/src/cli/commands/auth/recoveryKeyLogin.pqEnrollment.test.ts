import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { randomBytes } from 'node:crypto';
import axios from '@/api/client/credentialAxios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { readAccountEncryptionOffAtMsV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1, verifyAccountPqEnrollmentV1, verifyAccountSigningKeyEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { configuration, reloadConfiguration } from '@/configuration';
import * as persistence from '@/persistence';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import * as uiAuth from '@/ui/auth';
import * as recoveryKeySignInAllowed from '@/auth/assertRecoveryKeySignInAllowed';
import { handleAuthEmailNativeCommand } from './nativeEmail';

const originalAdapter = axios.defaults.adapter;
const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
let homeDir: string;

beforeEach(async () => {
  homeDir = await createTempDir('recovery-key-login-home-');
  env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://recovery-login.example.test',
    HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
  reloadConfiguration();
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(null, { status: 404 })));
});

afterEach(async () => {
  axios.defaults.adapter = originalAdapter;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  env.restore();
  reloadConfiguration();
  await removeTempDir(homeDir);
});

describe('CLI recovery-key login PQ enrollment', () => {
  it.each([
    { description: 'enrolls before persisting dataKey credentials', refusesEnrollment: false, refusesLogout: false },
    { description: 'repairs unverified enrollment before persisting dataKey credentials', refusesEnrollment: false, refusesLogout: false, existingVerifier: true },
    { description: 'preserves a conflicting recipient refusal', refusesEnrollment: true, refusesLogout: false, existingVerifier: true },
    { description: 'presents a terminal enrollment conflict in JSON', refusesEnrollment: true, refusesLogout: false, terminalConflict: true },
    { description: 'preserves a Home refusal to enroll', refusesEnrollment: true, refusesLogout: false },
    { description: 'preserves enrollment success when sign-out fails', refusesEnrollment: false, refusesLogout: true },
    { description: 'preserves a typed enrollment refusal when sign-out fails', refusesEnrollment: true, refusesLogout: true },
  ])('$description', async ({ refusesEnrollment, refusesLogout, existingVerifier, terminalConflict }) => {
    const secret = randomBytes(32);
    const accountId = 'acc-recovery-login-pq';
    const homeId = 'srv_recovery_login_pq';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const enrollmentToken = `e30.${Buffer.from(JSON.stringify({ sub: accountId, kind: 'account' })).toString('base64url')}.sig`;
    const ed25519Pk = Buffer.from(deriveEd25519KeyPair(secret).publicKey).toString('base64url');
    const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
    const serverUrl = configuration.serverUrl;
    const origin = new URL(serverUrl).origin;
    const profileId = configuration.activeServerId;
    await persistence.clearCredentials({ serverId: profileId, deliberateSignOut: true });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
      const path = new URL(String(url)).pathname;
      const authorization = new Headers(init?.headers).get('authorization');
      if (path === '/v1/features') {
        expect(authorization).toBeNull();
        return Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } } });
      }
      expect(path).toBe('/v1/features/authenticated');
      expect(authorization).toBe(`Bearer ${token}`);
      return Response.json({
        features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } },
        homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: origin,
          revision: 1, endpoints: [{ kind: 'https', url: origin }] },
      });
    }));

    vi.spyOn(recoveryKeySignInAllowed, 'assertRecoveryKeySignInAllowed').mockResolvedValue();
    vi.spyOn(uiAuth, 'registerMachineWithAuthenticatedHomeRuntime').mockResolvedValue({ machineId: 'machine-pq-1' } as never);
    const chunks: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk, encodingOrCb, cb) => {
      chunks.push(String(chunk));
      const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
      done?.();
      return true;
    }) as typeof process.stdout.write);

    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    let enrolled = false;
    let cliSignInActive = false;
    let temporarySignInActive = false;
    let logoutAttempted = false;
    const patchOps: string[] = [];
    axios.defaults.adapter = async config => {
      const path = new URL(axios.getUri(config)).pathname;
      const method = config.method?.toUpperCase();
      const reply = (status: number, data: unknown) => ({ status, statusText: 'OK', headers: {}, config, data });
      if (method === 'POST' && path === '/v1/auth/challenge') {
        const now = Date.now();
        return reply(200, {
          challengeId: 'ch-1',
          nonce: Buffer.from(randomBytes(32)).toString('base64'),
          issuedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 60_000).toISOString(),
          audience: { serverIdentityId: homeId, origin },
        });
      }
      if (method === 'POST' && path === '/v1/auth') {
        const body = JSON.parse(String(config.data)) as { proofSuite?: string; credentialKind?: 'terminal'; expectedAccountId?: string };
        // A person's recovery key signs this computer in as the Account; only the enrollment proof names the Account.
        expect(body.credentialKind).toBeUndefined();
        if (body.expectedAccountId === undefined) {
          if (body.proofSuite !== (existingVerifier ? 'ml-dsa-65' : 'ed25519')) {
            return reply(401, { error: 'Invalid signature' });
          }
          cliSignInActive = true;
          return reply(200, { success: true, token });
        }
        expect(body.expectedAccountId).toBe(accountId);
        expect(body.proofSuite).toBe(existingVerifier ? 'ml-dsa-65' : 'ed25519');
        temporarySignInActive = true;
        return reply(200, { success: true, token: enrollmentToken });
      }
      if (method === 'POST' && path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1) {
        if (cliSignInActive && config.headers.get('Authorization') === `Bearer ${token}`) {
          expect(new URL(axios.getUri(config)).origin).toBe(origin);
          cliSignInActive = false;
          return reply(200, { status: 'signed_out' });
        }
        const isTemporarySignIn = temporarySignInActive && config.headers.get('Authorization') === `Bearer ${enrollmentToken}`;
        if (!isTemporarySignIn) return reply(401, { error: 'invalid_token' });
        logoutAttempted = true;
        if (refusesLogout) return reply(503, { error: 'unavailable' });
        temporarySignInActive = false;
        return reply(200, { status: 'signed_out' });
      }
      if (method === 'GET' && path === '/v1/account/encryption/currentness') {
        return reply(200, createAccountEncryptionCurrentnessFixture({
          mode: 'e2ee',
          ...(enrolled || existingVerifier ? { pqEnrollmentAvailable: true as const } : {}),
          recipientEnvelopeReadiness: { status: 'unavailable',
            reason: existingVerifier ? 'encryption_inconsistent' : 'encryption_setup_required' },
        }));
      }
      if (method === 'PATCH' && path === '/v1/account/encryption') {
        const body = JSON.parse(String(config.data)) as {
          operation: string; mlDsa65Pk?: string; xWingDraft11Pk?: string;
          incumbentSignature?: string; possessionSignature?: string;
        };
        patchOps.push(body.operation);
        expect(config.headers.get('Authorization')).toBe(`Bearer ${enrollmentToken}`);
        if (body.operation === 'prepare_pq_enrollment') {
          return refusesEnrollment && !existingVerifier && !terminalConflict
            ? reply(403, { error: 'present_user_required' })
            : reply(200, { status: 'ready', ...facts });
        }
        expect(body.operation).toBe('enroll_pq');
        if (terminalConflict) return reply(409, { error: 'account_pq_enrollment_conflict' });
        if (existingVerifier && refusesEnrollment) {
          return reply(409, { error: 'recipient_key_unavailable', reason: 'encryption_inconsistent' });
        }
        const enrollment = {
          binding: { v: 1, ...facts, mlDsa65Pk: body.mlDsa65Pk!, xWingDraft11Pk: body.xWingDraft11Pk! },
          incumbentSignature: body.incumbentSignature!,
          possessionSignature: body.possessionSignature!,
        };
        expect(await verifyAccountPqEnrollmentV1(enrollment, facts)).not.toBeNull();
        expect(await persistence.readStoredCredentialCustodyForServerId(profileId)).toBeNull();
        enrolled = true;
        return reply(200, { status: 'enrolled', enrollment });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    };

    await handleAuthEmailNativeCommand(['recovery-key', 'login', '--key', formatRecoveryKey(secret), '--json']);

    const saved = await persistence.readStoredCredentialCustodyForServerId(profileId);
    expect(await persistence.hasDeliberateHomeSignOut(profileId)).toBe(refusesEnrollment);
    expect(cliSignInActive).toBe(!refusesEnrollment);
    expect(temporarySignInActive).toBe(refusesLogout);
    expect(logoutAttempted).toBe(true);
    const signOutWarning = stderr.mock.calls.some(([message]) =>
      typeof message === 'string' && message.includes('Could not confirm sign-out'));
    expect(signOutWarning).toBe(refusesLogout);

    if (refusesEnrollment) {
      const result = JSON.parse(chunks.join(''));
      if (terminalConflict) {
        expect(result).toMatchObject({ ok: false, error: {
          code: 'account_pq_enrollment_conflict', phase: 'account_pq_enrollment',
        } });
        expect(result.error).not.toHaveProperty('status');
        expect(patchOps).toEqual(['prepare_pq_enrollment', 'enroll_pq', 'prepare_pq_enrollment']);
      } else {
        expect(result).toMatchObject({ ok: false, error: {
          ...(existingVerifier ? { code: 'recipient_key_unavailable', status: 409, reason: 'encryption_inconsistent' }
            : { code: 'present_user_required', status: 403 }),
          phase: 'account_pq_enrollment',
        } });
        expect(patchOps).toEqual(existingVerifier ? ['prepare_pq_enrollment', 'enroll_pq'] : ['prepare_pq_enrollment']);
      }
      expect(saved).toBeNull();
      return;
    }
    expect(process.exitCode ?? 0, chunks.join('')).toBe(0);
    expect(enrolled).toBe(true);
    expect(patchOps).toEqual(['prepare_pq_enrollment', 'enroll_pq']);
    expect(saved?.token === token).toBe(true);
    expect(saved?.encryption?.type).toBe('dataKey');
    expect(await resolveServerProfileHomeIdentityId(profileId)).toBe(homeId);
    expect(stdout).toHaveBeenCalled();
  });

  it.each([
    { mode: 'e2ee', custody: 'absent', recipientMatches: true },
    { mode: 'e2ee', custody: 'absent', recipientMatches: false },
    { mode: 'plain', custody: 'absent' },
    { mode: 'plain', custody: 'active' },
    { mode: 'plain', custody: 'historical' },
    { mode: 'plain', custody: 'historical', signingKeyMissing: true },
    { mode: 'plain', custody: 'absent', choice: 'accepted' },
    { mode: 'plain', custody: 'absent', choice: 'save unavailable' },
  ] as const)('uses $mode with $custody custody (recipient matches: $recipientMatches, choice: $choice, signing key missing: $signingKeyMissing)', async ({ mode, custody, ...variant }) => {
    const secret = randomBytes(32);
    const accountId = `acc-recovery-${mode}`;
    const homeId = `srv_recovery_${mode}`;
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const previousToken = `${token}-previous`;
    const recipientMatches = 'recipientMatches' in variant ? variant.recipientMatches : undefined;
    const enrollment = mode === 'e2ee' ? await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId, accountId, recoverySecret: recipientMatches ? secret : randomBytes(32), randomBytes,
    }) : undefined;
    const serverUrl = configuration.serverUrl;
    const origin = new URL(serverUrl).origin;

    vi.spyOn(recoveryKeySignInAllowed, 'assertRecoveryKeySignInAllowed').mockResolvedValue();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => new URL(String(url)).pathname === '/v1/features'
      ? Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } } })
      : new Response(null, { status: 404 })));
    vi.spyOn(uiAuth, 'registerMachineWithAuthenticatedHomeRuntime').mockResolvedValue({ machineId: `machine-${mode}` } as never);
    if (custody !== 'absent') {
      await persistence.writeCredentialsLegacy({ token: previousToken, secret });
      if (custody === 'historical') {
        expect(await persistence.writeAccountE2eeCustodyForServerId(configuration.activeServerId, previousToken, custody)).toBe(true);
      }
    }
    const modeChunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk, encodingOrCb, cb) => {
      modeChunks.push(String(chunk));
      const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
      done?.();
      return true;
    }) as typeof process.stdout.write);

    const choice = 'choice' in variant ? variant.choice : undefined;
    let statement: string | undefined;
    const patchCalls: string[] = [];
    const signingKeyMissing = 'signingKeyMissing' in variant;
    const enrollmentToken = `e30.${Buffer.from(JSON.stringify({ sub: accountId, kind: 'account' })).toString('base64url')}.sig`;
    axios.defaults.adapter = async config => {
      const path = new URL(axios.getUri(config)).pathname;
      const method = config.method?.toUpperCase();
      const reply = (status: number, data: unknown) => ({ status, statusText: 'OK', headers: {}, config, data });
      if (method === 'POST' && path === '/v1/auth/challenge') {
        const now = Date.now();
        return reply(200, {
          challengeId: `ch-${mode}`,
          nonce: Buffer.from(randomBytes(32)).toString('base64'),
          issuedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 60_000).toISOString(),
          audience: { serverIdentityId: homeId, origin },
        });
      }
      if (method === 'POST' && path === '/v1/auth') {
        const body = JSON.parse(String(config.data)) as { proofSuite?: string; expectedAccountId?: string };
        if (body.proofSuite === 'ml-dsa-65') return reply(401, { error: 'Invalid signature' });
        return reply(200, { success: true, token: body.expectedAccountId ? enrollmentToken : token });
      }
      if (signingKeyMissing && method === 'POST' && path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1) return reply(200, { status: 'signed_out' });
      if (method === 'GET' && path === '/v1/account/encryption/currentness') {
        return reply(200, createAccountEncryptionCurrentnessFixture({
          mode,
          ...(signingKeyMissing ? { signingKeyEnrollmentRequired: true as const } : {}),
          ...(statement ? { encryptionOffStatement: statement } : {}),
          ...(enrollment ? { pqEnrollmentAvailable: true as const, signedXWingRecipient: enrollment,
            recipientEd25519Pk: enrollment.binding.ed25519Pk } : {}),
        }));
      }
      if (method === 'PUT' && path === '/v1/account/encryption/currentness') {
        expect(config.headers.get('Authorization')).toBe(`Bearer ${token}`);
        const { encryptionOffStatement } = JSON.parse(String(config.data)) as { encryptionOffStatement: string };
        expect(readAccountEncryptionOffAtMsV1({
          ciphertext: encryptionOffStatement, accountId, homeId,
          material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) },
        })).toEqual(expect.any(Number));
        if (choice === 'save unavailable') return reply(503, { error: 'unavailable' });
        statement = encryptionOffStatement;
        return reply(204, undefined);
      }
      if (method === 'PATCH' && path === '/v1/account/encryption') {
        const body = JSON.parse(String(config.data)) as {
          operation: string; mlDsa65Pk: string; incumbentSignature: string; possessionSignature: string;
        };
        patchCalls.push(body.operation);
        expect(await verifyAccountSigningKeyEnrollmentV1(body, { homeId, accountId,
          ed25519Pk: Buffer.from(deriveEd25519KeyPair(secret).publicKey).toString('base64url') })).toBe(true);
        return reply(200, { status: 'signing_key_enrolled', mlDsa65Pk: body.mlDsa65Pk });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    };

    const login = (...flags: string[]) => handleAuthEmailNativeCommand(['recovery-key', 'login', '--key', formatRecoveryKey(secret), '--json', ...flags]);
    if (choice) {
      await login('--keep-encryption-keys');
      expect(JSON.parse(modeChunks.join(''))).toMatchObject({ ok: true });
      expect(statement).toEqual(choice === 'accepted' ? expect.any(String) : undefined);
      if (choice === 'accepted') {
        // A new local profile, with the same recovery key and no previous answer.
        await persistence.clearCredentials({ serverId: configuration.activeServerId });
        expect(await persistence.readStoredCredentialCustodyForServerId(configuration.activeServerId)).toBeNull();
        modeChunks.length = 0;
        await login();
        expect(JSON.parse(modeChunks.join(''))).toMatchObject({ ok: true });
      }
      expect(await persistence.readStoredCredentialCustodyForServerId(configuration.activeServerId))
        .toMatchObject({ token, accountE2eeCustody: 'historical' });
      return;
    }
    await login();

    expect(patchCalls).toEqual(signingKeyMissing ? ['enroll_signing_key'] : []);
    const stored = await persistence.readStoredCredentialCustodyForServerId(configuration.activeServerId);
    if (recipientMatches === false) {
      expect(JSON.parse(modeChunks.join(''))).toMatchObject({
        ok: false, error: { code: 'recipient_key_unavailable', reason: 'encryption_inconsistent' },
      });
      expect(stored).toBeNull();
      return;
    }
    // The person accepted it here before.
    if (custody === 'historical') {
      expect(process.exitCode ?? 0, modeChunks.join('')).toBe(0);
      expect(stored).toMatchObject({ token, accountE2eeCustody: 'historical', encryption: { type: 'dataKey' } });
      return;
    }
    if (mode === 'plain') {
      const refusal = JSON.parse(modeChunks.join(''));
      expect(refusal).toMatchObject({ ok: false, error: { code: 'account_mode_downgrade_unverified',
        message: expect.stringContaining('--keep-encryption-keys') } });
      expect(refusal.error.message.includes('still holds')).toBe(custody === 'active');
      if (custody === 'absent') {
        expect(stored).toBeNull();
      } else {
        expect(stored).toMatchObject({ token: previousToken, encryption: { type: 'legacy' } });
        expect(stored?.encryption?.type === 'legacy' && secret.equals(stored.encryption.secret)).toBe(true);
        expect(stored && persistence.readAccountE2eeCustody(stored)).toBe(custody);
      }
      return;
    }
    expect(process.exitCode ?? 0, modeChunks.join('')).toBe(0);
    expect(stored?.token === token).toBe(true);
    expect(stored?.encryption?.type).toBe('dataKey');
  });
});

import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AccountEncryptionCurrentnessResponseSchema,
  AccountSettingsV2GetResponseSchema,
  computeAccountEncryptionMigrateKeyFingerprintV1,
  deriveAccountMachineKeyFromRecoverySecret,
  formatRecoveryKey,
} from '@happier-dev/protocol';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, AccountSignInsListOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';
import { AccountPqEnrollmentMutationResponseV1Schema, createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { bindExternalActionExecutionAuthorizationHttpPathV1, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';

import { createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createServerLightDatabaseClient } from '../../src/testkit/process/serverLightDatabase';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: key-challenge test auth content-key binding', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop().catch(() => {});
    server = null;
  }, 60_000);

  it('provisions a fresh default-E2EE Account with the binding for its exact legacy client material', async () => {
    const testDir = run.testDir(`auth-key-challenge-content-binding-${randomUUID()}`);
    server = await startServerLight({
      testDir,
      extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
      },
    });

    const auth = await createTestAuth(server.baseUrl);
    expect(auth.accountMachineKey).toEqual(
      deriveAccountMachineKeyFromRecoverySecret(auth.accountSigningSeed),
    );
    const contentPublicKey = Uint8Array.from(
      tweetnacl.box.keyPair.fromSecretKey(auth.accountMachineKey).publicKey,
    );
    const expectedContentKeyFingerprint =
      computeAccountEncryptionMigrateKeyFingerprintV1(contentPublicKey);
    const unrelatedDaemonContentKeyFingerprint =
      computeAccountEncryptionMigrateKeyFingerprintV1(
        tweetnacl.box.keyPair.fromSecretKey(
          deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(0x5a)),
        ).publicKey,
      );

    const currentnessResponse = await fetchJson<unknown>(
      `${server.baseUrl}/v1/account/encryption/currentness`,
      {
        headers: { Authorization: `Bearer ${auth.token}` },
        timeoutMs: 20_000,
      },
    );
    expect(currentnessResponse.status).toBe(200);
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(currentnessResponse.data);
    expect(currentness).toMatchObject({
      mode: 'e2ee',
      version: 0,
      contentKeyFingerprint: expectedContentKeyFingerprint,
    });
    expect(currentness.contentKeyFingerprint).not.toBe(unrelatedDaemonContentKeyFingerprint);

    const settingsResponse = await fetchJson<unknown>(`${server.baseUrl}/v2/account/settings`, {
      headers: { Authorization: `Bearer ${auth.token}` },
      timeoutMs: 20_000,
    });
    expect(settingsResponse.status).toBe(200);
    expect(AccountSettingsV2GetResponseSchema.parse(settingsResponse.data)).toEqual({
      content: null,
      version: 0,
    });
  }, 240_000);

  it('signs a keyed Plain Account into a terminal with its recovery key', async () => {
    const testDir = run.testDir('auth-recovery-key-plain');
    server = await startServerLight({
      testDir,
      extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '0',
      },
    });
    const { baseUrl } = server;
    const auth = await createTestAuth(baseUrl, { allowPlain: true });
    const currentness = await fetchJson<unknown>(`${baseUrl}/v1/account/encryption/currentness`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    expect(currentness.status).toBe(200);
    expect(AccountEncryptionCurrentnessResponseSchema.parse(currentness.data)).toMatchObject({ mode: 'plain' });

    const env = {
      ...process.env,
      CI: '1',
      HAPPIER_HOME_DIR: join(testDir, 'cli'),
      HAPPIER_ACTIVE_SERVER_ID: 'plain-recovery-test',
      HAPPIER_SERVER_URL: baseUrl,
      HAPPIER_LOCAL_SERVER_URL: baseUrl,
      HAPPIER_PUBLIC_SERVER_URL: baseUrl,
      HAPPIER_WEBAPP_URL: baseUrl,
      HAPPIER_TOKEN: undefined,
    };
    const cli = await resolveCliTestLaunchSpec({ testDir, env }, {
      snapshotDir: join(testDir, 'cli-source'), preferSourceEntrypoint: true,
    });
    try {
      const runCli = (args: string[], stdin?: string | null) => new Promise<unknown>((resolve, reject) => {
        const child = execFile(cli.command, [...cli.args, ...args, '--json'], {
          cwd: cli.cwd ?? testDir, env: { ...env, ...cli.env }, timeout: 60_000,
        }, (error, stdout) => {
          try { resolve(JSON.parse(stdout)); } catch {
            reject(new Error(`CLI printed no JSON envelope (exit ${error?.code ?? 0})`));
          }
        });
        if (stdin !== null) child.stdin?.end(stdin);
      });
      const login = (seed: Uint8Array) => runCli(['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
        JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(seed) } }));

      expect(await login(randomBytes(32))).toMatchObject({
        ok: false, error: { code: 'account-not-found', status: 401, phase: 'challenge_redemption' },
      });
      expect(await login(auth.accountSigningSeed)).toMatchObject({
        ok: true, data: { accountId: expect.any(String), machineId: expect.any(String) },
      });
      expect(await runCli(['auth', 'status'])).toMatchObject({
        ok: true, data: { authenticated: true, encryption: { type: 'none' }, machineRegistered: true },
      });
      expect(await runCli(['auth', 'password', 'remove', '--yes'])).toMatchObject({
        ok: false, error: { code: 'present_user_required' },
      });
      const accountSecurity = await runCli(['auth', 'email', 'change-complete', '--secrets-json-stdin'], null);
      expect(accountSecurity).toMatchObject({
        ok: false, error: { code: 'present_user_required', message: expect.stringMatching(/happier app/i) },
      });
    } finally {
      await cli.cleanup?.();
    }
  }, 300_000);

  it.each(['first', 'partial'] as const)('uses an Account challenge for %s PQ enrollment and only persists terminal authority', async (layout) => {
    const testDir = run.testDir(`auth-recovery-key-pq-enrollment-${layout}`);
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
      },
    });
    const { baseUrl, databaseUrl } = server;
    const auth = await createTestAuth(baseUrl);
    const patchEnrollment = (token: string, operation: object) => fetchJson<unknown>(`${baseUrl}/v1/account/encryption`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(operation),
    });
    const prepare = (token: string) => patchEnrollment(token, { operation: 'prepare_pq_enrollment' });
    const account = await createTestAccountRecoveryAuth(baseUrl, auth);
    const admitted = await prepare(account.token);
    expect(admitted.status).toBe(200);
    expect(admitted.data).toMatchObject({ status: 'ready' });
    const terminal = await createTestTerminalAuth(baseUrl, auth);
    const refused = await prepare(terminal.token);
    expect(refused.status).toBe(403);
    expect(refused.data).toMatchObject({ error: 'present_user_required' });

    const facts = AccountPqEnrollmentMutationResponseV1Schema.parse(admitted.data);
    if (facts.status !== 'ready') throw new Error('Expected initial enrollment facts');
    const { binding, incumbentSignature, possessionSignature } = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId: facts.homeId, accountId: facts.accountId, recoverySecret: auth.accountSigningSeed,
      randomBytes,
    });
    if (layout === 'partial') {
      expect((await patchEnrollment(account.token, {
        operation: 'enroll_pq', mlDsa65Pk: binding.mlDsa65Pk,
        xWingDraft11Pk: binding.xWingDraft11Pk, incumbentSignature, possessionSignature,
      })).status).toBe(200);
      if (!databaseUrl) throw new Error('Expected the test Home SQLite URL');
      const db = await createServerLightDatabaseClient('sqlite', databaseUrl);
      try {
        expect(await db.$transaction(tx => tx.$executeRawUnsafe(
          'UPDATE "Account" SET "pqEnrollmentIncumbentSignature" = NULL WHERE id = ?', facts.accountId,
        ))).toBe(1);
      } finally { await db.$disconnect(); }
      const before = await fetchJson<unknown>(`${baseUrl}/v1/account/encryption/currentness`, {
        headers: { Authorization: `Bearer ${terminal.token}` },
      });
      expect(before.status).toBe(200);
      expect(AccountEncryptionCurrentnessResponseSchema.parse(before.data)).toMatchObject({
        mode: 'e2ee', pqEnrollmentAvailable: true,
      });
      expect(AccountEncryptionCurrentnessResponseSchema.parse(before.data).signedXWingRecipient).toBeUndefined();
    }

    const readAccountSignInIds = async () => {
      const response = await fetchJson<unknown>(`${baseUrl}${ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${account.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(response.status).toBe(200);
      return AccountSignInsListOutputSchema.parse(response.data).signIns
        .filter(signIn => signIn.kind === 'account').map(signIn => signIn.id).sort();
    };
    const accountSignInsBefore = await readAccountSignInIds();
    expect(accountSignInsBefore.length).toBeGreaterThan(0);

    const cliHome = join(testDir, 'cli');
    const profileId = 'pq-enrollment-test';
    const env = {
      ...process.env,
      CI: '1',
      HAPPIER_HOME_DIR: cliHome,
      HAPPIER_ACTIVE_SERVER_ID: profileId,
      HAPPIER_SERVER_URL: baseUrl,
      HAPPIER_LOCAL_SERVER_URL: baseUrl,
      HAPPIER_PUBLIC_SERVER_URL: baseUrl,
      HAPPIER_WEBAPP_URL: baseUrl,
      HAPPIER_TOKEN: undefined,
    };
    const cli = await resolveCliTestLaunchSpec({ testDir, env }, {
      snapshotDir: join(testDir, 'cli-source'), preferSourceEntrypoint: true,
    });
    try {
      const login = await new Promise<unknown>((resolve, reject) => {
        const child = execFile(cli.command, [...cli.args, 'auth', 'recovery-key', 'login', '--secrets-json-stdin', '--json'], {
          cwd: cli.cwd ?? testDir, env: { ...env, ...cli.env }, timeout: 60_000,
        }, (error, stdout) => {
          try { resolve(JSON.parse(stdout)); } catch {
            reject(new Error(`Recovery-key login printed no JSON envelope (exit ${error?.code ?? 0})`));
          }
        });
        child.stdin?.end(JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(auth.accountSigningSeed) } }));
      });
      expect(login).toMatchObject({ ok: true, data: { accountId: facts.accountId } });
      const { token } = JSON.parse(await readFile(join(cliHome, 'servers', profileId, 'access.key'), 'utf8')) as { token: string };
      const currentness = await fetchJson<unknown>(`${baseUrl}/v1/account/encryption/currentness`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(currentness.status).toBe(200);
      expect(AccountEncryptionCurrentnessResponseSchema.parse(currentness.data)).toMatchObject({
        mode: 'e2ee', pqEnrollmentAvailable: true, signedXWingRecipient: { binding },
      });
      const storedAuthority = await prepare(token);
      expect(storedAuthority.status).toBe(403);
      expect(storedAuthority.data).toMatchObject({ error: 'present_user_required' });
      expect(await readAccountSignInIds()).toEqual(accountSignInsBefore);
    } finally {
      await cli.cleanup?.();
    }
  }, 300_000);

  it('re-pairs a retained unbound Machine with the recovery key and restores its Session-start reach', async () => {
    const testDir = run.testDir('auth-recovery-key-re-pair');
    const extraEnv = {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
    };
    server = await startServerLight({ testDir, dbProvider: 'sqlite', extraEnv });
    const { baseUrl, databaseUrl, port } = server;
    if (!databaseUrl) throw new Error('Expected the test Home SQLite URL');
    const account = await createTestAuth(baseUrl);
    const recoveryKey = formatRecoveryKey(account.accountSigningSeed);
    const cliHome = join(testDir, 'cli');
    const profileId = 'repair-test';
    const env = { ...process.env, CI: '1', HAPPIER_HOME_DIR: cliHome, HAPPIER_ACTIVE_SERVER_ID: profileId,
      HAPPIER_SERVER_URL: baseUrl, HAPPIER_LOCAL_SERVER_URL: baseUrl, HAPPIER_PUBLIC_SERVER_URL: baseUrl,
      HAPPIER_WEBAPP_URL: baseUrl, HAPPIER_TOKEN: undefined };
    const cli = await resolveCliTestLaunchSpec({ testDir, env }, {
      snapshotDir: join(testDir, 'cli-source'), preferSourceEntrypoint: true,
    });
    const login = async (args: string[]) => new Promise<unknown>((resolve, reject) => {
      const child = execFile(cli.command, [...cli.args, 'auth', 'login', '--secrets-json-stdin', '--json', ...args], {
        cwd: cli.cwd ?? testDir, env: { ...env, ...cli.env }, timeout: 60_000,
      }, (error, stdout) => {
        try { resolve(JSON.parse(stdout)); } catch {
          const operation = args.includes('--keep-machine-id') ? 'Same-ID re-pair' : 'Initial recovery-key login';
          reject(new Error(`${operation} printed no JSON envelope (exit ${error?.code ?? 0})`));
        }
      });
      child.stdin?.end(JSON.stringify({ v: 1, secrets: { recoveryKey } }));
    });
    const readCredential = async (): Promise<{ token: string }> =>
      JSON.parse(await readFile(join(cliHome, 'servers', profileId, 'access.key'), 'utf8'));
    try {
      const enrolled = await login([]);
      expect(enrolled).toMatchObject({ ok: true, data: { accountId: expect.any(String), machineId: expect.any(String) } });
      const { accountId, machineId } = (enrolled as { data: { accountId: string; machineId: string } }).data;
      const incumbent = await readCredential();
      const features = await fetchJson<{ capabilities: { serverIdentity: { serverIdentityId: string } } }>(`${baseUrl}/v1/features`);
      const homeId = features.data.capabilities.serverIdentity.serverIdentityId;
      const start = (token: string) => {
        const actionId = 'session.spawn_new';
        const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
          binding: { serverIdentityId: homeId, accountId, authentication: { kind: 'terminal', tokenEpoch: 0 },
            actionId, requestId: randomUUID(), target: { kind: 'machine', machineId } },
          input: { executionTarget: { serverId: homeId, machineId }, directory: { kind: 'path', path: testDir } },
          material: { type: 'dataKey', machineKey: account.accountMachineKey }, randomBytes });
        return fetchJson<unknown>(`${baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1(actionId)}`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ v: 1, machineId, envelope }),
        });
      };
      const db = await createServerLightDatabaseClient('sqlite', databaseUrl);
      try {
        expect(await db.$transaction(tx => tx.$executeRawUnsafe(
          'UPDATE "Machine" SET "signInId" = NULL, "installationKeyIsPredecessor" = true WHERE id = ?', machineId,
        ))).toBe(1);
        // Without any limit the unregistered sign-in could start Sessions; under one it has to register again.
        expect(await db.$transaction(tx => tx.$executeRawUnsafe(
          `UPDATE "Account" SET "machineDriveReach" = '{"kind":"own_machine"}' WHERE id = ?`, accountId,
        ))).toBe(1);
      } finally { await db.$disconnect(); }
      await server.stop();
      server = await startServerLight({ testDir, port, dbProvider: 'sqlite', dataDirMode: 'reuse-existing', extraEnv });

      const refused = await start(incumbent.token);
      expect(refused.data).toMatchObject({ code: 'machine_reach_denied', details: { rule: { kind: 'machines', machineIds: [] } } });
      expect(refused.status).toBe(403);
      expect(await login(['--force', '--keep-machine-id'])).toMatchObject({ ok: true, data: { machineId } });
      const repaired = await readCredential();
      expect((await start(repaired.token)).status).toBe(200);
      expect((await start(incumbent.token)).status).toBe(403);
    } finally { await cli.cleanup?.(); }
  }, 300_000);
});

import { afterEach, beforeEach, expect, it } from 'vitest';
import nacl from 'tweetnacl';
import {
  createAccountTokenForTests,
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import {
  createAccountEncryptionCurrentnessFixtureForCredentials,
  createPlainAccountEncryptionCurrentnessFixture,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import {
  createMachineFixture,
  createMachineMetadataFixture,
  createMachineReadBatchResponseFixture,
  createPlainMachineRowFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 as ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { installationRecipientAnswerFixture, installationXWingPublicKeyFixture, installationKeyPairFixture, machineMetadataKeysFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { standardCleanup } from '@/dev/testkit';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import {
  executeOriginalAccountMachineAction,
  isActionMachineMissingAtHome,
} from '@/sync/api/externalActionAccountTransport';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');

beforeEach(() => homes.reset());
afterEach(async () => {
  await standardCleanup();
});

async function setupSessionSendHome(name: string, options?: Readonly<{
  accountEncryptionMode?: 'plain' | 'e2ee';
  publishOwnMachine?: boolean;
  managedMachine?: boolean;
  foreignMachine?: boolean;
  staleInstallationId?: string;
  liveInstallationId?: string;
  machineResourceMode?: 'plain' | 'e2ee';
  authorizationAccountMode?: 'plain' | 'e2ee';
  readBatchReturnsNull?: boolean;
  currentnessSelect?: () => Promise<{ status?: number; body?: unknown }> | { status?: number; body?: unknown };
  onReadBatch?: () => Promise<void> | void;
}>) {
  const mode = options?.accountEncryptionMode ?? 'plain';
  const serverIdentityId = `srv_send_perf_${name}`;
  const token = createAccountTokenForTests('owner', { currentAccount: true });
  const secret = new Uint8Array(32).fill(46);
  const e2eeCredentials = { token, secret: encodeBase64(secret, 'base64url') };
  const serverId = await homes.addHome({
    name: `Send perf ${name}`,
    serverUrl: `https://send-perf-${name}.test`,
    serverIdentityId,
    accountId: 'owner',
    currentAccount: true,
    accountEncryptionMode: mode,
    ...(mode === 'e2ee' ? { credentials: e2eeCredentials } : {}),
  });
  const defaultCurrentness = mode === 'e2ee'
    ? createAccountEncryptionCurrentnessFixtureForCredentials(e2eeCredentials)
    : createPlainAccountEncryptionCurrentnessFixture();
  homes.answer(serverId, '/v1/account/encryption/currentness', { body: defaultCurrentness });

  const scope = { serverId, accountId: 'owner' };
  storage.getState().activateProfileScope(scope);
  const machineId = `machine-${name}`;
  const liveInstallationId = options?.liveInstallationId ?? 'inst-live-1';
  const sessionId = `session-${name}`;
  const custodian = options?.foreignMachine ? { accountId: 'lender', displayName: 'Lender' } : undefined;

  const boundary = await answerExternalActionAccountForHome(homes, serverId, {
    machineId,
    installationId: liveInstallationId,
    actionId: ACTION_ID,
    sessionId,
    tokenEpoch: 0,
    requesterInvocation: 'required',
    ...(custodian ? { custodian, sharedMachineRole: 'use', accessClass: 'full' } : {}),
    execute: () => ({ status: 'accepted', localId: `local-${name}` }),
  });

  if (options?.authorizationAccountMode && options.authorizationAccountMode !== mode) {
    const authPath = `POST /v1/actions/${ACTION_ID}/execution-authorization`;
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(51));
    homes.answer(serverId, authPath, {
      select: (body) => {
        const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return {
          body: {
            v: 1,
            token: 'home-proof-mismatch',
            installationRecipient: installationRecipientAnswerFixture(keys, liveInstallationId),
            binding: {
              serverIdentityId,
              accountId: scope.accountId,
              authentication: { kind: 'account' as const, tokenEpoch: 0 },
              actionId: ACTION_ID,
              requestId: parsed.envelope.requestId,
              target: parsed.envelope.target,
              machineId,
              installationId: liveInstallationId,
              custodianAccountId: scope.accountId,
              accountEncryptionMode: options.authorizationAccountMode!,
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(parsed.envelope),
            },
          },
        };
      },
    });
  }

  const resourceMode = options?.machineResourceMode ?? mode;
  const managedMachineRef = options?.managedMachine
    ? { homeId: serverIdentityId, managedId: `managed-${name}` }
    : null;

  const liveRow = {
    ...createPlainMachineRowFixture({
      id: machineId,
      accountId: scope.accountId,
      machine: createMachineFixture({
        id: machineId,
        active: true,
        activeAt: Date.now(),
        installationId: liveInstallationId,
        installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
        managedMachineRef,
        ...(custodian ? { accessClass: 'full' } : {}),
        access: {
          role: custodian ? 'use' : 'manage',
          custodian: custodian ?? { accountId: scope.accountId, displayName: 'Owner' },
          resourceMode,
          accessState: 'ready',
        },
      }),
    }),
    installationId: liveInstallationId,
    installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
    managedMachineRef,
  };

  homes.answer(serverId, 'POST /v1/machines/read-batch', {
    select: async (body) => {
      await options?.onReadBatch?.();
      return {
        body: await createMachineReadBatchResponseFixture(body, (id) => {
          if (options?.readBatchReturnsNull) return null;
          return id === liveRow.id ? liveRow : null;
        }).json(),
      };
    },
  });

  if (options?.currentnessSelect) {
    homes.answer(serverId, '/v1/account/encryption/currentness', {
      select: async () => await options.currentnessSelect!(),
    });
  }

  if (options?.publishOwnMachine) {
    const installedKeyBase64Url = boundary.machine.installationMlDsa65PublicKey!;
    await publishMachineInventoryForTest(scope, [
      createMachineFixture({
        id: machineId,
        active: true,
        activeAt: Date.now(),
        storageMode: resourceMode,
        installationId: options.staleInstallationId ?? liveInstallationId,
        installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
        metadata: createMachineMetadataFixture(machineMetadataKeysFixture(installedKeyBase64Url)),
        managedMachineRef,
        access: {
          role: 'manage',
          custodian: { accountId: scope.accountId, displayName: 'Owner' },
          resourceMode,
          accessState: 'ready',
        },
      }),
    ]);
  }

  const runSend = async (requestId: string, route?: Readonly<{
    activeSessionId?: string;
    authority?: 'present_user' | 'account_automation';
  }>) => {
    const account = await captureLazyActionAccountContext(serverId, undefined, undefined, scope);
    try {
      return await executeOriginalAccountMachineAction({
        account,
        actionId: ACTION_ID,
        machineId,
        requestId,
        input: { sessionId, message: 'hello from perf test' },
        ...(route ? { activeSessionId: route.activeSessionId } : { sessionTarget: { kind: 'session', sessionId } as const }),
        authority: route?.authority ?? 'present_user',
        invocation: {
          surface: 'ui',
          authority: route?.authority ?? 'present_user',
          caller: { kind: 'host' },
        },
      });
    } finally {
      account.dispose();
    }
  };

  return { serverId, serverIdentityId, scope, machineId, sessionId, e2eeCredentials, runSend };
}

it.each([
  { name: 'foreign-active-person', foreignMachine: true, active: true, authority: 'present_user', expected: 'session' },
  { name: 'own-active-person', foreignMachine: false, active: true, authority: 'present_user', expected: 'machine' },
  { name: 'foreign-stopped-person', foreignMachine: true, active: false, authority: 'present_user', expected: 'machine' },
  { name: 'foreign-active-automation', foreignMachine: true, active: true, authority: 'account_automation', expected: 'machine' },
] as const)('addresses $name Send to the $expected in the Home mint', async ({ name, foreignMachine, active, authority, expected }) => {
  const { runSend, sessionId, machineId } = await setupSessionSendHome(name, { foreignMachine });
  const result = await runSend(`req-${name}`, { authority, ...(active ? { activeSessionId: sessionId } : {}) });
  const requests = homes.requestsFor(`/v1/actions/${ACTION_ID}/execution-authorization`);
  expect(requests.map(request => ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.input).envelope.target))
    .toEqual([expected === 'session' ? { kind: 'session', sessionId } : { kind: 'machine', machineId }]);
  expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
});

it('skips /v1/machines/read-batch on session.message.send for a settled own unmanaged persistent Machine while keeping live currentness and execution-authorization', async () => {
  const { runSend } = await setupSessionSendHome('settled-unmanaged', {
    accountEncryptionMode: 'plain',
    publishOwnMachine: true,
    managedMachine: false,
  });

  const beforeCurrentness = homes.requestsFor('/v1/account/encryption/currentness').length;
  const result = await runSend('req-settled-1');
  expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(0);
  expect(homes.requestsFor('/v1/account/encryption/currentness').length - beforeCurrentness).toBe(1);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}/execution-authorization`)).toHaveLength(1);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(1);
});

it('recovers after a stale settled own-Machine installationId refusal on Send 1 without reloading the App or auto-resending', async () => {
  const { runSend } = await setupSessionSendHome('reinstalled-recovery', {
    accountEncryptionMode: 'plain',
    publishOwnMachine: true,
    managedMachine: false,
    staleInstallationId: 'inst-old-reinstalled',
    liveInstallationId: 'inst-new-live',
  });

  // Send 1: uses settled row, Home refuses with live installation mismatch, zero auto-resend.
  const first = await runSend('req-reinstall-1');
  expect(first).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
  expect('effectAttempted' in first ? first.effectAttempted : false).toBe(false);
  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(0);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}/execution-authorization`)).toHaveLength(1);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(0);

  // Send 2: without reloading App or updating local store, reads Machine live and succeeds.
  const second = await runSend('req-reinstall-2');
  expect(second).toMatchObject({ ok: true, result: { status: 'accepted' } });
  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(1);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}/execution-authorization`)).toHaveLength(2);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(1);
});

it('still reads /v1/machines/read-batch live for a managed own Machine and overlaps it in parallel with live encryption/currentness', async () => {
  const readBatchArrived = createDeferred<void>();
  const currentnessArrived = createDeferred<void>();
  const releaseBoth = createDeferred<void>();
  let inFlight = 0;
  let maxInFlight = 0;

  const { runSend } = await setupSessionSendHome('managed-parallel', {
    accountEncryptionMode: 'plain',
    publishOwnMachine: true,
    managedMachine: true,
    onReadBatch: async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      readBatchArrived.resolve();
      await releaseBoth.promise;
      inFlight -= 1;
    },
    currentnessSelect: async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      currentnessArrived.resolve();
      await releaseBoth.promise;
      inFlight -= 1;
      return { body: createPlainAccountEncryptionCurrentnessFixture() };
    },
  });

  const beforeCurrentness = homes.requestsFor('/v1/account/encryption/currentness').length;
  const pending = runSend('req-managed-parallel');
  const bothArrived = await Promise.race([
    Promise.all([readBatchArrived.promise, currentnessArrived.promise]).then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
  ]);
  releaseBoth.resolve();

  const result = await pending;
  expect(bothArrived).toBe(true);
  expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
  expect(maxInFlight).toBe(2);
  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(1);
  expect(homes.requestsFor('/v1/account/encryption/currentness').length - beforeCurrentness).toBe(1);
});

it('lets the Machine refusal win over a parallel encryption/currentness error with zero unhandled rejections', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);

  try {
    const readBatchArrived = createDeferred<void>();
    const currentnessArrived = createDeferred<void>();
    const releaseBoth = createDeferred<void>();

    const { runSend } = await setupSessionSendHome('machine-refusal-wins', {
      accountEncryptionMode: 'plain',
      publishOwnMachine: false,
      readBatchReturnsNull: true,
      onReadBatch: async () => {
        readBatchArrived.resolve();
        await releaseBoth.promise;
      },
      currentnessSelect: async () => {
        currentnessArrived.resolve();
        await releaseBoth.promise;
        return { status: 500, body: { error: 'internal' } };
      },
    });

    const pending = runSend('req-refusal-wins');
    const bothArrived = await Promise.race([
      Promise.all([readBatchArrived.promise, currentnessArrived.promise]).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
    ]);
    releaseBoth.resolve();

    const result = await pending;
    expect(bothArrived).toBe(true);
    expect(result).toMatchObject({ ok: false, errorCode: 'access_denied', effectAttempted: false });
    expect(isActionMachineMissingAtHome(result)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

it('refuses when the Account switches plain to e2ee between parallel Machine and currentness reads, never sending in plaintext', async () => {
  const switchedCredentials = {
    token: createAccountTokenForTests('owner', { currentAccount: true }),
    secret: encodeBase64(new Uint8Array(32).fill(52), 'base64url'),
  };
  const { runSend } = await setupSessionSendHome('switch-plain-to-e2ee', {
    accountEncryptionMode: 'plain',
    publishOwnMachine: false,
    machineResourceMode: 'plain',
    currentnessSelect: () => ({
      body: createAccountEncryptionCurrentnessFixtureForCredentials(switchedCredentials),
    }),
  });

  const result = await runSend('req-switch-1');
  expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(0);
});

it('refuses when the signed authorization reports e2ee after a plain fresh-authority answer', async () => {
  const { runSend } = await setupSessionSendHome('switch-before-mint', {
    accountEncryptionMode: 'plain',
    publishOwnMachine: true,
    managedMachine: false,
    machineResourceMode: 'plain',
    authorizationAccountMode: 'e2ee',
  });

  const result = await runSend('req-switch-mint');
  expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(0);
});

it('fails closed when parallel fresh-authority reports a replaced recovery key (rotatedContentKeyFingerprint) absent on this device', async () => {
  const rotatedCreds = {
    token: createAccountTokenForTests('owner', { currentAccount: true }),
    secret: encodeBase64(new Uint8Array(32).fill(46), 'base64url'),
  };
  const { runSend } = await setupSessionSendHome('rotated-recovery-key', {
    accountEncryptionMode: 'e2ee',
    publishOwnMachine: false,
    machineResourceMode: 'e2ee',
    currentnessSelect: () => ({
      body: {
        ...createAccountEncryptionCurrentnessFixtureForCredentials(rotatedCreds),
        accountScopedWriteV2At: Date.now(),
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(32).fill(99)),
      },
    }),
  });

  const result = await runSend('req-rotated-key');
  expect(result).toMatchObject({ ok: false });
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(0);
});

it('keeps live currentness (once), execution-authorization, and own-computer key pin on e2ee settled own unmanaged session.message.send with 0 /v1/machines/read-batch when activeContentRoot is absent (dataKey credentials)', async () => {
  const token = createAccountTokenForTests('owner', { currentAccount: true });
  const keyPair = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(47));
  const dataKeyCredentials = {
    token,
    encryption: {
      publicKey: encodeBase64(keyPair.publicKey),
      machineKey: encodeBase64(keyPair.secretKey),
    },
  };
  const serverIdentityId = 'srv_send_perf_e2ee_datakey';
  const serverId = await homes.addHome({
    name: 'Send perf e2ee datakey',
    serverUrl: 'https://send-perf-e2ee-datakey.test',
    serverIdentityId,
    accountId: 'owner',
    currentAccount: true,
    accountEncryptionMode: 'e2ee',
    credentials: dataKeyCredentials,
  });
  homes.answer(serverId, '/v1/account/encryption/currentness', {
    body: createAccountEncryptionCurrentnessFixtureForCredentials(dataKeyCredentials),
  });
  const scope = { serverId, accountId: 'owner' };
  storage.getState().activateProfileScope(scope);
  const machineId = 'machine-e2ee-datakey';
  const installationId = 'inst-e2ee-datakey';
  const sessionId = 'session-e2ee-datakey';

  const boundary = await answerExternalActionAccountForHome(homes, serverId, {
    machineId,
    installationId,
    actionId: ACTION_ID,
    sessionId,
    tokenEpoch: 0,
    requesterInvocation: 'required',
    execute: () => ({ status: 'accepted', localId: 'local-e2ee-datakey' }),
  });

  const installedKeyBase64Url = boundary.machine.installationMlDsa65PublicKey!;
  await publishMachineInventoryForTest(scope, [
    createMachineFixture({
      id: machineId,
      active: true,
      activeAt: Date.now(),
      storageMode: 'e2ee',
      installationId,
      installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
      metadata: createMachineMetadataFixture(machineMetadataKeysFixture(installedKeyBase64Url)),
      managedMachineRef: null,
      access: {
        role: 'manage',
        custodian: { accountId: scope.accountId, displayName: 'Owner' },
        resourceMode: 'e2ee',
        accessState: 'ready',
      },
    }),
  ]);

  const beforeCurrentness = homes.requestsFor('/v1/account/encryption/currentness').length;
  const account = await captureLazyActionAccountContext(serverId, undefined, undefined, scope);
  try {
    const result = await executeOriginalAccountMachineAction({
      account,
      actionId: ACTION_ID,
      machineId,
      requestId: 'req-e2ee-datakey-1',
      input: { sessionId, message: 'hello e2ee datakey' },
      sessionTarget: { kind: 'session', sessionId },
      authority: 'present_user',
      invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
    });
    expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
  } finally {
    account.dispose();
  }
  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(0);
  expect(homes.requestsFor('/v1/account/encryption/currentness').length - beforeCurrentness).toBe(1);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}/execution-authorization`)).toHaveLength(1);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(1);

  // Without a local opened key pin (activeContentRoot absent), readOwnSignInExecutorKeyPin still refuses before posting.
  await publishMachineInventoryForTest(scope, [
    createMachineFixture({
      id: machineId,
      active: true,
      activeAt: Date.now(),
      storageMode: 'e2ee',
      installationId,
      installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
      metadata: createMachineMetadataFixture({}),
      managedMachineRef: null,
      access: {
        role: 'manage',
        custodian: { accountId: scope.accountId, displayName: 'Owner' },
        resourceMode: 'e2ee',
        accessState: 'ready',
      },
    }),
  ]);
  const account2 = await captureLazyActionAccountContext(serverId, undefined, undefined, scope);
  try {
    const refused = await executeOriginalAccountMachineAction({
      account: account2,
      actionId: ACTION_ID,
      machineId,
      requestId: 'req-e2ee-datakey-unbound',
      input: { sessionId, message: 'hello e2ee unbound' },
      sessionTarget: { kind: 'session', sessionId },
      authority: 'present_user',
      invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
    });
    expect(refused).toMatchObject({ ok: false, errorCode: 'installation_key_unbound', effectAttempted: false });
  } finally {
    account2.dispose();
  }
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(1);
});

it('still runs readOwnSignInExecutorKeyPin before sealing/posting when activeContentRoot is present and refuses an unbound own unmanaged Machine', async () => {
  const secret = new Uint8Array(32).fill(63);
  const contentRoot = deriveAccountContentRootV2(secret);
  const token = createAccountTokenForTests('owner', { currentAccount: true });
  const credentials = { token, secret: encodeBase64(secret, 'base64url') };
  const serverIdentityId = 'srv_send_perf_active_root';
  const serverId = await homes.addHome({
    name: 'Send perf active root',
    serverUrl: 'https://send-perf-active-root.test',
    serverIdentityId,
    accountId: 'owner',
    currentAccount: true,
    accountEncryptionMode: 'e2ee',
    credentials,
  });
  homes.answer(serverId, '/v1/account/encryption/currentness', {
    body: {
      ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
      accountScopedWriteV2At: 1,
      pqEnrollmentAvailable: true,
    },
  });
  const scope = { serverId, accountId: 'owner' };
  storage.getState().activateProfileScope(scope);
  const machineId = 'machine-active-root';
  const installationId = 'inst-active-root';
  const sessionId = 'session-active-root';
  const keys = installationKeyPairFixture(new Uint8Array(32).fill(64));
  const xWingPublicKey = installationXWingPublicKeyFixture(keys.publicKey);
  const pubBase64Url = encodeBase64(keys.publicKey, 'base64url');
  let bindSelfSeal = false;

  homes.answer(serverId, 'POST /v1/machines/read-batch', {
    select: async (body) => ({
      body: await createMachineReadBatchResponseFixture(body, (id) => id !== machineId ? null : ({
        ...createPlainMachineRowFixture({ id: machineId, accountId: scope.accountId }),
        accessClass: 'full' as const,
        installationId,
        installationMlDsa65PublicKey: pubBase64Url,
        installationXWingPublicKey: encodeBase64(xWingPublicKey, 'base64url'),
        access: { custodian: { accountId: scope.accountId, displayName: 'Owner' }, role: 'manage' as const, resourceMode: 'e2ee' as const, accessState: 'ready' as const },
        ...(bindSelfSeal ? {
          installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({
            contentRoot,
            randomBytes: getRandomBytes,
            target: { homeId: serverIdentityId, accountId: scope.accountId, machineId, installationId, installationMlDsa65PublicKey: keys.publicKey, installationXWingPublicKey: xWingPublicKey },
          }),
        } : {}),
      })).json(),
    }),
  });
  homes.answer(serverId, `POST /v1/actions/${ACTION_ID}/execution-authorization`, {
    select: (body) => {
      const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      return {
        body: {
          v: 1,
          token: 'home-proof-active-root',
          installationRecipient: installationRecipientAnswerFixture(keys, installationId),
          binding: {
            serverIdentityId,
            accountId: scope.accountId,
            authentication: { kind: 'account' as const, tokenEpoch: 0 },
            actionId: ACTION_ID,
            requestId: envelope.requestId,
            target: envelope.target,
            machineId,
            installationId,
            custodianAccountId: scope.accountId,
            accountEncryptionMode: 'e2ee' as const,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
          },
        },
      };
    },
  });
  homes.answer(serverId, `POST /v1/actions/${ACTION_ID}`, {
    body: { v: 1, actionId: ACTION_ID, requestId: 'req-active-root-2', execution: { ok: true, result: { status: 'accepted', localId: 'loc-ar' } } },
  });

  await publishMachineInventoryForTest(scope, [
    createMachineFixture({
      id: machineId,
      active: true,
      activeAt: Date.now(),
      storageMode: 'e2ee',
      installationId,
      installationMlDsa65PublicKey: pubBase64Url,
      metadata: createMachineMetadataFixture(machineMetadataKeysFixture(pubBase64Url)),
      access: { role: 'manage', custodian: { accountId: scope.accountId, displayName: 'Owner' }, resourceMode: 'e2ee', accessState: 'ready' },
    }),
  ]);

  const runOnce = async (requestId: string) => {
    const account = await captureLazyActionAccountContext(serverId, undefined, undefined, scope);
    try {
      return await executeOriginalAccountMachineAction({
        account,
        actionId: ACTION_ID,
        machineId,
        requestId,
        input: { sessionId, message: 'hello active root' },
        sessionTarget: { kind: 'session', sessionId },
        authority: 'present_user',
        invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
      });
    } finally {
      account.dispose();
    }
  };

  // Unbound computer: readOwnSignInExecutorKeyPin MUST still refuse before posting.
  const refused = await runOnce('req-active-root-1');
  expect(refused).toMatchObject({ ok: false, errorCode: 'installation_key_unbound', effectAttempted: false });
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(0);

  // Bound computer: live key pin passes and request is posted to /v1/actions/session.message.send.
  // (The post itself is verified; encryption/currentness ran only once per send, not twice.)
  bindSelfSeal = true;
  const beforeSecondCurrentness = homes.requestsFor('/v1/account/encryption/currentness').length;
  await runOnce('req-active-root-2');
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(1);
  expect(homes.requestsFor('/v1/account/encryption/currentness').length - beforeSecondCurrentness).toBe(1);
});

it('preserves stopped own unmanaged computer deleted-at-Home unavailable outcome in sessionMessageDelivery when settled row was used', async () => {
  const { serverId, scope, machineId, sessionId } = await setupSessionSendHome('stopped-deleted', {
    accountEncryptionMode: 'plain',
    publishOwnMachine: true,
    managedMachine: false,
    readBatchReturnsNull: true,
  });
  homes.answer(serverId, `POST /v1/actions/${ACTION_ID}/execution-authorization`, {
    status: 403,
    body: { error: 'invalid_request', code: 'access_denied' },
  });

  const { createSessionMessageDelivery } = await import('@/sync/ops/actions/sessionMessageDelivery');
  const account = await captureLazyActionAccountContext(serverId, undefined, undefined, scope);
  try {
    const deliver = createSessionMessageDelivery({
      account,
      authoredInApp: true,
      assertExpectedAccount() {},
      async startStoppedSession() {
        return null;
      },
      async readTarget() {
        return {
          session: {
            id: sessionId,
            active: false,
            archivedAt: null,
            encryptionMode: 'plain',
            metadata: { machineId, path: '/tmp', host: 'own-host' },
          } as never,
          target: { machineId, path: '/tmp', host: 'own-host' } as never,
        };
      },
    });
    const delivered = await deliver({
      sessionId,
      serverId,
      localId: 'local-stopped-deleted',
      message: 'hello stopped deleted',
      requestedAction: { v: 1, kind: 'send_now' },
      authoredInput: { localId: 'local-stopped-deleted', message: 'hello stopped deleted' },
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
    });
    expect(delivered).toEqual({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' });
    // First attempt skipped read-batch via settled row, hit 403 on mint, and sessionMessageDelivery confirmed notFound once.
    expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(1);
    expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(0);
  } finally {
    account.dispose();
  }
});

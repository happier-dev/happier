import { randomUUID } from 'node:crypto';
import { installationRecipientFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import tweetnacl from 'tweetnacl';
import { Server } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  MACHINE_PLAIN_DATA_KEY_MARKER,
  decodeBase64,
  encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx as setMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { readSqlTelemetrySummary, withSqlTelemetryScope } from '@/utils/sqlTelemetry';
import { prepareManagedFiniteActionWake, readCurrentManagedFiniteWakeCustodyInTx } from './managedWake';
import { resolveManagedPresetPool } from './machinePresetPool';
import { storeOpaquePresetLaunch } from './managedRows';

const HOME_ID = `srv_${'a'.repeat(32)}`;
const LAUNCH = {
  provider: { pluginId: 'happier.machine.lima', localId: 'lima' },
  schemaVersion: 1 as const,
  name: 'W87 Pool Sandbox',
  choices: { image: 'linux' },
};

describe('W87 server warm wake & pool sandbox start tx cost contracts', () => {
  let harness: LightSqliteHarness;

  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-w87-server-',
      initAuth: true,
      initEncrypt: true,
      env: {
        HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
        HAPPIER_SQL_TELEMETRY: '1',
        HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
      },
    });
    await getOrCreateServerIdentityId();
  }, 120_000);

  afterAll(async () => {
    await harness.close();
  });

  async function seedStoppedManagedSandbox(crossAccount: boolean) {
    const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
    const requester = crossAccount
      ? await db.account.create({ data: { encryptionMode: 'plain' } })
      : custodian;
    const controllerKeys = tweetnacl.sign.keyPair();
    const guestKeys = tweetnacl.sign.keyPair();
    const controllerInstallationId = randomUUID();
    const controllerRecipient = installationRecipientFixture(controllerKeys, controllerInstallationId);
    const controller = await db.machine.create({
      data: {
        id: randomUUID(),
        accountId: custodian.id,
        installationId: controllerInstallationId,
        active: true,
        installationPublicKey: new Uint8Array(controllerKeys.publicKey),
        installationXWingPublicKey: new Uint8Array(controllerRecipient.installationXWing.publicKey),
        installationXWingKeySignature: Uint8Array.from(decodeBase64(controllerRecipient.installationXWingKeySignature!, 'base64url')),
        metadata: encodePlainMachineStoredContent({
          host: 'controller', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/c', happyHomeDir: '/home/c/.happier',
        }),
        dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: {
          externalActionExecutionAuthorization: { protocolVersions: [1] },
          projectFiniteExecution: { protocolVersions: [1] },
          requesterExecutionIsolation: { protocolVersions: [1] },
        },
      },
    });
    const guest = await db.machine.create({
      data: {
        id: randomUUID(),
        accountId: custodian.id,
        installationId: randomUUID(),
        active: false,
        installationPublicKey: new Uint8Array(guestKeys.publicKey),
        metadata: encodePlainMachineStoredContent({
          host: 'guest', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/g', happyHomeDir: '/home/g/.happier',
        }),
        dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: {
          externalActionExecutionAuthorization: { protocolVersions: [1] },
          projectFiniteExecution: { protocolVersions: [1] },
          requesterExecutionIsolation: { protocolVersions: [1] },
        },
      },
    });
    if (crossAccount) {
      for (const machine of [controller, guest]) {
        await inTx(async (tx) => {
          await setMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id,
            machineId: machine.id,
            principal: { kind: 'account', accountId: requester.id },
            level: 'admin',
          });
        });
      }
    }
    const row = await db.managedMachine.create({
      data: {
        homeId: HOME_ID,
        custodianAccountId: custodian.id,
        controllerMachineId: controller.id,
        controllerInstallationId: controller.installationId!,
        admittedActionRequestId: randomUUID(),
        admittedInput: {},
        allocation: 'bound',
        creationState: 'active',
        launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Warm', choices: {} },
        resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
        enrolledMachineId: guest.id,
        desired: 'stop',
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: true,
        observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
      },
    });
    const requestId = randomUUID();
    const actionOrigin = await auth.mintExternalActionExecutionAuthorization({
      accountId: requester.id,
      authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
      serverIdentityId: HOME_ID,
      machineId: guest.id,
      actionId: 'projects.script.run',
      requestId,
      requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: guest.id },
    });
    return { custodian, requester, controller, guest, row, actionOrigin };
  }

  it('preserves same-account warm sandbox wake readiness and 3 total tx (2 Machine read-snapshots) contract', async () => {
    const fixture = await seedStoppedManagedSandbox(false);
    const forwardRpc = vi.fn(async () => ({
      ok: true as const,
      result: { ok: true, result: { kind: 'accepted', managedId: fixture.row.id, intentRevision: 1, operation: { operationId: 'native-policy' } } },
    }));

    const measured = await withSqlTelemetryScope(async () => {
      const result = await prepareManagedFiniteActionWake({
        io: new Server(),
        actionOrigin: fixture.actionOrigin,
        signal: new AbortController().signal,
        forwardRpc: forwardRpc as unknown as Parameters<typeof prepareManagedFiniteActionWake>[0]['forwardRpc'],
      });
      return { result, summary: readSqlTelemetrySummary()! };
    });

    expect(measured.result).toMatchObject({ kind: 'ready' });
    expect(forwardRpc).toHaveBeenCalledTimes(1);
    expect(measured.summary.txCount).toBe(3);
  });

  it('folds cross-account warm sandbox wake custody check into Tx #2 (4 -> 3 total tx, 3 -> 1 token verifications)', async () => {
    const fixture = await seedStoppedManagedSandbox(true);
    const custody = await inTx((tx) => readCurrentManagedFiniteWakeCustodyInTx(tx, { actionOrigin: fixture.actionOrigin }));
    expect(custody).not.toBeNull();
    if (!custody) throw new Error('Expected managedFiniteWake custody for cross-account fixture');
    const actionOriginWithCustody = {
      ...fixture.actionOrigin,
      managedFiniteWake: {
        ...custody,
        requesterAccountContext: {
          kind: 'installation_sealed_v1' as const,
          installationId: fixture.controller.installationId!,
          ciphertext: 'controller_box',
        },
      },
    };
    const forwardRpc = vi.fn(async () => ({
      ok: true as const,
      result: { ok: true, result: { kind: 'accepted', managedId: fixture.row.id, intentRevision: 1, operation: { operationId: 'native-policy' } } },
    }));
    const verifySpy = vi.spyOn(auth, 'verifyExternalActionExecutionAuthorization');
    try {
      const measured = await withSqlTelemetryScope(async () => {
        const result = await prepareManagedFiniteActionWake({
          io: new Server(),
          actionOrigin: actionOriginWithCustody,
          signal: new AbortController().signal,
          forwardRpc: forwardRpc as unknown as Parameters<typeof prepareManagedFiniteActionWake>[0]['forwardRpc'],
        });
        return { result, summary: readSqlTelemetrySummary()! };
      });

      expect(measured.result).toMatchObject({ kind: 'ready' });
      expect(forwardRpc).toHaveBeenCalledTimes(1);
      expect(measured.summary.txCount).toBe(3);
      expect(verifySpy).toHaveBeenCalledTimes(1);
    } finally {
      verifySpy.mockRestore();
    }
  });

  it('resolves pool-backed sandbox start with repository locality in 2 DB transactions (down from 3) while preserving presence error precedence', async () => {
    const suffix = randomUUID().slice(0, 8);
    const custodianId = `w87-custodian-${suffix}`;
    const requesterId = `w87-requester-${suffix}`;
    await db.account.createMany({
      data: [
        { id: custodianId, publicKey: null, encryptionMode: 'plain' },
        { id: requesterId, publicKey: null, encryptionMode: 'plain' },
      ],
    });
    const team = await db.team.create({ data: { name: `W87 Pool Team ${suffix}` } });
    await db.teamMembership.createMany({
      data: [
        { teamId: team.id, accountId: custodianId, role: 'admin' },
        { teamId: team.id, accountId: requesterId, role: 'member' },
      ],
    });
    const poolId = randomUUID();
    const presetId = `w87-preset-${suffix}`;
    const controllers: Array<{ machineId: string; installationId: string; managedId: string }> = [];
    for (let i = 0; i < 3; i += 1) {
      const machineId = `w87-ctrl-${suffix}-${i}`;
      const installationId = `w87-inst-${suffix}-${i}`;
      await db.machine.create({
        data: {
          id: machineId,
          accountId: custodianId,
          metadata: '{}',
          kind: 'persistent',
          active: true,
          installationId,
          installationPublicKey: new Uint8Array(tweetnacl.sign.keyPair().publicKey),
        },
      });
      controllers.push({ machineId, installationId, managedId: `w87-managed-${suffix}-${i}` });
    }
    await db.machinePool.create({
      data: {
        id: poolId,
        accountId: custodianId,
        teamId: team.id,
        name: storedPlainPrivateLabel(`W87 Team Pool ${suffix}`),
        members: {
          create: controllers.map(({ machineId }) => ({
            machineId,
            priorityTier: 0,
            enabled: true,
          })),
        },
      },
    });
    await db.managedMachinePreset.create({
      data: {
        id: presetId,
        homeId: HOME_ID,
        teamId: team.id,
        teamAcquireDelegated: true,
        name: '',
        revision: 0,
        configurationRevision: 0,
        launch: storeOpaquePresetLaunch({
          controllerPoolId: poolId,
          contentEncryptionMode: 'plain',
          content: { t: 'plain', v: { v: 1, name: `W87 Preset ${suffix}`, launch: LAUNCH } },
          recipients: [],
        }),
      },
    });
    const baseTime = Date.now() - 60_000;
    await db.managedMachine.createMany({
      data: controllers.map((c, idx) => ({
        id: c.managedId,
        homeId: HOME_ID,
        custodianAccountId: custodianId,
        controllerMachineId: c.machineId,
        controllerInstallationId: c.installationId,
        presetId,
        presetRevision: 0,
        presetConfigurationRevision: 0,
        admittedActionRequestId: c.managedId,
        admittedInput: {
          acquisitionMode: 'resource-bound',
          reuseIdle: true,
          resourceBoundSessionEnded: true,
          enrollmentAccountId: requesterId,
        },
        launch: { contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'x', launch: LAUNCH } }, recipients: [] },
        allocation: 'bound',
        creationState: 'active',
        desired: 'start',
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
        createdAt: new Date(baseTime + idx * 1000),
      })),
    });

    const preferredMachineId = controllers[2]!.machineId;
    const measured = await withSqlTelemetryScope(async () => {
      const result = await resolveManagedPresetPool({
        accountId: requesterId,
        input: {
          purpose: 'managed-preset',
          poolId,
          requestKey: `req-${poolId}`,
          preset: { homeId: HOME_ID, id: presetId, revision: 0 },
        },
        readMachinePresence: async () => ({
          state: 'known',
          machineIds: new Set(controllers.map((c) => c.machineId)),
        }),
        repositoryLookup: {
          repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier-dev/happier' },
          forwardRpcForUser: async (req) => {
            const body = req.params as { machineId: string };
            return {
              ok: true as const,
              result: { status: body.machineId === preferredMachineId ? 'present' : 'absent' },
            };
          },
        },
      });
      return { result, summary: readSqlTelemetrySummary()! };
    });

    expect(measured.result.ok).toBe(true);
    expect(measured.result.value).toMatchObject({
      kind: 'resolved',
      machineId: preferredMachineId,
      repositoryLocality: 'matched',
    });
    expect(measured.summary.txCount).toBe(2);

    const unavailableResult = await resolveManagedPresetPool({
      accountId: requesterId,
      input: {
        purpose: 'managed-preset',
        poolId,
        requestKey: `req-unavail-${poolId}`,
        preset: { homeId: HOME_ID, id: presetId, revision: 0 },
      },
      readMachinePresence: async () => ({ state: 'unavailable' }),
      repositoryLookup: {
        repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier-dev/happier' },
        forwardRpcForUser: async () => ({ ok: false as const, error: 'unexpected' }),
      },
    });
    expect(unavailableResult.value).toMatchObject({ kind: 'unavailable', reason: 'presence_unavailable' });
  });
});

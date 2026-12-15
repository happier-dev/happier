import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';

import {
  encodeBase64,
  type ActionExecutorContext,
} from '@happier-dev/protocol';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import type { AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';

import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { openCliMachinePresetsForRequester } from './presetRequesterOpening';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';

const tokenFor = (sub: string) =>
  `fixture.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;

describe('openCliMachinePresetsForRequester', () => {
  let app = fastify();
  let restore = () => {};
  beforeEach(() => {
    app = fastify();
    restore = installAxiosFastifyAdapter({
      app,
      origin: 'http://account.test',
    });
  });
  afterEach(async () => {
    restore();
    await app.close();
  });

  async function ownSealedPreset(key: Uint8Array) {
    const homeId = 'srv_12345678901234567890123456789012';
    const contentRoot = deriveAccountContentRootV2(key);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(key).publicKey;
    const encryption = { type: 'dataKey' as const, machineKey: key, publicKey, contentRoot };
    const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId, accountId: 'owner', recoverySecret: key,
      randomBytes: (length) => new Uint8Array(length).fill(61),
    });
    const sealed = await sealManagedMachinePresetContentV1({
      presetId: 'own-preset',
      homeId,
      actor: { accountId: 'owner', readXWingPublicKey: () => readOwnAccountXWingPublicKey({ encryption }) },
      mode: 'e2ee',
      content: {
        v: 1,
        name: 'Private',
        launch: {
          provider: { pluginId: 'happier.machine.lima', localId: 'lima' },
          schemaVersion: 1,
          name: 'gpu',
          choices: {},
        },
      },
      recipientCensus: [
        SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
          account: {
            kind: 'account',
            accountId: 'owner',
            firstName: 'o',
            lastName: null,
            username: 'o',
            avatarUrl: null,
          },
          readiness: {
            status: 'available',
            contentPublicKey: encodeBase64(publicKey, 'base64'),
            contentPublicKeyFingerprint:
              computeContentPublicKeyFingerprint(publicKey),
          },
          envelopeStatus: 'missing',
          signedXWingRecipient,
          recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk,
        }),
      ],
      randomBytes: (length) => new Uint8Array(length).fill(61),
    });
    app.get('/v1/account/encryption/currentness', async () =>
      AccountEncryptionCurrentnessResponseSchema.parse({
        mode: 'e2ee',
        version: 1,
        settingsVersion: 1,
        signingKeyFingerprint: null,
        updatedAt: 1,
        contentKeyFingerprint:
          computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
      }),
    );
    return {
      publicKey,
      contentRoot,
      preset: ManagedMachinePresetV1Schema.parse({
        id: 'own-preset',
        homeId,
        revision: 1,
        owner: { kind: 'account', accountId: 'owner' },
        contentEncryptionMode: 'e2ee',
        content: sealed.content,
        recipients: sealed.recipients,
        controller: { machineId: 'host-a', installationId: 'installation-a' },
      }),
    };
  }

  // Only the carrier's bearer is read here; the full signed binding is the transport owner's concern.
  const externalContext = (requester: string) =>
    ({
      surface: 'mcp',
      externalActionExecutionAuthorization: {
        v: 1,
        token: tokenFor(requester),
      },
    }) as unknown as ActionExecutorContext;

  it("opens for the key holder's own Session request carried by an external execution authorization", async () => {
    const key = new Uint8Array(32).fill(62);
    const { publicKey, contentRoot, preset } = await ownSealedPreset(key);
    const token = tokenFor('owner');
    const opened = await openCliMachinePresetsForRequester({
      presets: [preset],
      context: externalContext('owner'),
      token,
      credentials: {
        token,
        encryption: { type: 'dataKey', machineKey: key, publicKey, contentRoot },
      },
      serverUrl: 'http://account.test',
    });
    expect(opened).toMatchObject([
      { kind: 'opened', presetId: 'own-preset', content: { name: 'Private' } },
    ]);
  });

  it('opens a preset for the Session requester with current rotated custody', async () => {
    const homeId = 'srv_12345678901234567890123456789012';
    const accountId = 'owner';
    const token = tokenFor(accountId);
    const recoverySecret = new Uint8Array(32).fill(84);
    const randomBytes = (length: number) => new Uint8Array(length).fill(85);
    const ed25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url');
    const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
    const proof: { value?: AccountPqEnrollmentV1 } = {};
    await enrollAccountFromRecoverySecretV1({
      ...facts, recoverySecret, randomBytes,
      credentialIsCurrent: async () => true,
      mutate: async request => {
        if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
        const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
        proof.value = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
        return { status: 'enrolled', enrollment: proof.value };
      },
    });
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const { publicKey, secretKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    secretKey.fill(0);
    app.get('/v1/account/encryption/currentness', async () => AccountEncryptionCurrentnessResponseSchema.parse({
      mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: null, updatedAt: 1,
      contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(32).fill(86)),
      rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
      accountScopedWriteV2At: 1,
    }));
    const presetId = 'rotated-preset';
    const sealed = await sealManagedMachinePresetContentV1({
      presetId, homeId, mode: 'e2ee', randomBytes,
      actor: { accountId, readXWingPublicKey: async () => publicKey },
      content: { v: 1, name: 'Current private preset', launch: {
        provider: { pluginId: 'happier.machine.lima', localId: 'lima' },
        schemaVersion: 1, name: 'gpu', choices: {},
      } },
      recipientCensus: [SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
        account: { kind: 'account', accountId, firstName: 'Owner', lastName: null, username: 'owner', avatarUrl: null },
        readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
        signedXWingRecipient: proof.value, recipientEd25519Pk: ed25519Pk, envelopeStatus: 'missing',
      })],
    });
    const preset = ManagedMachinePresetV1Schema.parse({
      id: presetId, homeId, revision: 1, owner: { kind: 'account', accountId },
      contentEncryptionMode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      controller: { machineId: 'host-a', installationId: 'installation-a' },
    });
    await expect(openCliMachinePresetsForRequester({
      presets: [preset], context: externalContext(accountId), token,
      credentials: { token, encryption: { type: 'rotatedContent', contentRoot, recoveryLocator: randomBytes(32) } },
      serverUrl: 'http://account.test',
    })).resolves.toMatchObject([{ kind: 'opened', presetId, content: { name: 'Current private preset' } }]);
  });

  it('keeps the preset sealed when the external execution runs for another person', async () => {
    const key = new Uint8Array(32).fill(63);
    const { publicKey, contentRoot, preset } = await ownSealedPreset(key);
    const token = tokenFor('owner');
    const opened = await openCliMachinePresetsForRequester({
      presets: [preset],
      context: externalContext('guest'),
      token,
      credentials: {
        token,
        encryption: { type: 'dataKey', machineKey: key, publicKey, contentRoot },
      },
      serverUrl: 'http://account.test',
    });
    expect(opened).toEqual([
      {
        kind: 'unavailable',
        presetId: 'own-preset',
        code: 'permission_denied',
      },
    ]);
  });

  it('opens a Team preset for its recipient and reports the pending Team key for an undelivered envelope', async () => {
    const key = new Uint8Array(32).fill(64);
    const { publicKey, contentRoot, preset } = await ownSealedPreset(key);
    const teamPreset = { ...preset, owner: { kind: 'team' as const, teamId: 'team-a' } };
    const token = tokenFor('owner');
    const request = {
      context: externalContext('owner'),
      token,
      credentials: {
        token,
        encryption: { type: 'dataKey' as const, machineKey: key, publicKey, contentRoot },
      },
      serverUrl: 'http://account.test',
    };
    await expect(openCliMachinePresetsForRequester({ ...request, presets: [teamPreset] })).resolves.toMatchObject([
      { kind: 'opened', presetId: preset.id, content: { name: 'Private' } },
    ]);
    await expect(openCliMachinePresetsForRequester({
      ...request, presets: [{ ...teamPreset, recipients: [] }],
    })).resolves.toEqual([
      { kind: 'unavailable', presetId: preset.id, code: 'team_preset_key_pending' },
    ]);
  });
});

describe('W42-F read-only preset opening currentness cost contract', () => {
  it('reuses live Account currentness observation during read-only openCliMachinePresetsForRequester (0 extra /currentness HTTP GETs)', async () => {
    const localApp = fastify();
    const restoreLocal = installAxiosFastifyAdapter({ app: localApp, origin: 'http://preset-open-w42f.test' });
    const key = new Uint8Array(32).fill(71);
    const homeId = 'srv_12345678901234567890123456789012';
    const contentRoot = deriveAccountContentRootV2(key);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(key).publicKey;
    const token = tokenFor('owner-w42f');
    const encryption = { type: 'dataKey' as const, machineKey: key, publicKey, contentRoot };
    const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId, accountId: 'owner-w42f', recoverySecret: key,
      randomBytes: (length) => new Uint8Array(length).fill(65),
    });
    const sealed = await sealManagedMachinePresetContentV1({
      presetId: 'own-preset',
      homeId,
      actor: { accountId: 'owner-w42f', readXWingPublicKey: () => readOwnAccountXWingPublicKey({ encryption }) },
      mode: 'e2ee',
      content: {
        v: 1,
        name: 'Private',
        launch: {
          provider: { pluginId: 'happier.machine.lima', localId: 'lima' },
          schemaVersion: 1,
          name: 'gpu',
          choices: {},
        },
      },
      recipientCensus: [
        SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
          account: { kind: 'account', accountId: 'owner-w42f', firstName: 'o', lastName: null, username: 'o', avatarUrl: null },
          readiness: {
            status: 'available',
            contentPublicKey: encodeBase64(publicKey, 'base64'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey),
          },
          envelopeStatus: 'missing',
          signedXWingRecipient,
          recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk,
        }),
      ],
      randomBytes: (len) => new Uint8Array(len).fill(65),
    });
    const preset = ManagedMachinePresetV1Schema.parse({
      id: 'own-preset',
      homeId,
      revision: 1,
      owner: { kind: 'account', accountId: 'owner-w42f' },
      contentEncryptionMode: 'e2ee',
      content: sealed.content,
      recipients: sealed.recipients,
      controller: { machineId: 'host-a', installationId: 'installation-a' },
    });

    let currentnessGets = 0;
    localApp.get('/v1/account/encryption/currentness', async () => {
      currentnessGets += 1;
      return AccountEncryptionCurrentnessResponseSchema.parse({
        mode: 'e2ee',
        version: 1,
        settingsVersion: 1,
        signingKeyFingerprint: null,
        updatedAt: 1,
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
      });
    });

    const socketHarness = await createRequesterCurrentnessSocketHarness();
    const observation = acquireRequesterAccountEncryptionCurrentness({
      accountId: 'owner-w42f',
      token,
      serverBaseUrl: 'http://preset-open-w42f.test',
    });
    try {
      await observation.read();
      await socketHarness.settleTransport();
      const baselineGets = currentnessGets;
      expect(baselineGets).toBe(1);

      const context = {
        surface: 'mcp',
        externalActionExecutionAuthorization: { v: 1, token },
      } as unknown as ActionExecutorContext;
      const credentials = { token, encryption };

      const opened1 = await openCliMachinePresetsForRequester({
        presets: [preset],
        context,
        token,
        credentials,
        serverUrl: 'http://preset-open-w42f.test',
      });
      const opened2 = await openCliMachinePresetsForRequester({
        presets: [preset],
        context,
        token,
        credentials,
        serverUrl: 'http://preset-open-w42f.test',
      });
      expect(opened1).toMatchObject([{ kind: 'opened', presetId: 'own-preset' }]);
      expect(opened2).toMatchObject([{ kind: 'opened', presetId: 'own-preset' }]);
      expect(currentnessGets - baselineGets).toBe(0);
    } finally {
      await observation.dispose();
      await socketHarness.close();
      restoreLocal();
      await localApp.close();
    }
  });
});

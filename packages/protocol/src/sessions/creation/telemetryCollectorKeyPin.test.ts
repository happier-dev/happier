import { installationRecipientFixture, installationXWingFixture } from '../../machines/identity/installationRecipientV1.testkit.js';
import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '../../crypto/base64.js';
import { ExternalActionExecutionAuthorizationV1Schema } from '../../actions/externalActionApi.js';
import { ACTION_INVOKE_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '../../actions/operations/actionIdsV1.js';
import { DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, TELEMETRY_FUNNEL_READ_ACTION_ID_V1 } from '../../actions/actionIdsDatabaseV1.js';
import { parseQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { parseActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '../../deployments/healthCheckV1.js';
import { computeMachineInstallationKeyFingerprintV1 } from '../../machines/identity/installationKeySchemas.js';
import { readOwnMachineExecutorKeyPinV1, readOwnMachineRecipientV1, sealMachineInstallationKeySelfBindingV1,
  signMachineInstallationBindingV1 } from '../../machines/identity/machineInstallationBindingV1.js';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '../../auth/accountRecoveryRotation.js';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '../../crypto/accountMlDsa65.js';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '../../crypto/keyDerivation.js';
import { deriveAccountXWingDraft11PublicKey } from '../../crypto/xWingDraft11.js';
import { readAuthorizationRecipientV1 } from './sessionCreationAuthorizationV1.js';
import {
  openExternalActionRequesterAccountContextV1,
  openManagedControllerActionCodecV1,
  readExecutorKeyPinFromMachineContentV1,
  sealExternalActionRequesterAccountContextV1,
  sealManagedControllerActionCodecV1,
  type InstallationKeyPinV1,
  type InstallationRecipientV1,
} from './sessionRequesterBootstrapV1.js';

const collector = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(41));
const substitute = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(42));
const material = {
  type: 'dataKey' as const,
  machineKey: new Uint8Array(32).fill(7),
};
const environmentIds = ['environment-a', 'environment-b'];

function telemetryRoot(accountEncryptionMode: 'plain' | 'e2ee', serverIdentityId = 'home') {
  const target = { kind: 'machine' as const, machineId: 'collector' };
  return ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1,
    token: 'telemetry-read',
    binding: {
      accountId: 'reader',
      custodianAccountId: 'owner',
      authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId,
      machineId: target.machineId,
      installationId: 'installation',
      accountEncryptionMode,
      actionId: ACTION_INVOKE_ACTION_ID_V1,
      requestId: 'read',
      requestEnvelopeDigest: 'a'.repeat(43),
      target,
      telemetryCollectorCodec: true,
      deploymentReadAdmission: {
        actionId: ACTION_INVOKE_ACTION_ID_V1,
        action: parseQualifiedPluginActionId(
          DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
        ),
        telemetryCollector: { serverId: serverIdentityId, environmentIds },
      },
      deploymentTelemetryRead: environmentIds.map((environmentId) => ({
        environmentId,
        revision: 1,
        capabilities: {},
      })),
    },
  });
}
const pinned = (publicKey: Uint8Array, machineId = 'collector') =>
  environmentIds.map((environmentId) => ({
    environmentId,
    collector: {
      machineId,
      installationKeyFingerprint:
        computeMachineInstallationKeyFingerprintV1(publicKey),
    },
  }));
function refusal(run: () => unknown) {
  try {
    run();
  } catch (error) {
    return parseActionExecuteFailure(error);
  }
  throw new Error('Expected a typed refusal');
}

describe('Environment-pinned collector key at the codec sealing owner', () => {
  it('refuses to seal an Account bearer for a collector codec root', () => {
    expect(refusal(() => sealExternalActionRequesterAccountContextV1({
      authorization: telemetryRoot('plain'),
      credentials: { token: 'requester-fixture' },
      purpose: { kind: 'external_action' },
      ...installationRecipientFixture(collector),
      randomBytes: tweetnacl.randomBytes,
    }))).toMatchObject({ errorCode: 'requester_account_material_unavailable', effectAttempted: false });
  });

  it('carries only the exact admitted Artifact key to the pinned collector', () => {
    const root = telemetryRoot('e2ee');
    const reference = { contentArtifactId: 'environment-artifact', contentHeaderVersion: 1, contentBodyVersion: 2 };
    const [environmentId] = environmentIds;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding,
      deploymentReadAdmission: { actionId: ACTION_INVOKE_ACTION_ID_V1,
        action: parseQualifiedPluginActionId(TELEMETRY_FUNNEL_READ_ACTION_ID_V1),
        telemetryCollector: { serverId: 'home', environmentIds: [environmentId] } },
      deploymentTelemetryRead: [{ environmentId, revision: 1, capabilities: {}, environmentContent: reference }],
    } });
    const contentKey = new Uint8Array(32).fill(15);
    const ports = { authorization, material, ...installationRecipientFixture(collector), randomBytes: tweetnacl.randomBytes };
    const [pin] = pinned(collector.publicKey);
    const collectorKeyPins = [{ ...pin!, environmentContent: { reference, contentKey } }];
    const sealed = sealManagedControllerActionCodecV1({ ...ports, collectorKeyPins });
    const options = { authorization: sealed, machineId: 'collector', installationId: 'installation',
      serverIdentityId: 'home', installationXWing: installationXWingFixture(collector.secretKey) };
    expect(openManagedControllerActionCodecV1({ ...options, includeInvocation: true })?.telemetryEnvironmentContentKey).toEqual(contentKey);
    expect(openExternalActionRequesterAccountContextV1({ ...options, purpose: { kind: 'external_action' } })).toBeNull();
    expect(() => sealManagedControllerActionCodecV1({ ...ports, collectorKeyPins: [{ ...pin!,
      environmentContent: { reference: { ...reference, contentBodyVersion: 3 }, contentKey } }] })).toThrow();
  });

  it('seals an E2EE reader request to the collector key its Environment content pins', () => {
    const authorization = telemetryRoot('e2ee');
    const sealed = sealManagedControllerActionCodecV1({
      authorization,
      material,
      ...installationRecipientFixture(collector),
      collectorKeyPins: pinned(collector.publicKey),
      randomBytes: tweetnacl.randomBytes,
    });
    expect(
      openManagedControllerActionCodecV1({
        authorization: sealed,
        machineId: 'collector',
        installationId: 'installation',
        serverIdentityId: 'home',
        installationXWing: installationXWingFixture(collector.secretKey),
      }),
    ).toEqual(material);
  });

  it('seals an encrypted guest request when the shared Runtime Link opened as plain', () => {
    const authorization = telemetryRoot('e2ee');
    const collectorKeyPins = environmentIds.map(environmentId => ({ environmentId, runtimeLinkPin: 'plain' as const }));
    const sealed = sealManagedControllerActionCodecV1({
      authorization, material, collectorKeyPins, ...installationRecipientFixture(collector), randomBytes: tweetnacl.randomBytes,
    });
    expect(openManagedControllerActionCodecV1({
      authorization: sealed, machineId: 'collector', installationId: 'installation', serverIdentityId: 'home',
      installationXWing: installationXWingFixture(collector.secretKey),
    })).toEqual(material);
  });

  it('still requires a pin for an encrypted Link in a batch with a plain Link', () => {
    const authorization = telemetryRoot('e2ee');
    const collectorKeyPins = [{ environmentId: environmentIds[0]!, runtimeLinkPin: 'plain' as const }];
    expect(refusal(() => sealManagedControllerActionCodecV1({
      authorization, material, collectorKeyPins, ...installationRecipientFixture(collector), randomBytes: tweetnacl.randomBytes,
    }))).toMatchObject({ errorCode: 'installation_key_unbound', details: { environmentIds: [environmentIds[1]] } });
  });

  it('refuses a Home-substituted key and never falls back to it', () => {
    const authorization = telemetryRoot('e2ee');
    expect(
      refusal(() =>
        sealManagedControllerActionCodecV1({
          authorization,
          material,
          ...installationRecipientFixture(substitute),
          collectorKeyPins: pinned(collector.publicKey),
          randomBytes: tweetnacl.randomBytes,
        }),
      ),
    ).toMatchObject({
      errorCode: 'installation_key_mismatch',
      details: { environmentIds },
    });
    // A pin for another Machine is not this collector's pin.
    expect(
      refusal(() =>
        sealManagedControllerActionCodecV1({
          authorization,
          material,
          ...installationRecipientFixture(collector),
          collectorKeyPins: pinned(collector.publicKey, 'previous-collector'),
          randomBytes: tweetnacl.randomBytes,
        }),
      ),
    ).toMatchObject({ errorCode: 'installation_key_mismatch' });
  });

  it.each(['collector', 'different-machine', 'different-installation', 'different-key'] as const)(
    'only sends a shared Environment request to the sealed Link recipient (%s)',
    change => {
      const basis = telemetryRoot('e2ee');
      const machineId = change === 'different-machine' ? 'substituted' : 'collector';
      const installationId = change === 'different-installation' ? 'substituted' : 'installation';
      const authorization = {
        ...basis,
        binding: { ...basis.binding, machineId, installationId, target: { kind: 'machine' as const, machineId } },
      };
      const collectorKeyPins = pinned(collector.publicKey).map(pin => ({
        environmentId: pin.environmentId,
        runtimeLinkPin: { ...pin.collector, installationId: 'installation' },
      }));
      let sealed = false;
      const run = () => {
        const result = sealManagedControllerActionCodecV1({
          authorization, material, collectorKeyPins,
          ...installationRecipientFixture(change === 'different-key' ? substitute : collector),
          randomBytes: tweetnacl.randomBytes,
        });
        sealed = true;
        return result;
      };
      if (change === 'collector') {
        expect(openManagedControllerActionCodecV1({ authorization: run(), machineId, installationId, serverIdentityId: 'home',
          installationXWing: installationXWingFixture(collector.secretKey) })).toEqual(material);
      } else {
        expect(refusal(run)).toMatchObject({
          errorCode: 'telemetry_collector_owner_open_required', details: { recovery: 'owner_open_environment' }, effectAttempted: false,
        });
        expect(sealed).toBe(false);
      }
    },
  );

  it('refuses an E2EE read whose Environment has no bound key, naming the setup recovery', () => {
    const authorization = telemetryRoot('e2ee');
    const partly = [
      pinned(collector.publicKey)[0]!,
      { environmentId: environmentIds[1]! },
    ];
    for (const collectorKeyPins of [undefined, partly]) {
      expect(
        refusal(() =>
          sealManagedControllerActionCodecV1({
            authorization,
            material,
            ...installationRecipientFixture(collector),
            ...(collectorKeyPins ? { collectorKeyPins } : {}),
            randomBytes: tweetnacl.randomBytes,
          }),
        ),
      ).toMatchObject({
        errorCode: 'installation_key_unbound',
        details: {
          environmentIds: collectorKeyPins
            ? [environmentIds[1]]
            : environmentIds,
          recovery: 'telemetry_setup',
        },
      });
    }
  });

  it('leaves plain-mode readers on the existing path without Environment pins', () => {
    const authorization = telemetryRoot('plain');
    const sealed = sealManagedControllerActionCodecV1({
      authorization,
      material,
      ...installationRecipientFixture(collector),
      randomBytes: tweetnacl.randomBytes,
    });
    expect(
      openManagedControllerActionCodecV1({
        authorization: sealed,
        machineId: 'collector',
        installationId: 'installation',
        serverIdentityId: 'home',
        installationXWing: installationXWingFixture(collector.secretKey),
      }),
    ).toEqual(material);
  });
});

describe('Environment-pinned saved check watcher at the codec sealing owner', () => {
  it('seals only to the pinned watcher installation and reports an unpublished pin as retryable', () => {
    const environmentId = 'environment-a';
    const target = { kind: 'machine', machineId: 'watcher' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'watcher-read',
      binding: {
        accountId: 'reader',
        custodianAccountId: 'owner',
        authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'home',
        machineId: target.machineId,
        installationId: 'watcher-installation',
        accountEncryptionMode: 'e2ee',
        actionId: ACTION_INVOKE_ACTION_ID_V1,
        requestId: 'read-check',
        requestEnvelopeDigest: 'a'.repeat(43),
        target,
        telemetryCollectorCodec: true,
        deploymentReadAdmission: {
          actionId: ACTION_INVOKE_ACTION_ID_V1,
          action: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health/environment/read' },
          savedHealthWatcher: { serverId: 'home', environmentId, triggerIds: ['check-trigger'] },
        },
      },
    });
    const pin = {
      environmentId,
      watcher: {
        machineId: 'watcher',
        installationId: 'watcher-installation',
        installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(collector.publicKey),
      },
    };
    const seal = (keys: typeof collector, savedHealthWatcherPin?: typeof pin) =>
      sealManagedControllerActionCodecV1({ authorization, material, ...installationRecipientFixture(keys, 'watcher-installation'),
        randomBytes: tweetnacl.randomBytes, ...(savedHealthWatcherPin ? { savedHealthWatcherPin } : {}) });

    expect(refusal(() => seal(collector))).toMatchObject({ errorCode: 'installation_key_unbound',
      effectAttempted: false, details: { environmentIds: [environmentId], recovery: 'retry' } });
    expect(refusal(() => seal(substitute, pin))).toMatchObject({ errorCode: 'installation_key_mismatch',
      effectAttempted: false });
    expect(refusal(() => seal(collector, { ...pin, watcher: { ...pin.watcher, installationId: 'old-installation' } })))
      .toMatchObject({ errorCode: 'installation_key_mismatch', effectAttempted: false });

    const options = { authorization: seal(collector, pin), machineId: 'watcher', installationId: 'watcher-installation',
      serverIdentityId: 'home', installationXWing: installationXWingFixture(collector.secretKey) };
    expect(openManagedControllerActionCodecV1({ ...options, includeInvocation: true })).toEqual({ material });
    expect(openExternalActionRequesterAccountContextV1({ ...options, purpose: { kind: 'external_action' } })).toBeNull();
  });
});

function operationRoot(accountEncryptionMode: 'plain' | 'e2ee') {
  const target = { kind: 'machine' as const, machineId: 'executor' };
  return ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'operation-read', binding: {
    accountId: 'reader', custodianAccountId: 'reader', authentication: { kind: 'account', tokenEpoch: 1 },
    serverIdentityId: 'home', machineId: target.machineId, installationId: 'installation', accountEncryptionMode,
    actionId: ACTION_OPERATION_GET_ACTION_ID_V1, requestId: 'read-operation', requestEnvelopeDigest: 'a'.repeat(43), target,
    requesterOperationRead: true,
  } });
}
const executorPin = (publicKey: Uint8Array, machineId = 'executor') => ({ machineId,
  installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(publicKey) });

describe('executor key read from E2EE Machine content at the codec sealing owner', () => {
  it('seals an operation read to the key the executor published in its own content', () => {
    const authorization = operationRoot('e2ee');
    const sealed = sealManagedControllerActionCodecV1({ authorization, material, ...installationRecipientFixture(collector),
      executorKeyPin: executorPin(collector.publicKey), randomBytes: tweetnacl.randomBytes });
    expect(openManagedControllerActionCodecV1({ authorization: sealed, machineId: 'executor', installationId: 'installation',
      serverIdentityId: 'home', installationXWing: installationXWingFixture(collector.secretKey) })).toEqual(material);
  });

  it('refuses a substituted key, or readable content that publishes no key, with the same refusals', () => {
    const authorization = operationRoot('e2ee');
    expect(refusal(() => sealManagedControllerActionCodecV1({ authorization, material, ...installationRecipientFixture(substitute),
      executorKeyPin: executorPin(collector.publicKey), randomBytes: tweetnacl.randomBytes })))
      .toMatchObject({ errorCode: 'installation_key_mismatch', details: { machineId: 'executor' } });
    expect(refusal(() => sealManagedControllerActionCodecV1({ authorization, material, ...installationRecipientFixture(collector),
      executorKeyPin: null, randomBytes: tweetnacl.randomBytes })))
      .toMatchObject({ errorCode: 'installation_key_unbound', details: { machineId: 'executor', recovery: 'restart_daemon' } });
  });

  it('keeps the Home-delivered key when the reader cannot open the executor content, and for plain readers', () => {
    for (const authorization of [operationRoot('e2ee'), operationRoot('plain')]) {
      const sealed = sealManagedControllerActionCodecV1({ authorization, material, ...installationRecipientFixture(collector),
        randomBytes: tweetnacl.randomBytes });
      expect(openManagedControllerActionCodecV1({ authorization: sealed, machineId: 'executor', installationId: 'installation',
        serverIdentityId: 'home', installationXWing: installationXWingFixture(collector.secretKey) })).toEqual(material);
    }
  });
});

describe('executor pin from opened Machine content', () => {
  it('pins only E2EE content and reports E2EE content without a key as unbound', () => {
    const key = Buffer.from(collector.publicKey).toString('base64url');
    expect(readExecutorKeyPinFromMachineContentV1({ machineId: 'executor', contentMode: 'e2ee', installationPublicKey: key }))
      .toEqual(executorPin(collector.publicKey));
    expect(readExecutorKeyPinFromMachineContentV1({ machineId: 'executor', contentMode: 'e2ee' })).toBeNull();
    expect(readExecutorKeyPinFromMachineContentV1({ machineId: 'executor', contentMode: 'plain', installationPublicKey: key })).toBeUndefined();
  });
});

function credentialRoot(accountEncryptionMode: 'plain' | 'e2ee', serverIdentityId = 'home') {
  const target = { kind: 'machine' as const, machineId: 'executor' };
  return ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'credential-seal', binding: {
    accountId: 'reader', custodianAccountId: 'reader', authentication: { kind: 'account', tokenEpoch: 1 },
    serverIdentityId, machineId: target.machineId, installationId: 'installation', accountEncryptionMode,
    actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: 'credential-seal', requestEnvelopeDigest: 'a'.repeat(43), target,
  } });
}
describe('every installation seal of an E2EE Account checks the executor key its Machine content pins', () => {
  const seal = (mode: 'plain' | 'e2ee', keys: typeof collector, executorKeyPin?: ReturnType<typeof executorPin> | null) =>
    sealExternalActionRequesterAccountContextV1({ authorization: credentialRoot(mode), credentials: { token: 'requester-token' },
      accountProofKeys: { contentRoot: new Uint8Array(32).fill(5) },
      purpose: { kind: 'external_action' }, ...installationRecipientFixture(keys), randomBytes: tweetnacl.randomBytes,
      ...(executorKeyPin === undefined ? {} : { executorKeyPin }) });
  const open = (authorization: ReturnType<typeof seal>) => openExternalActionRequesterAccountContextV1({ authorization,
    purpose: { kind: 'external_action' }, machineId: 'executor', installationId: 'installation', serverIdentityId: 'home',
    installationXWing: installationXWingFixture(collector.secretKey) });

  it('refuses requester credentials sealed to a Home-substituted key and seals to the pinned key', () => {
    expect(refusal(() => seal('e2ee', substitute, executorPin(collector.publicKey))))
      .toMatchObject({ errorCode: 'installation_key_mismatch', details: { machineId: 'executor' } });
    expect(refusal(() => seal('e2ee', collector, null)))
      .toMatchObject({ errorCode: 'installation_key_unbound', details: { machineId: 'executor', recovery: 'restart_daemon' } });
    expect(refusal(() => seal('e2ee', collector, executorPin(collector.publicKey, 'other-machine'))))
      .toMatchObject({ errorCode: 'installation_key_mismatch' });
    expect(open(seal('e2ee', collector, executorPin(collector.publicKey)))).toMatchObject({ token: 'requester-token' });
  });

  describe('and the X-Wing key the box is made for', () => {
    const named = installationRecipientFixture(collector);
    const foreign = installationRecipientFixture(substitute);
    const pin = executorPin(collector.publicKey);
    const own = { ...pin, installationXWingPublicKey: encodeBase64(named.installationXWing.publicKey, 'base64url') };
    const sealTo = (recipient: InstallationRecipientV1 & { authorization?: ReturnType<typeof credentialRoot> }, executorKeyPin?: InstallationKeyPinV1) =>
      sealExternalActionRequesterAccountContextV1({ authorization: credentialRoot('e2ee'), credentials: { token: 'requester-token' },
        accountProofKeys: { contentRoot: new Uint8Array(32).fill(5) }, purpose: { kind: 'external_action' },
        randomBytes: tweetnacl.randomBytes, ...recipient, ...(executorKeyPin ? { executorKeyPin } : {}) });
    const swapped = { ...named, installationXWing: foreign.installationXWing };

    it.each([
      ['with the signature made for the right key', swapped, pin, 'installation_key_mismatch'],
      ['with a signature by another computer', { ...swapped, installationXWingKeySignature: foreign.installationXWingKeySignature }, pin, 'installation_key_mismatch'],
      ['without a signature', { ...swapped, installationXWingKeySignature: undefined }, pin, 'installation_key_unbound'],
      ['for an own computer', swapped, own, 'installation_key_mismatch'],
    ])('refuses another key %s', (_name, recipient, executorKeyPin, errorCode) => {
      expect(refusal(() => sealTo(recipient, executorKeyPin))).toMatchObject({ errorCode, effectAttempted: false,
        details: { machineId: 'executor', recovery: 'restart_daemon' } });
    });

    describe('when the Home invents the Account that signs its own key', () => {
      const encoded = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');
      const installationPublicKey = Buffer.from(collector.publicKey).toString('base64');
      const contentRoot = new Uint8Array(32).fill(5);
      const homeIdentity = 'srv_home';
      /** What such a Home answers: the computer's real Ed25519 key, its own X-Wing key, and an Account it made that signs both. */
      const answered = async (authorization: ReturnType<typeof credentialRoot>) => {
        const { serverIdentityId: homeId, custodianAccountId: accountId, machineId, installationId } = authorization.binding;
        const recoverySecret = new Uint8Array(32).fill(99);
        const seed = deriveAccountSigningSeedV2(recoverySecret);
        const digest = (fill: number) => encoded(new Uint8Array(32).fill(fill));
        const mlDsa65Pk = encoded(await deriveAccountMlDsa65PublicKey(seed));
        const account = { v: 2 as const, homeId, accountId, ed25519Pk: digest(2), mlDsa65Pk,
          xWingDraft11Pk: encoded(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret))),
          previousBindingDigest: digest(6), historyDigest: digest(7), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
        const keys = { installationPublicKey: encoded(collector.publicKey), installationXWingPublicKey: encoded(foreign.installationXWing.publicKey) };
        const answer = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization, installationRecipient: { installationId, ...keys, accessClass: 'full',
          installationBinding: await signMachineInstallationBindingV1({ recoverySecret, accountMlDsa65Pk: mlDsa65Pk, randomBytes: tweetnacl.randomBytes,
            payload: { v: 1, homeId, accountId, machineId, installationId,
              installationEd25519Pk: keys.installationPublicKey, installationXWingPk: keys.installationXWingPublicKey } }),
          custodianRecipient: { recipientEd25519Pk: account.ed25519Pk, signedXWingRecipient: { binding: account,
            possessionSignature: encoded(await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(account), seed, tweetnacl.randomBytes)) } } } });
        const recipient = await readAuthorizationRecipientV1(answer);
        // The invented Account's signature is valid, so nothing before the pin refuses it.
        if (!recipient) throw new Error('Expected a recipient whose invented Account signature verifies');
        return { ...recipient, authorization };
      };

      it.each([
        ['the content it opened', readExecutorKeyPinFromMachineContentV1({ machineId: 'executor', contentMode: 'e2ee',
          installationPublicKey: encoded(collector.publicKey) })],
        ['its own binding from before that named the X-Wing key', readOwnMachineExecutorKeyPinV1({ homeId: homeIdentity, accountId: 'reader', contentRoot,
          machine: { id: 'executor', installationId: 'installation', installationPublicKey,
            installationXWingPublicKey: encoded(foreign.installationXWing.publicKey),
            installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({ contentRoot, randomBytes: tweetnacl.randomBytes,
              target: { homeId: homeIdentity, accountId: 'reader', machineId: 'executor', installationId: 'installation',
                installationPublicKey: collector.publicKey } }) } })],
      ])('sends no sign-in when the sender knows the computer from %s', async (_name, executorKeyPin) => {
        expect(executorKeyPin).toEqual(pin);
        const recipient = await answered(credentialRoot('e2ee', homeIdentity));
        expect(refusal(() => sealTo(recipient, executorKeyPin!))).toMatchObject({ errorCode: 'installation_key_unbound', effectAttempted: false,
          details: { machineId: 'executor', recovery: 'restart_daemon' } });
      });

      it('sends no Environment read when the Environment names the computer', async () => {
        const recipient = await answered(telemetryRoot('e2ee', homeIdentity));
        expect(refusal(() => sealManagedControllerActionCodecV1({ ...recipient, material, collectorKeyPins: pinned(collector.publicKey),
          randomBytes: tweetnacl.randomBytes }))).toMatchObject({ errorCode: 'installation_key_unbound', effectAttempted: false });
      });
    });

    it("needs no signature for the person's own hosted Restricted computer, whose binding names both keys", () => {
      const contentRoot = new Uint8Array(32).fill(5);
      const row = { id: 'executor', installationId: 'installation', installationPublicKey: Buffer.from(collector.publicKey).toString('base64'),
        installationXWingPublicKey: own.installationXWingPublicKey, installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({
          contentRoot, randomBytes: tweetnacl.randomBytes, restricted: true, target: { homeId: 'home', accountId: 'reader', machineId: 'executor',
            installationId: 'installation', installationPublicKey: collector.publicKey, installationXWingPublicKey: named.installationXWing.publicKey } }) };
      const recipient = readOwnMachineRecipientV1({ homeId: 'home', accountId: 'reader', contentRoot, machine: row });
      const executorKeyPin = { ...pin, installationXWingPublicKey: recipient!.installationXWingPublicKey };
      const authorization = operationRoot('e2ee');
      const send = (keys: InstallationRecipientV1) => sealManagedControllerActionCodecV1({ authorization, material, executorKeyPin,
        ...keys, installationXWingKeySignature: undefined, randomBytes: tweetnacl.randomBytes });
      expect(openManagedControllerActionCodecV1({ authorization: send(named), machineId: 'executor', installationId: 'installation',
        serverIdentityId: 'home', installationXWing: installationXWingFixture(collector.secretKey) })).toEqual(material);
      expect(refusal(() => send(swapped))).toMatchObject({ errorCode: 'installation_key_mismatch', effectAttempted: false });
    });

    it('needs no signature for the key this Account wrote down for its own computer', () => {
      expect(open(sealTo({ ...named, installationXWingKeySignature: undefined }, own))).toMatchObject({ token: 'requester-token' });
    });

    it('keeps the delivered keys when the sender knows none', () => {
      expect(open(sealTo({ ...named, installationXWingKeySignature: undefined }))).toMatchObject({ token: 'requester-token' });
    });
  });

  it('keeps plain Accounts on the delivered key', () => {
    expect(open(seal('plain', collector, executorPin(substitute.publicKey)))).toEqual({ token: 'requester-token' });
  });
});

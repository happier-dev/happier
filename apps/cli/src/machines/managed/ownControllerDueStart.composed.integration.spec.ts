import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { describe, expect, it, onTestFinished } from 'vitest';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { randomBytes } from 'node:crypto';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { attestTeamControllerArmingKeyV1, openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1, signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import * as armMaterial from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import {
  openTeamControllerArmedWorkflowGrantV1,
  prepareAutomationArmingGrantV1,
  projectWorkflowMaterializationLaunchFacts,
  readArmedWorkflowRunMaterialV1,
  serializeArmedWorkflowRunMaterialV1,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';


import {
  AutomationStoredWorkflowDefinitionRecipeV2Schema,
  parseAutomationStoredWorkflowDefinitionRecipeV2,
  serializeAutomationStoredWorkflowDefinitionRecipeV2,
} from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import {
  AutomationDefinitionCreateRequestSchema,
  AutomationV3WorkerClaimedRunSchema,
  automationArmingGrantXWingContextV1,
} from '@happier-dev/protocol/automations/automationApiV3';

import { createReconcileAuthorityHarness } from './reconcileAuthority.testkit';
import { reconcileManagedMachine } from './reconcile';
import * as installationStore from '@/daemon/identity/store';
import * as installationXWing from '@/daemon/identity/readInstallationXWingPublicKey';
import { vi } from 'vitest';
import { sealManagedEnrollmentRestrictedGrant } from './enrollmentRestrictedGrant';
import { issueRestrictedControllerEnrollmentInTx } from '../../../../server/sources/app/machines/managed/restrictedControllerEnrollment';
import { readCurrentArmedWorkflowGrantForRunInTx, verifyRestrictedWorkflowClaimGrantInTx } from '../../../../server/sources/app/automations/automationArmingGrant';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { deriveManagedRestrictedMachineIdV1, ManagedRestrictedEnrollmentActionV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import { automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { readRestrictedWorkflowRunClaimPlaintext } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
const definition = {
  version: 1 as const,
  inputs: [],
  defaults: {
    agentTarget: {
      kind: 'agent' as const,
      identity: { pluginId: 'happier.agent.test', localId: 'test' },
    },
  },
  blocks: [{
    kind: 'step' as const,
    id: 'review',
    document: { text: 'Review the repository', references: [], attachments: [] },
    input: [],
    result: { kind: 'text' as const },
  }],
};

describe('own-controller cold Restricted enrollment', () => {
  const recipe = {
    v: 2 as const,
    templateVersion: 4,
    workflow: {
      t: 'plain' as const,
      v: {
        inlineDefinition: definition,
        workspace: { directory: '/workspace/project' },
        executionTarget: { kind: 'session' as const },
      },
    },
    triggerEvidence: null,
  };


  it('uses the paired installation without an Account recovery secret and issues a delegated first Run', async () => {
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'own-controller-due-', initAuth: true, initEncrypt: true });
    onTestFinished(() => harness.close());
    const locator = deriveEd25519KeyPair(new Uint8Array(32).fill(16));
    const account = await db.account.create({ data: { publicKey: Buffer.from(locator.publicKey).toString('hex'), encryptionMode: 'e2ee' } });
    const scope = {
      homeId: `srv_${'a'.repeat(32)}`, accountId: account.id, automationId: 'auto_00000000000000000000000000',
      templateVersion: 4, armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae', presetId: 'preset-1',
    };
    const recoverySecret = new Uint8Array(32).fill(17);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const binding = {
      v: 2 as const, homeId: scope.homeId, accountId: scope.accountId,
      ed25519Pk: encodeBase64(locator.publicKey, 'base64url'),
      mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
      xWingDraft11Pk: encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url'),
      previousBindingDigest: encodeBase64(new Uint8Array(32).fill(3), 'base64url'),
      historyDigest: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
      expectedPasswordRevision: null, passwordEnvelopeDigest: null,
    };
    const possessionSignature = encodeBase64(await signAccountMlDsa65(
      createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, randomBytes,
    ), 'base64url');
    const recipient = await resolveVerifiedResourceRecipientV1({
      homeId: scope.homeId, accountId: scope.accountId, recipientEd25519Pk: binding.ed25519Pk,
      signedXWingRecipient: { binding, possessionSignature },
    });
    if (!recipient) throw new Error('Expected the signed Account binding to verify');
    const ownerWriteRecipient = { kind: 'other' as const, publicKey: encodeBase64(recipient.publicKey),
      bindingFingerprint: recipient.bindingFingerprint };
    const material = {
      v: 1 as const, scope, definition: recipe.workflow.v,
      launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
      runKeyCensus: { ownerAccountId: scope.accountId,
        ownerAccountCurrentness: { mode: 'e2ee' as const, version: 2, contentKeyFingerprint: 'account-content-root' },
        ownerWriteRecipient },
      scopedPreset: { homeId: scope.homeId, id: scope.presetId, revision: 3, setupRevision: 1,
        copyDataKey: encodeBase64(new Uint8Array(32).fill(5)),
        content: { v: 1 as const, name: 'Hosted job preset', setup: { scripts: [{ body: 'echo setup', affects: 'none' as const }] } } },
    };

    const installationSigner = deriveEd25519KeyPair(new Uint8Array(32).fill(23));
    const installationSeed = new Uint8Array(32).fill(24);
    const opener = await createXWingDraft11Recipient(installationSeed);
    opener.secretKey.fill(0);
    const installation = { v: 1 as const, homeId: scope.homeId, accountId: account.id, machineId: 'controller-1',
      installationId: 'installation-1', installationEd25519Pk: encodeBase64(installationSigner.publicKey, 'base64url'),
      installationXWingPk: encodeBase64(opener.publicKey, 'base64url') };
    const installationBinding = await signMachineInstallationBindingV1({ payload: installation, recoverySecret,
      accountMlDsa65Pk: binding.mlDsa65Pk, randomBytes });
    const { scopedPreset: _scoped, ...deviceMaterial } = material;
    const accountBinding = { binding, possessionSignature };
    await db.account.update({
      where: { id: account.id },
      data: {
        pqSigningPublicKey: Buffer.from(decodeBase64(binding.mlDsa65Pk, 'base64url')),
        xWingContentPublicKey: Buffer.from(decodeBase64(binding.xWingDraft11Pk, 'base64url')),
        contentPublicKey: Buffer.from(locator.publicKey),
        contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({ accountSigningSecretKey: locator.secretKey, contentPublicKey: locator.publicKey })),
        pqRecoveryRotationProofV1: accountBinding,
      },
    });
    const prepared = await prepareAutomationArmingGrantV1({ kind: 'personal-device', material: deviceMaterial,
      resources: [], installation, controllerAccountMlDsa65Pk: binding.mlDsa65Pk,
      requesterBinding: accountBinding, requesterXWingPublicKey: recipient.publicKey, randomBytes,
      signDelegation: (scope, teamControllerProof) => signRestrictedArmingDelegationV1({ scope, teamControllerProof,
        accountMlDsa65Pk: binding.mlDsa65Pk, recoverySecret, randomBytes }),
      requestAttestation: async scope => ({
        ...await attestTeamControllerArmingKeyV1({ scope, installationSecretKey: installationSigner.secretKey }),
        installation: installationBinding,
      }),
    });
    if (!prepared || prepared.issuerMode !== undefined) throw new Error('Expected the installation-sealed own arm');
    const grant = { ...prepared, accountId: account.id, tokenEpoch: 0 };
    const guestSeed = new Uint8Array(32).fill(30);
    const guest = await createXWingDraft11Recipient(guestSeed);
    guest.secretKey.fill(0);
    const guestInstallation = { installationId: 'guest-installation',
      installationEd25519Pk: encodeBase64(deriveEd25519KeyPair(guestSeed).publicKey, 'base64url'),
      installationXWingPk: encodeBase64(guest.publicKey, 'base64url') };
    const placement = { runId: 'acquire-request-1', automationRunId: 'acquire-request-1', managedId: 'managed-same-account-1',
      machineId: deriveManagedRestrictedMachineIdV1({ ...scope, managedId: 'managed-same-account-1', installationId: guestInstallation.installationId }) };
    const input = { grant, accountBinding, controller: installation, installation: guestInstallation, placement,
      installationEd25519SecretKey: installationSigner.secretKey, installationXWingSeed: installationSeed,
      frozenInputs: { runId: placement.runId, automationRunId: placement.runId, definitionEnvelope: 'opaque-frozen-definition',
        triggerEvidenceEnvelope: null, triggerDefinitionEnvelope: null, accountCurrentness: material.runKeyCensus.ownerAccountCurrentness },
      // Models a phone-paired controller: no recovery secret. Old code refuses this before opening.
      credentials: { token: 'phone-paired', encryption: { type: 'dataKey' as const, publicKey: new Uint8Array(32), machineKey: new Uint8Array(32) } },
    };
    let issued: { token: string } | undefined;
    let delivery: Awaited<ReturnType<typeof sealManagedEnrollmentRestrictedGrant>> | undefined;
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
      installationId: installation.installationId, publicKey: installation.installationEd25519Pk,
      privateKey: encodeBase64(installationSigner.secretKey, 'base64url'), createdAt: 1 });
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(async () => installationSeed.slice());
    vi.spyOn(installationXWing, 'readInstallationXWingPublicKey').mockResolvedValue(installation.installationXWingPk);
    const transport = await createReconcileAuthorityHarness({ custodianAccountId: account.id,
      installationKeys: guestInstallation,
      enrollmentContext: { kind: 'restricted', grant, accountBinding, frozenInputs: {
        ...input.frozenInputs, runId: 'acquire-request-1', automationRunId: 'acquire-request-1' } },
      issue: async body => {
        const parsed = ManagedRestrictedEnrollmentActionV1Schema.parse(body);
        if (parsed.restrictedEnrollment.kind !== 'issue') throw new Error('Expected issuance');
        delivery = parsed.restrictedEnrollment;
        issued = await inTx(tx => issueRestrictedControllerEnrollmentInTx(tx, {
          grant, accountBinding, managedId: parsed.managedId, runId: parsed.requestId, registration: delivery!,
        }));
        // Stop at the guest process boundary after Home issuance; no guest OS is started by this test.
        throw Object.assign(new Error('Guest process boundary reached'), { code: 'test_guest_boundary' });
      },
    });
    onTestFinished(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await transport.dispose(); });
    // The existing harness uses this exact controller and Home correlation.
    expect(transport.homeId).toBe(scope.homeId);
    const inputDriver = { ...transport.createInput(), credentials: { ...input.credentials, token: transport.custodianToken } };
    const outcome = await reconcileManagedMachine({ input: inputDriver,
      options: { requestId: 'acquire-request-1', workflowEnrollmentCredentials: inputDriver.credentials,
        context: { surface: 'agent', authority: 'account_automation', externalActionExecutionAuthorization: transport.authorization, operationOwnerUpdate: { update: () => {} } } },
      client: transport.createClient(), machine: transport.baseMachine, action: MANAGED_ACQUIRE_ACTION_ID_V1,
    }).catch(error => ({ error }));
    const outcomeDetail = outcome && typeof outcome === 'object' && 'error' in outcome && outcome.error instanceof Error ? `${outcome.error.message} :: ${String((outcome.error as { cause?: unknown }).cause ?? '')}` : JSON.stringify(outcome);
    expect(issued, outcomeDetail).toMatchObject({ token: expect.any(String) });
    if (!delivery || !issued) return;
    expect(delivery.installationBinding.v).toBe(2);
    expect(delivery.restrictedRunGrant.originProof.v).toBe(2);
    const plaintext = await openMachineSecretGrantBoxV1({ sealedContent: delivery.restrictedRunGrant.sealedContent,
      recipientXWingSeed: guestSeed, context: automationRunGrantXWingContextV1(delivery.restrictedRunGrant) });
    expect(plaintext).not.toBeNull();
    if (plaintext) {
      expect(JSON.parse(new TextDecoder().decode(plaintext))).toMatchObject({ runId: placement.runId, definition: deviceMaterial.definition });
      plaintext.fill(0);
    }
    await expect(inTx(tx => issueRestrictedControllerEnrollmentInTx(tx, {
      grant: { ...grant, templateVersion: grant.templateVersion + 1 }, accountBinding,
      managedId: placement.managedId, runId: placement.runId, registration: delivery,
    }))).rejects.toMatchObject({ code: 'permission_denied' });

    // Composed Server consumer: own-controller V2 delegated grant verifies across claim, snapshot, and initialize.
    const recipeWithPreset = {
      ...recipe,
      presetTarget: { homeId: scope.homeId, presetId: scope.presetId, controllerMachineId: installation.machineId },
    };
    await db.machine.create({
      data: {
        id: installation.machineId, accountId: account.id, accessClass: 'full', metadata: '{}',
        signInId: 'signin-controller-1', active: true,
        installationId: installation.installationId,
        installationPublicKey: Buffer.from(decodeBase64(installation.installationEd25519Pk, 'base64url')),
        installationXWingPublicKey: Buffer.from(decodeBase64(installation.installationXWingPk, 'base64url')),
        installationBinding: installationBinding!,
      },
    });
    await db.machine.create({
      data: {
        id: placement.machineId, accountId: account.id, accessClass: 'restricted', metadata: '{}',
        signInId: 'signin-guest-1', active: true,
        installationId: guestInstallation.installationId,
        installationPublicKey: Buffer.from(decodeBase64(guestInstallation.installationEd25519Pk, 'base64url')),
        installationXWingPublicKey: Buffer.from(decodeBase64(guestInstallation.installationXWingPk, 'base64url')),
        installationBinding: delivery.installationBinding,
      },
    });
    await db.automation.create({
      data: {
        id: scope.automationId, accountId: account.id, name: 'Own-controller due workflow', enabled: true,
        templateVersion: scope.templateVersion,
        templateCiphertext: (() => { const r = serializeAutomationStoredWorkflowDefinitionRecipeV2(recipeWithPreset); if (r.kind !== 'available') throw new Error('bad recipe'); return r.serialized; })(),
        armedWorkflowGrant: grant,
      },
    });
    await db.managedMachine.create({
      data: {
        id: placement.managedId, homeId: scope.homeId, custodianAccountId: account.id,
        controllerMachineId: installation.machineId, controllerInstallationId: installation.installationId,
        admittedActionRequestId: placement.runId, admittedInput: {}, presetId: scope.presetId,
        launch: {}, allocation: 'bound', creationState: 'active', enrolledMachineId: placement.machineId,
        retention: {}, wakeOnAcceptedMessage: false,
      },
    });
    const now = new Date();
    await db.automationRun.create({
      data: {
        id: placement.runId, accountId: account.id, automationId: scope.automationId,
        managedCreationId: placement.managedId, originKind: 'automation', workflowCustodyState: 'pending',
        state: 'queued', attempt: 0, scheduledAt: now, dueAt: now, causeKind: 'manual', causeOccurredAt: now,
        executionInputEnvelope: createCanonicalJsonSigningInput(recipe.workflow),
        admittedPresetPlacement: {
          kind: 'controller', homeId: scope.homeId, presetId: scope.presetId,
          templateVersion: scope.templateVersion,
          controllerMachineId: installation.machineId, controllerInstallationId: installation.installationId,
        },
        assignments: {
          create: {
            machineId: placement.machineId,
            admittedMachineInstallationId: guestInstallation.installationId,
            restrictedRunGrant: delivery.restrictedRunGrant,
          },
        },
      },
    });

    const armDiag = await inTx(tx => readCurrentArmedWorkflowGrantForRunInTx(tx, {
      homeId: scope.homeId, accountId: account.id, automationId: scope.automationId,
      templateVersion: scope.templateVersion, runId: placement.runId, automationRunId: placement.runId,
      presetId: scope.presetId, controllerMachineId: installation.machineId, controllerInstallationId: installation.installationId,
    }, { machineId: placement.machineId, now }));
    expect(await inTx(tx => verifyRestrictedWorkflowClaimGrantInTx(tx, {
      grant: delivery.restrictedRunGrant, now,
    })), `armDiag=${armDiag.status}`).toBe(true);

    await db.automationRun.update({
      where: { id: placement.runId },
      data: {
        state: 'claimed', attempt: 1, claimedByMachineId: placement.machineId,
        leaseExpiresAt: new Date(now.getTime() + 60_000),
      },
    });
    expect(await inTx(tx => verifyRestrictedWorkflowClaimGrantInTx(tx, {
      grant: delivery.restrictedRunGrant, now, firstAttempt: 'snapshot',
    }))).toBe(true);

    await db.automationRun.update({
      where: { id: placement.runId },
      data: { state: 'running', workflowCheckpointEnvelope: 'opaque-checkpoint' },
    });
    expect(await inTx(tx => verifyRestrictedWorkflowClaimGrantInTx(tx, {
      grant: delivery.restrictedRunGrant, now, firstAttempt: 'initialize',
    }))).toBe(true);

    expect(await inTx(tx => verifyRestrictedWorkflowClaimGrantInTx(tx, {
      grant: { ...delivery.restrictedRunGrant, templateVersion: grant.templateVersion + 1 },
      now, firstAttempt: 'initialize',
    }))).toBe(false);
  });
});

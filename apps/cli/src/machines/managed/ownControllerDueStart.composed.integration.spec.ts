import Fastify from 'fastify';
import rawAxios from 'axios';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { enableAuthentication } from '../../../../server/sources/app/api/utils/enableAuthentication';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { registerAutomationV3Routes } from '../../../../server/sources/app/api/routes/automations/registerAutomationV3Routes';
import { registerWorkflowRunStorageRoutes } from '../../../../server/sources/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import axios from '@/api/client/credentialAxios';
import { createAutomationClaimClient } from '@/daemon/automation/automationClaimClient';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { admitHeldWorkflowRunEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createWorkflowRunStorageClient } from '@/daemon/workflows/workflowRunStorageClient';
import { createProductionDaemonWorkflowRuntime } from '@/daemon/workflows/daemonRuntime';
import { bindRestrictedStartToCredentials } from '@/daemon/workflows/restrictedWorkflowRunClaimPlaintext';
import { runInstalledRestrictedWorkflowFirstStart } from '@/daemon/workflows/runInstalledRestrictedWorkflowFirstStart';
import { installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { configuration } from '@/configuration';
import { buildInstallationProofForMachine } from '@/daemon/identity/proof';
import { registerAndPersistRestrictedBootstrapEnrollment, verifyRestrictedBootstrapEnrollment } from '@/auth/restrictedBootstrapEnrollment';
import { readConfirmedRestrictedMachineInstallation } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { verifyMachineInstallationBindingForRegistration } from '../../../../server/sources/app/machines/installationProof';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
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
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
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
import { auth } from '../../../../server/sources/app/auth/auth';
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
    kind: 'wait' as const,
    id: 'approval',
    execution: {},
    document: { text: 'Continue', references: [], attachments: [] },
  }],
};

describe('own-controller cold Restricted enrollment', () => {
  const projectDirectory = realpathSync(mkdtempSync(join(tmpdir(), 'own-controller-project-')));
  afterAll(() => rmSync(projectDirectory, { recursive: true, force: true }));
  const recipe = {
    v: 2 as const,
    templateVersion: 4,
    workflow: {
      t: 'plain' as const,
      v: {
        inlineDefinition: definition,
        workspace: { directory: projectDirectory },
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
        ownerAccountCurrentness: { mode: 'e2ee' as const, version: 2, contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          computeContentPublicKeyFingerprint(locator.publicKey)) },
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
        accountScopedWriteV2At: new Date(),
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

    const enrollment = { homeId: scope.homeId, managedId: placement.managedId, requestId: placement.runId,
      expectedIntentRevision: 1, controller: { machineId: installation.machineId, installationId: installation.installationId } };
    const registration = { ...delivery, token: issued.token, managedId: placement.managedId,
      installationId: guestInstallation.installationId, accountMlDsa65Pk: binding.mlDsa65Pk,
      accountXWingPk: binding.xWingDraft11Pk };
    const guestIdentity = { version: 1 as const, installationId: guestInstallation.installationId,
      publicKey: guestInstallation.installationEd25519Pk,
      privateKey: encodeBase64(deriveEd25519KeyPair(guestSeed).secretKey, 'base64url'), createdAt: 1 };
    vi.spyOn(installationStore, 'readOrCreateInstallationIdentity').mockResolvedValue(guestIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExists').mockResolvedValue(guestIdentity);
    vi.mocked(installationXWing.readInstallationXWingPublicKey).mockResolvedValue(guestInstallation.installationXWingPk);
    await expect(verifyRestrictedBootstrapEnrollment({ registration: { ...registration,
      installationBinding: { ...registration.installationBinding, accountId: 'another-account' } }, enrollment }))
      .rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
    const verifyingGuest = verifyRestrictedBootstrapEnrollment({ registration, enrollment });
    await expect(verifyingGuest).resolves.toMatchObject({ kind: 'direct' });
    const verifiedGuest = await verifyingGuest;
    expect(verifiedGuest.kind).toBe('direct');
    await expect(verifyRestrictedBootstrapEnrollment({ registration: { ...registration,
      installationBinding: { ...registration.installationBinding, delegateSignature: encodeBase64(new Uint8Array(3309), 'base64url') } }, enrollment }))
      .rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
    await expect(verifyRestrictedBootstrapEnrollment({ registration, enrollment: { ...enrollment,
      controller: { ...enrollment.controller, machineId: 'untrusted-controller' } } }))
      .rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });

    // Composed Server consumer: own-controller V2 delegated grant verifies across claim, snapshot, and initialize.
    const recipeWithPreset = {
      ...recipe,
      // Home keeps an encrypted Account's definition sealed; the computer reads it from its own sealed start.
      workflow: { t: 'encrypted' as const, c: 'admitted-definition' },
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
        launch: { contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Test' } }, recipients: [] },
        presetRevision: 1, intentRevision: 1, allocation: 'bound', creationState: 'active', enrolledMachineId: null,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      },
    });
    const now = new Date();
    await db.automationRun.create({
      data: {
        id: placement.runId, accountId: account.id, automationId: scope.automationId,
        managedCreationId: placement.managedId, originKind: 'automation', workflowCustodyState: 'pending',
        state: 'queued', attempt: 0, scheduledAt: now, dueAt: now, causeKind: 'manual', causeOccurredAt: now,
        executionInputEnvelope: createCanonicalJsonSigningInput(recipeWithPreset.workflow),
        admittedPresetPlacement: {
          kind: 'controller', homeId: scope.homeId, presetId: scope.presetId,
          templateVersion: scope.templateVersion,
          controllerMachineId: installation.machineId, controllerInstallationId: installation.installationId,
        },
        assignments: {
          create: {
            machineId: placement.machineId,
            admittedMachineInstallationId: guestInstallation.installationId,
          },
        },
      },
    });

    const delegate = delivery.installationBinding.delegation.delegate;
    if (delegate.kind !== 'teamController') throw new Error('Expected controller delegate');
    const { mlDsa65Pk: _delegateKey, ...selector } = delegate;
    const delegated = { currentArm: grant, presetId: scope.presetId, delegate: selector,
      scope: { homeId: scope.homeId, accountId: account.id, automationId: scope.automationId,
        templateVersion: scope.templateVersion, armingGrantId: scope.armingGrantId, ...placement, ...guestInstallation } };
    const registrationInput = { binding: delivery.installationBinding,
      homeId: scope.homeId, accountId: account.id, machineId: placement.machineId,
      accountSigningPublicKey: decodeBase64(binding.mlDsa65Pk, 'base64url'), delegated,
      identity: { installationId: guestInstallation.installationId,
        installationPublicKey: decodeBase64(guestInstallation.installationEd25519Pk, 'base64url'),
        installationXWingPublicKey: decodeBase64(guestInstallation.installationXWingPk, 'base64url'),
        contentPublicKeyFingerprint: null, replacesMachineId: null } };
    expect(await verifyMachineInstallationBindingForRegistration(registrationInput)).toEqual(delivery.installationBinding);
    expect(await verifyMachineInstallationBindingForRegistration({ ...registrationInput, accountId: 'another-account' })).toBeNull();
    expect(await verifyMachineInstallationBindingForRegistration({ ...registrationInput,
      binding: { ...delivery.installationBinding, machineId: 'tampered' } })).toBeNull();
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    machinesRoutes(app);
    registerAutomationV3Routes(app);
    registerWorkflowRunStorageRoutes(app);
    await app.ready();
    onTestFinished(() => app.close());
    const post = async (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/v1/machines',
      headers: { authorization: `Bearer ${issued!.token}`, 'x-happier-machine-access-class': '1' }, payload });
    // Axios is the network boundary. Production guest code builds the complete request;
    // the real Fastify route, authentication and SQLite mutation consume it.
    vi.mocked(rawAxios.post).mockRestore();
    vi.mocked(rawAxios.get).mockRestore();
    const previousAdapter = axios.defaults.adapter;
    onTestFinished(() => { axios.defaults.adapter = previousAdapter; });
    axios.defaults.adapter = async config => {
      let response;
      if (config.method === 'post') {
        const payload: unknown = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Expected registration body');
        expect(await db.machine.findUnique({ where: { id: placement.machineId } })).toBeNull();
        const tampered = { ...payload, installationBinding: { ...delivery!.installationBinding, machineId: 'tampered' } };
        expect((await post(tampered)).statusCode).toBe(400);
        await db.machine.update({ where: { id: installation.machineId }, data: { revokedAt: new Date() } });
        expect((await post({ ...payload })).statusCode).toBe(400);
        await db.machine.update({ where: { id: installation.machineId }, data: { revokedAt: null } });
        // Storage admission must still reject Plain Accounts.
        await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'plain' } });
        const plain = await post({ ...payload });
        expect(plain.statusCode).toBe(400);
        expect(plain.json()).toMatchObject({ error: 'invalid-params', reason: 'machine_storage_mode_mismatch' });
        expect(await db.machine.findUnique({ where: { id: placement.machineId } })).toBeNull();
        await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
        // A correctly signed proof for a key that is not the Account's is refused too.
        const foreignProof = buildInstallationProofForMachine({ identity: guestIdentity, machineId: placement.machineId, token: issued!.token,
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(new Uint8Array(32).fill(99)),
          installationXWingPublicKey: guestInstallation.installationXWingPk });
        const foreignKey = await post({ ...payload, installationProof: foreignProof.installationProof,
          contentPublicKeyFingerprint: foreignProof.contentPublicKeyFingerprint });
        expect(foreignKey.statusCode).toBe(400);
        expect(foreignKey.json()).toMatchObject({ error: 'invalid-params', reason: 'machine_storage_mode_mismatch' });
        expect(await db.machine.findUnique({ where: { id: placement.machineId } })).toBeNull();
        response = await post({ ...payload });
      } else {
        response = await app.inject({ method: 'GET', url: `/v1/machines/${placement.machineId}`,
          headers: { authorization: `Bearer ${issued!.token}`, 'x-happier-machine-access-class': '1' } });
      }
      expect(response.statusCode, response.body).toBe(200);
      return { data: response.json(), status: response.statusCode, statusText: '', headers: {}, config };
    };
    await expect(registerAndPersistRestrictedBootstrapEnrollment({ verified: verifiedGuest,
      runtimeOrigin: 'http://localhost', serverId: configuration.activeServerId, timeoutMs: () => 10_000 }))
      .resolves.toEqual({ machineId: placement.machineId, encryptionType: 'tokenOnly' });
    const restrictedScope = readRestrictedMachineCredentialScope(issued.token);
    if (!restrictedScope) throw new Error('Expected restricted scope');
    expect(await readConfirmedRestrictedMachineInstallation({ scope: restrictedScope, token: issued.token }))
      .toMatchObject({ accountId: account.id, installation: guestIdentity });
    await updateMachineRegistration(current => ({ ...current, installationBindingByMachineId: {
      [placement.machineId]: { ...delivery!.installationBinding, machineId: 'tampered' } } }));
    expect(await readConfirmedRestrictedMachineInstallation({ scope: restrictedScope, token: issued.token })).toBeNull();
    await updateMachineRegistration(current => ({ ...current,
      installationBindingByMachineId: { [placement.machineId]: delivery!.installationBinding } }));

    let stopBefore: string | undefined;
    let unsent: Record<string, unknown> = {};
    let homeAnswer: ((operation: string, answer: Record<string, unknown>) => Record<string, unknown>) | undefined;
    let operations: string[] = [];
    axios.defaults.adapter = async config => {
      const sent: unknown = config.data === undefined ? {} : JSON.parse(String(config.data));
      const operation = sent && typeof sent === 'object' && 'operation' in sent ? String(sent.operation)
        : String(config.url).split('/').at(-1)!;
      operations.push(operation);
      if (operation === stopBefore) unsent = { ...sent as object };
      if (operation === stopBefore) throw new Error(`daemon stopped before ${operation}`);
      const response = await app.inject({ method: config.method === 'get' ? 'GET' : 'POST', url: new URL(String(config.url)).pathname,
        headers: Object.fromEntries(Object.entries(config.headers).map(([name, value]) => [name, String(value)])), ...(config.data === undefined ? {} : { payload: String(config.data) }) });
      const answer: Record<string, unknown> = response.json();
      const result = { data: homeAnswer && response.statusCode < 400 ? homeAnswer(operation, answer) : answer,
        status: response.statusCode, statusText: '', headers: {}, config };
      if (response.statusCode >= 400) throw new rawAxios.AxiosError(response.body, 'ERR_BAD_REQUEST', config, undefined, result);
      return result;
    };
    await updateMachineRegistration(current => ({ ...current, machineId: placement.machineId }));

    // The cold computer runs the Workflow to its first Wait with only its own sign-in and the sealed start.
    const guestToken = issued.token;
    const noSessionYet = async () => { throw new Error('No Session starts before the Wait'); };
    onTestFinished(installDaemonMachineAdmissionTransport({ serverId: configuration.activeServerId, transport: noSessionYet }));
    const grantOnGuest = delivery.restrictedRunGrant;
    const workspaceRuntime = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: () =>
      resolveExecutablePluginRuntimeRegistry({ pluginIds: [] }) });
    await workspaceRuntime.release();
    onTestFinished(() => pluginReloadController.shutdown());
    const runHere = async (beforeSteps?: (runId: string) => Promise<void>) => await runInstalledRestrictedWorkflowFirstStart({
      serverId: scope.homeId, homeId: scope.homeId, accountId: account.id, machineId: placement.machineId,
      installationId: guestInstallation.installationId, managedEnrollment: { managedId: placement.managedId, requestId: placement.runId },
      leaseDurationMs: 6_000, loadInstallationXWingSeed: async () => guestSeed.slice(), readGrant: async () => grantOnGuest,
      claimRun: createAutomationClaimClient({ token: guestToken }).claimRun,
      heartbeatRun: createAutomationClaimClient({ token: guestToken }).heartbeatRun,
      coordinate: async (claim, start) => {
        await beforeSteps?.(claim.runId);
        const credentials = bindRestrictedStartToCredentials({ token: guestToken, encryption: null }, claim.runId, start);
        return await createProductionDaemonWorkflowRuntime({ credentials, accountId: account.id })
          .createCoordinatorForMachine({ machineId: placement.machineId, serverIdentityId: scope.homeId,
            machineAdmissionTransport: noSessionYet,
            machineActionDirectTargetTransport: { machineId: placement.machineId,
              invoke: async () => { throw new Error('No machine call without a Session'); } } })(claim);
      },
    });
    const readRunRow = async () => await db.automationRun.findUniqueOrThrow({ where: { id: placement.runId } });
    const leaseEnds = () => db.automationRun.update({ where: { id: placement.runId }, data: { leaseExpiresAt: new Date(0) } });
    // A Plain Account never gets this start: its own cold computer signs in as an ordinary computer.
    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'plain' } });
    expect(await runHere().catch(() => null)).toBeNull();
    expect(await readRunRow()).toMatchObject({ state: 'queued', attempt: 0, workflowAcceptedSnapshotEnvelope: null });
    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
    // The daemon stops between taking the Run and storing anything, then between its first two records.
    for (const operation of ['accepted-snapshot.resolve', 'initialize']) {
      stopBefore = operation;
      await runHere().catch(() => null);
      expect(await readRunRow()).toMatchObject({ state: 'claimed', workflowCheckpointEnvelope: null });
      stopBefore = undefined;
      expect(await runHere()).toBeNull();
      if (operation === 'initialize') {
        // Beginning the Run needs the sealed start, however often this computer took the Run before.
        const { restrictedRunGrant, publisherMachineId, ...withoutStart } = unsent;
        expect(restrictedRunGrant).toEqual(grantOnGuest);
        const computer = createWorkflowRunStorageClient({ token: guestToken, machineId: String(publisherMachineId) });
        const refused = { response: { status: 403, data: { error: 'present_user_required' } } };
        await expect(computer.execute(withoutStart as Parameters<typeof computer.execute>[0])).rejects.toMatchObject(refused);
        await expect(computer.execute({ operation: 'invocations.list', runId: placement.runId, parentRecordId: null, memberOrdinal: '0',
          pageByteLimit: 65_536 })).rejects.toMatchObject(refused);
        expect(await readRunRow()).toMatchObject({ state: 'claimed', workflowCheckpointEnvelope: null });
      }
      await leaseEnds();
    }
    expect((await readRunRow()).workflowAcceptedSnapshotEnvelope).not.toBeNull();
    // Turned off before the Run has begun: it ends with that reason, although its start was accepted earlier.
    await db.automation.update({ where: { id: scope.automationId }, data: { enabled: false } });
    const taken = await readRunRow();
    expect(await runHere()).toBeNull();
    expect(await readRunRow()).toMatchObject({ state: 'failed', errorCode: 'automation_rearm_required',
      workflowCheckpointEnvelope: null, workflowCustodyState: 'settled' });
    // The steps below need this Run again.
    await db.automationRun.update({ where: { id: placement.runId }, data: { state: taken.state, errorCode: null, finishedAt: null,
      workflowCustodyState: taken.workflowCustodyState, claimedByMachineId: taken.claimedByMachineId, leaseExpiresAt: taken.leaseExpiresAt } });
    await db.automation.update({ where: { id: scope.automationId }, data: { enabled: true } });
    expect(await runHere()).toMatchObject({ state: 'waiting_for_review' });
    expect(await readRunRow()).toMatchObject({ state: 'waiting_for_review', workflowCustodyState: 'pending' });

    // The person answers the Wait from their own device.
    const personStorage = createWorkflowRunStorageClient({ token: await auth.createToken(account.id, undefined,
      { kind: 'account', authority: 'present_user', signIn: { origin: 'password', deviceLabel: 'Person' } }), machineId: 'phone' });
    const heldStart = readRestrictedWorkflowRunClaimPlaintext((await openMachineSecretGrantBoxV1({ sealedContent: grantOnGuest.sealedContent,
      recipientXWingSeed: guestSeed, context: automationRunGrantXWingContextV1(grantOnGuest) }))!, grantOnGuest)!;
    const personEncryption = admitHeldWorkflowRunEncryptionV1({ kind: 'retry', witness: deviceMaterial.runKeyCensus.ownerAccountCurrentness },
      { runId: placement.runId, birth: { runDataKey: encodeBase64(heldStart.runDataKey),
        dataEncryptionKey: heldStart.recipientKeyEnvelopes[0]!.encryptedDataKey, launchFacts: heldStart.launchFacts } });
    if (personEncryption.kind !== 'available') throw new Error('Expected the Run key');
    const wait = await db.workflowRunInvocation.findFirstOrThrow({ where: { runId: placement.runId, lifecycle: 'waiting_for_review' } });
    await createWorkflowRunActionOwner({ resolveAccountId: async () => account.id, storage: personStorage,
      definitions: { get: async () => null }, resolveEncryption: async () => personEncryption }).execute({
      actionId: 'workflow.run.invocations.complete_review', input: { runId: placement.runId, invocation: { recordId: wait.id },
        expectedContentRevision: String(wait.contentRevision), mode: 'use_result' },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'yolo' } });
    expect(await readRunRow()).toMatchObject({ state: 'queued', claimedByMachineId: null });

    // Turning the Automation off keeps new Runs from starting; this one was started before.
    await db.automation.update({ where: { id: scope.automationId }, data: { enabled: false } });
    // Home calls the Account Plain and hands over a readable Workflow: nothing runs.
    const openedSnapshot = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'e2ee', runDataKey: heldStart.runDataKey,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId: placement.runId },
      envelope: parseWorkflowStoredContentEnvelopeV1((await readRunRow()).workflowAcceptedSnapshotEnvelope!) });
    if (openedSnapshot.kind !== 'available') throw new Error('Expected the accepted Workflow');
    const plainAccount = { mode: 'plain', version: 3, contentKeyFingerprint: null };
    operations = [];
    homeAnswer = (operation, answer) => operation === 'claim' ? { ...answer, accountCurrentness: plainAccount,
      run: { ...(answer.run as object), workflowAcceptedSnapshotEnvelope: JSON.stringify({ t: 'plain', v: openedSnapshot.content }) } }
      : operation === 'run-key.census' ? { ...answer, encryptionMode: 'plain', ownerAccountCurrentness: plainAccount,
        dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } : answer;
    await expect(runHere()).rejects.toThrow('workflow_account_encryption_unavailable');
    expect(operations.filter(operation => operation !== 'heartbeat')).toEqual(['claim', 'run-key.census']);
    homeAnswer = undefined;
    await leaseEnds();
    // The daemon takes the Run back and stops at once. While its lease lasts nobody else gets the Run.
    await expect(runHere(async () => { throw new Error('daemon stopped'); })).rejects.toThrow('daemon stopped');
    expect(await runHere()).toBeNull();
    await leaseEnds();
    // The restarted daemon goes on from its stored start, and keeps the lease for as long as it works.
    expect(await runHere(async runId => {
      const claimedUntil = (await readRunRow()).leaseExpiresAt!.getTime();
      await vi.waitFor(async () => expect((await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).leaseExpiresAt!.getTime())
        .toBeGreaterThan(claimedUntil), { timeout: 10_000, interval: 200 });
    })).toMatchObject({ state: 'succeeded' });
    expect(await readRunRow()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
    expect(await runHere()).toBeNull();
    await db.automation.update({ where: { id: scope.automationId }, data: { enabled: true } });
    // The checks below start from the untouched Run again.
    await db.workflowRunInvocation.deleteMany({ where: { runId: placement.runId } });
    await db.automationRun.update({ where: { id: placement.runId }, data: { state: 'queued', attempt: 0, claimedByMachineId: null,
      leaseExpiresAt: null, workflowAcceptedSnapshotEnvelope: null, workflowCheckpointEnvelope: null,
      workflowCustodyState: 'pending', finishedAt: null, resultEnvelope: null } });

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
      data: { state: 'running', workflowAcceptedSnapshotEnvelope: 'opaque-snapshot', workflowCheckpointEnvelope: 'opaque-checkpoint' },
    });
    expect(await inTx(tx => verifyRestrictedWorkflowClaimGrantInTx(tx, {
      grant: delivery.restrictedRunGrant, now, firstAttempt: 'initialize',
    }))).toBe(true);

    expect(await inTx(tx => verifyRestrictedWorkflowClaimGrantInTx(tx, {
      grant: { ...delivery.restrictedRunGrant, templateVersion: grant.templateVersion + 1 },
      now, firstAttempt: 'initialize',
    }))).toBe(false);

    // The started Run goes on here: its step loop reads and writes this one Run, and nothing else.
    const guestStorage = createWorkflowRunStorageClient({ token: issued.token, machineId: placement.machineId });
    const renew = (runId: string) => createAutomationClaimClient({ token: issued!.token }).heartbeatRun({ protocol: 'v3', runId, machineId: placement.machineId,
      attempt: 1, leaseDurationMs: 60_000, renewalDeadlineAtMs: Date.now() + 10_000, signal: new AbortController().signal });
    const readRun = () => guestStorage.execute({ operation: 'get', runId: placement.runId, projection: 'control' });
    const refused = { response: { status: 403, data: { error: 'present_user_required' } } };
    await expect(readRun()).resolves.toMatchObject({ run: { state: 'running' } });
    await expect(guestStorage.execute({ operation: 'invocations.list', runId: placement.runId, parentRecordId: null, memberOrdinal: '0', pageByteLimit: 65_536 }))
      .resolves.toMatchObject({ invocations: [] });
    await expect(renew(placement.runId)).resolves.toBeGreaterThan(Date.now() + 30_000);
    // The same person's other Run, a list of Runs, and the key for somebody else stay closed.
    await expect(guestStorage.execute({ operation: 'get', runId: 'another-run' })).rejects.toMatchObject(refused);
    await expect(renew('another-run')).rejects.toMatchObject(refused);
    await expect(guestStorage.execute({ operation: 'recovery.list', pageByteLimit: 65_536 })).rejects.toMatchObject(refused);
    await expect(guestStorage.execute({ operation: 'run-key.commit', runId: placement.runId, recipientKeyEnvelopes: [],
      expectedDataEncryptionKey: encodeBase64(new Uint8Array(73).fill(1), 'base64') })).rejects.toMatchObject(refused);
    // Another computer's signature doesn't count, and the right ends with the lease and with the Run.
    vi.mocked(installationStore.readOrCreateInstallationIdentity).mockResolvedValue({ ...guestIdentity, privateKey: encodeBase64(installationSigner.secretKey, 'base64url') });
    await expect(readRun()).rejects.toMatchObject(refused);
    vi.mocked(installationStore.readOrCreateInstallationIdentity).mockResolvedValue(guestIdentity);
    await db.automationRun.update({ where: { id: placement.runId }, data: { leaseExpiresAt: new Date(0) } });
    await expect(readRun()).rejects.toMatchObject(refused);
    await db.automationRun.update({ where: { id: placement.runId }, data: { leaseExpiresAt: new Date(Date.now() + 60_000), state: 'succeeded' } });
    await expect(readRun()).rejects.toMatchObject(refused);
  });
});

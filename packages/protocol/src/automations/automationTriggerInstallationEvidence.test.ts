import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { expect, it } from 'vitest';
import { AccountSettingsSchema } from '../account/settings/accountSettings.js';
import { encodeBase64 } from '../crypto/base64.js';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext } from '../crypto/accountScopedCipher.js';
import { randomBytes } from 'node:crypto';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '../auth/accountRecoveryRotation.js';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '../crypto/accountMlDsa65.js';
import { deriveEd25519KeyPair } from '../crypto/ed25519.js';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveArmedWorkflowRunKeySeedV1 } from '../crypto/keyDerivation.js';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '../crypto/xWingDraft11.js';
import { attestTeamControllerArmingKeyV1, signRestrictedArmingDelegationV1 } from '../deployments/machineSecretGrantV1.js';
import { signMachineInstallationBindingV1 } from '../machines/identity/machineInstallationBindingV1.js';
import { resolveVerifiedResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import { matchesArmedWorkflowRunKeyV1 } from '../workflows/workflowStepSessionV1.js';
import {
  openAutomationKeptConversationRecipientV1,
  openAutomationRunTriggerEvidenceForInstallationV1,
  sealAutomationKeptConversationRecipientV1,
  sealAutomationOccurrenceTriggerEvidenceEnvelopeV1,
  sealAutomationRunTriggerEvidenceEnvelopeV1,
} from './automationEventTriggerEvidence.js';
import { buildAutomationConversationOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1 } from './automationOccurrenceV1.js';
import {
  AutomationRunTriggerEvidenceEnvelopeV1ReadSchema,
  freezeAutomationRunPluginEventExecutionRecipeV1,
  parseAutomationRunExecutionRecipeV1,
  serializeAutomationStoredDefinitionExecutionRecipeV1,
} from './automationRunRecipeSchemaV1.js';
import {
  openTeamControllerArmedWorkflowGrantV1,
  prepareAutomationArmingGrantV1,
  projectWorkflowMaterializationLaunchFacts,
  useArmedWorkflowRunClaimV1,
  type PrepareAutomationArmingGrantV1Input,
} from './automationArmedWorkflowMaterialV1.js';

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

it('carries exact Account-signed trigger evidence and the approved selection', async () => {
  const scope = {
    homeId: 'srv_arm-test', accountId: 'account-1', automationId: 'auto_00000000000000000000000000',
    templateVersion: 4, armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae', presetId: 'preset-1',
  };
  const recoverySecret = new Uint8Array(32).fill(17);
  const locator = deriveEd25519KeyPair(new Uint8Array(32).fill(16));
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
    v: 1 as const, scope, definition: { inlineDefinition: definition, workspace: { directory: '/workspace/project' }, executionTarget: { kind: 'session' as const } },
    runKeySeed: encodeBase64(deriveArmedWorkflowRunKeySeedV1(contentRoot, scope)),
    launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({ memoryUseInNewBots: false })),
    runKeyCensus: { ownerAccountId: scope.accountId,
      ownerAccountCurrentness: { mode: 'e2ee' as const, version: 2, contentKeyFingerprint: 'account-content-root' },
      ownerWriteRecipient },
  };
  const controllerAccountMlDsa65Pk = binding.mlDsa65Pk;
  const installationSigner = installationKeyPairFixture(new Uint8Array(32).fill(23));
  const installationSeed = new Uint8Array(32).fill(24);
  const opener = await createXWingDraft11Recipient(installationSeed);
  const installation = { v: 1 as const, homeId: scope.homeId, accountId: scope.accountId, machineId: 'machine-1',
    installationId: 'installation-1', installationMlDsa65Pk: encodeBase64(installationSigner.publicKey, 'base64url'),
    installationXWingPk: encodeBase64(opener.publicKey, 'base64url') };
  const installationBinding = await signMachineInstallationBindingV1({ payload: installation, recoverySecret,
    accountMlDsa65Pk: controllerAccountMlDsa65Pk, randomBytes });
  if (!installationBinding) throw new Error('Expected the signed installation binding');
  const requesterBinding = { binding, possessionSignature };
  const seal = { kind: 'personal-device', material, resources: [], installation,
    requesterBinding, requesterXWingPublicKey: recipient.publicKey, controllerAccountMlDsa65Pk, randomBytes,
    signDelegation: (delegationScope, teamControllerProof) => signRestrictedArmingDelegationV1({
      scope: delegationScope, accountMlDsa65Pk: binding.mlDsa65Pk, recoverySecret, randomBytes,
      ...(teamControllerProof ? { teamControllerProof } : {}),
    }),
    requestAttestation: async requested => ({
      ...await attestTeamControllerArmingKeyV1({ scope: requested, installationSecretKey: installationSigner.secretKey, contentRoot }),
      installation: installationBinding,
    }),
  } satisfies PrepareAutomationArmingGrantV1Input;
  const grant = await prepareAutomationArmingGrantV1(seal);
  if (!grant || grant.issuerMode === 'hosted_escrow') throw new Error('Expected the grant');
  const read = { grant: { ...grant, accountId: scope.accountId, tokenEpoch: 0 }, presetId: scope.presetId,
    installation, installationXWingSeed: installationSeed, installationSecretKey: installationSigner.secretKey,
    requesterBinding,
  };
  await expect(openTeamControllerArmedWorkflowGrantV1({ ...read, use: async ({ material: opened }) =>
    opened.launchFacts.memoryUseInNewBots })).resolves.toBe(false);
  const occurrenceEvidence = {
    v: 1, kind: 'pluginEvent', eventRef: { pluginId: 'com.acme.github', localId: 'repository-event' },
    sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631', occurrenceId: 'delivery-1',
    occurredAt: 1, payload: { action: 'opened' },
  } as const;
  const evidence = {
    ...occurrenceEvidence, sourceInstanceId: 'source-1',
    sourceContractVersion: 1, observationReceivedAt: 2, filter: { version: null, result: 'matched' },
  } as const;
  const occurrence = { triggerId: 'trigger-1', triggerRevision: 7,
    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: 'trigger-1', evidence: occurrenceEvidence }) };
  const accountMaterial = { type: 'contentRoot' as const, contentRoot };
  const sealEvidence = { evidence, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), material: accountMaterial, randomBytes };
  const installationArm = { installation, grant: read.grant, presetId: scope.presetId,
    requesterBinding: read.requesterBinding };
  const triggerApproval = { defaultApprovalProfileId: 'approved-profile' };
  const installationRecipient = { ...installationArm, installationBinding, controllerAccountMlDsa65Pk,
    occurrence, accountSigningSeed: signingSeed, triggerApproval };
  const envelope = await sealAutomationRunTriggerEvidenceEnvelopeV1({ ...sealEvidence, installationRecipient });
  expect(envelope).toHaveProperty('installationRecipient');
  expect(AutomationRunTriggerEvidenceEnvelopeV1ReadSchema.parse(envelope)).toEqual(envelope);
  if (!envelope?.installationRecipient) throw new Error('Expected the trigger installation recipient');
  const storedDefinition = serializeAutomationStoredDefinitionExecutionRecipeV1({
    v: 1,
    templateVersion: scope.templateVersion,
    template: { t: 'encrypted', c: 'account-template' },
    target: { kind: 'existingSession', sessionId: 'session-1' },
    triggerEvidence: null,
  });
  if (storedDefinition.kind !== 'available') throw new Error('Expected the stored Run definition');
  const frozenInput = {
    definitionRecipe: storedDefinition.serialized,
    templateVersion: scope.templateVersion,
    assignmentMachineIds: [installation.machineId],
  };
  expect(freezeAutomationRunPluginEventExecutionRecipeV1({
    ...frozenInput, triggerEvidence: { t: envelope.t, c: envelope.c },
  }).kind).toBe('available');
  const frozenEvidence = freezeAutomationRunPluginEventExecutionRecipeV1({
    ...frozenInput, triggerEvidence: envelope,
  });
  expect(frozenEvidence.kind).toBe('available');
  if (frozenEvidence.kind !== 'available') throw new Error('Expected the frozen Run evidence');
  expect(parseAutomationRunExecutionRecipeV1(frozenEvidence.serialized)).toMatchObject({
    kind: 'available', recipe: { triggerEvidence: envelope },
  });
  expect(openAccountScopedBlobCiphertext({ kind: 'automation_trigger_evidence', material: accountMaterial,
    ciphertext: envelope.c })?.value).toEqual(evidence);
  const openEvidence = { ...installationArm, envelope, occurrence, installationXWingSeed: installationSeed };
  await expect(openAutomationRunTriggerEvidenceForInstallationV1(openEvidence)).resolves.toEqual({ evidence, triggerApproval });
  const firstStart = { ...read, trigger: { envelope, occurrence },
    use: (opened: object) => Promise.resolve('trigger' in opened ? opened.trigger : null) };
  await expect(openTeamControllerArmedWorkflowGrantV1(firstStart)).resolves.toEqual({ evidence, triggerApproval });
  await expect(openTeamControllerArmedWorkflowGrantV1({ ...firstStart,
    trigger: { envelope, occurrence: { ...occurrence, triggerRevision: occurrence.triggerRevision + 1 } },
    use: async () => { throw new Error('Unverified occurrence reached private first start'); },
  })).resolves.toBeNull();
  for (const verifiedSelection of [{ defaultApprovalProfileId: null }, {}]) {
    const withSelection = await sealAutomationRunTriggerEvidenceEnvelopeV1({ ...sealEvidence,
      installationRecipient: { ...installationRecipient, triggerApproval: verifiedSelection },
    });
    await expect(openAutomationRunTriggerEvidenceForInstallationV1({ ...openEvidence, envelope: withSelection }))
      .resolves.toEqual({ evidence, triggerApproval: verifiedSelection });
  }
  const conversation = buildAutomationConversationOccurrenceEvidenceV1({
    accountMode: 'e2ee', bindingId: 'conversation-binding', occurrenceId: 'conversation-delivery', occurredAt: 1,
    caller: { pluginId: 'com.acme.github', contributionLocalId: 'conversation-observer', machineId: 'observer-machine' },
    sender: { principalId: 'github:user:7' }, text: 'Ready for review', resultDelivery: { kind: 'none' },
  });
  const conversationEvidence = { ...conversation, observationReceivedAt: 2 };
  const conversationOccurrence = { ...occurrence, occurrenceKey: deriveAutomationOccurrenceKeyV1(conversation) };
  const conversationAccountEnvelope = sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({ ...sealEvidence, evidence: conversation });
  const conversationEnvelope = await sealAutomationRunTriggerEvidenceEnvelopeV1({ ...sealEvidence,
    evidence: conversationEvidence,
    installationRecipient: { ...installationRecipient, occurrence: conversationOccurrence, accountEnvelope: conversationAccountEnvelope },
  });
  expect(conversationEnvelope.c).toBe(conversationAccountEnvelope.c);
  expect(openAccountScopedBlobCiphertext({ kind: 'automation_trigger_evidence', material: accountMaterial,
    ciphertext: conversationEnvelope.c })?.value).toEqual(conversation);
  await expect(openAutomationRunTriggerEvidenceForInstallationV1({ ...openEvidence, envelope: conversationEnvelope,
    occurrence: conversationOccurrence })).resolves.toEqual({ evidence: conversationEvidence, triggerApproval });
  await expect(openAutomationRunTriggerEvidenceForInstallationV1({ ...openEvidence, envelope: conversationEnvelope })).resolves.toBeNull();
  const runId = 'message-run';
  await expect(openTeamControllerArmedWorkflowGrantV1({ ...read,
    trigger: { envelope: conversationEnvelope, occurrence: conversationOccurrence },
    use: opened => useArmedWorkflowRunClaimV1({ material: opened.material, trigger: opened.trigger, runId,
      accountCurrentness: material.runKeyCensus.ownerAccountCurrentness, randomBytes,
      use: async claim => ({ evidence: claim.triggerEvidence,
        accountMatches: matchesArmedWorkflowRunKeyV1(contentRoot, { ...scope, runId }, claim.runDataKey) }),
    }),
  })).resolves.toEqual({ evidence: conversationEvidence, accountMatches: true });
  await expect(openTeamControllerArmedWorkflowGrantV1({ ...read,
    use: ({ delegateSigningSeed }) => sealAutomationRunTriggerEvidenceEnvelopeV1({
      ...sealEvidence, installationRecipient: { ...installationRecipient, accountSigningSeed: delegateSigningSeed },
    }),
  })).rejects.toThrow('Invalid Automation trigger signature');
  await expect(sealAutomationRunTriggerEvidenceEnvelopeV1({ ...sealEvidence,
    installationRecipient: { ...installationRecipient, installation: { ...installation,
      installationXWingPk: binding.xWingDraft11Pk } },
  })).rejects.toThrow('Invalid Automation trigger installation recipient');
  const replacement = await prepareAutomationArmingGrantV1({ ...seal,
    material: { ...material, scope: { ...scope, armingGrantId: '16a37f14-7c66-4b1f-b2de-164f78bb15ae' } },
  });
  if (!replacement || replacement.issuerMode === 'hosted_escrow') throw new Error('Expected the replacement Team grant');
  await expect(openAutomationRunTriggerEvidenceForInstallationV1({ ...openEvidence,
    grant: { ...read.grant, ...replacement } })).resolves.toBeNull();
  await expect(openAutomationRunTriggerEvidenceForInstallationV1({ ...openEvidence,
    occurrence: { ...occurrence, triggerRevision: 8 } })).resolves.toBeNull();
  await expect(openAutomationRunTriggerEvidenceForInstallationV1({ ...openEvidence,
    grant: { ...read.grant, templateVersion: scope.templateVersion + 1 } })).resolves.toBeNull();
  await expect(openAutomationRunTriggerEvidenceForInstallationV1({ ...openEvidence,
    envelope: { ...envelope, c: sealAutomationRunTriggerEvidenceEnvelopeV1(sealEvidence).c } })).resolves.toBeNull();
  const previousEnvelope = sealAutomationRunTriggerEvidenceEnvelopeV1(sealEvidence);
  expect(AutomationRunTriggerEvidenceEnvelopeV1ReadSchema.parse(previousEnvelope)).toEqual(previousEnvelope);
  await expect(openAutomationRunTriggerEvidenceForInstallationV1({ ...openEvidence,
    envelope: previousEnvelope })).resolves.toBeNull();
});


it('authenticates the kept conversation recipient under the Account root and exact placement', async () => {
  const contentRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(17));
  const replacementRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(19));
  const installation = await createXWingDraft11Recipient(new Uint8Array(32).fill(24));
  const scope = {
    homeId: 'srv_arm-test', accountId: 'requester', automationId: 'auto_00000000000000000000000000',
    machineId: 'lent-machine', installationId: 'saved-installation', armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae',
  };
  const placement = { ...scope, installationXWingPublicKey: encodeBase64(installation.publicKey, 'base64url') };
  const conversationRecipient = sealAutomationKeptConversationRecipientV1({ placement, contentRoot, randomBytes });
  const context = { ...scope, conversationRecipient };
  expect(openAutomationKeptConversationRecipientV1(context, contentRoot)).toEqual(placement);
  expect(openAutomationKeptConversationRecipientV1(context, replacementRoot)).toBeNull();
  for (const [field, replacement] of [
    ['homeId', 'srv_other'], ['accountId', 'another-account'], ['automationId', 'auto_00000000000000000000000001'],
    ['machineId', 'other-machine'], ['installationId', 'reinstalled'], ['armingGrantId', '16a37f14-7c66-4b1f-b2de-164f78bb15ae'],
  ]) {
    expect(openAutomationKeptConversationRecipientV1({ ...context, [field]: replacement }, contentRoot)).toBeNull();
  }
});

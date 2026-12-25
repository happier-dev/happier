import { describe, expect, it } from 'vitest';
import { AccountSettingsSchema } from '../account/settings/accountSettings.js';
import { encodeBase64 } from '../crypto/base64.js';
import { randomBytes } from 'node:crypto';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '../auth/accountRecoveryRotation.js';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '../crypto/accountMlDsa65.js';
import { deriveEd25519KeyPair } from '../crypto/ed25519.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { digestScopedSessionKey } from '../crypto/scopedSessionKeyDigestV1.js';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '../crypto/keyDerivation.js';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '../crypto/xWingDraft11.js';
import { attestTeamControllerArmingKeyV1, openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1, signRestrictedArmingDelegationV1 } from '../deployments/machineSecretGrantV1.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import { signMachineInstallationBindingV1 } from '../machines/identity/machineInstallationBindingV1.js';
import { resolveVerifiedResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import * as armMaterial from './automationArmedWorkflowMaterialV1.js';
import {
  openTeamControllerArmedWorkflowGrantV1,
  prepareAutomationArmingGrantV1,
  projectWorkflowMaterializationLaunchFacts,
  readArmedWorkflowRunMaterialV1,
  serializeArmedWorkflowRunMaterialV1,
} from './automationArmedWorkflowMaterialV1.js';


import {
  AutomationStoredWorkflowDefinitionRecipeV2Schema,
  parseAutomationStoredWorkflowDefinitionRecipeV2,
  serializeAutomationStoredWorkflowDefinitionRecipeV2,
} from './automationWorkflowRecipeV2.js';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from './automationWorkflowRecipeSchemaV2.js';
import {
  AutomationDefinitionCreateRequestSchema,
  AutomationV3WorkerClaimedRunSchema,
  automationArmingGrantXWingContextV1,
} from './automationApiV3.js';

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

describe('AutomationStoredWorkflowDefinitionRecipeV2', () => {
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

  it('opens delegated Run material only for the exact arm and preset', async () => {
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
      v: 1 as const, scope, definition: recipe.workflow.v,
      launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
      runKeyCensus: { ownerAccountId: scope.accountId,
        ownerAccountCurrentness: { mode: 'e2ee' as const, version: 2, contentKeyFingerprint: 'account-content-root' },
        ownerWriteRecipient },
      scopedPreset: { homeId: scope.homeId, id: scope.presetId, revision: 3, setupRevision: 1,
        copyDataKey: encodeBase64(new Uint8Array(32).fill(5)),
        content: { v: 1 as const, name: 'Hosted job preset', setup: { scripts: [{ body: 'echo setup', affects: 'none' as const }] } } },
    };
    const projectionInput = {
      accountId: scope.accountId,
      armingGrantId: scope.armingGrantId,
      definition: {
        automationId: scope.automationId, templateVersion: scope.templateVersion,
        presetTarget: { homeId: scope.homeId, presetId: scope.presetId }, content: recipe.workflow.v,
      },
      preset: { homeId: scope.homeId, id: scope.presetId, revision: 3, setupRevision: 1 },
      settings: AccountSettingsSchema.parse({}),
      runKeyCensus: { ...material.runKeyCensus, runId: 'prospective-run', visibleTeamId: null },
      scopedPreset: material.scopedPreset,
    };
    expect(typeof armMaterial.projectArmedWorkflowRunMaterialV1).toBe('function');
    expect(armMaterial.projectArmedWorkflowRunMaterialV1(projectionInput)).toEqual(material);
    const { scopedPreset: _hostedOnly, ...deviceInput } = projectionInput;
    expect(armMaterial.projectArmedWorkflowRunMaterialV1(deviceInput)).not.toHaveProperty('scopedPreset');
    expect(armMaterial.projectArmedWorkflowRunMaterialV1({ ...projectionInput,
      preset: { ...projectionInput.preset, homeId: 'srv_other' },
    })).toBeNull();
    expect(armMaterial.projectArmedWorkflowRunMaterialV1({ ...projectionInput,
      scopedPreset: { ...material.scopedPreset, setupRevision: 0 },
    })).toBeNull();
    // A Home row without an exact Setup pin still arms a device, but never projects a scoped copy.
    const { setupRevision: _unpinned, ...unpinnedPreset } = projectionInput.preset;
    expect(armMaterial.projectArmedWorkflowRunMaterialV1({ ...deviceInput, preset: unpinnedPreset }))
      .toEqual(armMaterial.projectArmedWorkflowRunMaterialV1(deviceInput));
    expect(armMaterial.projectArmedWorkflowRunMaterialV1({ ...projectionInput, preset: unpinnedPreset })).toBeNull();
    expect(armMaterial.projectArmedWorkflowRunMaterialV1({ ...deviceInput,
      preset: { ...deviceInput.preset, archivedAt: 1 },
    })).toBeNull();
    expect(armMaterial.projectArmedWorkflowRunMaterialV1({ ...deviceInput,
      runKeyCensus: { ...deviceInput.runKeyCensus, ownerAccountId: 'other-account' },
    })).toBeNull();

    const bytes = serializeArmedWorkflowRunMaterialV1(material);
    expect(readArmedWorkflowRunMaterialV1(bytes, scope, recipient)).toEqual(material);
    const rawKeyFingerprint = computeContentPublicKeyFingerprint(recipient.publicKey);
    expect(rawKeyFingerprint).not.toBe(recipient.bindingFingerprint);
    const stale = serializeArmedWorkflowRunMaterialV1({
      ...material, runKeyCensus: { ...material.runKeyCensus,
        ownerWriteRecipient: { ...ownerWriteRecipient, bindingFingerprint: rawKeyFingerprint } },
    });
    expect(readArmedWorkflowRunMaterialV1(stale, scope, recipient)).toBeNull();
    expect(() => serializeArmedWorkflowRunMaterialV1({ ...material,
      scopedPreset: { ...material.scopedPreset, copyDataKey: encodeBase64(new Uint8Array(31)) },
    })).toThrow();
    const { copyDataKey: _copyDataKey, ...previousPreset } = material.scopedPreset;
    const previousMaterial = { ...material, scopedPreset: previousPreset };
    expect(readArmedWorkflowRunMaterialV1(serializeArmedWorkflowRunMaterialV1(previousMaterial), scope, recipient)).toEqual(previousMaterial);
    expect(readArmedWorkflowRunMaterialV1(bytes, { ...scope, presetId: 'other-preset' }, recipient)).toBeNull();

    // The Run's key lives as long as its start is being made, also when making it fails.
    const { ownerAccountCurrentness } = material.runKeyCensus;
    let runKey: Uint8Array | undefined;
    const start = { material, runId: 'run-1', accountCurrentness: { ...ownerAccountCurrentness, version: 9 }, randomBytes };
    await expect(armMaterial.useArmedWorkflowRunClaimV1({ ...start, use: async claim => {
      runKey = claim.runDataKey;
      expect(runKey.some(byte => byte !== 0)).toBe(true);
      expect(claim.recipientKeyEnvelopes).toMatchObject([{ recipientAccountId: scope.accountId,
        recipientContentPublicKeyFingerprint: recipient.bindingFingerprint }]);
      throw new Error('sealing failed');
    } })).rejects.toThrow('sealing failed');
    expect(runKey?.every(byte => byte === 0)).toBe(true);
    // The person's defaults go along by name. The saved start holds no account, so a step that needs one stops until it is handed over.
    const signIns = { defaultsByAgentTargetKey: { 'agent:happier.agent.claude/claude': { v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'profile' as const, profileId: 'usual' } } } } };
    const named = armMaterial.projectArmedWorkflowRunMaterialV1({ ...projectionInput, signIns });
    expect(named).toEqual({ ...material, signIns });
    await expect(armMaterial.useArmedWorkflowRunClaimV1({ ...start, material: named!, use: async claim => claim.signIns }))
      .resolves.toEqual({ ...signIns, accounts: [] });
    // An Account whose key was replaced since gets no start from the older arm.
    await expect(armMaterial.useArmedWorkflowRunClaimV1({ ...start,
      accountCurrentness: { ...ownerAccountCurrentness, contentKeyFingerprint: 'newer-root' }, use: async () => 'started',
    })).resolves.toBeNull();

    // The same start kept for a schedule on somebody else's computer: it names no preset and opens only there, for that trigger.
    const { presetId: _presetId, ...keptScope } = scope;
    const { scopedPreset: _keptPreset, ...keptRest } = material;
    const kept = { ...keptRest, scope: keptScope, workflowCopy: { children: {} } };
    const computerSeed = new Uint8Array(32).fill(41);
    const holder = { homeId: scope.homeId, accountId: scope.accountId, automationId: scope.automationId, triggerId: 'trigger-1',
      machineId: 'shared-machine', installationId: 'shared-installation' };
    const sealedStart = await armMaterial.sealRetainedArmedWorkflowV1({ material: kept, holder, randomBytes,
      installationXWingPublicKey: (await createXWingDraft11Recipient(computerSeed)).publicKey });
    const open = (change: Partial<typeof holder> = {}, seed = computerSeed) =>
      armMaterial.openRetainedArmedWorkflowV1({ sealedStart, holder: { ...holder, ...change }, installationXWingSeed: seed });
    await expect(open()).resolves.toEqual(kept);
    for (const other of [{ accountId: 'other' }, { automationId: 'other' }, { triggerId: 'other' }, { machineId: 'other' }, { installationId: 'other' }]) {
      await expect(open(other), JSON.stringify(other)).resolves.toBeNull();
    }
    await expect(open({}, new Uint8Array(32).fill(42))).resolves.toBeNull();
    await expect(armMaterial.useArmedWorkflowRunClaimV1({ ...start, material: (await open())!, use: async claim => claim.definition }))
      .resolves.toEqual(material.definition);
    // Their device puts in the accounts its steps sign in with; each start there brings them along as they were saved.
    const lent = { ...signIns, accounts: [{ account: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'usual' },
      content: { kind: 'connectedService' as const, authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`,
        payload: { v: 1 as const, values: { apiKey: 'fixture' } } } }] };
    const withAccounts = await armMaterial.sealKeptWorkflowStartV1({ randomBytes, armingGrantId: scope.armingGrantId,
      start: { automationId: holder.automationId, triggerId: holder.triggerId, templateVersion: scope.templateVersion,
        content: material.definition, workflowCopy: { children: {} }, signIns: lent },
      readSessionKey: async () => { throw new Error('This schedule belongs to no Session'); },
      computer: { homeId: holder.homeId, accountId: holder.accountId, machineId: holder.machineId, installationId: holder.installationId,
        installationXWingPublicKey: encodeBase64((await createXWingDraft11Recipient(computerSeed)).publicKey, 'base64url') },
      settings: AccountSettingsSchema.parse({}), runKeyCensus: material.runKeyCensus });
    const openedWithAccounts = await armMaterial.openRetainedArmedWorkflowV1({ sealedStart: withAccounts, holder, installationXWingSeed: computerSeed });
    if (!openedWithAccounts) throw new Error('Expected the kept Workflow with its accounts');
    await expect(armMaterial.useArmedWorkflowRunClaimV1({ ...start, material: openedWithAccounts, use: async claim => claim.signIns }))
      .resolves.toEqual(lent);
    // A schedule of the person's own Session says which Session and which key it has, and never brings that key along.
    const sessionKey = new Uint8Array(32).fill(43);
    const keyText = encodeBase64(sessionKey);
    const { homeId, accountId, automationId, triggerId, machineId, installationId } = holder;
    const forSession = await armMaterial.sealKeptWorkflowStartV1({ randomBytes, armingGrantId: scope.armingGrantId,
      start: { automationId, triggerId, templateVersion: scope.templateVersion, content: material.definition, workflowCopy: { children: {} }, sessionId: 'own-session' },
      readSessionKey: async sessionId => { expect(sessionId).toBe('own-session'); return sessionKey; },
      computer: { homeId, accountId, machineId, installationId,
        installationXWingPublicKey: encodeBase64((await createXWingDraft11Recipient(computerSeed)).publicKey, 'base64url') },
      settings: AccountSettingsSchema.parse({}), runKeyCensus: material.runKeyCensus });
    const openedForSession = await armMaterial.openRetainedArmedWorkflowV1({ sealedStart: forSession, holder, installationXWingSeed: computerSeed });
    expect(openedForSession?.session).toEqual({ id: 'own-session', keyDigest: digestScopedSessionKey('own-session', new Uint8Array(32).fill(43)) });
    expect(JSON.stringify(openedForSession)).not.toContain(keyText);
    expect([...sessionKey]).toEqual(new Array(32).fill(0));

    const controllerSecret = new Uint8Array(32).fill(22);
    const controllerAccountMlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(controllerSecret)), 'base64url');
    const installationSigner = deriveEd25519KeyPair(new Uint8Array(32).fill(23));
    const installationSeed = new Uint8Array(32).fill(24);
    const opener = await createXWingDraft11Recipient(installationSeed);
    const installation = { v: 1 as const, homeId: scope.homeId, accountId: 'controller-owner', machineId: 'machine-1',
      installationId: 'installation-1', installationEd25519Pk: encodeBase64(installationSigner.publicKey, 'base64url'),
      installationXWingPk: encodeBase64(opener.publicKey, 'base64url') };
    const installationBinding = await signMachineInstallationBindingV1({ payload: installation, recoverySecret: controllerSecret,
      accountMlDsa65Pk: controllerAccountMlDsa65Pk, randomBytes });
    if (!installationBinding) throw new Error('Expected the signed Team installation binding');
    const { scopedPreset: _scopedPreset, ...teamMaterial } = material;
    const signDelegation = (delegationScope: Parameters<typeof signRestrictedArmingDelegationV1>[0]['scope'],
      teamControllerProof?: Parameters<typeof signRestrictedArmingDelegationV1>[0]['teamControllerProof']) =>
      signRestrictedArmingDelegationV1({ scope: delegationScope, accountMlDsa65Pk: binding.mlDsa65Pk,
        recoverySecret, randomBytes, ...(teamControllerProof ? { teamControllerProof } : {}) });
    const hosted = await prepareAutomationArmingGrantV1({ kind: 'hosted-workflow', material, resources: [],
      requesterBinding: { binding, possessionSignature }, requesterXWingPublicKey: recipient.publicKey, randomBytes, signDelegation });
    expect(hosted?.armingDelegation).toMatchObject({ templateVersion: scope.templateVersion, delegate: { kind: 'home' } });
    expect(hosted?.armingDelegation).not.toHaveProperty('expiresAtMs');
    const seal = { kind: 'team-device' as const, material: teamMaterial, resources: [], installation,
      requesterBinding: { binding, possessionSignature }, requesterXWingPublicKey: recipient.publicKey,
      controllerAccountMlDsa65Pk, signDelegation, randomBytes,
      requestAttestation: async (requested: Parameters<typeof attestTeamControllerArmingKeyV1>[0]['scope']) => ({
        ...await attestTeamControllerArmingKeyV1({ scope: requested, installationSecretKey: installationSigner.secretKey }),
        installation: installationBinding,
      }),
    };
    const grant = await prepareAutomationArmingGrantV1(seal);
    expect(grant?.armingDelegation?.delegate).toMatchObject({ kind: 'teamController', installationId: installation.installationId });
    if (!grant || grant.issuerMode === 'hosted_escrow') throw new Error('Expected the Team grant');
    expect(grant.armingDelegation).toMatchObject({ sealedContentDigest: computeSha256HexDigest(grant.sealedContent) });
    const box = { sealedContent: grant.sealedContent, context: automationArmingGrantXWingContextV1(scope) };
    const opened = await openMachineSecretGrantBoxV1({ ...box, recipientXWingSeed: installationSeed });
    expect(opened && readArmedWorkflowRunMaterialV1(opened, scope, recipient)).toEqual(teamMaterial);
    await expect(openMachineSecretGrantBoxV1({ ...box, recipientXWingSeed: new Uint8Array(32).fill(25) })).resolves.toBeNull();
    await expect(openMachineSecretGrantBoxV1({ ...box, recipientXWingSeed: installationSeed,
      expectedRecipientXWingPk: binding.xWingDraft11Pk,
    })).resolves.toBeNull();
    let usedSeed: Uint8Array | undefined;
    const read = { grant: { ...grant, accountId: scope.accountId, tokenEpoch: 0 }, presetId: scope.presetId,
      installation, installationXWingSeed: installationSeed, installationEd25519SecretKey: installationSigner.secretKey,
      requesterBinding: seal.requesterBinding,
      use: async ({ material, delegation, delegateSigningSeed }) => {
        usedSeed = delegateSigningSeed;
        expect(encodeBase64(await deriveAccountMlDsa65PublicKey(delegateSigningSeed), 'base64url')).toBe(delegation.delegate.mlDsa65Pk);
        return material;
      },
    } satisfies Parameters<typeof openTeamControllerArmedWorkflowGrantV1>[0];
    await expect(openTeamControllerArmedWorkflowGrantV1(read)).resolves.toEqual(teamMaterial);
    expect(usedSeed).toEqual(new Uint8Array(32));
    const ownInstallation = { ...installation, accountId: scope.accountId };
    const ownInstallationBinding = await signMachineInstallationBindingV1({ payload: ownInstallation, recoverySecret,
      accountMlDsa65Pk: binding.mlDsa65Pk, randomBytes });
    const personal = await prepareAutomationArmingGrantV1({ kind: 'personal-device', material: teamMaterial,
      resources: [], installation: ownInstallation,
      controllerAccountMlDsa65Pk: binding.mlDsa65Pk, requesterBinding: seal.requesterBinding,
      requesterXWingPublicKey: recipient.publicKey, randomBytes, signDelegation,
      requestAttestation: async requested => ({
        ...await attestTeamControllerArmingKeyV1({ scope: requested, installationSecretKey: installationSigner.secretKey }),
        installation: ownInstallationBinding,
      }),
    });
    if (!personal || personal.issuerMode === 'hosted_escrow') throw new Error('Expected the personal arm to be sealed to the paired installation');
    await expect(openTeamControllerArmedWorkflowGrantV1({ ...read,
      grant: { ...personal, accountId: scope.accountId, tokenEpoch: 0 }, installation: ownInstallation,
    })).resolves.toEqual(teamMaterial);
    const substitute = await sealMachineSecretGrantBoxV1({ context: box.context, recipientXWingPublicKey: opener.publicKey,
      randomBytes, plaintext: serializeArmedWorkflowRunMaterialV1({ ...teamMaterial,
        runKeyCensus: { ...material.runKeyCensus, ownerAccountCurrentness: { ...material.runKeyCensus.ownerAccountCurrentness, version: 3 } } }),
    });
    await expect(openTeamControllerArmedWorkflowGrantV1({ ...read, grant: { ...read.grant, sealedContent: substitute } })).resolves.toBeNull();
    expect(grant.armingDelegation).not.toHaveProperty('expiresAtMs');
    await expect(openTeamControllerArmedWorkflowGrantV1({ ...read,
      grant: { ...read.grant, templateVersion: scope.templateVersion + 1 },
    })).resolves.toBeNull();
    await expect(openTeamControllerArmedWorkflowGrantV1({ ...read, presetId: 'other-preset' })).resolves.toBeNull();
    await expect(openTeamControllerArmedWorkflowGrantV1({ ...read,
      installation: { ...installation, installationEd25519Pk: encodeBase64(locator.publicKey, 'base64url') },
    })).resolves.toBeNull();
    await expect(openTeamControllerArmedWorkflowGrantV1({ ...read,
      installation: { ...installation, installationXWingPk: binding.xWingDraft11Pk },
    })).resolves.toBeNull();
    await expect(prepareAutomationArmingGrantV1({ ...seal,
      installation: { ...installation, installationEd25519Pk: encodeBase64(locator.publicKey, 'base64url') },
    })).resolves.toBeNull();
    expect(readArmedWorkflowRunMaterialV1(bytes, { ...scope, templateVersion: 5 }, recipient)).toBeNull();
    expect(() => serializeArmedWorkflowRunMaterialV1({
      ...material, runKeyCensus: { ...material.runKeyCensus, ownerAccountId: 'other-account' },
    })).toThrow();
  });

  it('stores the canonical definition inside the incumbent private Automation envelope', () => {
    expect(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(recipe)).toEqual(recipe);
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2(recipe);
    expect(serialized.kind).toBe('available');
    if (serialized.kind !== 'available') throw new Error('expected available recipe');
    expect(parseAutomationStoredWorkflowDefinitionRecipeV2(serialized.serialized)).toEqual(serialized);
  });

  it('retains saved Session placement in the private Automation workspace', () => {
    const sessionPlacement = { kind: 'preset' as const, homeId: 'home-1', presetId: 'preset-1' };
    const selected = { ...recipe, workflow: { ...recipe.workflow,
      v: { ...recipe.workflow.v, workspace: { ...recipe.workflow.v.workspace, sessionPlacement } } } };
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2(selected);
    expect(serialized.kind).toBe('available');
    if (serialized.kind !== 'available') throw new Error('expected saved placement');
    expect(parseAutomationStoredWorkflowDefinitionRecipeV2(serialized.serialized)).toMatchObject({
      kind: 'available', recipe: { workflow: { v: { workspace: { sessionPlacement } } } },
    });
  });

  it('keeps a new Automation display label inside the existing private workflow payload', () => {
    const labelled = {
      ...recipe,
      workflow: {
        ...recipe.workflow,
        v: {
          ...recipe.workflow.v,
          display: { name: 'Nightly release review', description: 'Review the release branch every night' },
        },
      },
    };

    expect(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(labelled)).toEqual(labelled);
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2(labelled);
    expect(serialized.kind).toBe('available');
    if (serialized.kind !== 'available') throw new Error('expected labelled recipe');
    expect(parseAutomationStoredWorkflowDefinitionRecipeV2(serialized.serialized)).toEqual(serialized);
  });

  it('is accepted by the existing Automation definition writer contract', () => {
    expect(AutomationDefinitionCreateRequestSchema.safeParse({
      automationId: 'automation-1',
      name: 'Daily review',
      enabled: true,
      executionRecipe: recipe,
      assignments: [{ machineId: 'machine-1' }],
      triggers: [],
    }).success).toBe(true);
  });

  it('retains private deployment trigger routing without granting approval', () => {
    const configured = { ...recipe, workflow: { ...recipe.workflow,
      v: { ...recipe.workflow.v, deploymentTriggers: [{ triggerId: 'push-staging',
        branch: 'refs/heads/main', paths: ['services/**', '!services/docs/**'] }] } } };
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2(configured);
    expect(serialized.kind).toBe('available');
    if (serialized.kind !== 'available') throw new Error('expected private deployment routing');
    expect(parseAutomationStoredWorkflowDefinitionRecipeV2(serialized.serialized)).toEqual(serialized);
    expect(serialized.recipe.workflow).toEqual(configured.workflow);
  });

  it('reads unknown recipe and inline-definition fields while canonical inputs stay strict', () => {
    const stored = { ...recipe, extra: true, workflow: { ...recipe.workflow, extra: true,
      v: { ...recipe.workflow.v, extra: true, workspace: { directory: '/workspace/project', extra: true },
        inlineDefinition: { ...definition, extra: true, blocks: [{ ...definition.blocks[0], extra: true }] } } } };
    const opened = parseAutomationStoredWorkflowDefinitionRecipeV2(JSON.stringify(stored));
    expect(opened.kind).toBe('available');
    if (opened.kind !== 'available') throw new Error('expected readable stored recipe');
    expect(opened.recipe).toEqual(recipe);
    expect(AutomationStoredWorkflowDefinitionRecipeV2Schema.safeParse(stored).success).toBe(false);
    expect(serializeAutomationStoredWorkflowDefinitionRecipeV2(stored).kind).toBe('contentInvalid');
  });

  it('opens a saved Workflow that still names the removed summary setting', () => {
    const parsed = AutomationStoredWorkflowDefinitionV2ReadSchema.parse({ ...recipe.workflow.v, postSummaryToSource: true });
    expect(parsed).toEqual(AutomationStoredWorkflowDefinitionV2ReadSchema.parse(recipe.workflow.v));
  });

  it('rejects legacy prompt content, occurrence evidence, and authored authority', () => {
    expect(AutomationStoredWorkflowDefinitionRecipeV2Schema.safeParse({
      ...recipe,
      workflow: { t: 'plain', v: { prompt: 'legacy' } },
    }).success).toBe(false);
    expect(AutomationStoredWorkflowDefinitionRecipeV2Schema.safeParse({
      ...recipe,
      triggerEvidence: { t: 'encrypted', c: 'opaque' },
    }).success).toBe(false);
    expect(AutomationDefinitionCreateRequestSchema.safeParse({
      automationId: 'automation-1',
      name: 'Untrusted workflow',
      enabled: true,
      executionRecipe: {
        ...recipe,
        authorization: { admittedPermissionCeiling: 'yolo' },
      },
      assignments: [{ machineId: 'machine-1' }],
      triggers: [],
    }).success).toBe(false);
  });

  it('keeps Automation occurrence evidence separate on the private workflow claim', () => {
    expect(AutomationV3WorkerClaimedRunSchema.parse({
      id: 'run-1',
      automationId: 'automation-1',
      attempt: 1, leaseExpiresAt: Date.now() + 120_000,
      revision: 2,
      recipeKind: 'workflow-v2',
      executionInputEnvelope: JSON.stringify(recipe.workflow),
      automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: { event: 'created' } }),
      triggerId: null,
      triggerRetired: false,
      cause: { kind: 'manual', invokedAt: 1 },
    }).automationEvidenceEnvelope).toBe(JSON.stringify({ t: 'plain', v: { event: 'created' } }));
  });

  it('requires an explicit claim recipe discriminator', () => {
    const workflowClaim = {
      id: 'run-1',
      automationId: 'automation-1',
      attempt: 1, leaseExpiresAt: Date.now() + 120_000,
      revision: 2,
      executionInputEnvelope: JSON.stringify(recipe.workflow),
      automationEvidenceEnvelope: null,
      triggerId: null,
      triggerRetired: false,
      cause: { kind: 'manual' as const, invokedAt: 1 },
    };

    expect(AutomationV3WorkerClaimedRunSchema.safeParse(workflowClaim).success).toBe(false);
    expect(AutomationV3WorkerClaimedRunSchema.safeParse({
      ...workflowClaim,
      recipeKind: 'workflow-v2',
    }).success).toBe(true);
    expect(AutomationV3WorkerClaimedRunSchema.safeParse({
      id: workflowClaim.id,
      automationId: workflowClaim.automationId,
      attempt: workflowClaim.attempt, leaseExpiresAt: Date.now() + 120_000,
      revision: workflowClaim.revision,
      recipeKind: 'legacy',
      executionInputEnvelope: workflowClaim.executionInputEnvelope,
      triggerId: workflowClaim.triggerId,
      triggerRetired: workflowClaim.triggerRetired,
      cause: workflowClaim.cause,
    }).success).toBe(true);
  });
});

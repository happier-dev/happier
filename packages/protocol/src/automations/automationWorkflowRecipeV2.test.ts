import { describe, expect, it } from 'vitest';
import { AccountSettingsSchema } from '../account/settings/accountSettings.js';
import { encodeBase64 } from '../crypto/base64.js';
import { deriveAccountXWingDraft11PublicKey } from '../crypto/xWingDraft11.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import {
  projectWorkflowMaterializationLaunchFacts,
  readArmedWorkflowRunMaterialV1,
  serializeArmedWorkflowRunMaterialV1,
} from './automationArmedWorkflowMaterialV1.js';


import {
  AutomationStoredWorkflowDefinitionRecipeV2Schema,
  parseAutomationStoredWorkflowDefinitionRecipeV2,
  serializeAutomationStoredWorkflowDefinitionRecipeV2,
} from './automationWorkflowRecipeV2.js';
import {
  AutomationDefinitionCreateRequestSchema,
  AutomationV3WorkerClaimedRunSchema,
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
      homeId: 'srv_arm-test', accountId: 'account-1', automationId: 'automation-1',
      templateVersion: 4, armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae', presetId: 'preset-1',
    };
    const publicKey = await deriveAccountXWingDraft11PublicKey(new Uint8Array(32).fill(17));
    const ownerWriteRecipient = { kind: 'other' as const, publicKey: encodeBase64(publicKey),
      bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) };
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
    const bytes = serializeArmedWorkflowRunMaterialV1(material);
    expect(readArmedWorkflowRunMaterialV1(bytes, scope)).toEqual(material);
    expect(() => serializeArmedWorkflowRunMaterialV1({ ...material,
      scopedPreset: { ...material.scopedPreset, copyDataKey: encodeBase64(new Uint8Array(31)) },
    })).toThrow();
    const { copyDataKey: _copyDataKey, ...previousPreset } = material.scopedPreset;
    const previousMaterial = { ...material, scopedPreset: previousPreset };
    expect(readArmedWorkflowRunMaterialV1(serializeArmedWorkflowRunMaterialV1(previousMaterial), scope)).toEqual(previousMaterial);
    expect(readArmedWorkflowRunMaterialV1(bytes, { ...scope, presetId: 'other-preset' })).toBeNull();
    expect(readArmedWorkflowRunMaterialV1(bytes, { ...scope, templateVersion: 5 })).toBeNull();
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

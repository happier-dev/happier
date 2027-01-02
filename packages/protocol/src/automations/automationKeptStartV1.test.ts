import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { AccountSettingsSchema } from '../account/settings/accountSettings.js';
import { encodeBase64 } from '../crypto/base64.js';
import { createXWingDraft11Recipient } from '../crypto/xWingDraft11.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actions/actionIds.js';
import { HELPER_QUIET_REPORT_SETTING_ID } from '../teams/leveledSettingsV1.js';
import * as Api from './automationApiV3.js';
import * as Material from './automationArmedWorkflowMaterialV1.js';

const holder = { homeId: 'srv_kept-start', accountId: 'requester', automationId: 'automation', machineId: 'machine', installationId: 'installation' };
const armingGrantId = '39a83d13-855f-48ae-be88-d67404f2f47d';
const definition = {
  workspace: { directory: '/repo' },
  executionTarget: { kind: 'session' as const },
  inlineDefinition: {
    version: 1 as const,
    inputs: [],
    defaults: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
    blocks: [{ kind: 'step' as const, id: 'step', document: { text: 'Run.', references: [], attachments: [] },
      input: [], result: { kind: 'text' as const } }],
  },
};
const signIns = {
  accounts: [], defaultsByAgentTargetKey: {},
  providerKeys: [{ ref: 'saved-provider', content: { value: 'saved-test-value' } }],
  startContent: { kind: 'workflow' as const, steps: [{ leafPath: ['step'],
    content: { prompts: { inheritedBlocks: ['saved prompt'], sessionBlocks: [] } } }] },
};
const input = {
  armingGrantId, settings: AccountSettingsSchema.parse({}), keepStartContent: false,
  start: { automationId: holder.automationId, templateVersion: 3, content: definition, workflowCopy: { children: {} }, signIns },
};

describe('installed Restricted Automation kept start', () => {
  it.each([false, true])('renews the encrypted choices with plan guidance %s while retaining the last saved content', async planStepsGuidance => {
    const currentSettings = AccountSettingsSchema.parse({ codingPromptBehaviorV1: { v: 1, planStepsGuidance } });
    const savedSettings = AccountSettingsSchema.parse({ codingPromptBehaviorV1: { v: 1, planStepsGuidance: !planStepsGuidance } });
    const installationXWingSeed = new Uint8Array(32).fill(41);
    const installationXWingPublicKey = encodeBase64((await createXWingDraft11Recipient(installationXWingSeed)).publicKey, 'base64url');
    const computer = { ...holder, installationXWingPublicKey };
    const accountCurrentness = { mode: 'e2ee' as const, version: 2, contentKeyFingerprint: 'requester-content-root' };
    const requesterPublicKey = (await createXWingDraft11Recipient(new Uint8Array(32).fill(42))).publicKey;
    const runKeyCensus = { ownerAccountId: holder.accountId, ownerAccountCurrentness: accountCurrentness, ownerWriteRecipient: {
      kind: 'other' as const, publicKey: encodeBase64(requesterPublicKey),
      bindingFingerprint: computeContentPublicKeyFingerprint(requesterPublicKey),
    } };
    const encryptedInput = { ...input, mode: 'e2ee' as const, computer, contentRoot: new Uint8Array(32).fill(17), runKeyCensus, randomBytes };
    await expect((async () => Material.prepareAutomationKeptStartGrantV1({ ...encryptedInput,
      start: { ...encryptedInput.start, signIns: { ...signIns, teamModels: [] } } }))()).rejects.toThrow(/teamModels/u);
    const privateSettings = { project: { [HELPER_QUIET_REPORT_SETTING_ID]: { afterMinutes: null } } };
    const grant = await Material.prepareAutomationKeptStartGrantV1({
      ...encryptedInput, settings: savedSettings, start: { ...encryptedInput.start, savedWorkSettings: { savedAt: 1, privateSettings } },
    });
    expect(grant).not.toHaveProperty('sharedProjectId');
    const saved = grant.keptMaterial;
    const renewed = (await Material.prepareAutomationKeptStartGrantV1({ ...encryptedInput, settings: currentSettings, keepStartContent: true,
      start: { ...input.start, templateVersion: 4, signIns: { accounts: [], defaultsByAgentTargetKey: {}, startContent: { kind: 'workflow', steps: [] } } } })).keptMaterial;
    expect(renewed.partB).toBe('keep_saved');
    if (renewed.mode !== 'e2ee' || saved.mode !== 'e2ee') throw new Error('Expected encrypted kept material');
    if (saved.partB === 'keep_saved') throw new Error('Expected the saved encrypted content');
    await expect(Material.openAutomationKeptStartMaterialV1({ keptMaterial: { ...saved, partB: saved.partB }, holder,
      installationXWingSeed })).resolves.toMatchObject({ savedWorkSettings: privateSettings, material: { launchFacts: { codingPromptBehaviorV1: savedSettings.codingPromptBehaviorV1 } } });
    const keptMaterial = { mode: renewed.mode, partA: renewed.partA, partB: saved.partB === 'keep_saved' ? null : saved.partB };
    expect(keptMaterial.partB).toEqual(expect.any(String));
    const opened = await Material.openAutomationKeptStartMaterialV1({ keptMaterial, holder, installationXWingSeed });
    expect(opened?.material.scope.templateVersion).toBe(4);
    expect(opened?.material.launchFacts).toMatchObject({ codingPromptBehaviorV1: currentSettings.codingPromptBehaviorV1 });
    expect(opened?.material.signIns?.startContent).toEqual(signIns.startContent);
    expect(opened?.material.signIns?.providerKeys).toBeUndefined();
    await expect(Material.openAutomationKeptStartMaterialV1({ keptMaterial, holder: { ...holder, accountId: 'installer' }, installationXWingSeed })).resolves.toBeNull();
    await expect(Material.openAutomationKeptStartMaterialV1({ keptMaterial, holder: { ...holder, automationId: 'other-automation' }, installationXWingSeed })).resolves.toBeNull();
    await expect(Material.openAutomationKeptStartMaterialV1({ keptMaterial, holder: { ...holder, installationId: 'other-installation' }, installationXWingSeed })).resolves.toBeNull();
    await expect(Material.openAutomationKeptStartMaterialV1({ keptMaterial: { ...keptMaterial, partB: keptMaterial.partA }, holder, installationXWingSeed })).resolves.toBeNull();
  });

  it('never keeps an opened Team model for a later occurrence', async () => {
    const start = { ...input.start, signIns: { ...signIns, teamModels: [] } };
    await expect((async () => Material.prepareAutomationKeptStartGrantV1({ ...input, start, mode: 'plain', computer: holder }))()).rejects.toThrow(/teamModels/u);
  });

  it('admits only strict proposed and storage shapes, with Plain selected content kept outside its sign-ins', async () => {
    const request = await Material.prepareAutomationKeptStartGrantV1({ ...input, mode: 'plain', computer: holder });
    const prepared = request.keptMaterial;
    if (prepared.mode !== 'plain' || prepared.partB === 'keep_saved') throw new Error('Expected Plain kept material with explicit content');
    expect(request.stepActionIds).toEqual([SESSION_SPAWN_NEW_ACTION_ID_V1]);
    expect(Api.AutomationArmingGrantV1Schema.parse(request)).toEqual(request);
    expect(Api.AutomationArmingGrantV1Schema.safeParse({ ...request, triggerId: 'first-schedule' }).success).toBe(false);
    expect(Api.AutomationArmingGrantV1Schema.safeParse({ ...request, keptMaterial: { ...prepared,
      partA: { ...prepared.partA, signIns } } }).success).toBe(false);
    expect(Api.AccountArmedWorkflowGrantV1Schema.safeParse({ ...request, accountId: holder.accountId, tokenEpoch: 0 }).success).toBe(false);
    const stored = { ...request, accountId: holder.accountId, tokenEpoch: 0, keptMaterial: { mode: 'plain', partA: 'encrypted-at-rest-a', partB: 'encrypted-at-rest-b' } };
    expect(Api.AccountArmedWorkflowGrantV1Schema.parse(stored)).toEqual(stored);
    expect(Api.AccountArmedWorkflowGrantV1Schema.safeParse({ ...stored, keptMaterial: { ...stored.keptMaterial, partB: 'keep_saved' } }).success).toBe(false);
    await expect(Material.openAutomationKeptStartMaterialV1({ keptMaterial: prepared, holder })).resolves.toMatchObject({
      mode: 'plain', material: { definition, signIns },
    });
  });

  it('binds a shared Project to the saved Plain permission and omits the selector for private Projects', async () => {
    const saved = await Material.prepareAutomationKeptStartGrantV1({ ...input, mode: 'plain', computer: holder,
      start: { ...input.start, savedWorkSettings: { savedAt: 1, sharedProjectId: 'team-project', privateSettings: {} } } });
    expect(saved).toHaveProperty('sharedProjectId', 'team-project');
    if (saved.keptMaterial.mode !== 'plain' || saved.keptMaterial.partB === 'keep_saved') throw new Error('Expected Plain material');
    const material = { keptMaterial: saved.keptMaterial, holder };
    await expect(Material.openAutomationKeptStartMaterialV1({ ...material, sharedProjectId: 'team-project' })).resolves.not.toBeNull();
    await expect(Material.openAutomationKeptStartMaterialV1({ ...material, sharedProjectId: 'other-project' })).resolves.toBeNull();
    const privateProject = await Material.prepareAutomationKeptStartGrantV1({ ...input, mode: 'plain', computer: holder,
      start: { ...input.start, savedWorkSettings: { savedAt: 1, accountProjectSourceId: 'private-project', privateSettings: {} } } });
    expect(privateProject).not.toHaveProperty('sharedProjectId');
  });

  it('refuses a saved Action that requires the requester Account before writing a Restricted grant', async () => {
    const blockedDefinition = { ...definition, inlineDefinition: {
      ...definition.inlineDefinition,
      blocks: [{ kind: 'action' as const, id: 'list-folders', name: 'List my folders', actionId: 'session.folders.list', input: {} }],
    } };
    await expect(Material.prepareAutomationKeptStartGrantV1({ ...input, mode: 'plain', computer: holder,
      start: { ...input.start, content: blockedDefinition } })).rejects.toMatchObject({
      errorCode: 'requester_account_material_unavailable', effectAttempted: false,
      details: { blockId: 'list-folders', blockTitle: 'List my folders' },
    });
  });

  it('names a shared pool before writing a kept grant for an unattended Restricted Machine', async () => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const groupId = 'coding';
    const content = { ...definition, inlineDefinition: { ...definition.inlineDefinition, defaults: {
      ...definition.inlineDefinition.defaults, connectedServices: { v: 2 as const, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'group' as const, groupId },
      } },
    } } };
    await expect(Material.prepareAutomationKeptStartGrantV1({ ...input, mode: 'plain', computer: holder,
      start: { ...input.start, content, signIns: { ...signIns, pools: [{ service, groupId, poolName: 'Shared coding', models: [] }] } },
    })).rejects.toMatchObject({
      errorCode: 'connected_account_not_lendable', effectAttempted: false, details: { poolName: 'Shared coding' },
    });
  });

  it('projects the frozen start only on the matching qualifying Automation claim', () => {
    const machineAdmission = { actorAccountId: holder.accountId, custodianAccountId: 'installer', machineId: holder.machineId,
      installationId: holder.installationId, role: 'use', encryptionMode: 'e2ee' };
    const run = { id: 'run', automationId: holder.automationId, leaseExpiresAt: 1, revision: 1, attempt: 1,
      triggerId: 'a-schedule', triggerRetired: false, cause: { kind: 'trigger', triggerId: 'a-schedule', triggerRevision: 1,
        triggerKind: 'schedule', occurrenceKey: 'A'.repeat(43), occurredAt: 1, evidence: { scheduledFor: 1 } },
      recipeKind: 'workflow-v2', executionInputEnvelope: '{"t":"encrypted","c":"definition"}', automationEvidenceEnvelope: null, machineAdmission };
    const automation = { id: run.automationId, name: 'Scheduled Workflow', enabled: true };
    const accountCurrentness = { mode: 'e2ee', version: 2, contentKeyFingerprint: 'requester-content-root' };
    const keptStart = { v: 1, runId: run.id, homeId: holder.homeId, automationId: run.automationId, templateVersion: 4, armingGrantId,
      ...machineAdmission, tokenEpoch: 1, stepActionIds: [], keptMaterial: { mode: 'e2ee', partA: 'sealed-a', partB: null } };
    const claim = { run, automation, accountCurrentness, keptStart };
    const schema = Api.AutomationV3WorkerClaimResponseSchema;
    expect(schema.parse({ run, automation, accountCurrentness })).toEqual({ run, automation, accountCurrentness });
    expect(schema.parse(claim)).toEqual(claim);
    for (const mismatch of [{ runId: 'other-run' }, { automationId: 'other-automation' }, { installationId: 'other-installation' },
      { actorAccountId: 'other-account' }, { custodianAccountId: 'other-installer' }, { role: 'manage' }]) {
      expect(schema.safeParse({ ...claim, keptStart: { ...keptStart, ...mismatch } }).success).toBe(false);
    }
  });
});

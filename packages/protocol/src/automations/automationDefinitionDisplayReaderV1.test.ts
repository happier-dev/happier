import { admitAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import { describe, expect, it } from 'vitest';

import {
  createAccountScopedCryptoMaterialSnapshotV1,
  resolveAccountContentSecretKey,
  sealAccountScopedBlobCiphertext,
} from '../crypto/accountScopedCipher.js';
import {
  hasPrivateAutomationDefinitionDisplayCarrierV1,
  materializeAutomationDefinitionDisplaysV1,
  readAutomationDefinitionDisplayV1,
} from './automationDefinitionDisplayReaderV1.js';
import { openAccountRecoveryHistoryV1, sealAccountRecoveryHistoryV1 } from '../auth/recoveryHistoryV1.js';
import { deriveAccountContentRootV2 } from '../crypto/keyDerivation.js';
import { HOME_MONITOR_EVENT_REFS_V1 } from '../deployments/healthCheckV1.js';
import { HomeMonitorStoredDefinitionV1Schema } from '../deployments/healthCheckSourceV1.js';
import {
  sealAutomationStoredActionDefinitionTemplateV1,
} from './automationRunExecutionRecipeV1.js';

const workflow = {
  workspace: { directory: '/workspace/project' },
  executionTarget: { kind: 'session' as const },
  display: { name: 'Nightly release review', description: 'Review the release branch every night' },
};

describe('Automation definition display reader V1', () => {
  it('keeps Home-readable monitor settings outside generic private Event display opening', () => {
    const definition = {
      id: 'home-check', name: 'Marketing site · production', description: null,
      observationOnly: { kind: 'observationOnly', templateVersion: 1 },
      triggers: [{ id: '33333333-3333-4333-8333-333333333333', revision: 1, kind: 'pluginEvent',
        eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor, sourceContractVersion: 1,
        sourceSelectorId: '22222222-2222-4222-8222-222222222222',
        triggerDefinitionEnvelope: JSON.stringify(HomeMonitorStoredDefinitionV1Schema.parse({ v: 1,
          definition: { kind: 'http', target: { endpoint: 'https://marketing.example/health', expectStatus: 200 },
            intervalSeconds: 300, timeoutMs: 1000, consecutiveFailuresBeforeAlerting: 1 } })),
      }],
    };
    expect(hasPrivateAutomationDefinitionDisplayCarrierV1(definition)).toBe(false);
    expect(readAutomationDefinitionDisplayV1({ definition,
      encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
    })).toEqual({ kind: 'available', source: 'legacy', display: { name: definition.name, description: null } });
    // A generic Event cannot reinterpret those Home settings as its encrypted payload.
    const generic = { ...definition, triggers: definition.triggers.map(trigger => ({ ...trigger,
      eventRef: { pluginId: 'example.events', localId: 'changed' } })) };
    expect(hasPrivateAutomationDefinitionDisplayCarrierV1(generic)).toBe(true);
    expect(readAutomationDefinitionDisplayV1({ definition: generic,
      encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
    }).kind).not.toBe('available');
  });
  it.each(['plain', 'e2ee'] as const)(
    'opens the private V2 Workflow display for a %s Account and does not use the row marker',
    mode => {
      const material = createAccountScopedCryptoMaterialSnapshotV1({
        accountEncryptionMode: 'e2ee',
        material: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
      });
      const envelope = mode === 'plain'
        ? { t: 'plain' as const, v: workflow }
        : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          kind: 'automation_template_payload', material: material.material, payload: workflow,
          randomBytes: length => new Uint8Array(length).fill(5),
        }) };

      expect(readAutomationDefinitionDisplayV1({
        definition: {
          id: 'automation-1', name: 'Automation', description: null,
          triggers: [], executionRecipe: { v: 2, templateVersion: 1, workflow: envelope,
            triggerEvidence: null },
        },
        encryption: mode === 'plain'
          ? { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }
          : { kind: 'available', witness: { mode: 'e2ee', version: 1,
            contentKeyFingerprint: 'current' }, material },
      })).toEqual({
        kind: 'available', source: 'workflowDefinition', display: workflow.display,
      });
    },
  );

  it('opens private displays under current custody using one authenticated predecessor history lease', async () => {
    const randomBytes = (length: number) => new Uint8Array(length).fill(5);
    const secret = new Uint8Array(32).fill(7);
    const previousRoot = deriveAccountContentRootV2(secret);
    const recoverySecret = new Uint8Array(32).fill(8);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const previous = { type: 'legacy' as const, secret, contentRoot: previousRoot };
    const scope = { homeId: 'home', accountId: 'account', locator: new Uint8Array(32).fill(9) };
    const capsule = sealAccountRecoveryHistoryV1({
      scope, recoverySecret, legacyContentKey: resolveAccountContentSecretKey(previous),
      legacySecretboxKey: secret, predecessorContentRoots: [previousRoot], randomBytes,
    });
    const predecessorHistory = openAccountRecoveryHistoryV1({ scope, capsule, contentRoot });
    if (!predecessorHistory) throw new Error('Expected authenticated Account history');
    const material = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee', material: { type: 'contentRoot', contentRoot },
    });
    const encryption = { kind: 'available' as const, material,
      witness: { mode: 'e2ee' as const, version: 2, contentKeyFingerprint: 'current' } };
    const definitions = [null, 1].map((accountScopedWriteV2At, index) => {
      const c = sealAccountScopedBlobCiphertext({
        kind: 'automation_template_payload', material: previous, payload: workflow, randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }),
      });
      const definition = { id: `automation-${index}`, name: 'Automation', description: null, triggers: [],
        executionRecipe: { v: 2, workflow: { t: 'encrypted', c } } };
      expect(readAutomationDefinitionDisplayV1({ definition, encryption }).kind).toBe('contentInvalid');
      const readWithHistory = { definition, encryption, predecessorHistory };
      expect(readAutomationDefinitionDisplayV1(readWithHistory)).toEqual({
        kind: 'available', source: 'workflowDefinition', display: workflow.display,
      });
      return definition;
    });
    let count = 0;
    const openedDisplays = await materializeAutomationDefinitionDisplaysV1(definitions, {
      ...encryption, readPredecessorHistory: async () => {
        count += 1;
        return predecessorHistory;
      },
    });
    expect(openedDisplays.map(({ name }) => name)).toEqual([workflow.display.name, workflow.display.name]);
    expect(count).toBe(1);
    expect(predecessorHistory.legacyContentKey).toEqual(new Uint8Array(32));
    expect(predecessorHistory.predecessorContentRoots).toEqual([new Uint8Array(32)]);
  });

  it('keeps healthy and unreadable private displays in page order', async () => {
    const healthy = {
      id: 'healthy', name: 'Automation', description: null, triggers: [],
      executionRecipe: { v: 2, workflow: { t: 'plain', v: workflow } },
    };
    const unreadable = { ...healthy, id: 'unreadable', executionRecipe: { v: 2,
      workflow: { t: 'plain', v: {} } } };
    const encryption = { kind: 'available' as const,
      witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } };
    await expect(materializeAutomationDefinitionDisplaysV1([unreadable, healthy], encryption))
      .resolves.toMatchObject([
        { id: 'unreadable', displayUnavailable: 'contentInvalid' },
        { id: 'healthy', ...workflow.display },
      ]);
    await expect(materializeAutomationDefinitionDisplaysV1([], encryption)).resolves.toEqual([]);
  });

  it('retains a released raw row label only when the V2 display field is absent', () => {
    expect(readAutomationDefinitionDisplayV1({
      definition: {
        id: 'automation-legacy', name: 'Legacy review', description: 'Kept readable', triggers: [],
        executionRecipe: { v: 2, templateVersion: 1, workflow: { t: 'plain', v: {
          workspace: { directory: '/workspace/project' }, executionTarget: { kind: 'session' },
        } }, triggerEvidence: null },
      },
      encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
    })).toEqual({
      kind: 'available', source: 'legacy', display: { name: 'Legacy review', description: 'Kept readable' },
    });
  });

  it.each(['plain', 'e2ee'] as const)('seals and opens a %s Action definition display in its existing template carrier', mode => {
    const display = { name: 'Refresh incident index', description: 'Run the incident action' };
    const material = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    });
    const encryption = mode === 'plain'
      ? { kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } }
      : { kind: 'available' as const, witness: { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'current' }, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material };
    const template = sealAutomationStoredActionDefinitionTemplateV1({
      template: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { incident: 'INC-42' } }, display },
      encryption,
      randomBytes: length => new Uint8Array(length).fill(5),
    });
    expect(template.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
    expect(readAutomationDefinitionDisplayV1({
      definition: {
        id: 'automation-action', name: 'Automation', description: null, triggers: [],
        executionRecipe: {
          v: 1,
          templateVersion: 1,
          template,
          triggerEvidence: null,
          target: { kind: 'contributedAction', action: { pluginId: 'com.example.incidents', localId: 'refresh' } },
        },
      },
      encryption,
    })).toEqual({
      kind: 'available', source: 'actionDefinition', display,
    });
  });

  it('retains a released Action row label when its template predates private display storage', () => {
    expect(readAutomationDefinitionDisplayV1({
      definition: {
        id: 'automation-action-legacy', name: 'Legacy incident action', description: null, triggers: [],
        executionRecipe: {
          v: 1,
          templateVersion: 1,
          template: { t: 'plain', v: {
            v: 1,
            prompt: '',
            actionInput: { kind: 'literal', value: { incident: 'INC-42' } },
          } },
          triggerEvidence: null,
          target: { kind: 'contributedAction', action: { pluginId: 'com.example.incidents', localId: 'refresh' } },
        },
      },
      encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
    })).toEqual({
      kind: 'available', source: 'legacy', display: { name: 'Legacy incident action', description: null },
    });
  });
});

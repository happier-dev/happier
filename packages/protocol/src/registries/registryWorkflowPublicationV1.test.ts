import { describe, expect, it } from 'vitest';

import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { RegistryItemPayloadV1Schema } from './registryItemsV1.js';
import { freezeRegistryWorkflowV1, materializeRegistryWorkflowV1, RegistryWorkflowFreezeInputV1Schema,
  StoreWorkflowAutomationRecipeV1Schema } from './registryWorkflowPublicationV1.js';

const portable = {
  kind: 'workflow',
  version: '1.0.0',
  format: 'store-workflow.v1',
  definition: {
    version: 1,
    defaults: { permissionMode: 'read-only' },
    inputs: [],
    blocks: [{ kind: 'step', id: 'write', document: { text: 'Write a summary', references: [], attachments: [] },
      input: [], result: { kind: 'text' } }],
  },
  automations: [{ name: 'Run weekly', triggers: [{ kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1800000000000 } }] }],
};

describe('portable Store Workflow payloads', () => {
  it('removes Account Role bindings and remaps bundle references while keeping schedules as recipes', () => {
    const sourceRef = '2a14018c-10cc-4bc6-8cec-cf5f7c25e831';
    const key = '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f';
    const recipientId = 'c0d8c275-675c-438a-86b4-3439c23ae0d7';
    const input = RegistryWorkflowFreezeInputV1Schema.parse({
      version: portable.version,
      definition: { ...portable.definition, defaults: { roleId: 'publisher-role' },
        blocks: [{ kind: 'workflow', id: 'child', workflowRef: sourceRef }] },
      members: [{ key, sourceRef, title: 'Child', definition: portable.definition }],
      automations: [{ ...portable.automations[0], memberKey: key }],
    });
    const frozen = freezeRegistryWorkflowV1(input);
    expect(frozen).toBeTruthy();
    expect(JSON.stringify(frozen)).not.toContain(sourceRef);
    expect(JSON.stringify(frozen)).not.toContain('publisher-role');
    expect(materializeRegistryWorkflowV1(frozen!, new Map([[key, recipientId]]))).toMatchObject({
      definition: { blocks: [{ workflowRef: recipientId }] },
      automations: [{ memberKey: key, triggers: portable.automations[0]!.triggers }],
    });
  });

  it('accepts a portable Workflow with a schedule recipe and preserves legacy catalog reads', () => {
    const { format: _format, automations: _automations, ...legacy } = portable;
    expect(RegistryItemPayloadV1Schema.parse(legacy)).toEqual(legacy);
    expect(RegistryItemPayloadV1Schema.parse(portable)).toEqual(portable);
  });

  it('refuses launch operands in failure handlers and active trigger fields in a public payload', () => {
    expect(RegistryItemPayloadV1Schema.safeParse(portable).success).toBe(true);
    const step = portable.definition.blocks[0]!;
    const unsafe = { ...portable, definition: { ...portable.definition, onRunFailure: [{
      ...step, id: 'recover', execution: { environmentVariables: { TOKEN: 'private-value' } },
    }] } };
    expect(RegistryItemPayloadV1Schema.safeParse(unsafe).success).toBe(false);
    const automation = portable.automations[0]!;
    expect(RegistryItemPayloadV1Schema.safeParse({
      ...portable, automations: [{ ...automation, triggers: [{ ...automation.triggers[0], enabled: true }] }],
    }).success).toBe(false);
  });

  it('refuses an Account approval profile in an otherwise portable schedule', () => {
    const automation = portable.automations[0]!;
    expect(RegistryItemPayloadV1Schema.safeParse({
      ...portable, automations: [{ ...automation, triggers: [{
        ...automation.triggers[0], defaultApprovalProfileId: 'publisher-private-profile',
      }] }],
    }).success).toBe(false);
  });

  it('keeps already-stored schedule recipes readable while dropping old launch controls', () => {
    const automation = portable.automations[0]!;
    const stored = { ...automation, triggers: [{
      ...automation.triggers[0], defaultApprovalProfileId: 'publisher-private-profile', overlapPolicy: 'queue_all',
    }] };
    expect(createStoredReadSchema(StoreWorkflowAutomationRecipeV1Schema).parse(stored)).toEqual(automation);
  });
});

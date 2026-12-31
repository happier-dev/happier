import { expect, it } from 'vitest';

import { AutomationDefinitionDetailSchema } from '../../automations/automationApiV3.js';
import { createAccountWorkflowTriggerActions } from './workflowTriggerAccountHost.js';

it('refuses a managed rule selection when an unknown candidate cannot be resolved', async () => {
  const unknown = AutomationDefinitionDetailSchema.parse({
    id: 'unknown-inline', name: 'Private name', description: null, enabled: false,
    workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null,
    templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
    executionRecipe: {
      v: 2, templateVersion: 1, triggerEvidence: null,
      workflow: { t: 'plain', v: { workspace: { directory: '/private/repo' }, executionTarget: { kind: 'detached_run' } } },
    },
  });
  const unsupported = async () => { throw new Error('Expected only the scoped definition read'); };
  const actions = createAccountWorkflowTriggerActions({
    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    randomBytes: length => new Uint8Array(length),
    newId: () => 'unused',
    resolveWorkflow: unsupported,
    automations: {
      listDetails: async query => {
        if (!query.includeUnindexedManagedTargets) return { automations: [], nextCursor: null };
        return { automations: [unknown], nextCursor: null };
      },
      list: unsupported, get: unsupported, create: unsupported,
      reconcile: unsupported, delete: unsupported,
    },
  });

  await expect(actions.list({ managedTarget: { homeId: 'home-one', managedId: 'managed-one' } }))
    .rejects.toMatchObject({ code: 'source_unavailable' });
});

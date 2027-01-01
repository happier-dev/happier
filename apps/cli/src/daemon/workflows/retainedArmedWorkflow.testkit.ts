import { randomBytes as nodeRandomBytes } from 'node:crypto';

import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { SessionCapabilitySelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { RetainedArmedWorkflowV1Schema, sealRetainedArmedWorkflowV1,
  type RetainedArmedWorkflowHolderV1, type RetainedArmedWorkflowV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveArmedWorkflowRunKeySeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

/** What a person's device leaves on somebody else's computer for one schedule, and the Run that is due there. */
export async function createRetainedArmedWorkflowFixture(holder: RetainedArmedWorkflowHolderV1, installationXWingSeed: Uint8Array,
  signIns?: RetainedArmedWorkflowV1['signIns'], session?: RetainedArmedWorkflowV1['session'],
  start: Readonly<{ agentTarget?: AgentExecutionTargetV1; directory?: string; accountXWingPublicKey?: Uint8Array;
    capabilitySelection?: SessionCapabilitySelectionV1;
    settings?: WorkflowStepExecutionSelection['settings'];
    roleId?: string; roles?: RetainedArmedWorkflowV1['roles'];
    readSignIns?: (material: RetainedArmedWorkflowV1) => Promise<RetainedArmedWorkflowV1['signIns']> }> = {}) {
  const accountCurrentness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'guest-content-key' };
  const accountXWingPublicKey = start.accountXWingPublicKey ?? (await createXWingDraft11Recipient(new Uint8Array(32).fill(1))).publicKey;
  const { homeId, accountId, automationId, triggerId } = holder;
  const contentRoot = new Uint8Array(32).fill(2);
  const definitionMaterial = RetainedArmedWorkflowV1Schema.parse({ v: 1,
    savedWorkSettings: { savedAt: 1, privateSettings: {} },
    runKeySeed: encodeBase64(deriveArmedWorkflowRunKeySeedV1(contentRoot, holder)),
    scope: { homeId, accountId, automationId, templateVersion: 2, armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae' },
    definition: { inlineDefinition: { version: 1, inputs: [], defaults: session ? { conversation: { kind: 'origin_session' } }
      : start.roleId ? { roleId: start.roleId }
        : { agentTarget: start.agentTarget ?? { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ id: 'step', kind: 'step', input: [], document: { text: 'private words', references: [], attachments: [] }, result: { kind: 'text' },
        ...(start.capabilitySelection || start.settings ? { execution: {
          ...(start.capabilitySelection ? { capabilitySelection: start.capabilitySelection } : {}),
          ...(start.settings ? { settings: start.settings } : {}),
        } } : {}) }] },
      workspace: { directory: session ? process.cwd() : start.directory ?? '/workspace' }, executionTarget: { kind: 'session' } },
    workflowCopy: { children: {} }, ...(signIns ? { signIns } : {}), ...(session ? { session } : {}),
    ...(start.roles ? { roles: start.roles } : {}),
    launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
    runKeyCensus: { ownerAccountId: accountId, ownerAccountCurrentness: accountCurrentness,
      ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(accountXWingPublicKey), bindingFingerprint: `content-public-key-sha256:${'a'.repeat(64)}` } } });
  const preparedSignIns = await start.readSignIns?.(definitionMaterial);
  const material = preparedSignIns ? { ...definitionMaterial, signIns: preparedSignIns } : definitionMaterial;
  const armedWorkflow = await sealRetainedArmedWorkflowV1({ material, holder,
    randomBytes: length => new Uint8Array(nodeRandomBytes(length)),
    installationXWingPublicKey: (await createXWingDraft11Recipient(installationXWingSeed)).publicKey });
  const automationCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId, triggerRevision: 3, triggerKind: 'schedule',
    occurrenceKey: encodeBase64(new Uint8Array(32).fill(9), 'base64url'), occurredAt: 1000, evidence: { scheduledFor: 1000 } });
  return { contentRoot, material, armedWorkflow, accountCurrentness, accountXWingPublicKey, automationCause };
}

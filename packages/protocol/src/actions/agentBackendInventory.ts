import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { AgentCloudPayerScopeV1Schema, AgentCloudSupportV1Schema, MachineAgentExecutionStateV1Schema } from '../capabilities/machineAgentInventory.js';
import { SessionExecutionTargetV1Schema } from '../sessions/creation/sessionExecutionTargetV1.js';

/**
 * One selectable Agent or configured ACP backend projected by
 * `agents.backends.list`.
 *
 * Catalog Agent rows retain the stable contribution identity needed to select
 * the Agent without deriving it from presentation fields. `agentTarget`
 * additionally retains the configured definition when a row selects one.
 */
export const AgentBackendInventoryItemSchema = lazyZodSchema(() => z.strictObject({
  targetKey: z.string().check(z.minLength(1)),
  label: z.string().check(z.minLength(1)),
  enabled: z.boolean(),
  agentId: z.optional(z.string().check(z.minLength(1))),
  identity: zMini.optional(asProtocolZod(PluginContributionIdentityV1Schema)),
  agentTarget: z.optional(AgentExecutionTargetV1Schema),
  backendId: z.optional(z.string().check(z.minLength(1))),
  description: z.optional(z.string().check(z.minLength(1))),
  /** Present when a Machine was named: its installed/signed-in readiness for this target. */
  readiness: z.optional(MachineAgentExecutionStateV1Schema),
  cloudSupport: z.optional(AgentCloudSupportV1Schema),
  /** Recovery for the selected Cloud executable when it is below the provider minimum. */
  cloudUpdate: z.optional(z.strictObject({ supported: z.boolean(), guideUrl: z.nullable(z.string()) })),
  cloudPayerScope: z.optional(AgentCloudPayerScopeV1Schema),
}));
export type AgentBackendInventoryItem = z.output<typeof AgentBackendInventoryItemSchema>;

export const AgentsBackendsListOutputSchema = lazyZodSchema(() => z.strictObject({
  items: z.array(AgentBackendInventoryItemSchema),
  defaultTargetKey: z.optional(z.string().check(z.minLength(1))),
  /** Exact Machine whose readiness and automatic default this inventory describes. */
  executionTarget: z.optional(SessionExecutionTargetV1Schema),
}));
export type AgentsBackendsListOutput = z.output<typeof AgentsBackendsListOutputSchema>;

import { z } from '../../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { RegistryItemPointerV1Schema } from '../../../registries/registryItemsV1.js';
import { AgentInstallUnavailableReasonSchema } from '../../../daemon/agentInstallJobs.js';
import { SessionAgentIsolationRefusalV1Schema } from '../../../sessions/creation/sessionSpawnLaunchErrorV1.js';

export const AgentsAcpBackendsInstallFromRegistryInputV1Schema = lazyZodSchema(() => z.strictObject({
  fromRegistry: RegistryItemPointerV1Schema,
  installOn: z.optional(z.array(z.string().check(z.trim(), z.minLength(1))).check(z.refine(ids => new Set(ids).size === ids.length, 'An install target may appear only once'))),
}));
export type AgentsAcpBackendsInstallFromRegistryInputV1 = z.infer<typeof AgentsAcpBackendsInstallFromRegistryInputV1Schema>;

export const AgentsAcpBackendsInstallFromRegistryOutputV1Schema = lazyZodSchema(() => z.strictObject({
  definitionId: z.string().check(z.minLength(1)),
  jobs: z.array(z.strictObject({ machineId: z.string().check(z.minLength(1)), jobId: z.string().check(z.minLength(1)) })),
}));
export type AgentsAcpBackendsInstallFromRegistryOutputV1 = z.infer<typeof AgentsAcpBackendsInstallFromRegistryOutputV1Schema>;

const RegistryAgentInstallFailureV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.minLength(1)),
  errorCode: z.string().check(z.minLength(1)),
  reason: z.optional(AgentInstallUnavailableReasonSchema),
  details: z.optional(z.strictObject({ agentIsolationRefusal: SessionAgentIsolationRefusalV1Schema })),
}));
export type RegistryAgentInstallFailureV1 = z.infer<typeof RegistryAgentInstallFailureV1Schema>;

export const AgentsAcpBackendsInstallFromRegistryPartialV1Schema = lazyZodSchema(() =>
  z.extend(AgentsAcpBackendsInstallFromRegistryOutputV1Schema, {
    failures: z.array(RegistryAgentInstallFailureV1Schema),
  }));

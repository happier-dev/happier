import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentIdentifierV1Schema as id, DeploymentRevisionV1Schema as revision } from './deploymentIdentifiersV1.js';

import { DeploymentCopiesPerComputerV1Schema } from './storedAppInputV1.js';

export const DeploymentServiceCopiesInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: id, environmentId: id, service: id, copies: DeploymentCopiesPerComputerV1Schema, expectedRevision: revision,
}));
export type DeploymentServiceCopiesInputV1 = z.infer<typeof DeploymentServiceCopiesInputV1Schema>;

export const DeploymentServiceCopiesResultV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true), revision, members: z.array(z.strictObject({
    machineId: id, installationId: id,
    state: z.enum(['applied', 'unreachable', 'failed']),
    running: z.optional(z.int().check(z.gte(0))),
    reason: z.optional(z.string()),
  })),
}));

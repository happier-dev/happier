import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { CloudflareTunnelConnectorsPerMachineV1Schema } from './cloudflareTunnelConnectorsV1.js';
import { DeploymentIdentifierV1Schema } from './deploymentIdentifiersV1.js';

/** Environment ingress intent. Source/placement admission validates the referenced edge and serving topology. */
export const DeploymentIngressV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('cloudflareTunnel'), connectorsPerMachine: z.optional(CloudflareTunnelConnectorsPerMachineV1Schema) }),
    z.strictObject({ kind: z.literal('edgeCaddy'), edgeMachineId: DeploymentIdentifierV1Schema }),
]));
export type DeploymentIngressV1 = z.infer<typeof DeploymentIngressV1Schema>;

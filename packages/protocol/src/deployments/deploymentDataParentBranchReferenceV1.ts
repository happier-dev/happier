import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

/** Provider-returned identity within the selected data link; not a display name or grant. */
export const DeploymentDataParentBranchRefV1Schema = lazyZodSchema(() => z.strictObject({
    providerProjectId: z.string(), branchId: z.string(),
}));
export type DeploymentDataParentBranchRefV1 = z.infer<typeof DeploymentDataParentBranchRefV1Schema>;
export const DeploymentDataParentBranchRefV1ProtocolSchema = projectZodProtocolSchema(DeploymentDataParentBranchRefV1Schema);

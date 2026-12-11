import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

/** Reference identity is independent of the Action policy overlay and catalog. */
export const ApprovalProfileIdV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

export const ApprovalProfileIdV1ProtocolSchema = projectZodProtocolSchema(ApprovalProfileIdV1Schema);

export const ApprovalProfileResolutionV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.enum(['available', 'missing']),
  requestedId: ApprovalProfileIdV1Schema,
}));
export type ApprovalProfileResolutionV1 = Readonly<z.infer<typeof ApprovalProfileResolutionV1Schema>>;

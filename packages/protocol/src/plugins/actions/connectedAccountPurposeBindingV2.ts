import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { InputPathSchema } from '../../inputs/inputPredicates.js';
import { ConnectedAccountPurposeIdSchema } from '../../connect/connectedAccountPurposeIdentity.js';

/** An exact credential-ref field mapped to one declared Connected Account purpose. */
export const PluginActionConnectedAccountPurposeBindingV2Schema = lazyZodSchema(() => z.strictObject({
  path: InputPathSchema,
  /** Optional list of exact selections for one finite Action, such as targets.[].account. */
  manyPath: z.optional(InputPathSchema),
  /** Alternative input arms select the same purpose through exactly one of these paths. */
  alternativePaths: z.optional(z.array(InputPathSchema)),
  purpose: ConnectedAccountPurposeIdSchema,
  /** Companion path for a machine-native service selection instead of an account ref. */
  nativeServicePath: z.optional(InputPathSchema),
}));
export type PluginActionConnectedAccountPurposeBindingV2 = z.infer<typeof PluginActionConnectedAccountPurposeBindingV2Schema>;

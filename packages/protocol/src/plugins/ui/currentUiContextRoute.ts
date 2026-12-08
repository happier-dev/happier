import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const SideChatRecordRefV1Schema = lazyZodSchema(() => {
  const identifier = z.string().check(z.trim(), z.minLength(1));
  return z.strictObject({ kind: identifier, id: identifier });
});

/** Private Session owner routing data containing only the renderer and optional record address. */
export const SideChatCurrentUiRouteV1Schema = lazyZodSchema(() => {
  const identifier = z.string().check(z.trim(), z.minLength(1));
  return z.strictObject({
    rendererId: z.nullable(identifier),
    recordPin: z.optional(SideChatRecordRefV1Schema),
  });
});

export type SideChatCurrentUiRouteV1 = z.infer<typeof SideChatCurrentUiRouteV1Schema>;

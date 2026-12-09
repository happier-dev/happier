import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

export const ThreeWayTextChoiceV1Schema = lazyZodSchema(() => z.enum(['mine', 'theirs', 'both']));
export type ThreeWayTextChoiceV1 = z.infer<typeof ThreeWayTextChoiceV1Schema>;
export const ThreeWayTextComparisonV1Schema = lazyZodSchema(() => z.strictObject({
  segments: z.array(z.strictObject({ index: z.number().check(z.int(), z.nonnegative()),
    kind: z.enum(['unchanged', 'mine', 'theirs', 'same', 'conflict']), base: z.string(), mine: z.string(), theirs: z.string() })),
  text: z.string(),
}));
export type ThreeWayTextComparisonV1 = z.infer<typeof ThreeWayTextComparisonV1Schema>;

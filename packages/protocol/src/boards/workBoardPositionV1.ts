import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const WorkBoardPositionV1Schema = lazyZodSchema(() => z.strictObject({
    x: z.number(),
    y: z.number(),
}));
export type WorkBoardPositionV1 = Readonly<{ x: number; y: number }>;

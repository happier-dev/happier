import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

// Session and SessionTurn persist this fact in a signed 32-bit Prisma Int.
export const SessionWorkDepthV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(2_147_483_647)));

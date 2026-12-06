import { lazyZodSchema } from '../../../../lazyZodSchema.js';
import { z } from '../../../../zodRuntimePolicy.js';

const PositiveIntSchema = lazyZodSchema(() => z.number().check(z.int(), z.positive()));

export const MachineLiveStreamCapsV1Shape = {
  maxBitrateBps: z.optional(PositiveIntSchema),
  maxFramesPerSecond: z.optional(PositiveIntSchema),
  maxFrameBytes: z.optional(PositiveIntSchema),
  maxDurationMs: z.optional(PositiveIntSchema),
  maxTotalBytes: z.optional(PositiveIntSchema),
} as const;

export const MachineLiveStreamCapsV1Schema = lazyZodSchema(() => z.looseObject(MachineLiveStreamCapsV1Shape));

export const MachineLiveStreamRelayCapsV1Schema = lazyZodSchema(() => z.looseObject({
  ...MachineLiveStreamCapsV1Shape,
  maxConcurrentStreamsPerAccount: z.optional(PositiveIntSchema),
  maxConcurrentStreamsPerSocket: z.optional(PositiveIntSchema),
  maxConcurrentStreamsPerMachine: z.optional(PositiveIntSchema),
}));

export type MachineLiveStreamRelayCaps = z.infer<typeof MachineLiveStreamRelayCapsV1Schema>;

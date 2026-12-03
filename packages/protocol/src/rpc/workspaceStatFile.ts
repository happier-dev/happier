import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const WorkspaceStatFileResponseSchema = lazyZodSchema(() => z.discriminatedUnion('success', [
  z.object({
    success: z.literal(true),
    exists: z.boolean(),
    kind: z.optional(z.enum(['file', 'directory', 'other'])),
    sizeBytes: z.optional(z.number()),
    modifiedMs: z.optional(z.number()),
    // Status-change time distinguishes same-size edits that preserve mtime.
    changedMs: z.optional(z.number()),
    // SHA-256 of the current bytes when requested and available from the daemon.
    contentHash: z.optional(z.string()),
  }),
  z.object({ success: z.literal(false), error: z.string(), errorCode: z.optional(z.string()) }),
]));

export type WorkspaceStatFileResponse = Readonly<z.infer<typeof WorkspaceStatFileResponseSchema>>;

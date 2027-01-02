import { AppFeaturePageV1Schema } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod';

export const AppMapReadInputSchema = z.strictObject({
    workspaceId: z.string().min(1),
    machineId: z.string().min(1),
    // Names from the visible catalog. Supplying this list requests pictures only.
    pictures: z.array(z.string().regex(/^[^/\\:\x00]+$/u)).optional(),
});

export const AppMapReadResultSchema = z.discriminatedUnion('state', [
    // A page of an older version opens the answer of a newer computer: unknown fields are left out.
    z.object({
        state: z.literal('ready'),
        // Picture batches keep the ready envelope, with an empty catalog.
        pages: z.array(z.object(AppFeaturePageV1Schema.shape)),
        unreadable: z.number().int().nonnegative(),
        unreadableFiles: z.array(z.string()).optional(),
        pictures: z.array(z.strictObject({ name: z.string(), pngBase64: z.string() })).optional(),
    }),
    z.strictObject({
        state: z.literal('unavailable'),
        reason: z.enum(['no_checkout', 'unreadable']),
    }),
]);
export type AppMapReadResult = z.infer<typeof AppMapReadResultSchema>;

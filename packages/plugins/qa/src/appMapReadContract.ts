import { AppFeaturePageV1Schema } from '@happier-dev/protocol/qa/appFeaturePageV1';
import { z } from 'zod/v4';

export const AppMapReadInputSchema = z.strictObject({
    workspaceId: z.string().min(1),
    machineId: z.string().min(1),
    pictures: z.array(z.string().regex(/^[^/\\:\x00]+$/u)).optional(),
});

export const AppMapReadResultSchema = z.discriminatedUnion('state', [
    z.strictObject({
        state: z.literal('ready'),
        pages: z.array(AppFeaturePageV1Schema),
        unreadable: z.number().int().nonnegative(),
        pictures: z.array(z.strictObject({ name: z.string(), pngBase64: z.string() })).optional(),
    }),
    z.strictObject({
        state: z.literal('unavailable'),
        reason: z.enum(['no_checkout', 'unreadable']),
    }),
]);
export type AppMapReadResult = z.infer<typeof AppMapReadResultSchema>;

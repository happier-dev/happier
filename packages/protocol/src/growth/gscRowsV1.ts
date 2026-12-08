import { z } from 'zod';

const metrics = {
    clicks: z.number().finite(), impressions: z.number().finite(),
    ctr: z.number().finite(), position: z.number().finite(),
};

export const growthGscRowV1Schema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('gscDay'), id: z.string().min(1),
        value: z.strictObject({ property: z.string().min(1), date: z.iso.date(), syncedAt: z.number().int().nonnegative().optional(), ...metrics }) }),
    z.strictObject({ kind: z.literal('gscDimension'), id: z.string().min(1),
        value: z.strictObject({ property: z.string().min(1), dimension: z.enum(['query', 'page']),
            key: z.string(), windowStart: z.iso.date(), windowEnd: z.iso.date(), syncedAt: z.number().int().nonnegative().optional(), ...metrics }) }),
]);

export const growthGscRowsV1Schema = z.strictObject({ rows: z.array(growthGscRowV1Schema) });
export type GrowthGscRowV1 = z.infer<typeof growthGscRowV1Schema>;

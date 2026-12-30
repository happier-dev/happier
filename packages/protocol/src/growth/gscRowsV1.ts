import { z } from 'zod';

import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';

export const growthGscWindowV1Schema = z.object({ windowStart: z.iso.date(), windowEnd: z.iso.date() })
    .refine(({ windowStart, windowEnd }) => windowStart <= windowEnd);
export type GrowthGscWindow = Readonly<z.infer<typeof growthGscWindowV1Schema>>;

const day = 86_400_000;

export function growthGscWindowEndingAt(windowEnd: string): GrowthGscWindow {
    const windowStart = new Date(Date.parse(windowEnd) - 27 * day).toISOString().slice(0, 10);
    return { windowStart, windowEnd };
}

export function growthGscSyncStateRowId(property: string): string {
    return `gsc-sync-state:${property}`;
}

export function growthGscDayRowPrefix(property: string): string {
    return `${property}:`;
}

/** Legacy snapshots use property and dimension prefixes without observation dates. */
export function growthGscLegacyDimensionRowPrefix(property: string, dimension?: 'query' | 'page'): string {
    return JSON.stringify(dimension ? [property, dimension] : [property]).slice(0, -1) + ',';
}

/** A prefix for one property's dimension or one exact provider observation. */
export function growthGscDimensionRowPrefix(property: string, dimension: 'query' | 'page' | 'query_page', window?: GrowthGscWindow): string {
    const scope = computeCanonicalDomainSeparatedDigest('growth-gsc-property:v1', [property]);
    const parts = window ? [scope, dimension, window.windowStart, window.windowEnd] : [scope, dimension];
    return 'gsc-dimension-v1:' + JSON.stringify(parts).slice(0, -1) + ',';
}

export function growthGscDimensionRowId(prefix: string, key: string): string {
    const observation = computeCanonicalDomainSeparatedDigest('growth-gsc-dimension-key:v1', [key]);
    return prefix + JSON.stringify(observation) + ']';
}

export function previousGrowthGscWindow({ windowStart, windowEnd }: GrowthGscWindow): GrowthGscWindow {
    const start = Date.parse(windowStart);
    const end = Date.parse(windowEnd);
    return {
        windowStart: new Date(start - (end - start + day)).toISOString().slice(0, 10),
        windowEnd: new Date(start - day).toISOString().slice(0, 10),
    };
}

const metrics = {
    clicks: z.number().finite(), impressions: z.number().finite(),
    ctr: z.number().finite(), position: z.number().finite(),
};

export const growthGscRowV1Schema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('gscDay'), id: z.string().min(1),
        value: z.strictObject({ property: z.string().min(1), date: z.iso.date(), syncedAt: z.number().int().nonnegative().optional(), ...metrics }) }),
    z.strictObject({ kind: z.literal('gscDimension'), id: z.string().min(1),
        value: z.strictObject({ property: z.string().min(1), dimension: z.enum(['query', 'page', 'query_page']), incomplete: z.boolean().optional(),
            key: z.string(), windowStart: z.iso.date(), windowEnd: z.iso.date(), syncedAt: z.number().int().nonnegative().optional(), ...metrics }) }),
]);

export const growthGscRowsV1Schema = z.strictObject({ rows: z.array(growthGscRowV1Schema) });
export type GrowthGscRowV1 = z.infer<typeof growthGscRowV1Schema>;

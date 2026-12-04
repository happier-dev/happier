import { z } from 'zod/mini';

import { serverFetch } from '@/sync/http/client';

/**
 * The public supporters wall, `supporters.json` on stats.happier.dev (plan 05 publishes it daily;
 * plan 04's Credits page reads it). A public file on another origin: no credential is sent.
 * `since`, when present, is a year by design. A `link` in the file is ignored: links are kept for
 * company sponsorships.
 */
export const SUPPORTERS_WALL_URL = 'https://stats.happier.dev/supporters.json';

const SupportersWallSchema = z.object({
    schemaVersion: z.int(),
    generatedAt: z.union([z.string(), z.number()]),
    total: z.int().check(z.nonnegative()),
    entries: z.array(z.object({
        number: z.int(),
        /** Null or absent for a supporter who chose no public name: listed by number alone. */
        name: z.optional(z.nullable(z.string())),
        /** The year they joined. Absent where the file carries the live API row, `{ number, name }`. */
        since: z.optional(z.union([z.string(), z.number()])),
    })),
});

export type SupportersWall = z.infer<typeof SupportersWallSchema>;
export type SupportersWallEntry = SupportersWall['entries'][number];

export async function fetchSupportersWall(signal?: AbortSignal): Promise<SupportersWall> {
    const response = await serverFetch(SUPPORTERS_WALL_URL, { method: 'GET', signal }, { includeAuth: false });
    if (!response.ok) throw new Error(`supporters.json answered ${response.status}`);
    return SupportersWallSchema.parse(await response.json());
}

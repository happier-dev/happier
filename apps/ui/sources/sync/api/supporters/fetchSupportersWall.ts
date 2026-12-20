import { SupportersWallV1Schema, type SupportersWallV1 } from '@happier-dev/protocol/plans/supporterV1';

import { serverFetch } from '@/sync/http/client';

/**
 * The public supporters wall, `supporters.json` on stats.happier.dev (plan 05 publishes it daily;
 * plan 04's Credits page reads it). A public file on another origin: no credential is sent.
 * `since`, when present, is a year by design. A `link` in the file is ignored: links are kept for
 * company sponsorships.
 */
export const SUPPORTERS_WALL_URL = 'https://stats.happier.dev/supporters.json';

export type SupportersWall = SupportersWallV1;
export type SupportersWallEntry = SupportersWall['entries'][number];

export async function fetchSupportersWall(signal?: AbortSignal): Promise<SupportersWall> {
    const response = await serverFetch(SUPPORTERS_WALL_URL, { method: 'GET', signal }, { includeAuth: false });
    if (!response.ok) throw new Error(`supporters.json answered ${response.status}`);
    return SupportersWallV1Schema.parse(await response.json());
}

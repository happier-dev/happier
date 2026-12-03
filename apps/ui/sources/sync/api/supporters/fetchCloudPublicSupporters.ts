import { z } from 'zod';

import { HAPPIER_CLOUD_SERVER_URL } from '@/sync/domains/server/serverProfiles';
import { serverFetch } from '@/sync/http/client';

/**
 * The live public supporter list on Happier Cloud (`GET /v1/supporters/public`), where every
 * Supporter number is issued. Always read from Cloud and without credentials, whatever server is
 * active: a self-hosted server issues no Supporter numbers of its own.
 */
const CLOUD_PUBLIC_SUPPORTERS_URL = `${HAPPIER_CLOUD_SERVER_URL}/v1/supporters/public`;

const CloudPublicSupportersSchema = z.object({
    total: z.number().int().nonnegative(),
    entries: z.array(z.object({ number: z.number().int().positive() })),
});

export type CloudPublicSupporters = z.infer<typeof CloudPublicSupportersSchema>;

export async function fetchCloudPublicSupporters(signal?: AbortSignal): Promise<CloudPublicSupporters> {
    const response = await serverFetch(CLOUD_PUBLIC_SUPPORTERS_URL, { method: 'GET', signal, responseSizeBounded: true }, { includeAuth: false });
    if (!response.ok) throw new Error(`/v1/supporters/public answered ${response.status}`);
    return CloudPublicSupportersSchema.parse(await response.json());
}

/** The number the next Cloud supporter would receive: past both the count and the highest number listed. */
export function nextSupporterNumberFrom(list: CloudPublicSupporters): number {
    return list.entries.reduce((highest, entry) => Math.max(highest, entry.number), list.total) + 1;
}

import { z } from 'zod/mini';

import { serverFetch } from '@/sync/http/client';

/**
 * The public money figures, `finances.json` on stats.happier.dev (plan 07 publishes it once a month is approved).
 * Like the supporters wall, a public file on another origin: no credential is sent.
 */
export const FINANCES_URL = 'https://stats.happier.dev/finances.json';

const FinancesSchema = z.object({
    schemaVersion: z.literal(1),
    /** Complete months only, ascending; `goals` are for the last one. */
    months: z.array(z.object({ month: z.string().check(z.regex(/^\d{4}-(0[1-9]|1[0-2])$/)) })),
    goals: z.array(z.object({ id: z.string(), coveredPercent: z.number().check(z.minimum(0), z.maximum(100)) })),
});

/** The last approved month (`YYYY-MM`) and how much of all its costs was covered, 0–100. */
export type CostsCovered = Readonly<{ month: string; percent: number }>;

async function fetchCostsCovered(): Promise<CostsCovered | null> {
    const response = await serverFetch(FINANCES_URL, { method: 'GET' }, { includeAuth: false, retry: 'none' });
    if (!response.ok) return null;
    const { months, goals } = FinancesSchema.parse(await response.json());
    const month = months.at(-1)?.month;
    const everything = goals.find((goal) => goal.id === 'everything');
    return month && everything ? { month, percent: everything.coveredPercent } : null;
}

let reading: Promise<CostsCovered | null> | null = null;

/** One read for every surface that asks meanwhile. Null while nothing is published and on any failed read. */
export function readCostsCovered(): Promise<CostsCovered | null> {
    reading ??= fetchCostsCovered().catch(() => null).finally(() => { reading = null; });
    return reading;
}

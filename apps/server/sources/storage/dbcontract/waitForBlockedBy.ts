import { expect } from "vitest";

import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";

/** Resolve once another PostgreSQL connection is waiting for a lock that `holder` has taken. */
export async function waitForBlockedBy(holder: Tx): Promise<void> {
    const [{ pid }] = await holder.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    await expect.poll(async () => {
        const [blocked] = await db.$queryRaw<{ count: bigint }[]>`
            SELECT COUNT(*) AS count FROM pg_stat_activity
            WHERE datname = current_database() AND ${pid}::int = ANY(pg_blocking_pids(pid))
        `;
        return Number(blocked.count);
    }, { timeout: 10_000 }).toBeGreaterThan(0);
}

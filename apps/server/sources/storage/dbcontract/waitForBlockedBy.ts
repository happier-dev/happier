import { expect } from "vitest";

import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";

/** Resolve once another PostgreSQL connection is waiting for a lock that `holder` has taken. */
export async function waitForBlockedBy(holder: Tx | number, options: { timeout?: number } = { timeout: 10_000 }): Promise<void> {
    const pid = typeof holder === "number"
        ? holder
        : (await holder.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0].pid;
    await expect.poll(async () => {
        const [blocked] = await db.$queryRaw<{ count: bigint }[]>`
            SELECT COUNT(*) AS count FROM pg_stat_activity
            WHERE datname = current_database() AND ${pid}::int = ANY(pg_blocking_pids(pid))
        `;
        return Number(blocked.count);
    }, options).toBeGreaterThan(0);
}

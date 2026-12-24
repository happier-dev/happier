import { vi } from "vitest";

import { db } from "@/storage/db";

/**
 * Removes every Account after a case that signed in. A committed sign-in writes its Inbox notice
 * after the response, and the notice keeps its Account, so the pair is retried until both are gone.
 */
export async function deleteAccountFixtures(): Promise<void> {
    await vi.waitFor(async () => {
        await db.artifact.deleteMany();
        await db.account.deleteMany();
    });
}

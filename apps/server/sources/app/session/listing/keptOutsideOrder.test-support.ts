import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { db } from "@/storage/db";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { listSessionsForAccount } from "./service";
import { createV2SessionListServerTiming } from "./timing";

/** A Session whose conversation is kept outside the Home stands at its last activity, across pages, on every provider. */
export async function verifyKeptOutsideSessionOrder(): Promise<void> {
    const authentication = createPresentUserSessionAccessAuthentication();
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const createRow = (currentStorageState: string, createdAt: number, activityAt: number | null) => db.session.create({ data: {
        accountId: owner.id, tag: randomUUID(), metadata: '{"v":1}', encryptionMode: "plain", currentStorageState,
        metadataLayoutVersion: 1, ownerMetadata: '{"t":"plain","v":{"v":1}}',
        createdAt: new Date(createdAt), meaningfulActivityAt: activityAt === null ? null : new Date(activityAt),
    } });
    const usedAgain = await createRow("machine_only", 1_000, 9_000);
    const onlyOpened = await createRow("machine_only", 2_000, null);
    // An import in progress writes rows of its own; those never move it.
    const importing = await createRow("server_partial", 3_000, 9_500);
    const ordinary = await createRow("hosted", 4_000, 8_000);
    const sameTime = await createRow("machine_only", 500, 8_000);
    const expected = [usedAgain, ...[ordinary, sameTime].sort((a, b) => b.id.localeCompare(a.id)), importing, onlyOpened];
    const seen: Array<{ id: string; meaningfulActivityAt: unknown }> = [];
    let cursor: string | undefined;
    do {
        const page = await listSessionsForAccount({
            userId: owner.id, authentication,
            source: { kind: "legacy", storage: "active", limit: 1, includePinned: false, ...(cursor ? { cursor } : {}) },
            rowRepresentabilityWhere: {},
            timing: createV2SessionListServerTiming({ headers: {} }),
        });
        seen.push(...page!.sessions.map(({ id, meaningfulActivityAt }) => ({ id, meaningfulActivityAt })));
        cursor = page!.nextCursor ?? undefined;
    } while (cursor && seen.length <= expected.length);
    expect(seen.map(row => row.id)).toEqual(expected.map(row => row.id));
    expect(seen[0]!.meaningfulActivityAt).toBe(9_000);
}

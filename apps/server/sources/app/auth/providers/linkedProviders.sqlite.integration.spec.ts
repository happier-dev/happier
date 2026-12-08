import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { fetchLinkedProvidersForAccounts } from "./linkedProviders";

describe("Linked provider batch reads", () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: "happier-linked-providers-", initAuth: false });
    }, 180_000);

    afterAll(async () => {
        await sqlite?.close();
    });

    it("returns ordered providers for Accounts across a large batch", async () => {
        const accountIds = Array.from({ length: 1_050 }, (_, i) => `batch-lp-${String(i).padStart(4, "0")}-${randomUUID().slice(0, 6)}`);
        await db.account.createMany({ data: accountIds.map((id) => ({ id, encryptionMode: "plain" })) });

        const boundaryIndices = [0, 996, 997, 1_049];
        await db.accountIdentity.createMany({
            data: boundaryIndices.flatMap((idx) => [
                {
                    accountId: accountIds[idx]!,
                    provider: "google",
                    providerUserId: `g-${idx}-${randomUUID().slice(0, 6)}`,
                    providerLogin: `google-${idx}`,
                    showOnProfile: true,
                },
                {
                    accountId: accountIds[idx]!,
                    provider: "github",
                    providerUserId: `gh-${idx}-${randomUUID().slice(0, 6)}`,
                    providerLogin: `github-${idx}`,
                    showOnProfile: true,
                },
            ]),
        });

        const providersByAccount = await inReadSnapshot(tx => fetchLinkedProvidersForAccounts({ tx, accountIds }));

        expect(providersByAccount.size).toBe(accountIds.length);
        for (const index of boundaryIndices) {
            expect(providersByAccount.get(accountIds[index]!)?.map(provider => provider.id)).toEqual(["github", "google"]);
        }
        expect(providersByAccount.get(accountIds[1]!)).toEqual([]);
    });
});

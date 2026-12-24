import { sealSavedSecretResourceStoredContentV1 } from "@happier-dev/protocol";
import { expect, it } from "vitest";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { promoteSavedSecretResourceInTx } from "./savedSecretResourceService";

it("keeps owner-only Saved Secret promotion commit and replay SQL independent of batch size", async () => {
    let statements = 0;
    const harness = await createLightSqliteHarness({
        tempDirPrefix: "upgrade-1223-bulk-cost",
        initAuth: false,
        initEncrypt: true,
        onSqliteStatementAttempt: () => { statements += 1; },
    });
    const costs: { commit: number; replay: number }[] = [];
    try {
        for (const size of [2, 20]) {
            const owner = await db.account.create({ data: { encryptionMode: "plain" } });
            const resources = Array.from({ length: size }, (_, index) => {
                const resourceId = `upgrade-bulk-${size}-${index}`;
                return {
                    resourceId,
                    displayName: "Fixture",
                    kind: "token" as const,
                    encryptionMode: "plain" as const,
                    storedContent: sealSavedSecretResourceStoredContentV1({
                        resourceId,
                        mode: "plain",
                        content: {
                            v: 2 as const,
                            name: "Fixture",
                            kind: "token" as const,
                            source: {
                                kind: "external" as const,
                                contribution: { pluginId: "acme.vault", localId: "vault" },
                                account: "personal",
                                reference: `vault://item/${resourceId}`,
                            },
                        },
                    }),
                };
            });
            const [first, ...rest] = resources;
            const input = {
                accountId: owner.id,
                ...first,
                additionalSavedSecretResources: rest,
                nextSettings: null,
                profileMutations: [],
                referenceCensus: { scope: "catalogs" as const, accountMode: "plain" as const, catalogs: {} },
            };
            const before = statements;
            const commit = await inTx(tx => promoteSavedSecretResourceInTx(tx, input));
            const afterCommit = statements;
            const replay = await inTx(tx => promoteSavedSecretResourceInTx(tx, input));
            const afterReplay = statements;
            expect(commit).toEqual({ ok: true, value: { resourceId: first.resourceId, settingsVersion: owner.settingsVersion } });
            expect(replay).toEqual(commit);
            costs.push({ commit: afterCommit - before, replay: afterReplay - afterCommit });
        }
        expect(costs[0]?.commit).toBeGreaterThan(0);
        expect(costs[1]).toEqual(costs[0]);
    } finally {
        await harness.close();
    }
}, 300_000);

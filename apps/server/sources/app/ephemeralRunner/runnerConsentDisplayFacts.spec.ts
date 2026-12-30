import { describe, expect, it } from "vitest";
import { homeConfigSnapshotPostgresQueryMock } from "@/app/home/settings/homeConfigSnapshot.testkit";
import type { Tx } from "@/storage/inTx";
import { readRunnerConsentDisplayFactsInTx } from "./runnerConsentDisplayFacts";

describe("runner consent display facts", () => {
    it("uses the Account name without reviving a cleared name from legacy identity fields", async () => {
        const account = {
            id: "requester-1",
            name: "  Ana  María\tde la Cruz  ",
            firstName: "Old",
            lastName: "Identity",
            username: "ana",
            avatar: null,
        };
        // The transaction client is the database boundary; presentation logic stays real.
        const tx = {
            ...homeConfigSnapshotPostgresQueryMock,
            account: { findUnique: async () => account },
            teamCredentialResource: { findUnique: async () => ({ teamId: "team-1", team: { name: "Platform \u200f\t Engineering" } }) },
            homeSettings: { findUnique: async () => null },
            homeGovernancePolicy: { findUnique: async () => null },
        } as unknown as Tx;
        const input = { tx, creatorAccountId: account.id, selection: { resourceId: "resource-1", teamId: "team-1" }, homeServerIdentityId: "home-1" };
        expect(await readRunnerConsentDisplayFactsInTx(input)).toMatchObject({
            requesterName: "Ana María de la Cruz",
            credentialScope: { kind: "team", teamId: "team-1", teamName: "Platform Engineering" },
        });
        account.name = "";
        expect((await readRunnerConsentDisplayFactsInTx(input))?.requesterName).toBe("ana");
    });

    it("names the lender of a personal share on one line", async () => {
        const profile = { firstName: null, lastName: null, username: "member", avatar: null };
        const lender = { ...profile, id: "lender-1", name: "Ana\nMar\u202Eia" };
        const tx = {
            ...homeConfigSnapshotPostgresQueryMock,
            account: { findUnique: async () => ({ ...profile, id: "requester-1", name: "R".repeat(600) }) },
            teamCredentialResource: { findUnique: async () => ({ teamId: null, team: null, custodianAccount: lender }) },
            homeSettings: { findUnique: async () => null },
            homeGovernancePolicy: { findUnique: async () => null },
        } as unknown as Tx;
        expect(await readRunnerConsentDisplayFactsInTx({
            tx, creatorAccountId: "requester-1", selection: { resourceId: "resource-1", teamId: null }, homeServerIdentityId: "home-1",
        })).toMatchObject({
            requesterName: "R".repeat(512),
            credentialScope: { kind: "personal", accountId: lender.id, displayName: "Ana Maria" },
        });
    });
});

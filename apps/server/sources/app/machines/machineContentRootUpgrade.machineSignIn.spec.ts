import { describe, expect, it, vi } from "vitest";

import type { Tx } from "@/storage/inTx";
import { machineContentRootUpgradeInTx } from "./machineContentRootUpgrade";

type UpgradeRequest = Parameters<typeof machineContentRootUpgradeInTx>[1];

/** The Account read is the first thing after the caller is admitted as this computer's own sign-in or the app. */
async function readsAccount(facts: Partial<UpgradeRequest>): Promise<boolean> {
    const findUnique = vi.fn(async () => null);
    // The database is the boundary: no Account row ends the read in a refusal either way.
    const tx = { account: { findUnique } } as unknown as Tx;
    const request = { userId: "account-1", authTokenEpoch: 1, authSignInId: "sign-in-1",
        method: "GET", headers: {}, ...facts } as UpgradeRequest;
    await expect(machineContentRootUpgradeInTx(tx, request, "machine-1")).resolves.toEqual({ status: 403 });
    return findUnique.mock.calls.length > 0;
}

describe("Machine content-root upgrade admission", () => {
    it.each([
        { who: "a terminal", facts: { authTokenKind: "terminal", authAuthority: "account_automation" }, admitted: true },
        { who: "the app", facts: { authTokenKind: "account", authAuthority: "present_user", authMachineId: null }, admitted: true },
        { who: "an Account sign-in bound to this computer's Machine, however a call lowers its authority",
            facts: { authTokenKind: "account", authAuthority: "account_automation", authMachineId: "machine-1" }, admitted: true },
        { who: "an Account sign-in not bound to a Machine that lowers its authority",
            facts: { authTokenKind: "account", authAuthority: "account_automation", authMachineId: null }, admitted: false },
    ])("treats $who as its own sign-in only where it is one", async ({ facts, admitted }) => {
        expect(await readsAccount(facts as Partial<UpgradeRequest>)).toBe(admitted);
    });

    it("keeps delivering a content root to the app: the bound CLI sign-in holds only its own Machine, as a terminal does", async () => {
        const deliver = { op: "deliver" } as unknown as Parameters<typeof machineContentRootUpgradeInTx>[3];
        const tx = {} as Tx;
        for (const facts of [
            { authTokenKind: "terminal", authAuthority: "account_automation" },
            { authTokenKind: "account", authAuthority: "present_user", authMachineId: "machine-1" },
        ]) {
            const request = { userId: "account-1", authTokenEpoch: 1, authSignInId: "sign-in-1",
                method: "POST", headers: {}, ...facts } as unknown as UpgradeRequest;
            await expect(machineContentRootUpgradeInTx(tx, request, "machine-1", deliver)).resolves.toEqual({ status: 403 });
        }
    });
});

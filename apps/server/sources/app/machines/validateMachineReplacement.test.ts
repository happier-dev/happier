import { describe, expect, it } from "vitest";
import { validateMachineReplacement, type MachineReplacementRow } from "./validateMachineReplacement";

describe("validateMachineReplacement Machine kind eligibility", () => {
    it.each(["oldMachine", "replacementMachine"] as const)("rejects an ephemeral %s", async (ephemeralSide) => {
        const oldMachine = { id: "old", accountId: "owner", active: false, revokedAt: null, kind: "persistent" as const };
        const replacementMachine = { ...oldMachine, id: "new" };
        expect(await validateMachineReplacement({
            accountId: "owner", oldMachine, replacementMachine, replacementMachineId: "new", source: "manual",
            [ephemeralSide]: { ...(ephemeralSide === "oldMachine" ? oldMachine : replacementMachine), kind: "ephemeral_session_runner" },
        })).toMatchObject({ ok: false, statusCode: 400 });
    });

    it("keeps legacy persistent projections eligible", async () => {
        const oldMachine = { id: "old", accountId: "owner", active: false, revokedAt: null };
        expect(await validateMachineReplacement({
            accountId: "owner", oldMachine, replacementMachine: { ...oldMachine, id: "new" },
            replacementMachineId: "new", source: "manual",
        })).toEqual({ ok: true });
    });
});

describe("validateMachineReplacement Account-owned installation changes", () => {
    const oldMachine = { id: "old", accountId: "owner", active: false, revokedAt: null,
        installationId: "old-installation", installationMlDsa65PublicKey: new Uint8Array([1]), contentPublicKeyFingerprint: "account-key" };
    const replacementMachine = { ...oldMachine, id: "new", installationId: "fresh-installation", installationMlDsa65PublicKey: new Uint8Array([2]) };

    const validate = (target: MachineReplacementRow) =>
        validateMachineReplacement({ accountId: oldMachine.accountId, oldMachine, replacementMachine: target,
            replacementMachineId: target.id, source: "automatic" });

    it("accepts a fresh installation for same-Account automatic replacement", async () => {
        expect(await validate(replacementMachine))
            .toEqual({ ok: true });
    });

    it("accepts a changed installation key for same-Account automatic replacement", async () => {
        expect(await validate({ ...replacementMachine, installationId: oldMachine.installationId }))
            .toEqual({ ok: true });
    });

    it("refuses another Account even with the same installation", async () => {
        expect(await validateMachineReplacement({ accountId: oldMachine.accountId, oldMachine,
            replacementMachine: { ...oldMachine, id: "new", accountId: "other" },
            replacementMachineId: "new", source: "automatic" }))
            .toMatchObject({ ok: false, reason: "replacement_machine_not_found" });
    });

    it.each([
        { replacement: { revokedAt: new Date(1) }, reason: "replacement_machine_revoked" },
        { replacement: { replacedByMachineId: "another" }, reason: "replacement_machine_already_replaced" },
        { replacement: { contentPublicKeyFingerprint: "another-account-key" }, reason: "content_public_key_fingerprint_mismatch" },
    ])("rejects $reason after an installation change", async ({ replacement, reason }) => {
        expect(await validate({ ...replacementMachine, ...replacement }))
            .toMatchObject({ ok: false, reason });
    });
});

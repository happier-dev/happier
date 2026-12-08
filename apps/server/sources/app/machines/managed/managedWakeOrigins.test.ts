import { describe, expect, it } from "vitest";
import { ManagedWakeTargetV1Schema } from "@happier-dev/protocol/machines/managed/managedIntentV1";

import { hasManagedWakeAuthority } from "./managedWakeBinding";

describe("U5 managed wake origins (webhook-delivery & reply-handoff)", () => {
    const base = {
        homeId: "home-1",
        managedId: "managed-1",
        enrolledMachineId: "machine-1",
        expectedIntentRevision: 2,
        reason: "admitted-work" as const,
    };

    it("parses webhook-delivery and reply-handoff wake targets strictly", () => {
        expect(ManagedWakeTargetV1Schema.parse({
            ...base,
            origin: { kind: "webhook-delivery", deliveryId: "del-1", endpointId: "ep-1" },
        }).origin).toEqual({ kind: "webhook-delivery", deliveryId: "del-1", endpointId: "ep-1" });

        expect(ManagedWakeTargetV1Schema.parse({
            ...base,
            origin: { kind: "reply-handoff", runId: "run-1", handoffId: "ho-1", revision: 4 },
        }).origin).toEqual({ kind: "reply-handoff", runId: "run-1", handoffId: "ho-1", revision: 4 });
    });

    it("honors wakeOnAcceptedMessage for webhook-delivery and reply-handoff origins", () => {
        expect(hasManagedWakeAuthority("use", true, "webhook-delivery")).toBe(true);
        expect(hasManagedWakeAuthority("use", false, "webhook-delivery")).toBe(false);
        expect(hasManagedWakeAuthority("manage", false, "webhook-delivery")).toBe(true);

        expect(hasManagedWakeAuthority("use", true, "reply-handoff")).toBe(true);
        expect(hasManagedWakeAuthority("use", false, "reply-handoff")).toBe(false);
        expect(hasManagedWakeAuthority("manage", false, "reply-handoff")).toBe(true);
    });
});

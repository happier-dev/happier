import { describe, expect, it } from "vitest";
import type { ActionId } from "@happier-dev/protocol/actions/actionIds";

import { resolveHomeAccountRead } from "./executeHomeAccountRead";

describe("resolveHomeAccountRead", () => {
    it("registers account-placed deployment header/page reads with account content custody", () => {
        const expectedDeploymentReads: readonly ActionId[] = [
            "deployments.environments.list",
            "deployments.environments.get",
            "deployments.receipts.get",
            "deployments.receipts.list",
            "deployments.domains.get",
            "deployments.domains.list",
            "deployments.domains.page",
            "deployments.data.page",
        ];
        for (const actionId of expectedDeploymentReads) {
            const port = resolveHomeAccountRead(actionId);
            expect(port, actionId).toBeDefined();
            expect(port?.content, actionId).toBe("account");
            expect(typeof port?.execute, actionId).toBe("function");
        }
    });
});

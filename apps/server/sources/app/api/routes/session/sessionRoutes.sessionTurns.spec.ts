import { beforeEach, describe, expect, it } from "vitest";

import {
    applySessionTurnMutation,
    createSessionRouteTestBuilder,
    emitUpdate,
    resetSessionRouteMocks,
} from "./sessionRoutes.testkit";

describe("sessionRoutes session turns", () => {
    beforeEach(() => {
        resetSessionRouteMocks();
    });

    it("rejects mismatched session ids before applying the mutation", async () => {
        const route = await createSessionRouteTestBuilder("POST", "/v1/sessions/:sessionId/turns/mutations");
        const { reply, response: res } = await route.invoke({
            params: { sessionId: "s1" },
            body: {
                v: 1,
                sessionId: "s2",
                mutationId: "mutation-1",
                turnId: "turn-1",
                action: "complete",
                observedAt: 123,
            },
        });

        expect(reply.code).toHaveBeenCalledWith(400);
        expect(res).toEqual({ error: "Invalid parameters" });
        expect(applySessionTurnMutation).not.toHaveBeenCalled();
        expect(emitUpdate).not.toHaveBeenCalled();
    });
});

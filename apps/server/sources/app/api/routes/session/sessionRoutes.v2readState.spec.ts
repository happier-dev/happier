import { beforeEach, describe, expect, it } from "vitest";

import {
    applySessionReadCursorOperation,
    createSessionRouteTestBuilder,
    resetSessionRouteMocks,
} from "./sessionRoutes.testkit";

describe("sessionRoutes v2 read state", () => {
    beforeEach(() => {
        resetSessionRouteMocks();
    });

    it("maps forbidden service results to a forbidden response", async () => {
        applySessionReadCursorOperation.mockResolvedValue({ ok: false, error: "forbidden" });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/read-state");
        const { reply, response: res } = await route.invoke({
            params: { sessionId: "s1" },
            body: { state: "read" },
        });

        expect(reply.code).toHaveBeenCalledWith(403);
        expect(res).toEqual({ error: "Forbidden" });
    });
});

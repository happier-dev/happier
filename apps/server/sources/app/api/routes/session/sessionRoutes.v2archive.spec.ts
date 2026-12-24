import { beforeEach, describe, expect, it } from "vitest";

import {
    createSessionRouteTestBuilder,
    createSessionAccessProjectionRelations,
    resetSessionRouteMocks,
    sessionFindUnique,
} from "./sessionRoutes.testkit";

// Module transformation belongs to collection, outside the archive operation budget.
await import("./sessionRoutes");

describe("sessionRoutes v2 archive", () => {
    beforeEach(() => {
        resetSessionRouteMocks();
    });

    it("returns 403 when actor is not admin", async () => {
        sessionFindUnique.mockResolvedValue({ ...createSessionAccessProjectionRelations(), id: "s1", accountId: "owner", currentStorageState: "hosted", grants: [{ principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  id: "share-u1", accountId: "u1", accessLevel: "edit", canApprovePermissions: false  }],   });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/archive");
        const { reply, response: res } = await route.invoke({ params: { sessionId: "s1" } });

        expect(reply.code).toHaveBeenCalledWith(403);
        expect(res).toEqual({ error: "Forbidden" });
    });
});

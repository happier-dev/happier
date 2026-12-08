import { expect, it, vi } from "vitest";

import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { machinesRoutes } from "./machinesRoutes";

vi.mock("@happier-dev/protocol/crypto/pqcWriterActivation", () => ({
    pqcWriterActivationEnabled: false,
}));

it("keeps automatic Machine upgrade routes absent before coordinated activation", async () => {
    await withAuthenticatedTestApp(machinesRoutes, async app => {
        const url = "/v1/machines/incumbent/content-root-upgrade";
        expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
        expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).toBe(404);
    });
});

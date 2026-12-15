import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1,
    MachineAccessRefusalV1Schema,
} from "@happier-dev/protocol/machines/machineAccessV1";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { machinesRoutes } from "./machinesRoutes";

describe("Account default Access for eligible cloud Machines", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let app: ReturnType<typeof createAuthenticatedTestApp>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: "happier-cloud-default-access-",
            initAuth: true,
            env: { HANDY_MASTER_SECRET: "cloud-default-access-test-auth", AUTH_REQUIRED_LOGIN_PROVIDERS: "" },
        });
        app = createAuthenticatedTestApp({ authentication: "real" });
        machinesRoutes(app);
        await app.ready();
    }, 120_000);
    afterAll(async () => {
        await app?.close();
        await harness?.close();
    });

    it("refuses a new Restricted choice while preserving old defaults and the option to return to Full", async () => {
        const account = await db.account.create({ data: {} });
        const other = await db.account.create({ data: {} });
        const owner = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const terminal = await auth.createToken(account.id, undefined, { signIn: "new", kind: "terminal", authority: "account_automation" });
        const otherOwner = await auth.createToken(other.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const url = ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1;
        const get = (token: string) => app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
        const put = (token: string, cloudMachineDefaultAccess: string) => app.inject({
            method: "PUT", url, headers: { authorization: `Bearer ${token}` }, payload: { cloudMachineDefaultAccess },
        });

        const initial = await get(owner);
        expect(initial.statusCode, initial.body).toBe(200);
        expect(initial.json()).toEqual({ cloudMachineDefaultAccess: "full" });
        expect((await get(terminal)).statusCode).toBe(403);
        expect((await put(terminal, "restricted")).statusCode).toBe(403);
        expect((await put(owner, "unknown")).statusCode).toBe(400);
        const restricted = await put(owner, "restricted");
        expect(restricted.statusCode, restricted.body).toBe(403);
        expect(MachineAccessRefusalV1Schema.parse(restricted.json())).toEqual({
            kind: "refused", code: "unsupported_operation",
        });
        expect((await get(owner)).json()).toEqual({ cloudMachineDefaultAccess: "full" });

        await db.account.update({ where: { id: account.id }, data: { cloudMachineDefaultAccess: "restricted" } });
        const retained = await get(owner);
        expect(retained.statusCode, retained.body).toBe(200);
        expect(retained.json()).toEqual({ cloudMachineDefaultAccess: "restricted" });

        const restored = await put(owner, "full");
        expect(restored.statusCode, restored.body).toBe(200);
        expect(restored.json()).toEqual({ cloudMachineDefaultAccess: "full" });
        expect((await get(owner)).json()).toEqual({ cloudMachineDefaultAccess: "full" });
        expect((await get(otherOwner)).json()).toEqual({ cloudMachineDefaultAccess: "full" });
    });
});

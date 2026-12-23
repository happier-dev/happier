import Fastify, { type FastifyReply, type RouteOptions } from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it, vi } from "vitest";

import { ACCOUNT_ERASURE_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountErasure";
import { ACCOUNT_RECOVERY_ROTATION_PATH_V1 } from "@happier-dev/protocol/auth/accountRecoveryRotation";
import { ACCOUNT_PASSWORD_CHANGE_PATH_V1 } from "@happier-dev/protocol/auth/accountSecurity";
import { ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountSessions";

import type { Fastify as AppFastify } from "@/app/api/types";
import { registerSavedSecretActivityRoutes } from "@/app/account/savedSecrets/registerSavedSecretActivityRoutes";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { PRESENT_USER_REQUIRED_ERROR, requireNonMachinePresentUserSignIn } from "@/app/api/utils/requirePresentUser";
import { registerAccountEncryptionRoutes } from "../account/registerAccountEncryptionRoutes";
import { registerMachineAccessRoutes } from "../machines/machineAccessRoutes";
import { registerAccountErasureRoute } from "./registerAccountErasureRoute";
import { registerAccountSecurityRoutes } from "./registerAccountSecurityRoutes";
import { registerAccountSessionsSignOutEverywhereRoute } from "./registerAccountSessionsSignOutEverywhereRoute";

/** What an Account sign-in tied to this computer's Machine (the one a recovery-key or password login stores) may not do. */
const REFUSED_TO_MACHINE_SIGN_INS = [
    { what: "sharing Machines", url: "/v1/machines/:id/access" },
    { what: "Account security", url: ACCOUNT_PASSWORD_CHANGE_PATH_V1 },
    { what: "Account deletion", url: ACCOUNT_ERASURE_HTTP_PATH_V1 },
    { what: "signing out everywhere", url: ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1 },
    { what: "encryption changes", url: ACCOUNT_RECOVERY_ROTATION_PATH_V1 },
] as const;

function registeredRoutes(registrations: ReadonlyArray<(app: AppFastify) => void>): RouteOptions[] {
    const routes: RouteOptions[] = [];
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.addHook("onRoute", route => { routes.push(route); });
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    for (const register of registrations) register(typed);
    return routes;
}

function guardedRoutes(): RouteOptions[] {
    return registeredRoutes([registerAccountEncryptionRoutes, registerAccountErasureRoute, registerAccountSecurityRoutes,
        registerAccountSessionsSignOutEverywhereRoute, registerMachineAccessRoutes])
        .filter(route => [route.preHandler].flat().includes(requireNonMachinePresentUserSignIn));
}

describe("Account sign-ins tied to a Machine", () => {
    it("stay refused for sharing Machines, Account security, Account deletion, signing out everywhere and encryption changes", async () => {
        const guarded = guardedRoutes();
        for (const { what, url } of REFUSED_TO_MACHINE_SIGN_INS) {
            expect(guarded.some(route => route.url === url), what).toBe(true);
        }
        const answer = async (facts: Record<string, unknown>) => {
            const send = vi.fn((payload: unknown) => payload);
            const reply = { code: vi.fn(() => ({ send })) } as unknown as FastifyReply;
            const result = await requireNonMachinePresentUserSignIn(
                { authAuthority: "present_user", authTokenLegacy: false, ...facts }, reply);
            return result === undefined ? "admitted" : (result as { error: string }).error;
        };
        // Every guarded route asks this one guard: the app is admitted, a terminal and a bound Account sign-in are not.
        expect(await answer({ authTokenKind: "account", authMachineId: null })).toBe("admitted");
        expect(await answer({ authTokenKind: "account", authMachineId: "machine-1" })).toBe(PRESENT_USER_REQUIRED_ERROR);
        expect(await answer({ authTokenKind: "terminal", authMachineId: "machine-1" })).toBe(PRESENT_USER_REQUIRED_ERROR);
    });

    it("stay refused for the history of who opened a Saved Secret", async () => {
        const routes = registeredRoutes([registerSavedSecretActivityRoutes]).filter(route => route.method === "POST");
        expect(routes).toHaveLength(3);
        for (const route of routes) {
            const send = vi.fn((payload: unknown) => payload);
            const code = vi.fn(() => ({ send }));
            const request = { authTokenKind: "account", authAuthority: "present_user", authMachineId: "machine-1", body: { ref: "" } };
            await (route.handler as unknown as (request: unknown, reply: unknown) => Promise<unknown>)(request, { code, send });
            expect(code, route.url).toHaveBeenCalledWith(403);
        }
    });
});

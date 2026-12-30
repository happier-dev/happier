import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import { createApiServer } from "@/app/api/apiServer";
import { connectConnectExternalRoutes } from "@/app/api/routes/connect/connectRoutes.connectExternal";
import { createAppCloseTracker } from "@/app/api/testkit/appLifecycle";
import type { Fastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { auth } from "@/app/auth/auth";
import { registerMtlsAuthRoutes } from "@/app/auth/providers/mtls/registerMtlsAuthRoutes";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

describe("signed-in certificate mapping", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    const { trackApp, closeTrackedApps } = createAppCloseTracker();

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-signed-in-certificate-", initAuth: true });
    }, 120_000);

    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        await db.repeatKey.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.account.deleteMany();
    });
    afterAll(async () => { await harness?.close(); });

    async function setup() {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
        });
        const app = createApiServer();
        enableSchemaValidation(app);
        const typed = trackApp(app.withTypeProvider<ZodTypeProvider>() as unknown as Fastify);
        enableAuthentication(typed);
        registerMtlsAuthRoutes(typed);
        connectConnectExternalRoutes(typed);

        async function person(name: string) {
            const account = await db.account.create({ data: {
                publicKey: crypto.randomUUID(), encryptionMode: "e2ee",
            } });
            const token = await auth.createToken(account.id, undefined, {
                signIn: { none: "readiness" }, kind: "account", authority: "present_user",
            });
            const profile = {
                email: `${name}@example.test`, upn: `${name}@directory.example.test`,
                subject: null, fingerprint: null, issuer: null,
            };
            return {
                headers: { authorization: `Bearer ${token}` },
                accountId: account.id,
                profile,
                addOldLink: () => db.accountIdentity.create({ data: {
                    accountId: account.id, provider: "mtls", providerUserId: profile.upn, profile,
                } }),
            };
        }

        const alice = await person("alice");
        const bob = await person("bob");
        const oldLink = await alice.addOldLink();
        async function link(person: typeof alice, intent: "connect" | "replace") {
            const purpose = `account_identity_${intent}`;
            const proof = "account-link-initiator-proof";
            const preview = await typed.inject({
                method: "POST", url: "/v1/auth/mtls",
                headers: {
                    ...person.headers,
                    "x-happier-client-cert-upn": alice.profile.upn,
                    "x-happier-client-cert-email": alice.profile.email,
                },
                payload: { purpose, proofHash: createHash("sha256").update(proof).digest("hex") },
            });
            expect(preview.statusCode, preview.body).toBe(200);
            return typed.inject({
                method: "POST", url: "/v1/auth/mtls/claim", headers: person.headers,
                payload: { purpose, code: preview.json().pending, proof },
            });
        }
        return { typed, alice, bob, oldLink, link };
    }

    it.each(["connect", "replace"] as const)("refuses %s of an older link belonging to another Account", async (intent) => {
        const { bob, oldLink, link } = await setup();
        const bobLink = intent === "replace" ? await bob.addOldLink() : null;

        const response = await link(bob, intent);

        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: "identity-unavailable" });
        expect(await db.accountIdentity.findUnique({ where: { id: oldLink.id } })).toEqual(oldLink);
        expect(await db.accountIdentity.findMany({ where: { accountId: bob.accountId } })).toEqual(bobLink ? [bobLink] : []);
    });

    it.each(["replace", "connect"] as const)("lets the owner %s on a Home where all remaining links use the old field", async (intent) => {
        const { typed, alice, bob, link } = await setup();
        const otherLink = await bob.addOldLink();
        if (intent === "connect") {
            const disconnected = await typed.inject({
                method: "DELETE", url: "/v1/connect/external/mtls", headers: alice.headers,
            });
            expect(disconnected.statusCode, disconnected.body).toBe(200);
            expect(await db.accountIdentity.findFirst({ where: { accountId: alice.accountId } })).toBeNull();
        }

        const response = await link(alice, intent);

        expect(response.statusCode, response.body).toBe(200);
        expect(await db.accountIdentity.findFirst({ where: { accountId: alice.accountId } })).toMatchObject({
            provider: "mtls", providerUserId: alice.profile.email,
        });
        expect(await db.accountIdentity.findUnique({ where: { id: otherLink.id } })).toEqual(otherLink);
    });
});

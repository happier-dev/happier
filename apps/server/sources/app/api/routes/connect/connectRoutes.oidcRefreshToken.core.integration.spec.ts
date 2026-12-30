import { HAPPIER_CLOUD_TERMS_VERSION } from "@happier-dev/protocol/auth/hostedTermsAcceptance";
import { signExternalOAuthFinalize } from "./testkit/externalOAuthFinalizeProof";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ZodTypeProvider } from "fastify-type-provider-zod";
import tweetnacl from "tweetnacl";
import * as privacyKit from "privacy-kit";

import { db } from "@/storage/db";
import { connectRoutes } from "./connectRoutes";
import { auth } from "@/app/auth/auth";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { startOidcStubServer, type OidcStubServer } from "../../testkit/oidcStub";

const { trackApp, closeTrackedApps } = createAppCloseTracker();

import { deleteAccountFixtures } from "@/testkit/deleteAccountFixtures";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";


function createTestApp() {
    const app = Fastify({ logger: false });
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    return trackApp(typed);
}

describe("connectRoutes (OIDC) refresh token storage (integration)", () => {
    const originalFetch = globalThis.fetch;
    let harness: LightSqliteHarness;

    let oidcStub: OidcStubServer;
    let oidcIssuer: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-oidc-refresh-",
            initAuth: true,
            initEncrypt: true,
        });
        oidcStub = await startOidcStubServer({ includeRefreshToken: true });
        oidcIssuer = oidcStub.issuer;
    }, 120_000);
    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        globalThis.fetch = originalFetch;
        oidcStub.reset();
        await db.repeatKey.deleteMany();
        await db.accountIdentity.deleteMany();
        await deleteAccountFixtures();
    });

    afterAll(async () => {
        await harness.close();
        globalThis.fetch = originalFetch;
        await oidcStub.close();
    });

    it.each([
        { url: "https://home.example.test", brokerOrigin: undefined, retainsToken: true },
        { url: "https://home.example.test", brokerOrigin: "https://broker.example.test", retainsToken: true },
        { url: "https://api.happier.dev", brokerOrigin: undefined, retainsToken: false },
        { url: "https://api-alpha.happier.dev", brokerOrigin: undefined, retainsToken: false },
    ])("signs in with OIDC at $url (Broker: $brokerOrigin, retains refresh token: $retainsToken)", async ({
        url, brokerOrigin, retainsToken,
    }) => {
        harness.resetEnv({
            AUTH_SIGNUP_PROVIDERS: "okta",
            AUTH_PROVIDERS_CONFIG_JSON: JSON.stringify([
                {
                    id: "okta",
                    type: "oidc",
                    displayName: "Acme Okta",
                    issuer: oidcIssuer,
                    clientId: "oidc_client",
                    clientSecret: "oidc_secret",
                    redirectUrl: "https://api.example.test/v1/oauth/okta/callback",
                    storeRefreshToken: true,
                    scopes: "openid profile email offline_access",
                },
            ]),
            HAPPIER_WEBAPP_URL: "https://app.example.test",
            HAPPIER_CANONICAL_SERVER_URL: url,
            HAPPIER_PUBLIC_SERVER_URL: url,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: brokerOrigin ? "synthetic-broker-submit-token" : undefined,
        });

        const seed = new Uint8Array(32).fill(1);
        const kp = tweetnacl.sign.keyPair.fromSeed(seed);
        const publicKey = privacyKit.encodeBase64(new Uint8Array(kp.publicKey));

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        async function signIn() {
            const paramsRes = await app.inject({
                method: "GET",
                url: `/v1/auth/external/okta/params?publicKey=${encodeURIComponent(publicKey)}`,
            });
            expect(paramsRes.statusCode).toBe(200);
            const paramsUrl = new URL((paramsRes.json() as { url: string }).url);
            const authRes = await fetch(paramsUrl.toString(), { redirect: "manual" });
            expect(authRes.status).toBe(302);

            const callback = new URL(authRes.headers.get("location")!);
            const callbackRes = await app.inject({ method: "GET", url: `${callback.pathname}${callback.search}` });
            expect(callbackRes.statusCode).toBe(302);
            const pending = new URL(callbackRes.headers.location!).searchParams.get("pending");
            expect(pending).toBeTruthy();
            const pendingRow = await db.repeatKey.findUniqueOrThrow({ where: { key: pending! } });

            const finalizeRes = await app.inject({
                method: "POST",
                url: "/v1/auth/external/okta/finalize",
                payload: {
                    pending,
                    termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                    ...(await signExternalOAuthFinalize({ providerId: "okta", pending: pending!, signingKeyPair: kp })),
                },
            });
            expect(finalizeRes.statusCode).toBe(200);
            expect(finalizeRes.json()).toMatchObject({ success: true, token: expect.any(String) });
            const authenticated = await auth.verifyToken(finalizeRes.json().token);
            const identity = await db.accountIdentity.findFirstOrThrow({
                where: { provider: "okta" },
                select: { accountId: true, providerUserId: true, providerLogin: true, token: true },
            });
            expect(authenticated?.userId).toBe(identity.accountId);
            expect(identity.providerUserId).toBeTruthy();
            expect(identity.providerLogin).toBeTruthy();
            expect.soft(Boolean(identity.token)).toBe(retainsToken);
            expect.soft(Boolean(JSON.parse(pendingRow.value).refreshTokenEnc)).toBe(retainsToken);
            return identity.accountId;
        }

        const accountId = await signIn();
        expect(await signIn()).toBe(accountId);
        expect(await db.accountIdentity.count({ where: { provider: "okta" } })).toBe(1);

        await app.close();
    });
});

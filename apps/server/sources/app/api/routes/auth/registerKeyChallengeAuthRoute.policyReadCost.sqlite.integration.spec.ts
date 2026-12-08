import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";

import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol";

import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";

import { registerKeyChallengeAuthRoute } from "./registerKeyChallengeAuthRoute";

function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    return app.withTypeProvider<ZodTypeProvider>() as any;
}

describe("POST /v1/auth HomeGovernancePolicy read-cost contract (sqlite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-v1-policy-readcost-",
            initAuth: true,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            },
        });
    }, 120_000);

    afterEach(async () => {
        await db.homeGovernancePolicy.deleteMany({});
        harness.resetEnv({
            HAPPIER_SQL_TELEMETRY: "1",
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
            AUTH_REQUIRED_LOGIN_PROVIDERS: "",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
        });
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness.close();
    });

    it("reads HomeGovernancePolicy at most once inside provisioning (no 3x N+1) while preserving Home recommendedProvisioningMode", async () => {
        await auth.init();
        await db.homeGovernancePolicy.create({
            data: {
                id: "home",
                authenticationPolicy: {
                    v: 1,
                    permittedAccountModes: ["plain", "e2ee"],
                    recommendedProvisioningMode: "e2ee",
                },
            },
        });

        const signing = tweetnacl.sign.keyPair();
        const content = tweetnacl.box.keyPair();
        const contentPublicKey = new Uint8Array(content.publicKey);
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: new Uint8Array(signing.secretKey),
            contentPublicKey,
        });
        const challenge = new Uint8Array(32).fill(21);
        const signature = tweetnacl.sign.detached(challenge, signing.secretKey);

        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        try {
            // 1) Fresh signup (POST /v1/auth): previously ran 4 SELECTs on SQLite
            //    (requestHomeEnv + pre-tx isEffectiveHomeAuthMethodActionEnabled +
            //     in-tx resolveEffectiveHomeAuthMethodsInTx + in-tx readHomeGovernancePolicyInTx).
            //    With request-snapshot reuse + single in-tx read, SQLite runs <= 2 total
            //    (1 requestHomeEnv snapshot + 1 Serializable tx read; on PG17 the snapshot
            //     joins HomeSettings+HomeGovernancePolicy so findUnique is 3 -> 1).
            const { result: signupRes, summary: signupSql } = await captureSqlTelemetry(() =>
                app.inject({
                    method: "POST",
                    url: "/v1/auth",
                    payload: {
                        publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)),
                        challenge: privacyKit.encodeBase64(challenge),
                        signature: privacyKit.encodeBase64(new Uint8Array(signature)),
                        contentPublicKey: privacyKit.encodeBase64(contentPublicKey),
                        contentPublicKeySig: privacyKit.encodeBase64(contentPublicKeySig),
                    },
                }),
            );
            expect(signupRes.statusCode, signupRes.body).toBe(200);
            expect(signupRes.json()).toMatchObject({ success: true, token: expect.any(String) });

            const persisted = await db.account.findUnique({
                where: { publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)) },
                select: { encryptionMode: true },
            });
            expect(persisted?.encryptionMode).toBe("e2ee");

            expect(signupSql).toBeDefined();
            const signupDiag = `sql=${signupSql!.sqlCount} orm=${signupSql!.ormCount} tx=${signupSql!.txCount} fp=${JSON.stringify(signupSql!.sqlFingerprints)}`;
            const signupGovernanceSelects = (signupSql!.sqlFingerprints ?? [])
                .filter((fp) => fp.verb === "SELECT" && fp.table === "HomeGovernancePolicy")
                .reduce((total, fp) => total + fp.count, 0);
            expect(signupGovernanceSelects, signupDiag).toBeLessThanOrEqual(2);

            // 2) Existing-account login (POST /v1/auth): also bounded to <= 2 SELECTs on SQLite
            //    (1 requestHomeEnv snapshot + 1 in-tx login policy check).
            const { result: loginRes, summary: loginSql } = await captureSqlTelemetry(() =>
                app.inject({
                    method: "POST",
                    url: "/v1/auth",
                    payload: {
                        publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)),
                        challenge: privacyKit.encodeBase64(challenge),
                        signature: privacyKit.encodeBase64(new Uint8Array(signature)),
                        contentPublicKey: privacyKit.encodeBase64(contentPublicKey),
                        contentPublicKeySig: privacyKit.encodeBase64(contentPublicKeySig),
                    },
                }),
            );
            expect(loginRes.statusCode, loginRes.body).toBe(200);
            expect(loginRes.json()).toMatchObject({ success: true, token: expect.any(String) });
            expect(loginSql).toBeDefined();
            const loginDiag = `sql=${loginSql!.sqlCount} orm=${loginSql!.ormCount} tx=${loginSql!.txCount} fp=${JSON.stringify(loginSql!.sqlFingerprints)}`;
            const loginGovernanceSelects = (loginSql!.sqlFingerprints ?? [])
                .filter((fp) => fp.verb === "SELECT" && fp.table === "HomeGovernancePolicy")
                .reduce((total, fp) => total + fp.count, 0);
            expect(loginGovernanceSelects, loginDiag).toBeLessThanOrEqual(2);
        } finally {
            await app.close();
        }
    });
});

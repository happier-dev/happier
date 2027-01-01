import { createHash } from "node:crypto";
import Fastify from "fastify";
import { createReleasedTokenGenerator } from "../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit";
import { createTestIssuerKey } from "./accountDirectorySigner.testkit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ZodTypeProvider } from "fastify-type-provider-zod";

import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { registerHomeLoginApprovalRoutes } from "@/app/api/routes/auth/homeApprovalGate";
import { auth } from "@/app/auth/auth";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { registerAccountDirectoryLinkRoutes } from "./accountDirectoryRoutes";
import { AccountDirectoryLinkPutResponseV1Schema, AccountDirectoryRouteErrorResponseV1Schema } from "./accountDirectorySchemas";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

const ISSUER_SERVER_IDENTITY_ID = "srv_account_service_trust_routes";

function createTestApp(): AppFastify {
    const app = Fastify({ logger: false });
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    registerAccountDirectoryLinkRoutes(typed);
    registerHomeLoginApprovalRoutes(typed);
    return typed;
}

function linkBody() {
    const publicKey = createTestIssuerKey(17).publicKey;
    return {
        v: 1 as const,
        issuerServerIdentityId: ISSUER_SERVER_IDENTITY_ID,
        issuerSubjectId: "account-service-subject-1",
        issuerSigningKeyId: createHash("sha256").update(publicKey).digest("hex"),
        issuerSigningPublicKeyBase64Url: Buffer.from(publicKey).toString("base64url"),
        relink: false,
    };
}

async function createPendingApproval(accountId: string, suffix: string) {
    return db.authPairingSession.create({
        data: {
            accountId,
            secretHash: `route-trust-secret-${suffix}`,
            requestedPublicKey: Buffer.alloc(32, suffix === "approve" ? 1 : suffix === "reject" ? 2 : 3).toString("base64"),
            requestedBindingProof: `route-trust-binding-proof-${suffix}`,
            requestedDeviceLabel: null,
            requestedAt: new Date(),
            expiresAt: new Date(Date.now() + 120_000),
            flow: "account_assertion",
            requesterIssuerServerIdentityId: ISSUER_SERVER_IDENTITY_ID,
            requesterIssuerSubjectId: `route-trust-subject-${suffix}`,
            approvalStatus: "pending",
        },
    });
}

describe("Account Directory Home trust route admission (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-directory-trust-routes-",
            initAuth: true,
            env: { HAPPIER_API_RATE_LIMITS_ENABLED: "0" },
        });
    }, 120_000);

    afterEach(async () => {
        await db.authPairingSession.deleteMany();
        await db.accountDirectoryLink.deleteMany();
        await db.accountApiToken.deleteMany();
        await db.account.deleteMany();
        harness.resetEnv({ HAPPIER_API_RATE_LIMITS_ENABLED: "0" });
    });

    afterAll(async () => {
        await harness.close();
    });

    it("denies Directory and PAT credentials on every Home trust route and a CLI login on device approvals", async () => {
        const account = await db.account.create({
            data: { publicKey: "account-directory-trust-route-denials" },
            select: { id: true },
        });
        const credentials = [
            await auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
                kind: "account_directory",
                authority: "present_user",
            }),
            (await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "trust-route PAT") })).token,
        ];
        const pending = await createPendingApproval(account.id, "denied");
        const body = linkBody();
        await db.accountDirectoryLink.create({
            data: {
                accountId: account.id,
                issuerServerIdentityId: ISSUER_SERVER_IDENTITY_ID,
                issuerSubjectId: body.issuerSubjectId,
                issuerSigningKeyId: body.issuerSigningKeyId,
                issuerSigningPublicKey: Buffer.from(body.issuerSigningPublicKeyBase64Url, "base64url"),
            },
        });

        const app = createTestApp();
        await app.ready();
        try {
            for (const [index, token] of credentials.entries()) {
                const headers = { authorization: `Bearer ${token}` };
                const responses = await Promise.all([
                    app.inject({
                        method: "PUT",
                        url: `/v1/account/directory-links/${ISSUER_SERVER_IDENTITY_ID}`,
                        headers,
                        payload: body,
                    }),
                    app.inject({
                        method: "DELETE",
                        url: `/v1/account/directory-links/${ISSUER_SERVER_IDENTITY_ID}`,
                        headers,
                        payload: { v: 1 },
                    }),
                    app.inject({
                        method: "GET",
                        url: "/v1/auth/home-login/approvals",
                        headers,
                    }),
                    app.inject({
                        method: "POST",
                        url: `/v1/auth/home-login/approvals/${pending.id}/decision`,
                        headers,
                        payload: { decision: index % 2 === 0 ? "approve" : "reject" },
                    }),
                ]);
                expect(responses.map((response) => response.statusCode)).toEqual([403, 403, 403, 403]);
                expect(responses.map((response) => response.json())).toEqual(
                    Array.from({ length: 4 }, () => ({ error: "present_user_required" })));
                expect((await db.authPairingSession.findUniqueOrThrow({ where: { id: pending.id } })).approvalStatus).toBe("pending");
                await expect(db.accountDirectoryLink.count({
                    where: { accountId: account.id, issuerServerIdentityId: ISSUER_SERVER_IDENTITY_ID },
                })).resolves.toBe(1);
            }
            // A CLI login is the person's own (owner ruling 12-15): it manages links, but never decides a device approval.
            const terminal = { authorization: `Bearer ${await auth.createToken(account.id, { session: "trust-route-terminal" },
                { signIn: { none: "readiness" }, kind: "terminal", authority: "account_automation" })}` };
            const link = `/v1/account/directory-links/${ISSUER_SERVER_IDENTITY_ID}`;
            for (const [method, url, payload, statusCode] of [
                ["PUT", link, body, 200],
                ["DELETE", link, { v: 1 }, 200],
                ["GET", "/v1/auth/home-login/approvals", undefined, 403],
                ["POST", `/v1/auth/home-login/approvals/${pending.id}/decision`, { decision: "approve" }, 403],
            ] as const) {
                const response = await app.inject({ method, url, headers: terminal, ...(payload ? { payload } : {}) });
                expect(response.statusCode, `${method} ${url}`).toBe(statusCode);
            }
            expect((await db.authPairingSession.findUniqueOrThrow({ where: { id: pending.id } })).approvalStatus).toBe("pending");
        } finally {
            await app.close();
        }
    });

    it.each(["local issuer", "separate issuer"] as const)("enforces Account link ownership for a %s", async (issuer) => {
        const [owner, other] = await Promise.all(["link-owner", "link-other"].map(async publicKey => {
            const account = await db.account.create({ data: { publicKey }, select: { id: true } });
            const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
            });
            return { id: account.id, headers: { authorization: `Bearer ${token}` } };
        }));
        const issuerServerIdentityId = issuer === "local issuer"
            ? await getOrCreateServerIdentityId()
            : ISSUER_SERVER_IDENTITY_ID;
        const { relink: _relink, ...body } = linkBody();
        const payload = { ...body, issuerServerIdentityId, issuerSubjectId: owner.id };
        const url = `/v1/account/directory-links/${issuerServerIdentityId}`;
        const app = createTestApp();
        try {
            const linked = await app.inject({ method: "PUT", url, headers: owner.headers, payload });
            expect(linked.statusCode).toBe(200);
            expect(AccountDirectoryLinkPutResponseV1Schema.parse(linked.json())).toEqual(payload);

            const otherLink = await app.inject({ method: "PUT", url, headers: other.headers, payload });
            expect(otherLink.statusCode).toBe(400);
            expect(AccountDirectoryRouteErrorResponseV1Schema.parse(otherLink.json())).toEqual({
                error: "invalid_request",
            });
        } finally {
            await app.close();
        }
    });

    it("returns only the authenticated Home Account's link to the requested issuer", async () => {
        const [owner, other] = await Promise.all(["link-reader", "other-link-reader"].map(publicKey =>
            db.account.create({ data: { publicKey }, select: { id: true } })));
        const ownerToken = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
            kind: "account", authority: "present_user",
        });
        const otherToken = await auth.createToken(other.id, undefined, { signIn: { none: "readiness" },
            kind: "account", authority: "present_user",
        });
        const body = linkBody();
        await db.accountDirectoryLink.create({
            data: {
                accountId: owner.id,
                issuerServerIdentityId: body.issuerServerIdentityId,
                issuerSubjectId: body.issuerSubjectId,
                issuerSigningKeyId: body.issuerSigningKeyId,
                issuerSigningPublicKey: Buffer.from(body.issuerSigningPublicKeyBase64Url, "base64url"),
            },
        });
        const app = createTestApp();
        await app.ready();
        const url = `/v1/account/directory-links/${ISSUER_SERVER_IDENTITY_ID}`;
        const ownerHeaders = { authorization: `Bearer ${ownerToken}` };
        try {
            const linked = await app.inject({ method: "GET", url, headers: ownerHeaders });
            expect(linked.statusCode).toBe(200);
            expect(linked.json()).toEqual({ v: 1, issuerSubjectId: body.issuerSubjectId });

            const foreign = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${otherToken}` } });
            expect(foreign.statusCode).toBe(404);
            expect(foreign.json()).toEqual({ error: "directory_link_not_found" });

            const anonymous = await app.inject({ method: "GET", url });
            expect(anonymous.statusCode).toBe(401);
            expect(anonymous.json()).toEqual({ error: "invalid_token" });
        } finally {
            await app.close();
        }
    });

    it("lets a current or legacy Home credential manage links and only a current one see and decide device approvals", async () => {
        const account = await db.account.create({
            data: { publicKey: "account-directory-trust-route-current" },
            select: { id: true },
        });
        const currentToken = await auth.createToken(account.id, undefined, { signIn: "new",
            kind: "account",
            authority: "present_user",
        });
        const legacyGenerator = await createReleasedTokenGenerator({
            service: "handy",
            seed: process.env.HANDY_MASTER_SECRET!,
        });
        const legacyToken = await legacyGenerator.new({
            user: account.id,
            extras: { tokenEpoch: 0 },
        });
        const body = linkBody();
        const approve = await createPendingApproval(account.id, "approve");
        const reject = await createPendingApproval(account.id, "reject");
        const app = createTestApp();
        await app.ready();
        try {
            // The App exchanges a stored 0.2 credential for a sign-in, so the legacy form never approves a device.
            for (const [token, statusCode] of [[currentToken, 200], [legacyToken, 403]] as const) {
                const response = await app.inject({
                    method: "GET",
                    url: "/v1/auth/home-login/approvals",
                    headers: { authorization: `Bearer ${token}` },
                });
                expect(response.statusCode).toBe(statusCode);
            }

            const put = await app.inject({
                method: "PUT",
                url: `/v1/account/directory-links/${ISSUER_SERVER_IDENTITY_ID}`,
                headers: { authorization: `Bearer ${currentToken}` },
                payload: body,
            });
            expect(put.statusCode).toBe(200);

            const decideApproval = (token: string) => app.inject({
                method: "POST",
                url: `/v1/auth/home-login/approvals/${approve.id}/decision`,
                headers: { authorization: `Bearer ${token}` },
                payload: { decision: "approve" },
            });
            const legacyResponse = await decideApproval(legacyToken);
            expect(legacyResponse.statusCode).toBe(403);
            expect(legacyResponse.json()).toEqual({ error: "present_user_required" });
            const approveResponse = await decideApproval(currentToken);
            expect(approveResponse.statusCode).toBe(200);
            expect(approveResponse.json()).toEqual({ status: "approved" });

            const rejectResponse = await app.inject({
                method: "POST",
                url: `/v1/auth/home-login/approvals/${reject.id}/decision`,
                headers: { authorization: `Bearer ${currentToken}` },
                payload: { decision: "reject" },
            });
            expect(rejectResponse.statusCode).toBe(200);
            expect(rejectResponse.json()).toEqual({ status: "rejected" });

            const remove = await app.inject({
                method: "DELETE",
                url: `/v1/account/directory-links/${ISSUER_SERVER_IDENTITY_ID}`,
                headers: { authorization: `Bearer ${legacyToken}` },
                payload: { v: 1 },
            });
            expect(remove.statusCode).toBe(200);
            await expect(db.accountDirectoryLink.count({ where: { accountId: account.id } })).resolves.toBe(0);
        } finally {
            await app.close();
        }
    });
});

import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import type { Fastify } from "@/app/api/types";
import { registerSupporterRoutes } from "@/app/billing/registerSupporterRoutes";
import { transferSupporterRecordInTx } from "@/app/billing/supporterRecords";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { createWalletTestCertificates, readWalletTestZip } from "./walletTestCertificates";

const applePath = "/v1/supporter/wallet/apple.pkpass";
const googlePath = "/v1/supporter/wallet/google";
const since = new Date("2026-11-29T00:00:00Z");
const accountHeaders = (id: string) => ({ "x-test-user-id": id });

describe("Supporter and Contributor Wallet passes", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-wallet-", initAuth: false, initEncrypt: false, initFiles: false,
            env: { HAPPIER_FEATURE_SUPPORTER__ENABLED: "true" },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function withRoutes(env: NodeJS.ProcessEnv, run: (app: Fastify) => Promise<void>) {
        for (const key of [
            "APPLE_WALLET_PASS_TYPE_ID", "APPLE_WALLET_TEAM_ID", "APPLE_WALLET_SIGNER_CERT_PEM",
            "APPLE_WALLET_SIGNER_KEY_PEM", "APPLE_WALLET_WWDR_CERT_PEM",
            "GOOGLE_WALLET_ISSUER_ID", "GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL", "GOOGLE_WALLET_PRIVATE_KEY_PEM",
        ]) {
            vi.stubEnv(key, env[key]);
        }
        vi.stubEnv("HAPPIER_FEATURE_SUPPORTER__ENABLED", env.HAPPIER_FEATURE_SUPPORTER__ENABLED ?? "true");
        try {
            await withAuthenticatedTestApp((app) => {
                registerSupporterRoutes(app, { billingConfigured: false });
                registerAccountPlanRoute(app);
            }, run);
        } finally {
            vi.unstubAllEnvs();
        }
    }

    it("hides both providers without credentials and refuses unauthenticated or unconfigured exports", async () => {
        const { id } = await db.account.create({ data: { publicKey: randomUUID() } });
        const headers = accountHeaders(id);
        await withRoutes({}, async (app) => {
            const plan = await app.inject({ url: "/v1/account/plan", headers });
            expect(plan.statusCode).toBe(200);
            expect(plan.json().walletAvailable).toEqual({ apple: false, google: false });
            for (const options of [{ url: applePath }, { method: "POST" as const, url: googlePath, payload: {} }]) {
                expect((await app.inject(options)).statusCode).toBe(401);
                const response = await app.inject({ ...options, headers });
                expect(response.statusCode).toBe(503);
                expect(response.json()).toEqual({ error: "wallet_unavailable" });
            }
        });
    });

    it("exports a detached CMS-signed ZIP for the requested card and defaults to the card the account holds", async () => {
        const directory = mkdtempSync(join(tmpdir(), "happier-wallet-cert-"));
        try {
            const { config } = createWalletTestCertificates(directory);
            const { id } = await db.account.create({ data: { publicKey: randomUUID(), firstName: "Ada", lastName: "Lovelace" } });
            await db.contributorRecord.create({ data: { accountId: id, number: 1, createdAt: since } });
            const headers = accountHeaders(id);
            await withRoutes({
                APPLE_WALLET_PASS_TYPE_ID: config.passTypeId, APPLE_WALLET_TEAM_ID: config.teamId,
                APPLE_WALLET_SIGNER_CERT_PEM: config.signerCert, APPLE_WALLET_SIGNER_KEY_PEM: config.signerKey,
                APPLE_WALLET_WWDR_CERT_PEM: config.wwdrCert,
            }, async (app) => {
                const plan = await app.inject({ url: "/v1/account/plan", headers });
                expect(plan.statusCode).toBe(200);
                expect(plan.json().walletAvailable).toEqual({ apple: true, google: false });
                const missing = await app.inject({ url: applePath + "?card=supporter", headers });
                expect(missing.statusCode).toBe(404);
                expect(missing.json()).toEqual({ error: "pass_not_found" });
                async function verifyPass(card: "supporter" | "contributor", qr: string) {
                    const response = await app.inject({ url: applePath, headers });
                    expect(response.statusCode).toBe(200);
                    expect(response.headers["content-type"]).toBe("application/vnd.apple.pkpass");
                    expect(response.headers["content-disposition"]).toBe(`attachment; filename="happier-${card}-0001.pkpass"`);
                    expect(response.headers["cache-control"]).toBe("no-store");
                    const files = await readWalletTestZip(response.rawPayload);
                    expect(JSON.parse(Buffer.from(files["pass.json"]!).toString())).toMatchObject({
                        serialNumber: `${card}-0001`,
                        generic: { primaryFields: [{ value: "Ada Lovelace" }] },
                        barcodes: [{ message: qr }],
                    });
                }
                await verifyPass("contributor", "https://happier.dev/contributors");
                await db.supporterRecord.create({
                    data: { accountId: id, code: "19e6a52ee28c4a889743340a79dd223a", number: 1, kind: "supporter_once", grantedAt: since },
                });
                await verifyPass("supporter", "https://happier.dev/s/0001");

                vi.stubEnv("PATH", directory);
                const noOpenSsl = await app.inject({ url: applePath, headers });
                expect(noOpenSsl.statusCode).toBe(503);
                expect(noOpenSsl.json()).toEqual({ error: "wallet_unavailable" });
            });
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it("exports Google Wallet objects for each grant and keeps their IDs scoped to the current holder", async () => {
        const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        const { id } = await db.account.create({ data: { publicKey: randomUUID(), username: "ada" } });
        await db.supporterRecord.create({
            data: { accountId: id, code: "e0b04bca36a84abc967827ede70a939f", number: 2, kind: "supporter_once", grantedAt: since },
        });
        await db.contributorRecord.create({ data: { accountId: id, number: 2, createdAt: since } });
        const email = "wallet@happier.example";
        await withRoutes({
            GOOGLE_WALLET_ISSUER_ID: "123456", GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: email,
            GOOGLE_WALLET_PRIVATE_KEY_PEM: privateKey.export({ type: "pkcs8", format: "pem" }).toString().replaceAll("\n", "\\n"),
        }, async (app) => {
            const headers = accountHeaders(id);
            const plan = await app.inject({ url: "/v1/account/plan", headers });
            expect(plan.statusCode).toBe(200);
            expect(plan.json().walletAvailable).toEqual({ apple: false, google: true });
            const outsider = await db.account.create({ data: { publicKey: randomUUID() } });
            const stolen = await app.inject({
                method: "POST", url: googlePath, headers: accountHeaders(outsider.id),
                payload: { card: "contributor", accountId: id },
            });
            expect(stolen.statusCode).toBe(404);
            expect(stolen.json()).toEqual({ error: "pass_not_found" });
            async function verifySave(
                payload: { card?: "supporter" | "contributor" } | undefined,
                card: string,
                qr: string,
                holder = { id, name: "ada" },
            ) {
                const response = await app.inject({ method: "POST", url: googlePath, headers: accountHeaders(holder.id), payload });
                expect(response.statusCode).toBe(200);
                expect(response.headers["cache-control"]).toBe("no-store");
                const { saveUrl } = response.json<{ saveUrl: string }>();
                const prefix = "https://pay.google.com/gp/v/save/";
                expect(saveUrl.startsWith(prefix)).toBe(true);
                const claims = saveUrl.slice(prefix.length).split(".")[1];
                const jwt = JSON.parse(Buffer.from(claims, "base64url").toString());
                expect(jwt.payload.genericObjects).toMatchObject([{
                    id: expect.stringMatching(/^123456\.[\w-]+$/),
                    header: { defaultValue: { value: `${card.toUpperCase()} NO. 0002` } },
                    subheader: { defaultValue: { value: holder.name } },
                    barcode: { value: qr },
                }]);
                return jwt.payload.genericObjects[0].id as string;
            }
            await verifySave({ card: "contributor" }, "contributor", "https://happier.dev/contributors");
            const qr = "https://happier.dev/s/0002";
            const original = await verifySave({}, "supporter", qr);
            expect(await verifySave({ card: "supporter" }, "supporter", qr)).toBe(original);
            const next = await db.account.create({ data: { publicKey: randomUUID(), firstName: "Grace" } });
            expect(await inTx((tx) => transferSupporterRecordInTx(tx, id, next.id))).toBe(true);
            expect(await verifySave({}, "supporter", qr, { id: next.id, name: "Grace" })).not.toBe(original);
            const previousHolder = await app.inject({ method: "POST", url: googlePath, headers, payload: { card: "supporter" } });
            expect(previousHolder.statusCode).toBe(404);
            await db.supporterRecord.update({ where: { accountId: next.id }, data: { revokedAt: new Date() } });
            const missing = await app.inject({ method: "POST", url: googlePath, headers: accountHeaders(next.id), payload: { card: "supporter" } });
            expect(missing.statusCode).toBe(404);
            expect(missing.json()).toEqual({ error: "pass_not_found" });
            await verifySave(undefined, "contributor", "https://happier.dev/contributors");
        });
    });
});

import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { issueNativeAuthOneTimeOperationInTx } from "@/app/auth/email/nativeAuthOneTimeOperations";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { authRoutes } from "./authRoutes";
import { featuresRoutes } from "../features/featuresRoutes";
import { machinesRoutes } from "../machines/machinesRoutes";
import { registerAccountEncryptionRoutes } from "../account/registerAccountEncryptionRoutes";
import { registerAccountProfileRoute } from "../account/registerAccountProfileRoute";
import { terminateProcessTreeByPid } from "../../../../../../../packages/tests/src/testkit/process/processTree";

describe("auth email provision from the real CLI against the real Home", () => {
    let harness: LightSqliteHarness;
    const requests: Array<{ path: string; status: number }> = [];
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-cli-provision-", initAuth: true, initEncrypt: true, env: {
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "true",
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: "true",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            AUTH_REQUIRED_LOGIN_PROVIDERS: "",
            HAPPIER_SERVER_IDENTITY_ID: "srv_cli_provision",
        } });
        enableSchemaValidation(app);
        app.addHook("onResponse", async (request, reply) => { requests.push({ path: request.url.split("?")[0]!, status: reply.statusCode }); });
        enableAuthentication(app);
        authRoutes(app, {
            authEmailDelivery: { isReady: async () => true, deliver: async () => ({ status: "sent" }) },
            isEmailDeliveryReady: () => true,
            resolveApplicationLinkTarget: async () => ({ applicationOrigin: "https://app.example.test", homeTarget: "opaque-home-target", serverId: "home" }),
        });
        machinesRoutes(app); registerAccountEncryptionRoutes(app); registerAccountProfileRoute(app); featuresRoutes(app);
        await app.listen({ host: "127.0.0.1", port: 0 });
    }, 120_000);
    afterAll(async () => { await app.close(); if (harness) await harness.close(); });

    it.each(["e2ee", "plain"] as const)("creates the Account and registers the computer in %s mode", async mode => {
        const address = app.server.address();
        if (!address || typeof address === "string") throw new Error("missing test listener");
        const endpoint = `http://127.0.0.1:${address.port}`;
        process.env.HAPPIER_CANONICAL_SERVER_URL = endpoint;
        process.env.HAPPIER_PUBLIC_SERVER_URL = endpoint;
        const email = `${mode}@example.test`;
        const proof = await inTx(tx => issueNativeAuthOneTimeOperationInTx(tx, {
            v: 1, purpose: "verify_native_email", normalizedEmail: email, consumer: { kind: "fresh_account", continuationId: null },
        }));
        const root = fileURLToPath(new URL("../../../../../../../", import.meta.url));
        requests.length = 0;
        const runCli = (home: string, ...args: string[]) => new Promise<string>((resolveOutput, reject) => {
            const child = spawn(process.execPath, ["--conditions=happier-source", "--import", "tsx", resolve(root, "apps/cli/src/index.ts"),
                ...args, "--json"], {
                cwd: resolve(root, "apps/cli"), stdio: ["ignore", "pipe", "ignore"],
                env: { ...process.env, DATABASE_URL: undefined, DATABASE_URL_DIRECT: undefined,
                    HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: endpoint,
                    TSX_TSCONFIG_PATH: resolve(root, "apps/cli/tsconfig.json") },
            });
            onTestFinished(async () => { if (child.exitCode === null && child.pid) await terminateProcessTreeByPid(child.pid); });
            const stdout: Buffer[] = [];
            child.stdout.on("data", chunk => stdout.push(Buffer.from(chunk)));
            child.on("error", reject);
            child.on("close", () => resolveOutput(Buffer.concat(stdout).toString("utf8")));
        });
        const password = "correct password with spaces";
        const output = await runCli(join(harness.baseDir, `cli-${mode}`), "auth", "email", "provision", "--email", email, "--mode", mode,
            "--password", password, `--verification-token=${proof.rawBearer}`);
        const result = JSON.parse(output.split("\n").find(line => line.startsWith("{")) ?? "null");
        expect(result, JSON.stringify({ result, requests })).toMatchObject({ ok: true, kind: "auth_email_provision", data: { accountMode: mode } });
        const account = await db.account.findUniqueOrThrow({ where: { id: result.data.accountId } });
        expect(account.encryptionMode).toBe(mode);
        if (mode === "e2ee") {
            expect(account.contentPublicKey?.length).toBe(32);
            expect(account.contentPublicKeySig?.length).toBe(64);
        }
        expect(await db.machine.findUnique({ where: { id: result.data.machineId } })).toMatchObject({ accountId: account.id });

        // The same person signs in on a second computer; its next command leaves a sign-in that renews itself.
        const second = join(harness.baseDir, `cli-${mode}-second`);
        const login = await runCli(second, "auth", "email", "login", "--email", email, "--password", password);
        expect(login, JSON.stringify(requests)).toContain('"ok":true');
        await runCli(second, "session", "list");
        const saved = (await readdir(second, { recursive: true })).filter(path => path.endsWith("access.key"));
        expect(saved).toHaveLength(1);
        const stored = JSON.parse(await readFile(join(second, saved[0]!), "utf8"));
        expect(Object.keys(stored).filter(key => key === "refreshCredential" || key === "secret").sort(), JSON.stringify(requests))
            .toEqual(mode === "e2ee" ? ["refreshCredential", "secret"] : ["refreshCredential"]);
    }, 240_000);
});

import Fastify from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol";
import { ApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { createActionExecutor, normalizeActionsSettingsV1, prepareExternalActionResponseEnvelopeV1 } from "@happier-dev/protocol/actions";

import type { Fastify as AppFastify } from "@/app/api/types";
import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import { findOwnOnlineExternalActionMachineId } from "@/app/machines/machineStateGuards";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";

import { admitHeadlessAction } from "../actions/headlessActionAdmission";
import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";
import { remoteMcpTestRequest } from "./remoteMcpTestWire";

const CLIENT_ID = "https://claude.ai/oauth/mcp/client-metadata.json";
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

function isAccountSelectSql(sql: string): boolean {
    return /^\s*SELECT\b(?:(?!\bFROM\b)[\s\S])*\bFROM\s+(?:["`]?main["`]?\.)?["`]?Account["`]?(?=[\s,;.)]|$)/i.test(sql);
}

function selectsUnconditionalAccountSettings(sql: string): boolean {
    if (!isAccountSelectSql(sql)) return false;
    if (!/(?:^|[^\w])["`]?settings["`]?(?=[\s,;.)]|$)/i.test(sql)) return false;
    return !/CASE\s+WHEN\s+[\s\S]*?["`]?encryptionMode["`]?\s*=\s*'plain'\s+THEN\s+[\s\S]*?["`]?settings["`]?/i.test(sql);
}

function isMachineSelectSql(sql: string): boolean {
    return /^\s*SELECT\b(?:(?!\bFROM\b)[\s\S])*\bFROM\s+(?:["`]?main["`]?\.)?["`]?Machine["`]?(?=[\s,;.)]|$)/i.test(sql);
}

function filtersMachineIdsInSql(sql: string): boolean {
    return isMachineSelectSql(sql)
        && /\bWHERE\b[\s\S]*?(?:^|[^\w"`])(?:["`]?main["`]?\.)?(?:["`]?Machine["`]?\.)?["`]?id["`]?\s+(?:IN\s*\(|=\s*(?:\?|\$\d+))/i.test(sql);
}

describe("Remote MCP & headless admission SQL cost contracts (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    let activeSqlLog: string[] | null = null;

    async function captureSql<T>(fn: () => Promise<T>): Promise<Readonly<{ result: T; statements: readonly string[] }>> {
        const statements: string[] = [];
        activeSqlLog = statements;
        try {
            const result = await fn();
            return { result, statements };
        } finally {
            activeSqlLog = null;
        }
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-remote-mcp-sql-cost-",
            initAuth: true,
            initEncrypt: true,
            onSqliteStatementAttempt: (sql) => {
                activeSqlLog?.push(sql);
            },
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
                HAPPIER_SERVER_IDENTITY_ID: "srv_mcp_sql_cost_test",
                HAPPIER_PUBLIC_SERVER_URL: "https://home.happier.example",
            },
        });
    }, 120_000);

    afterEach(async () => {
        activeSqlLog = null;
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "https://home.happier.example" });
        await harness.resetDbTables([
            () => db.artifact.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.accountApiToken.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    function createMcpTestApp(dispatch: ExternalActionDaemonDispatcher): AppFastify {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
        enableAuthentication(typed);
        registerRemoteMcpRoutes(typed, {
            dispatch,
            oauth: {
                fetchClientMetadata: async () => ({
                    client_id: CLIENT_ID,
                    client_name: "Claude.ai",
                    redirect_uris: [REDIRECT_URI],
                    grant_types: ["authorization_code"],
                    response_types: ["code"],
                    token_endpoint_auth_method: "none",
                }),
            },
        });
        return typed;
    }

    async function mintOAuthToken(
        app: AppFastify,
        accountId: string,
        grant: ReturnType<typeof ApiTokenGrantV1Schema.parse>,
        encryptedContent?: "via_home",
    ): Promise<string> {
        const bearer = await auth.createToken(accountId, undefined, {
            kind: "account",
            authority: "present_user",
            signIn: "new",
        });
        const verifier = "mcp-sql-cost-pkce-verifier-1216-abcdefghijklmnopqrstuvwxyz";
        const authorization = await app.inject({
            method: "POST",
            url: "/oauth/mcp/authorize",
            headers: { authorization: `Bearer ${bearer}` },
            payload: {
                decision: "approve",
                response_type: "code",
                client_id: CLIENT_ID,
                redirect_uri: REDIRECT_URI,
                code_challenge: createHash("sha256").update(verifier).digest("base64url"),
                code_challenge_method: "S256",
                scope: "mcp:tools",
                resource: "https://home.happier.example/mcp",
                grant,
                ...(encryptedContent
                    ? {
                        encrypted_content: encryptedContent,
                        encrypted_content_proof: "p".repeat(43),
                        token_id: randomUUID(),
                    }
                    : {}),
            },
        });
        expect(authorization.statusCode, authorization.body).toBe(200);
        const token = await app.inject({
            method: "POST",
            url: "/oauth/mcp/token",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            payload: new URLSearchParams({
                grant_type: "authorization_code",
                code: authorization.json().code,
                redirect_uri: REDIRECT_URI,
                client_id: CLIENT_ID,
                code_verifier: verifier,
                resource: "https://home.happier.example/mcp",
            }).toString(),
        });
        expect(token.statusCode, token.body).toBe(200);
        return token.json().access_token as string;
    }

    it("reads Account once with conditional plain-only settings projection and SQL-filters granted Machines on consented E2EE remote MCP calls", async () => {
        const dispatchedTargets: Array<string | undefined> = [];
        const dispatch: ExternalActionDaemonDispatcher = async (request) => {
            dispatchedTargets.push(request.envelope.target?.kind === "machine" ? request.envelope.target.machineId : undefined);
            return {
                kind: "response",
                prepared: prepareExternalActionResponseEnvelopeV1({
                    v: 1,
                    actionId: request.actionId,
                    requestId: request.envelope.requestId,
                    execution: { ok: true, result: { admittedTargetConfirmed: true } },
                }),
            };
        };
        const app = createMcpTestApp(dispatch);

        try {
            const { accountId } = await createRotatedE2eeAccount({ seed: 71 });
            await db.account.update({
                where: { id: accountId },
                data: { settings: `opaque-e2ee-settings-${"x".repeat(128 * 1024)}` },
            });

            const baseTime = Date.now() - 60_000;
            const machineIds: string[] = [];
            for (let i = 0; i < 25; i += 1) {
                const machineId = `mcp-cost-machine-${String(i).padStart(2, "0")}`;
                machineIds.push(machineId);
                await db.machine.create({
                    data: {
                        id: machineId,
                        accountId,
                        installationId: randomUUID(),
                        metadata: "opaque-machine-content",
                        active: true,
                        lastActiveAt: new Date(baseTime + i * 1_000),
                        operationProtocolCapabilitiesRevision: 1,
                        operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
                    },
                });
            }
            const grantedMachineId = machineIds[7]!;

            const nonConsentedToken = await mintOAuthToken(app, accountId, API_TOKEN_FULL_GRANT_V1);
            const consentedToken = await mintOAuthToken(
                app,
                accountId,
                ApiTokenGrantV1Schema.parse({
                    ...API_TOKEN_FULL_GRANT_V1,
                    targets: { machines: [grantedMachineId], sessions: [] },
                }),
                "via_home",
            );

            const callArtifactList = async (bearer: string) => {
                const response = await app.inject(remoteMcpTestRequest({
                    method: "POST",
                    url: "/mcp",
                    headers: { authorization: `Bearer ${bearer}` },
                    payload: {
                        jsonrpc: "2.0",
                        id: 1,
                        method: "tools/call",
                        params: {
                            name: "action_execute",
                            arguments: { actionId: "artifact.list", input: {} },
                        },
                    },
                }));
                expect(response.statusCode, response.body).toBe(200);
                const { result } = response.json();
                return { isError: result.isError, payload: JSON.parse(result.content[0].text) };
            };

            const nonConsented = await captureSql(() => callArtifactList(nonConsentedToken));
            expect(nonConsented.result).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });

            const consented = await captureSql(() => callArtifactList(consentedToken));
            expect(consented.result).toEqual({ isError: undefined, payload: { admittedTargetConfirmed: true } });
            expect(dispatchedTargets).toEqual([grantedMachineId]);

            const nonConsentedAccountSelects = nonConsented.statements.filter(isAccountSelectSql);
            const consentedAccountSelects = consented.statements.filter(isAccountSelectSql);
            // Consented E2EE path must reuse its single Account state read inside admitHeadlessAction (2 -> 1).
            expect(consentedAccountSelects.length).toBe(nonConsentedAccountSelects.length);
            // Neither E2EE path may unconditionally select Account.settings.
            expect(nonConsented.statements.filter(selectsUnconditionalAccountSettings)).toEqual([]);
            expect(consented.statements.filter(selectsUnconditionalAccountSettings)).toEqual([]);

            // Machine selection must push the token's granted machine ids into SQL WHERE id IN / =.
            const consentedMachineSelects = consented.statements.filter(isMachineSelectSql);
            expect(consentedMachineSelects.length).toBe(1);
            expect(consentedMachineSelects.every(filtersMachineIdsInSql)).toBe(true);
        } finally {
            await app.close();
        }
    });

    it("consults saved read choices on an online own Machine for consented Full access", async () => {
        const executor = createActionExecutor({});
        const settings = normalizeActionsSettingsV1({
            v: 1,
            actions: { "workflow.starters.list": { disabledSurfaces: ["mcp"] } },
        });
        const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async ({ actionId, envelope, principal }) => {
            if (envelope.v !== 1 || !("grant" in principal)
                || (actionId !== "workflow.starters.list" && actionId !== "workflow.starters.resolve")) {
                throw new Error("Expected an MCP workflow starter read on the Machine");
            }
            const execution = await executor.execute(actionId, envelope.input, {
                surface: "mcp",
                authority: principal.authority,
                externalActionCredential: principal,
                actionsSettings: settings,
            });
            return { kind: "response", prepared: prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId, requestId: envelope.requestId, execution,
            }) };
        });
        const app = createMcpTestApp(dispatch);
        try {
            const { accountId } = await createRotatedE2eeAccount({ seed: 73 });
            await db.account.update({ where: { id: accountId }, data: { settings: "opaque-e2ee-settings" } });
            const machine = await db.machine.create({ data: {
                id: randomUUID(), accountId, installationId: randomUUID(), metadata: "opaque", active: true,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
            } });
            const full = await mintOAuthToken(app, accountId, API_TOKEN_FULL_GRANT_V1, "via_home");
            const withoutConsent = await mintOAuthToken(app, accountId, API_TOKEN_FULL_GRANT_V1);
            const limited = await mintOAuthToken(app, accountId, ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ["workflow.starters.list"] },
            }), "via_home");
            const call = async (token: string, actionId: string, input: object) => {
                const response = await app.inject(remoteMcpTestRequest({
                    method: "POST", url: "/mcp", headers: { authorization: `Bearer ${token}` },
                    payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                        params: { name: "action_execute", arguments: { actionId, input } } },
                }));
                expect(response.statusCode, response.body).toBe(200);
                const { result } = response.json();
                return { isError: result.isError, payload: JSON.parse(result.content[0].text) };
            };
            const list = (token: string) => call(token, "workflow.starters.list", { query: "ask-once", limit: 1 });
            const resolve = (token: string) => call(token, "workflow.starters.resolve", { key: "ask-once" });

            const homeList = await list(withoutConsent);
            expect(homeList).toMatchObject({ isError: undefined, payload: { examples: [{ key: "ask-once" }] } });
            expect(await list(limited)).toEqual(homeList);
            expect(await resolve(limited)).toMatchObject({ isError: true, payload: { errorCode: "credential_scope_denied" } });
            const homeResolve = await resolve(withoutConsent);
            expect(homeResolve).toMatchObject({ isError: undefined, payload: { status: "ready", example: { key: "ask-once" } } });
            expect(dispatch).not.toHaveBeenCalled();

            expect.soft(await list(full)).toMatchObject({ isError: true, payload: { errorCode: "action_disabled" } });
            const online = await captureSql(() => resolve(full));
            expect.soft(online.result).toEqual(homeResolve);
            expect.soft(dispatch).toHaveBeenCalledTimes(2);
            expect.soft(online.statements.filter(sql => sql.includes("encryptedSettings"))).toHaveLength(1);
            expect.soft(online.statements.filter(isMachineSelectSql)).toHaveLength(1);

            dispatch.mockClear();
            dispatch.mockResolvedValueOnce({ kind: "placement_error", code: "target_unavailable" });
            expect(await resolve(full)).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });
            expect(dispatch).toHaveBeenCalledOnce();

            dispatch.mockClear();
            expect(await call(full, "action.spec.get", { id: "workflow.starters.list" }))
                .toEqual(await call(withoutConsent, "action.spec.get", { id: "workflow.starters.list" }));
            await db.account.update({ where: { id: accountId }, data: { settings: null } });
            expect(await list(full)).toEqual(homeList);
            expect(dispatch).not.toHaveBeenCalled();

            await db.account.update({ where: { id: accountId }, data: { settings: "opaque-e2ee-settings" } });
            const plain = await db.account.create({ data: { encryptionMode: "plain" } });
            const plainToken = await mintOAuthToken(app, plain.id, API_TOKEN_FULL_GRANT_V1);
            expect(await list(plainToken)).toEqual(homeList);

            await db.machine.update({ where: { id: machine.id }, data: { active: false } });
            expect(await list(full)).toEqual(homeList);
            expect(dispatch).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });

    it("reads the Account once when a person's own Machine takes a change Home can't ask about", async () => {
        const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async (request) => ({ kind: "response", prepared: prepareExternalActionResponseEnvelopeV1({
            v: 1, actionId: request.actionId, requestId: request.envelope.requestId, execution: { ok: true, result: {} } }) }));
        const app = createMcpTestApp(dispatch);
        try {
            const { accountId } = await createRotatedE2eeAccount({ seed: 72 });
            await db.account.update({ where: { id: accountId }, data: { settings: "opaque-e2ee-settings" } });
            await db.machine.create({ data: { id: randomUUID(), accountId, installationId: randomUUID(), metadata: "opaque", active: true,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
            const token = await mintOAuthToken(app, accountId, API_TOKEN_FULL_GRANT_V1, "via_home");
            const { result, statements } = await captureSql(() => app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
                headers: { authorization: `Bearer ${token}` }, payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "action_execute",
                    arguments: { actionId: "follow.preferences.set", input: { assigned: true, direct: true, team: false, group: false } } } } })));
            expect.soft(result.json().result.isError, result.body).toBeUndefined();
            expect.soft(dispatch).toHaveBeenCalledOnce();
            expect.soft(statements.filter(sql => sql.includes("encryptedSettings"))).toHaveLength(1);
        } finally { await app.close(); }
    });

    it("guards Account.settings behind plain-only SQL CASE in admitHeadlessAction while preserving Plain policy enforcement", async () => {
        const e2eeAccount = await db.account.create({
            data: {
                encryptionMode: "e2ee",
                settings: `opaque-e2ee-settings-${"y".repeat(128 * 1024)}`,
            },
            select: { id: true },
        });
        const plainAccount = await db.account.create({
            data: {
                encryptionMode: "plain",
                settings: JSON.stringify({
                    t: "plain",
                    v: {
                        actionsSettingsV1: {
                            v: 1,
                            actions: {
                                "session.list": { disabledSurfaces: ["mcp"] },
                                "discussion.list": { approvalRequiredSurfaces: ["mcp"] },
                            },
                        },
                    },
                }),
            },
            select: { id: true },
        });

        const e2eeRun = await captureSql(() => admitHeadlessAction({
            actionId: "session.list",
            actionInput: {},
            principal: {
                accountId: e2eeAccount.id,
                authority: "account_automation",
                authentication: { kind: "account", tokenEpoch: 0 },
            },
            surface: "mcp",
        }));
        expect(e2eeRun.result).toMatchObject({ ok: true, encryptionMode: "e2ee" });
        expect(e2eeRun.statements.filter(isAccountSelectSql)).toHaveLength(1);
        expect(e2eeRun.statements.filter(selectsUnconditionalAccountSettings)).toEqual([]);

        const disabledPlain = await admitHeadlessAction({
            actionId: "session.list",
            actionInput: {},
            principal: {
                accountId: plainAccount.id,
                authority: "account_automation",
                authentication: { kind: "account", tokenEpoch: 0 },
            },
            surface: "mcp",
        });
        expect(disabledPlain).toEqual({ ok: false, errorCode: "action_disabled" });

        const approvalPlain = await admitHeadlessAction({
            actionId: "discussion.list",
            actionInput: {},
            principal: {
                accountId: plainAccount.id,
                authority: "account_automation",
                authentication: { kind: "account", tokenEpoch: 0 },
            },
            surface: "mcp",
        });
        expect(approvalPlain).toMatchObject({ ok: false, errorCode: "approval_required", encryptionMode: "plain" });

        const missingAccount = await admitHeadlessAction({
            actionId: "session.list",
            actionInput: {},
            principal: {
                accountId: "missing-account-id",
                authority: "account_automation",
                authentication: { kind: "account", tokenEpoch: 0 },
            },
            surface: "mcp",
        });
        expect(missingAccount).toEqual({ ok: false, errorCode: "account_encryption_mode_unavailable" });
    });

    it("short-circuits empty withinMachineIds with 0 SQL queries and pushes non-empty withinMachineIds into SQL WHERE with exact ordering", async () => {
        const account = await db.account.create({ data: { encryptionMode: "e2ee" }, select: { id: true } });
        const foreign = await db.account.create({ data: { encryptionMode: "e2ee" }, select: { id: true } });
        const baseTime = Date.now() - 120_000;

        for (let i = 0; i < 30; i += 1) {
            const id = `m-${String(i).padStart(2, "0")}`;
            const lastActiveAt = i === 5 || i === 8
                ? new Date(baseTime + 10_000)
                : i === 12
                    ? new Date(baseTime + 20_000)
                    : i === 29
                        ? new Date(baseTime + 30_000)
                        : new Date(baseTime + i * 100);
            await db.machine.create({
                data: {
                    id,
                    accountId: account.id,
                    installationId: randomUUID(),
                    metadata: "opaque-machine",
                    active: true,
                    lastActiveAt,
                    operationProtocolCapabilitiesRevision: 1,
                    // m-12 is newer inside the granted slice but lacks externalActionExecutionAuthorization.
                    operationProtocolCapabilities: i === 12
                        ? {}
                        : { externalActionExecutionAuthorization: { protocolVersions: [1] } },
                },
            });
        }
        // Ineligible machines that must never be picked even if newer and inside withinMachineIds.
        await db.machine.create({
            data: {
                id: "m-offline",
                accountId: account.id,
                installationId: randomUUID(),
                metadata: "opaque-machine",
                active: false,
                lastActiveAt: new Date(baseTime + 50_000),
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
            },
        });
        await db.machine.create({
            data: {
                id: "m-restricted",
                accountId: account.id,
                installationId: randomUUID(),
                metadata: "opaque-machine",
                accessClass: "restricted",
                active: true,
                lastActiveAt: new Date(baseTime + 50_000),
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
            },
        });
        await db.machine.create({
            data: {
                id: "m-foreign",
                accountId: foreign.id,
                installationId: randomUUID(),
                metadata: "opaque-machine",
                active: true,
                lastActiveAt: new Date(baseTime + 50_000),
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
            },
        });

        const emptyRun = await captureSql(() => findOwnOnlineExternalActionMachineId({
            accountId: account.id,
            withinMachineIds: [],
        }));
        expect(emptyRun.result).toBeNull();
        expect(emptyRun.statements.filter(isMachineSelectSql)).toHaveLength(0);

        const scopedRun = await captureSql(() => findOwnOnlineExternalActionMachineId({
            accountId: account.id,
            withinMachineIds: ["m-12", "m-08", "m-05", "m-02", "m-05", "m-offline", "m-restricted", "m-foreign"],
        }));
        // Tie at t+10_000 between m-05 and m-08 picks lexicographically smaller id ("m-05").
        expect(scopedRun.result).toBe("m-05");
        const scopedMachineSelects = scopedRun.statements.filter(isMachineSelectSql);
        expect(scopedMachineSelects).toHaveLength(1);
        expect(scopedMachineSelects.every(filtersMachineIdsInSql)).toBe(true);

        const unscoped = await findOwnOnlineExternalActionMachineId({ accountId: account.id });
        expect(unscoped).toBe("m-29");
    });
});

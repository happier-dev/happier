import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    findUnique: vi.fn(),
    app: vi.fn(),
    appRequest: vi.fn(),
    octokit: vi.fn(),
    request: vi.fn(),
    updateMany: vi.fn(),
}));

vi.mock("@/storage/db", () => ({
    db: {
        teamDirectorySource: { findUnique: mocks.findUnique },
        gitHubAppInstallation: { updateMany: mocks.updateMany },
        homeGovernancePolicy: { findUnique: vi.fn(async () => null) },
    },
}));
vi.mock("octokit", () => ({
    App: mocks.app,
    Octokit: Object.assign(mocks.octokit, { defaults: vi.fn(() => mocks.octokit) }),
}));

import { initEncrypt } from "@/modules/encrypt";
import { encryptGitHubAppRegistrationSecretsV1 } from "@/app/integrations/github/githubManagedApp";
import type { ClaimedDirectorySource } from "./directorySourceService";
import { scanDirectorySource } from "./directorySourceScanner";
import { scanWorkosDirectorySnapshot } from "./workosDirectoryReader";

const previousMasterSecret = process.env.HANDY_MASTER_SECRET;
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function githubSourceRow() {
    const registrationId = "registration-w86-scanner";
    return {
        id: "source-w86-scanner",
        teamId: "team-w86-scanner",
        kind: "github_organization",
        state: "initializing",
        bindingConfig: { v: 1, kind: "github_organization", githubOrganizationLogin: "Acme" },
        githubAppInstallation: {
            id: "installation-w86-scanner",
            githubInstallationId: 42n,
            githubOrganizationId: 84n,
            githubOrganizationLogin: "Acme",
            revision: 3,
            state: "verified",
            verifiedPermissions: { members: "read" },
            verifiedEvents: [],
            suspendedAt: null,
            registration: {
                id: registrationId,
                ownerTeamId: "team-w86-scanner",
                githubHost: "https://github.com",
                githubAppId: 21n,
                config: { v: 1 },
                encryptedSecrets: encryptGitHubAppRegistrationSecretsV1({
                    registrationId,
                    secrets: { v: 1, privateKey: "test-private-key" },
                }),
                securityRevision: 5,
                state: "verified",
            },
        },
    };
}

function githubClaimedSource(): ClaimedDirectorySource {
    return {
        id: "source-w86-scanner",
        teamId: "team-w86-scanner",
        kind: "github_organization",
        binding: { v: 1, kind: "github_organization", githubOrganizationLogin: "Acme" },
        reconcileRunId: "run-w86-scanner",
        eventCursor: null,
        eventRangeStart: null,
        observedManualSyncRequestedAt: null,
        consecutiveFailureCount: 0,
    };
}

function workosPage(data: readonly unknown[], after: string | null = null) {
    return { object: "list", data, listMetadata: { after } };
}

function workosUser(id: string) {
    return {
        id,
        directoryId: "dir_w86",
        organizationId: "org_w86",
        idpId: `idp_${id}`,
        firstName: "Member",
        lastName: id,
        email: `${id}@acme.test`,
        state: "active",
        updatedAt: "2026-09-05T10:00:00.000Z",
    };
}

describe("W86 Directory parallel scan & single-serialized ETag contracts", () => {
    beforeAll(async () => {
        process.env.HANDY_MASTER_SECRET = "w86-directory-scanner-test-master-secret";
        await initEncrypt();
    });

    afterAll(() => {
        if (previousMasterSecret === undefined) delete process.env.HANDY_MASTER_SECRET;
        else process.env.HANDY_MASTER_SECRET = previousMasterSecret;
    });

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.findUnique.mockResolvedValue(githubSourceRow());
        mocks.app.mockImplementation(function () { return { octokit: { request: mocks.appRequest } }; });
        mocks.appRequest.mockImplementation(async (route: string) => route.startsWith("GET ")
            ? {
                data: {
                    id: 42,
                    app_id: 21,
                    account: { id: 84, login: "Acme", type: "Organization" },
                    repository_selection: "all",
                    permissions: { members: "read" },
                    events: [],
                    suspended_at: null,
                },
            }
            : { data: { token: "installation-token" } });
        mocks.updateMany.mockResolvedValue({ count: 0 });
        mocks.octokit.mockImplementation(function () { return { request: mocks.request }; });
    });

    it("T3a: fans out GitHub org team member page fetches concurrently while preserving deterministic group write order", async () => {
        const groupCount = 8;
        let inFlight = 0;
        let peakInFlight = 0;

        mocks.request.mockImplementation(async (route: string, params?: Record<string, unknown>) => {
            if (route.includes("/members") && route.includes("team")) {
                inFlight += 1;
                if (inFlight > peakInFlight) peakInFlight = inFlight;
                const teamId = Number(params?.team_id ?? route.match(/team\/(\d+)/)?.[1] ?? 0);
                await delay(25);
                inFlight -= 1;
                return {
                    data: [{ id: 2000 + teamId, login: `member-${teamId}` }],
                    headers: {},
                };
            }
            if (route.includes("/teams")) {
                return {
                    data: Array.from({ length: groupCount }, (_, i) => ({
                        id: 500 + i,
                        name: `Team ${i}`,
                    })),
                    headers: {},
                };
            }
            return { data: [{ id: 1001, login: "alice" }], headers: {} };
        });

        const writtenGroupMemberBatches: string[] = [];
        const result = await scanDirectorySource({
            source: githubClaimedSource(),
            writePeoplePage: async () => true,
            writeGroupsPage: async () => true,
            writeGroupMembersPage: async (members) => {
                writtenGroupMemberBatches.push(members.map(m => `${m.externalGroupId}:${m.externalUserId}`).join(","));
                return true;
            },
        });

        expect(result.ok).toBe(true);
        expect(peakInFlight).toBeGreaterThanOrEqual(6);
        expect(writtenGroupMemberBatches).toEqual(
            Array.from({ length: groupCount }, (_, i) => `${500 + i}:${2500 + i}`),
        );
    });

    it("T3b: fans out WorkOS directory group member fetches concurrently while preserving deterministic group write order", async () => {
        const groupCount = 8;
        let inFlight = 0;
        let peakInFlight = 0;

        const writtenGroupIds: string[] = [];
        const result = await scanWorkosDirectorySnapshot({
            context: {
                directoryId: "dir_w86",
                organizationId: "org_w86",
                listGroups: async () => workosPage(
                    Array.from({ length: groupCount }, (_, i) => ({
                        id: `grp_${i}`,
                        name: `Group ${i}`,
                        directoryId: "dir_w86",
                        organizationId: "org_w86",
                        updatedAt: "2026-09-05T10:00:00.000Z",
                    })),
                ),
                listUsers: async (input) => {
                    if (!input.group) {
                        return workosPage([workosUser("usr_root")]);
                    }
                    inFlight += 1;
                    if (inFlight > peakInFlight) peakInFlight = inFlight;
                    await delay(25);
                    inFlight -= 1;
                    return workosPage([workosUser(`usr_${input.group}`)]);
                },
                listEvents: vi.fn(),
            },
            writePeoplePage: async () => true,
            writeGroupsPage: async () => true,
            writeGroupMembersPage: async (members) => {
                writtenGroupIds.push(members.map(m => m.externalGroupId).join(","));
                return true;
            },
        });

        expect(result.ok).toBe(true);
        expect(peakInFlight).toBeGreaterThanOrEqual(6);
        expect(writtenGroupIds).toEqual(Array.from({ length: groupCount }, (_, i) => `grp_${i}`));
    });

    it("T3c: WorkOS scan aborts in-flight siblings on first multi-page membership abort and surfaces stale_run without fetching next pages or queued groups", async () => {
        // 1. Exact #524 multi-page abort-between-pages parity (grp_1 has repeating cursor; writeGroupMembersPage aborts).
        const groups8 = Array.from({ length: 8 }, (_, i) => ({
            id: `grp_${i}`,
            name: `Group ${i}`,
            directoryId: "dir_w86",
            organizationId: "org_w86",
            updatedAt: "2026-09-05T10:00:00.000Z",
        }));
        const requestedAbort: string[] = [];
        const writtenAbort: string[] = [];
        const abortController = new AbortController();
        const abortResult = await scanWorkosDirectorySnapshot({
            signal: abortController.signal,
            context: {
                directoryId: "dir_w86",
                organizationId: "org_w86",
                listGroups: async () => workosPage(groups8),
                listEvents: vi.fn(),
                listUsers: async (input) => {
                    if (!input.group) return workosPage([workosUser("usr_root")]);
                    requestedAbort.push(`${input.group}:${input.after ?? "1"}`);
                    await delay(10);
                    return workosPage(
                        [workosUser(`usr_${input.group}`)],
                        input.group === "grp_1" ? "next" : null,
                    );
                },
            },
            writePeoplePage: async () => true,
            writeGroupsPage: async () => true,
            writeGroupMembersPage: async (members) => {
                const groupId = members[0]?.externalGroupId ?? "";
                writtenAbort.push(groupId);
                if (groupId === "grp_1") abortController.abort();
                return true;
            },
        });
        expect(abortResult).toEqual({ ok: false, code: "stale_run" });
        expect(writtenAbort).toEqual(["grp_0", "grp_1"]);
        expect(requestedAbort).not.toContain("grp_1:next");

        // 2. Stale-writer abort cancels in-flight sibling scans via AbortSignal and never starts queued groups or grp_1:next.
        const groups12 = Array.from({ length: 12 }, (_, i) => ({
            id: `grp_${i}`,
            name: `Group ${i}`,
            directoryId: "dir_w86",
            organizationId: "org_w86",
            updatedAt: "2026-09-05T10:00:00.000Z",
        }));
        const requestedStale: string[] = [];
        const abortedSiblings: string[] = [];
        const staleResult = await scanWorkosDirectorySnapshot({
            context: {
                directoryId: "dir_w86",
                organizationId: "org_w86",
                listGroups: async () => workosPage(groups12),
                listEvents: vi.fn(),
                listUsers: async (input, requestOptions?: Readonly<{ signal?: AbortSignal }>) => {
                    if (!input.group) return workosPage([workosUser("usr_root")]);
                    requestedStale.push(`${input.group}:${input.after ?? "1"}`);
                    if (input.group === "grp_0" || input.group === "grp_1") {
                        await delay(5);
                        return workosPage(
                            [workosUser(`usr_${input.group}`)],
                            input.group === "grp_1" ? "next" : null,
                        );
                    }
                    await new Promise<void>((resolve) => {
                        const signal = requestOptions?.signal;
                        if (signal?.aborted) {
                            abortedSiblings.push(input.group!);
                            resolve();
                            return;
                        }
                        const timer = setTimeout(resolve, 250);
                        signal?.addEventListener("abort", () => {
                            clearTimeout(timer);
                            abortedSiblings.push(input.group!);
                            resolve();
                        }, { once: true });
                    });
                    if (requestOptions?.signal?.aborted) throw { status: 408 };
                    return workosPage([workosUser(`usr_${input.group}`)]);
                },
            },
            writePeoplePage: async () => true,
            writeGroupsPage: async () => true,
            writeGroupMembersPage: async (members) => members[0]?.externalGroupId !== "grp_1",
        });
        expect(staleResult).toEqual({ ok: false, code: "stale_run" });
        expect(requestedStale).not.toContain("grp_1:next");
        expect(requestedStale.filter((r) => /^grp_(8|9|10|11):/.test(r))).toEqual([]);
        expect(abortedSiblings.sort()).toEqual(["grp_2", "grp_3", "grp_4", "grp_5", "grp_6", "grp_7"]);
    });

    it("T3d: GitHub org team scan aborts in-flight sibling team fetches on multi-page abort and surfaces stale_run", async () => {
        const teamCount = 10;
        const requestedTeams: string[] = [];
        const abortedSiblingTeams: number[] = [];
        const abortController = new AbortController();

        mocks.request.mockImplementation(async (route: string, params?: Record<string, unknown>) => {
            if (route.includes("/members") && route.includes("team")) {
                const teamId = Number(params?.team_id ?? route.match(/team\/(\d+)/)?.[1] ?? 0);
                const pageNum = Number(params?.page ?? 1);
                requestedTeams.push(`${teamId}:${pageNum}`);
                const reqSignal = (params?.request as { signal?: AbortSignal } | undefined)?.signal;
                if (teamId === 500 || teamId === 501) {
                    await delay(5);
                    return {
                        data: [{ id: 2000 + teamId, login: `member-${teamId}` }],
                        headers: teamId === 501 && pageNum === 1
                            ? { link: '<https://api.github.com/organizations/84/team/501/members?page=2>; rel="next"' }
                            : {},
                    };
                }
                await new Promise<void>((resolve) => {
                    if (reqSignal?.aborted) {
                        abortedSiblingTeams.push(teamId);
                        resolve();
                        return;
                    }
                    const timer = setTimeout(resolve, 250);
                    reqSignal?.addEventListener("abort", () => {
                        clearTimeout(timer);
                        abortedSiblingTeams.push(teamId);
                        resolve();
                    }, { once: true });
                });
                if (reqSignal?.aborted) throw new DOMException("Aborted", "AbortError");
                return {
                    data: [{ id: 2000 + teamId, login: `member-${teamId}` }],
                    headers: {},
                };
            }
            if (route.includes("/teams")) {
                return {
                    data: Array.from({ length: teamCount }, (_, i) => ({
                        id: 500 + i,
                        name: `Team ${i}`,
                    })),
                    headers: {},
                };
            }
            return { data: [{ id: 1001, login: "alice" }], headers: {} };
        });

        const writtenTeams: string[] = [];
        const result = await scanDirectorySource({
            source: githubClaimedSource(),
            signal: abortController.signal,
            writePeoplePage: async () => true,
            writeGroupsPage: async () => true,
            writeGroupMembersPage: async (members) => {
                const gid = members[0]?.externalGroupId ?? "";
                writtenTeams.push(gid);
                if (gid === "501") abortController.abort();
                return true;
            },
        });

        expect(result).toEqual({ ok: false, code: "stale_run" });
        expect(writtenTeams).toEqual(["500", "501"]);
        expect(requestedTeams).not.toContain("501:2");
        expect(requestedTeams.filter((r) => /^(508|509):/.test(r))).toEqual([]);
        expect(abortedSiblingTeams.sort((a, b) => a - b)).toEqual([502, 503, 504, 505, 506, 507]);
    });

    it("T5-T8: httpEntityTagOnSend hashes serialized wire JSON exactly once (zero double-serialization) and returns 304 with 0 body bytes", async () => {
        const mod = await import("@/app/api/utils/httpEntityTagOnSend") as Record<string, unknown>;
        expect(typeof mod.httpEntityTagOnSend).toBe("function");
        const httpEntityTagOnSend = mod.httpEntityTagOnSend as (req: unknown, reply: unknown, payload: unknown) => Promise<unknown>;

        const app = Fastify();
        let serializeCalls = 0;
        app.setSerializerCompiler(() => (data) => {
            serializeCalls += 1;
            return JSON.stringify(data);
        });
        app.get("/single-ser", {
            schema: { response: { 200: { type: "object" } } },
            onSend: httpEntityTagOnSend as never,
        }, async () => ({ ok: true, items: Array.from({ length: 40 }, (_, i) => ({ id: `row-${i}`, value: "x".repeat(64) })) }));

        const first = await app.inject({ method: "GET", url: "/single-ser" });
        expect(first.statusCode).toBe(200);
        expect(first.headers["cache-control"]).toBe("private, no-cache");
        expect(serializeCalls).toBe(1);
        expect(String(first.headers.etag)).toMatch(/^"[a-f0-9]{64}"$/);

        const second = await app.inject({
            method: "GET",
            url: "/single-ser",
            headers: { "if-none-match": String(first.headers.etag) },
        });
        expect(second.statusCode).toBe(304);
        expect(second.headers["cache-control"]).toBe("private, no-cache");
        expect(second.rawPayload.length).toBe(0);
        expect(second.headers.etag).toBe(first.headers.etag);
        expect(serializeCalls).toBe(2);
        await app.close();
    });
});

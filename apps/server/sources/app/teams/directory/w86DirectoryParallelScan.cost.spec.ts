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
        mocks.app.mockImplementation(() => ({ octokit: { request: mocks.appRequest } }));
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
        mocks.octokit.mockImplementation(() => ({ request: mocks.request }));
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
        expect(serializeCalls).toBe(1);
        expect(String(first.headers.etag)).toMatch(/^"[a-f0-9]{64}"$/);

        const second = await app.inject({
            method: "GET",
            url: "/single-ser",
            headers: { "if-none-match": String(first.headers.etag) },
        });
        expect(second.statusCode).toBe(304);
        expect(second.rawPayload.length).toBe(0);
        expect(second.headers.etag).toBe(first.headers.etag);
        expect(serializeCalls).toBe(2);
        await app.close();
    });
});

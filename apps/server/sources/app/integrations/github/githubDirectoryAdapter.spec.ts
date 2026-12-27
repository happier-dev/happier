import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    app: vi.fn(),
    appRequest: vi.fn(),
    octokit: vi.fn(),
    request: vi.fn(),
}));

vi.mock("octokit", () => ({
    App: mocks.app,
    Octokit: Object.assign(mocks.octokit, { defaults: vi.fn(() => mocks.octokit) }),
}));

import { readPurposeNarrowedGitHubDirectoryPage, type GitHubDirectoryResource } from "./githubDirectoryAdapter";

const installation = {
    githubHost: "https://github.com",
    githubAppId: 1n,
    privateKey: "private-key",
    githubInstallationId: 2n,
    networkPolicy: {
        address: { kind: "publicOnly" },
        allowedPorts: [443],
        allowLoopbackHttp: false,
        maxResponseBytes: 1024 * 1024,
        maxHeaderBytes: 32 * 1024,
        timeoutMs: 30_000,
    },
    organizationLogin: "acme",
    organizationId: 84,
} as const;

function readPage(resource: GitHubDirectoryResource, page = 1, perPage = 50) {
    return readPurposeNarrowedGitHubDirectoryPage({ ...installation, resource, page, perPage });
}
const members = { kind: "organization_members" } as const;
const teams = { kind: "organization_teams" } as const;
const teamMembers = (githubTeamId: number) => ({ kind: "team_members", githubTeamId }) as const;

function okResponse(data: unknown, headers: Record<string, string> = {}) {
    return { data, status: 200, headers };
}

function httpError(status: number, headers: Record<string, unknown> = {}) {
    return Object.assign(new Error(`HTTP ${status}`), { status, response: { headers } });
}

describe("GitHub directory operation boundary", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.app.mockImplementation(function () { return { octokit: { request: mocks.appRequest } }; });
        mocks.appRequest.mockResolvedValue({ data: { token: "installation-token" } });
        mocks.octokit.mockImplementation(function () { return { request: mocks.request }; });
        mocks.request.mockResolvedValue({ data: [], headers: {} });
    });

    it("uses one cancellation deadline for purpose-narrow token acquisition and the page request", async () => {
        const controller = new AbortController();

        await expect(readPurposeNarrowedGitHubDirectoryPage({
            ...installation,
            resource: { kind: "organization_members" },
            page: 1,
            perPage: 100,
            signal: controller.signal,
        })).resolves.toEqual({ ok: true, items: [], hasMore: false });

        const tokenOptions = mocks.appRequest.mock.calls[0]?.[1] as { request?: { signal?: AbortSignal } };
        const pageOptions = mocks.request.mock.calls[0]?.[1] as { request?: { signal?: AbortSignal } };
        expect(tokenOptions.request?.signal).toBeInstanceOf(AbortSignal);
        expect(tokenOptions.request?.signal).toBe(pageOptions.request?.signal);
        controller.abort();
        expect(tokenOptions.request?.signal?.aborted).toBe(true);
    });

    it("preserves caller cancellation instead of recording a provider timeout", async () => {
        const controller = new AbortController();
        mocks.request.mockImplementationOnce(async () => {
            controller.abort();
            throw new Error("aborted");
        });

        await expect(readPurposeNarrowedGitHubDirectoryPage({
            ...installation,
            resource: { kind: "organization_members" },
            page: 1,
            perPage: 100,
            signal: controller.signal,
        })).resolves.toEqual({ ok: false, code: "request_cancelled" });
    });

    it("reads one normalized organization members page through the installation", async () => {
        mocks.request.mockResolvedValueOnce(okResponse([
            { id: 1, login: "octocat", email: "octocat@example.com", name: "Octo Cat" },
            { id: 2, login: "robot", email: null, name: null },
        ], { link: '<https://api.github.com/organizations/1/members?page=2>; rel="next"' }));

        const result = await readPage(members, 1, 2);

        expect(result).toEqual({
            ok: true,
            hasMore: true,
            items: [
                { externalUserId: "1", active: true, login: "octocat", email: "octocat@example.com", displayName: "Octo Cat" },
                { externalUserId: "2", active: true, login: "robot" },
            ],
        });
        expect(mocks.appRequest).toHaveBeenCalledWith(
            "POST /app/installations/{installation_id}/access_tokens",
            expect.objectContaining({ installation_id: 2, permissions: { members: "read" } }),
        );
        expect(mocks.request).toHaveBeenCalledWith(
            "GET /orgs/{org}/members",
            expect.objectContaining({ org: "acme", page: 1, per_page: 2 }),
        );
    });

    it("classifies upstream failures without ever reporting absence", async () => {
        mocks.request.mockRejectedValueOnce(httpError(404));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "organization_unresolved", upstreamStatus: 404 });

        mocks.request.mockRejectedValueOnce(httpError(403));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "permission_lost", upstreamStatus: 403 });

        mocks.request.mockRejectedValueOnce(httpError(403, { "x-ratelimit-remaining": "0" }));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "rate_limited", upstreamStatus: 403 });

        mocks.request.mockRejectedValueOnce(httpError(429));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "rate_limited", upstreamStatus: 429 });

        mocks.request.mockRejectedValueOnce(httpError(403, { "retry-after": "60" }));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "rate_limited", upstreamStatus: 403, retryAfterMs: 60_000 });

        mocks.request.mockRejectedValueOnce(httpError(502));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "upstream_unavailable", upstreamStatus: 502 });

        mocks.request.mockRejectedValueOnce(new Error("network down"));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "upstream_unavailable" });

        mocks.request.mockRejectedValueOnce(httpError(404));
        expect(await readPage(teamMembers(7)))
            .toEqual({ ok: false, code: "organization_unresolved", upstreamStatus: 404 });
    });

    it("treats malformed payloads as incomplete evidence, not absence", async () => {
        mocks.request.mockResolvedValueOnce(okResponse({ members: [] }));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "malformed_response" });

        mocks.request.mockResolvedValueOnce(okResponse([{ login: "missing-id" }]));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "malformed_response" });

        mocks.request.mockResolvedValueOnce(okResponse([{ id: 600, name: "", slug: "" }]));
        expect(await readPage(teams))
            .toEqual({ ok: false, code: "malformed_response" });

        mocks.request.mockResolvedValueOnce(okResponse([{ id: Number.MAX_SAFE_INTEGER + 1, login: "unsafe-id" }]));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "malformed_response" });

        mocks.request.mockResolvedValueOnce(okResponse([null]));
        expect(await readPage(members))
            .toEqual({ ok: false, code: "malformed_response" });

        mocks.request.mockResolvedValueOnce(okResponse([null]));
        expect(await readPage(teams))
            .toEqual({ ok: false, code: "malformed_response" });

        mocks.request.mockResolvedValueOnce(okResponse([null]));
        expect(await readPage(teamMembers(7)))
            .toEqual({ ok: false, code: "malformed_response" });
    });

    it("uses GitHub's Link header as the only pagination authority", async () => {
        mocks.request.mockResolvedValueOnce(okResponse(
            [{ id: 1, login: "short-page" }],
            { link: '<https://api.github.com/organizations/1/members?page=2>; rel="next"' },
        ));
        expect(await readPage(members))
            .toMatchObject({ ok: true, hasMore: true });

        mocks.request.mockResolvedValueOnce(okResponse([
            { id: 2, login: "full-final-a" },
            { id: 3, login: "full-final-b" },
        ]));
        expect(await readPage(members, 1, 2))
            .toMatchObject({ ok: true, hasMore: false });
    });

    it("rejects page arguments GitHub cannot honor so traversal cannot silently truncate", async () => {
        await expect(readPage(members, 1, 101))
            .rejects.toThrowError(RangeError);
        await expect(readPage(teamMembers(7), 0, 50))
            .rejects.toThrowError(RangeError);
        await expect(readPage(teamMembers(0)))
            .rejects.toThrowError(RangeError);
        expect(mocks.request).not.toHaveBeenCalled();
    });

    it("reads organization teams with stable immutable group ids and display-name fallback", async () => {
        mocks.request.mockResolvedValueOnce(okResponse(
            [
                { id: 500, name: "Platform", slug: "platform-team" },
                { id: 501, name: "", slug: "ops-team" },
            ],
            { link: '<https://api.github.com/organizations/1/teams?page=4>; rel="next"' },
        ));

        const result = await readPage(teams, 3, 2);

        expect(result).toEqual({
            ok: true,
            hasMore: true,
            items: [
                { externalGroupId: "500", displayName: "Platform" },
                { externalGroupId: "501", displayName: "ops-team" },
            ],
        });
        expect(mocks.request).toHaveBeenCalledWith(
            "GET /orgs/{org}/teams",
            expect.objectContaining({
                org: "acme",
                page: 3,
                per_page: 2,
                headers: {
                    accept: "application/vnd.github+json",
                    "x-github-api-version": "2026-03-10",
                },
            }),
        );
    });

    it("reads team members flattened against the immutable team and user ids", async () => {
        mocks.request.mockResolvedValueOnce(okResponse([
            { id: 9, login: "member-a" },
            { id: 11, login: "member-b" },
        ], { link: '<https://api.github.com/teams/77/members?page=2>; rel="next"' }));

        const result = await readPage(teamMembers(77), 1, 2);

        expect(result).toEqual({
            ok: true,
            hasMore: true,
            items: [
                { externalGroupId: "77", externalUserId: "9" },
                { externalGroupId: "77", externalUserId: "11" },
            ],
        });
        expect(mocks.request).toHaveBeenCalledWith(
            "GET /organizations/{org_id}/team/{team_id}/members",
            expect.objectContaining({ org_id: 84, team_id: 77, page: 1, per_page: 2 }),
        );
    });
});

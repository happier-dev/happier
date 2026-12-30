import { App, Octokit } from "octokit";

import { createOutboundIdentityFetch } from "@/app/net/outboundIdentityFetch";
import type { OutboundIdentityNetworkPolicy } from "@/app/net/outboundIdentityNetworkPolicy";

import {
    validateGitHubAppInstallationEvidenceV1,
    type GitHubAppInstallationEvidenceV1,
} from "./githubManagedApp";

export type GitHubInstallationTransport = (
    Readonly<{ networkPolicy: OutboundIdentityNetworkPolicy; fetch?: never }>
    | Readonly<{ networkPolicy?: never; fetch: typeof fetch }>
);

export function readGitHubInstallationTransport(transport: GitHubInstallationTransport): GitHubInstallationTransport {
    return transport.fetch ? { fetch: transport.fetch } : { networkPolicy: transport.networkPolicy };
}

export function openGitHubInstallationTransport(transport: GitHubInstallationTransport) {
    return transport.fetch
        ? { fetch: transport.fetch, async close() {} }
        : createOutboundIdentityFetch({ policy: transport.networkPolicy });
}

export const GITHUB_REQUEST_HEADERS = Object.freeze({
    accept: "application/vnd.github+json",
    "x-github-api-version": "2026-03-10",
});

export function githubApiBaseUrl(githubHost: string): string {
    return githubHost === "https://github.com" ? "https://api.github.com" : `${githubHost}/api/v3`;
}

function toSafeGitHubId(value: bigint | number): number | null {
    if (typeof value === "number") {
        return Number.isSafeInteger(value) && value > 0 ? value : null;
    }
    return value > 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
}

function readToken(value: unknown): string | null {
    if (typeof value !== "object" || value === null || !("token" in value)) return null;
    return typeof value.token === "string" && value.token.trim() ? value.token : null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPositiveBigInt(value: unknown): bigint | null {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? BigInt(value) : null;
}

export function readGitHubHttpStatus(error: unknown): number | null {
    return isRecord(error) && typeof error.status === "number" ? error.status : null;
}

export async function readGitHubAppInstallationEvidence(params: Readonly<{
    githubHost: string;
    githubAppId: bigint;
    privateKey: string;
    githubInstallationId: bigint;
    signal?: AbortSignal;
}> & GitHubInstallationTransport): Promise<GitHubAppInstallationEvidenceV1 | null> {
    const installationId = toSafeGitHubId(params.githubInstallationId);
    if (installationId === null) return null;
    const timeoutSignal = AbortSignal.timeout(30_000);
    const signal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;
    const outbound = openGitHubInstallationTransport(params);
    let data: unknown;
    try {
        const ApiOctokit = Octokit.defaults({
            baseUrl: githubApiBaseUrl(params.githubHost),
            request: { fetch: outbound.fetch },
        });
        const app = new App({
            appId: params.githubAppId.toString(),
            privateKey: params.privateKey,
            Octokit: ApiOctokit,
        });
        const response = await app.octokit.request("GET /app/installations/{installation_id}", {
            installation_id: installationId,
            headers: GITHUB_REQUEST_HEADERS,
            request: { signal },
        });
        data = response.data;
    } finally {
        await outbound.close();
    }
    if (!isRecord(data) || !isRecord(data.account) || data.account.type !== "Organization") return null;
    const githubInstallationId = readPositiveBigInt(data.id);
    const githubAppId = readPositiveBigInt(data.app_id);
    const githubOrganizationId = readPositiveBigInt(data.account.id);
    if (
        githubInstallationId === null
        || githubAppId === null
        || githubOrganizationId === null
        || typeof data.account.login !== "string"
        || !isRecord(data.permissions)
        || !Object.values(data.permissions).every((value) => value === "read" || value === "write")
        || !Array.isArray(data.events)
        || !data.events.every((value) => typeof value === "string" && value.length > 0)
        || (data.repository_selection !== "all" && data.repository_selection !== "selected")
    ) return null;
    const observed = {
        githubAppId,
        githubInstallationId,
        githubOrganizationId,
        githubOrganizationLogin: data.account.login,
        suspended: data.suspended_at !== null && data.suspended_at !== undefined,
        permissions: data.permissions,
        events: data.events,
        repositorySelection: data.repository_selection,
    };
    const validated = validateGitHubAppInstallationEvidenceV1({
        expected: { githubAppId, githubInstallationId, githubOrganizationId },
        observed,
    });
    return validated.ok ? {
        githubAppId,
        githubInstallationId,
        githubOrganizationId,
        ...validated.value,
    } : null;
}

export type GitHubRepositoryInstallationResult =
    | Readonly<{
        status: "installed";
        githubInstallationId: bigint;
        account: Readonly<{ type: "Organization" | "User"; id: bigint; login: string }>;
    }>
    | Readonly<{ status: "not_installed" }>
    | Readonly<{ status: "unavailable" }>;

/** This App's own installation on one repository, as GitHub answers for it. */
export async function readGitHubRepositoryInstallation(params: Readonly<{
    githubHost: string;
    githubAppId: bigint;
    privateKey: string;
    /** `owner/name`. */
    repository: string;
    signal?: AbortSignal;
}> & GitHubInstallationTransport): Promise<GitHubRepositoryInstallationResult> {
    const [owner, repo] = params.repository.split("/");
    if (!owner || !repo) return { status: "unavailable" };
    const timeoutSignal = AbortSignal.timeout(30_000);
    const signal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;
    const outbound = openGitHubInstallationTransport(params);
    try {
        const { octokit } = new App({
            appId: params.githubAppId.toString(),
            privateKey: params.privateKey,
            Octokit: Octokit.defaults({ baseUrl: githubApiBaseUrl(params.githubHost), request: { fetch: outbound.fetch } }),
        });
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/installation", {
            owner, repo, headers: GITHUB_REQUEST_HEADERS, request: { signal },
        }) as { data: unknown };
        const account = isRecord(data) ? data.account : null;
        if (!isRecord(data) || !isRecord(account)) return { status: "unavailable" };
        const githubInstallationId = readPositiveBigInt(data.id);
        const id = readPositiveBigInt(account.id);
        if (githubInstallationId === null || id === null || readPositiveBigInt(data.app_id) !== params.githubAppId
            || (data.suspended_at !== null && data.suspended_at !== undefined)
            || typeof account.login !== "string" || (account.type !== "Organization" && account.type !== "User")) {
            return { status: "unavailable" };
        }
        return { status: "installed", githubInstallationId, account: { type: account.type, id, login: account.login } };
    } catch (error) {
        return { status: readGitHubHttpStatus(error) === 404 ? "not_installed" : "unavailable" };
    } finally {
        await outbound.close();
    }
}

export type PurposeNarrowedGitHubInstallationClient = Readonly<{
    octokit: Octokit;
    close: () => Promise<void>;
}>;

type InstallationClientInput = Readonly<{
    githubHost: string;
    githubAppId: bigint | string;
    privateKey: string;
    githubInstallationId: bigint | number;
    signal: AbortSignal;
}> & GitHubInstallationTransport;
type RepositoryInstallationClientInput = InstallationClientInput & Readonly<{
    repositoryId: bigint | number;
    purpose: 'channels' | 'clone';
}>;
type PermissionsInstallationClientInput = InstallationClientInput & Readonly<{
    repositoryId?: bigint | number;
    permissions: Readonly<Record<string, "read" | "write">>;
}>;
type RepositoryInstallationClient = PurposeNarrowedGitHubInstallationClient & Readonly<{
    token: string;
    expiresAtMs: number;
}>;

export const CHANNELS_REPOSITORY_PERMISSIONS = { issues: "write", pull_requests: "write", metadata: "read" } as const;
const CLONE_REPOSITORY_PERMISSIONS = { contents: "read", metadata: "read" } as const;
const GITHUB_INSTALLATION_TOKEN_LIFETIME_MS = 60 * 60 * 1_000;

export function createPurposeNarrowedGitHubInstallationOctokit(
    params: RepositoryInstallationClientInput,
): Promise<RepositoryInstallationClient | null>;
export function createPurposeNarrowedGitHubInstallationOctokit(
    params: PermissionsInstallationClientInput,
): Promise<PurposeNarrowedGitHubInstallationClient | null>;
export async function createPurposeNarrowedGitHubInstallationOctokit(
    params: RepositoryInstallationClientInput | PermissionsInstallationClientInput,
): Promise<PurposeNarrowedGitHubInstallationClient | RepositoryInstallationClient | null> {
    const installationId = toSafeGitHubId(params.githubInstallationId);
    if (installationId === null) return null;
    const repositoryMode = "purpose" in params;
    const repositoryId = params.repositoryId === undefined ? null : toSafeGitHubId(params.repositoryId);
    if (params.repositoryId !== undefined && repositoryId === null) return null;
    const outbound = openGitHubInstallationTransport(params);
    let result: PurposeNarrowedGitHubInstallationClient | RepositoryInstallationClient | null = null;
    try {
        const ApiOctokit = Octokit.defaults({
            baseUrl: githubApiBaseUrl(params.githubHost),
            request: { fetch: outbound.fetch },
        });
        const app = new App({
            appId: params.githubAppId.toString(),
            privateKey: params.privateKey,
            Octokit: ApiOctokit,
        });
        const response = await app.octokit.request(
            "POST /app/installations/{installation_id}/access_tokens",
            {
                installation_id: installationId,
                ...(repositoryId === null ? {} : { repository_ids: [repositoryId] }),
                permissions: repositoryMode
                    ? params.purpose === 'clone' ? CLONE_REPOSITORY_PERMISSIONS : CHANNELS_REPOSITORY_PERMISSIONS
                    : params.permissions,
                headers: GITHUB_REQUEST_HEADERS,
                request: { signal: params.signal },
            },
        );
        const token = readToken(response.data);
        if (!token) return null;
        const client = { octokit: new ApiOctokit({ auth: token }), close: outbound.close };
        if (repositoryMode) {
            const expiresAtMs = typeof response.data.expires_at === "string" ? Date.parse(response.data.expires_at) : NaN;
            const now = Date.now();
            if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now
                || expiresAtMs > now + GITHUB_INSTALLATION_TOKEN_LIFETIME_MS) return null;
            result = { ...client, token, expiresAtMs };
        } else {
            result = client;
        }
        return result;
    } finally {
        if (result === null) await outbound.close().catch(() => undefined);
    }
}

export type GitHubOrganizationAdministratorEvidenceResult =
    | Readonly<{ ok: true }>
    | Readonly<{
        ok: false;
        code: "github_administrator_mismatch" | "github_administrator_evidence_unavailable";
    }>; 

export type GitHubOrganizationMembershipResult =
    | Readonly<{ status: "active" }>
    | Readonly<{ status: "not_member" | "identity_mismatch" | "unavailable" }>;

export async function verifyGitHubOrganizationMember(
    params: Readonly<{
        githubHost: string;
        githubAppId: bigint;
        privateKey: string;
        githubInstallationId: bigint;
        githubOrganizationLogin: string;
        githubUserId: bigint;
        githubUserLogin: string;
        signal?: AbortSignal;
    }> & GitHubInstallationTransport,
): Promise<GitHubOrganizationMembershipResult> {
    const timeoutSignal = AbortSignal.timeout(30_000);
    const signal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;
    let client: PurposeNarrowedGitHubInstallationClient | null;
    try {
        client = await createPurposeNarrowedGitHubInstallationOctokit({
            githubHost: params.githubHost,
            githubAppId: params.githubAppId,
            privateKey: params.privateKey,
            githubInstallationId: params.githubInstallationId,
            permissions: { members: "read" },
            ...readGitHubInstallationTransport(params),
            signal,
        });
    } catch {
        return { status: "unavailable" };
    }
    if (!client) return { status: "unavailable" };
    try {
        const response = await client.octokit.request("GET /orgs/{org}/memberships/{username}", {
            org: params.githubOrganizationLogin,
            username: params.githubUserLogin,
            headers: GITHUB_REQUEST_HEADERS,
            request: { signal },
        });
        const data = response.data;
        if (!isRecord(data) || !isRecord(data.user)) return { status: "unavailable" };
        const observedUserId = readPositiveBigInt(data.user.id);
        if (observedUserId !== params.githubUserId) return { status: "identity_mismatch" };
        return data.state === "active" ? { status: "active" } : { status: "not_member" };
    } catch (error) {
        return readGitHubHttpStatus(error) === 404 ? { status: "not_member" } : { status: "unavailable" };
    } finally {
        await client.close();
    }
}

/**
 * Whether one of these GitHub users can read a repository, answered by GitHub itself. Asks by the
 * immutable user id, because a login can change hands. Throws when GitHub gives no answer.
 */
export async function canGitHubUserReadRepository(params: Readonly<{
    octokit: Octokit; githubUserIds: readonly number[]; nameWithOwner: string; signal: AbortSignal;
}>): Promise<boolean> {
    const [owner, repo] = params.nameWithOwner.split("/");
    if (!owner || !repo) return false;
    const request = { headers: GITHUB_REQUEST_HEADERS, request: { signal: params.signal } };
    for (const githubUserId of params.githubUserIds) {
        try {
            const user = await params.octokit.request("GET /user/{account_id}", { account_id: githubUserId, ...request });
            const { data } = await params.octokit.request("GET /repos/{owner}/{repo}/collaborators/{username}/permission", {
                owner, repo, username: user.data.login, ...request,
            });
            if (data.user?.id === githubUserId && ["admin", "write", "read"].includes(data.permission)) return true;
        } catch (error) {
            if (readGitHubHttpStatus(error) !== 404) throw error;
        }
    }
    return false;
}

export type GitHubTeamMembershipObservation =
    | Readonly<{ status: "complete"; activeTeamIds: readonly string[] }>
    | Readonly<{ status: "incomplete" }>;

export async function readGitHubTeamMembershipObservation(
    params: Readonly<{
        githubHost: string;
        githubAppId: bigint;
        privateKey: string;
        githubInstallationId: bigint;
        githubOrganizationId: bigint;
        githubUserLogin: string;
        githubTeamIds: readonly string[];
        signal?: AbortSignal;
    }> & GitHubInstallationTransport,
): Promise<GitHubTeamMembershipObservation> {
    const teamIds = [...new Set(params.githubTeamIds)];
    const organizationId = toSafeGitHubId(params.githubOrganizationId);
    if (organizationId === null) return { status: "incomplete" };
    const parsedIds = teamIds.map((id) => {
        if (!/^[1-9][0-9]*$/u.test(id)) return null;
        const value = BigInt(id);
        return toSafeGitHubId(value);
    });
    if (parsedIds.some((id) => id === null)) return { status: "incomplete" };
    if (teamIds.length === 0) return { status: "complete", activeTeamIds: [] };

    const timeoutSignal = AbortSignal.timeout(30_000);
    const signal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;
    let client: PurposeNarrowedGitHubInstallationClient | null;
    try {
        client = await createPurposeNarrowedGitHubInstallationOctokit({
            githubHost: params.githubHost,
            githubAppId: params.githubAppId,
            privateKey: params.privateKey,
            githubInstallationId: params.githubInstallationId,
            permissions: { members: "read" },
            ...readGitHubInstallationTransport(params),
            signal,
        });
    } catch {
        return { status: "incomplete" };
    }
    if (!client) return { status: "incomplete" };
    const activeTeamIds: string[] = [];
    try {
        for (let index = 0; index < teamIds.length; index += 1) {
            try {
                const response = await client.octokit.request("GET /organizations/{org_id}/team/{team_id}/memberships/{username}", {
                    org_id: organizationId,
                    team_id: parsedIds[index]!,
                    username: params.githubUserLogin,
                    headers: GITHUB_REQUEST_HEADERS,
                    request: { signal },
                });
                if (
                    !isRecord(response.data)
                    || (response.data.state !== "active" && response.data.state !== "pending")
                ) {
                    return { status: "incomplete" };
                }
                if (response.data.state === "active") activeTeamIds.push(teamIds[index]!);
            } catch (error) {
                if (readGitHubHttpStatus(error) !== 404) return { status: "incomplete" };
            }
        }
        return { status: "complete", activeTeamIds: Object.freeze(activeTeamIds) };
    } finally {
        await client.close();
    }
}

/**
 * Proves that one immutable GitHub user identity currently owns the exact
 * organization reached through this installation. The installation token is
 * purpose-narrowed to Members:read and never leaves this boundary.
 */
export async function verifyGitHubOrganizationAdministrator(params: Readonly<{
    githubHost: string;
    githubAppId: bigint;
    privateKey: string;
    githubInstallationId: bigint;
    githubOrganizationLogin: string;
    githubUserId: bigint;
    githubUserLogin: string;
    signal?: AbortSignal;
}> & GitHubInstallationTransport): Promise<GitHubOrganizationAdministratorEvidenceResult> {
    const timeoutSignal = AbortSignal.timeout(30_000);
    const signal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;
    let client: PurposeNarrowedGitHubInstallationClient | null;
    try {
        client = await createPurposeNarrowedGitHubInstallationOctokit({
            githubHost: params.githubHost,
            githubAppId: params.githubAppId,
            privateKey: params.privateKey,
            githubInstallationId: params.githubInstallationId,
            permissions: { members: "read" },
            ...readGitHubInstallationTransport(params),
            signal,
        });
    } catch {
        return { ok: false, code: "github_administrator_evidence_unavailable" };
    }
    if (!client) return { ok: false, code: "github_administrator_evidence_unavailable" };
    try {
        const response = await client.octokit.request("GET /orgs/{org}/memberships/{username}", {
            org: params.githubOrganizationLogin,
            username: params.githubUserLogin,
            headers: GITHUB_REQUEST_HEADERS,
            request: { signal },
        });
        const data = response.data;
        if (!isRecord(data) || !isRecord(data.user)) {
            return { ok: false, code: "github_administrator_evidence_unavailable" };
        }
        const observedUserId = readPositiveBigInt(data.user.id);
        return data.state === "active"
            && data.role === "admin"
            && observedUserId === params.githubUserId
            ? { ok: true }
            : { ok: false, code: "github_administrator_mismatch" };
    } catch (error) {
        return readGitHubHttpStatus(error) === 404
            ? { ok: false, code: "github_administrator_mismatch" }
            : { ok: false, code: "github_administrator_evidence_unavailable" };
    } finally {
        await client.close();
    }
}

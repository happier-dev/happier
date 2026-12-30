import type { WorkOS } from "@workos-inc/node";
import { BROKER_JOBS_PATH_V1 } from "@happier-dev/protocol/broker/brokerJobV1";
import { TeamIdentityConnectionRemoveResultV1Schema, WORKOS_BROKER_ACTIONS } from "@happier-dev/protocol/teams";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { composeHomeConfigEnv } from "@/app/home/settings/homeConfigOverlay";
import { HOME_WORKOS_BROKER_SETTING } from "@/app/integrations/workos/workosPlatform";
import { createIdentityConnectionTestResult } from "@/app/api/routes/connect/oauthExternal/identityConnectionTestResult";
import { oauthSecurityBindingSchema } from "@/app/api/routes/connect/oauthExternal/oauthExternalSchemas";
import { TeamMembershipStatus, TeamRole } from "@/storage/enums.generated";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import {
    createTeamWorkosConnection,
    createTeamWorkosAdminPortalLink,
    reconcileTeamWorkosConnection,
    setTeamWorkosConnection,
} from "./teamWorkosAdministration";
import {
    startTeamIdentityConnectionTestForActor,
    consumeTeamIdentityConnectionTestForActor,
    setTeamIdentityConnectionEnabledForActor,
    removeTeamIdentityConnectionForActor,
    preflightTeamIdentityConnectionRemovalForActor,
} from "./teamIdentityConnectionAdministration";
import { listTeamIdentityConnectionsForActor } from "./teamIdentityConnectionAdministration";
import { setTeamIdentityConnectionEnabledInTx, updateTeamIdentityConnectionInTx } from "./teamIdentityConnectionLifecycle";
import { inTx } from "@/storage/inTx";
import { TransactionAcquisitionUnavailableError } from "@/storage/transactionErrors";
import { TEAM_CHANGE_ENTITY_ID } from "../teamChanges";
import { listProviderDescriptors, resolveOAuthRuntimeById } from "@/app/auth/providers/identityProviderCatalog";

describe("Team WorkOS administration", () => {
    let harness: LightSqliteHarness;
    const interactiveAuthentication = { authenticationAuthority: "present_user" as const };

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-team-workos-administration-",
            initAuth: true,
        });
        // A fresh Home: no Team-provider narrowing is stored, so WorkOS is
        // allowed by the inherited deployment ceiling (teams-lane-01/02 :230).
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    async function createFixture(input: Readonly<{
        organizationId: string | null;
        connectionId: string | null;
        member?: boolean;
    }>) {
        const actor = await db.account.create({ data: {} });
        const team = await db.team.create({ data: { name: "Acme Team" } });
        if (input.member !== false) {
            await db.teamMembership.create({
                data: {
                    teamId: team.id,
                    accountId: actor.id,
                    role: TeamRole.owner,
                    status: TeamMembershipStatus.active,
                },
            });
        }
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: "workos_sso",
                displayName: "Acme SSO",
                enabled: true,
                firstEnabledAt: new Date("2026-09-06T00:00:00.000Z"),
                config: { v: 1, kind: "workos_sso" },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                externalReference: {
                    v: 1,
                    kind: "workos_sso",
                    organizationId: input.organizationId,
                    connectionId: input.connectionId,
                },
                settings: { v: 1, kind: "workos_sso" },
                createdByAccountId: actor.id,
            },
        });
        return { actor, team, provider, connection };
    }

    function platform(client: WorkOS) {
        return {
            resolvePlatform: vi.fn(() => ({
                available: true as const,
                clientId: "client_exact",
                client,
                runtimeFingerprint: "workos-platform:v1:exact",
            })),
            resolveServerIdentityId: vi.fn(async () => "server_home"),
        };
    }

    it("keeps the local organization binding unchanged when WorkOS cannot open its portal", async () => {
        const fixture = await createFixture({ organizationId: null, connectionId: null });
        const generateLink = vi.fn().mockRejectedValueOnce(new Error("WorkOS 403"))
            .mockResolvedValue({ link: "https://setup.workos.test/recovered" });
        const dependencies = platform({
            organizations: { getOrganizationByExternalId: vi.fn(async () => ({ id: "org_portal_unavailable", name: "Acme Team" })) },
            adminPortal: { generateLink },
        } as unknown as WorkOS);
        const input = {
            ...interactiveAuthentication, actorAccountId: fixture.actor.id, teamId: fixture.team.id,
            connectionId: fixture.connection.id, intent: "sso" as const,
            env: { HAPPIER_WEBAPP_URL: "https://app.example.test" },
        };
        expect(await createTeamWorkosAdminPortalLink(input, dependencies))
            .toEqual({ ok: false, error: "identity_provider_unavailable" });
        expect(await db.teamIdentityConnection.findUnique({ where: { id: fixture.connection.id } }))
            .toMatchObject({ revision: fixture.connection.revision, externalReference: {
                v: 1, kind: "workos_sso", organizationId: null, connectionId: null,
            } });
        expect(await createTeamWorkosAdminPortalLink(input, dependencies))
            .toEqual({ ok: true, value: { url: "https://setup.workos.test/recovered" } });
        expect(await db.teamIdentityConnection.findUnique({ where: { id: fixture.connection.id } }))
            .toMatchObject({ externalReference: {
                v: 1, kind: "workos_sso", organizationId: "org_portal_unavailable", connectionId: null,
            } });
    });

    it("revalidates only the selected Broker WorkOS connection before enabling it", async () => {
        const organizationId = "org_reenable";
        const connectionId = "conn_selected";
        const fixture = await createFixture({ organizationId, connectionId });
        const homeId = "happier-home";
        const brokerId = "workos-broker";
        const operatorEntryDigest = Buffer.alloc(32, 1).toString("base64url");
        const entryDigest = Buffer.alloc(32, 2).toString("base64url");
        const permissionDigest = Buffer.alloc(32, 3).toString("base64url");
        const permissionId = "3c67d92a-3730-4bdb-b9d6-4bc3050a1e65";
        const setupOperationId = "79069a9c-9fa0-4e31-beb6-ec539a02a8b7";
        await db.teamIdentityConnection.update({ where: { id: fixture.connection.id }, data: {
            externalReference: {
                v: 1, kind: "workos_sso", organizationId, connectionId,
                brokerOrganization: { organizationId, setupOperationId, entryDigest, operatorEntryDigest,
                    permission: { permissionId, permissionDigest } },
            },
            firstEnabledAt: new Date("2026-11-01T00:00:00.000Z"),
        } });
        const brokerOrigin = "https://workos-broker.test";
        const env = composeHomeConfigEnv({
            base: { HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: "internal-test-token" },
            settingsValues: { [HOME_WORKOS_BROKER_SETTING]: {
                homeId, brokerId, entryDigest: operatorEntryDigest, permissionId, permissionDigest, clientId: "client_exact",
            } },
            policyValues: {}, openedSecrets: {},
        }, { snapshot: true });
        const input = { ...interactiveAuthentication, v: 1 as const, actorAccountId: fixture.actor.id,
            teamId: fixture.team.id, connectionId: fixture.connection.id, expectedRevision: fixture.connection.revision,
            enabled: true, env };
        const other = { connectionId: "other_connection", displayName: "Another IdP", strategy: "saml", status: "active" };
        const selected = { ...other, connectionId, displayName: "Exact IdP" };
        const refusal = "workos_organization_link_required";
        const responses = [
            { ok: false, errorCode: refusal, error: refusal },
            { ok: true, result: { connections: [other] } },
            { ok: true, result: { connections: [other, selected] } },
        ];
        const requests: { url: string; input: unknown }[] = [];
        const brokerFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
            requests.push({ url: String(url), input: JSON.parse(String(init?.body)) });
            return Response.json(responses.shift());
        });
        try {
            expect(await setTeamIdentityConnectionEnabledForActor(input)).toEqual({ ok: false, error: refusal });
            expect(await setTeamIdentityConnectionEnabledForActor(input)).toEqual({ ok: false, error: "workos_connection_mismatch" });
            expect(await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: fixture.connection.id } }))
                .toMatchObject({ enabled: false, externalReference: { organizationId, connectionId },
                    lastObservation: { presentation: { status: "missing" } } });
            const listed = await listTeamIdentityConnectionsForActor(input);
            expect(listed).toMatchObject({ ok: true, value: { items: [expect.objectContaining({
                allowedActions: expect.arrayContaining(["teams.identity.connections.enable"]),
            })] } });
            expect(await setTeamIdentityConnectionEnabledForActor(input)).toMatchObject({
                ok: true, value: { enabled: true, externalReference: { organizationId, connectionId },
                    lastObservation: { presentation: { displayName: "Exact IdP", status: "active" } } },
            });
            const request = { url: brokerOrigin + BROKER_JOBS_PATH_V1, input: {
                scopedRead: { v: 1, homeId, brokerId, owner: { kind: "team", teamId: fixture.team.id },
                    entryDigest, permissionId, permissionDigest, actionId: WORKOS_BROKER_ACTIONS.listConnections },
                input: { organizationId, setupOperationId },
            } };
            expect(requests).toEqual([request, request, request]);
        } finally {
            brokerFetch.mockRestore();
        }
    });

    it("retains disabled WorkOS removal on a Broker Home without a usable binding", async () => {
        const fixture = await createFixture({ organizationId: "org_broker_remove", connectionId: "conn_broker_remove" });
        await db.teamIdentityConnection.update({ where: { id: fixture.connection.id }, data: {
            enabled: true, firstEnabledAt: new Date("2026-11-01T00:00:00.000Z"),
        } });
        const deleteConnection = vi.fn(async () => undefined);
        const dependencies = platform({ sso: {
            getConnection: vi.fn(async () => ({ id: "conn_broker_remove", organizationId: "org_broker_remove", name: "Exact IdP", type: "SAML", state: "active" })),
            deleteConnection,
        } } as unknown as WorkOS);
        const input = { ...interactiveAuthentication, v: 1 as const, actorAccountId: fixture.actor.id,
            teamId: fixture.team.id, connectionId: fixture.connection.id, expectedRevision: fixture.connection.revision,
            env: { HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: "https://workos-broker.test" } };
        expect(await removeTeamIdentityConnectionForActor(input, dependencies)).toEqual({
            ok: true, value: { outcome: "disabled_pending_completion", reason: "workos_platform_unavailable" },
        });
        expect(deleteConnection).not.toHaveBeenCalled();
        expect(await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: fixture.connection.id } }))
            .toMatchObject({ enabled: false, externalReference: { organizationId: "org_broker_remove", connectionId: "conn_broker_remove" } });
    });

    it("reports disabled pending removal after WorkOS refuses deletion and resumes with the existing removal", async () => {
        const fixture = await createFixture({ organizationId: "org_remove_pending", connectionId: "conn_remove_pending" });
        await db.teamIdentityConnection.update({ where: { id: fixture.connection.id }, data: {
            enabled: true, firstEnabledAt: new Date("2026-11-01T00:00:00.000Z"),
        } });
        const deleteConnection = vi.fn().mockRejectedValueOnce(Object.assign(new Error("WorkOS denied deletion"), { status: 403 }))
            .mockResolvedValue(undefined);
        const dependencies = platform({ sso: {
            getConnection: vi.fn(async () => ({
                id: "conn_remove_pending", organizationId: "org_remove_pending", name: "Acme SSO", type: "SAML", state: "active",
            })),
            deleteConnection,
        } } as unknown as WorkOS);
        const input = { ...interactiveAuthentication, v: 1 as const, actorAccountId: fixture.actor.id,
            teamId: fixture.team.id, connectionId: fixture.connection.id, expectedRevision: fixture.connection.revision, env: {} };
        const result = await removeTeamIdentityConnectionForActor(input, dependencies);
        expect(result).toEqual({
            ok: true, value: { outcome: "disabled_pending_completion", reason: "identity_provider_unavailable" },
        });
        if (!result.ok) throw new Error(result.error);
        expect(TeamIdentityConnectionRemoveResultV1Schema.parse(result.value)).toEqual(result.value);
        const retained = await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: fixture.connection.id } });
        expect(retained.enabled).toBe(false);
        expect(await removeTeamIdentityConnectionForActor({ ...input, expectedRevision: retained.revision }, dependencies))
            .toEqual({ ok: true, value: { outcome: "removed" } });
        expect(await db.teamIdentityConnection.findUnique({ where: { id: fixture.connection.id } })).toBeNull();
    });

    it("retains disabled configuration when final storage acquisition fails after WorkOS deletion, then resumes removal", async () => {
        const fixture = await createFixture({ organizationId: "org_storage_pending", connectionId: "conn_storage_pending" });
        await db.teamIdentityConnection.update({ where: { id: fixture.connection.id }, data: {
            enabled: true, firstEnabledAt: new Date("2026-11-01T00:00:00.000Z"),
        } });
        let deleted = false;
        let acquisitionFailed = false;
        const transaction = db.$transaction;
        const dependencies = platform({ sso: {
            getConnection: vi.fn(async () => {
                if (deleted) throw Object.assign(new Error("Not found"), { status: 404 });
                return { id: "conn_storage_pending", organizationId: "org_storage_pending", name: "Acme SSO", type: "SAML", state: "active" };
            }),
            deleteConnection: vi.fn(async () => {
                deleted = true;
                // Database transaction acquisition is the genuine persistence boundary;
                // the preceding disable transaction and the resumed removal stay real.
                db.$transaction = new Proxy(transaction, { apply() {
                    acquisitionFailed = true;
                    throw new TransactionAcquisitionUnavailableError(new Error("Pool unavailable"));
                } });
            }),
        } } as unknown as WorkOS);
        const input = { ...interactiveAuthentication, v: 1 as const, actorAccountId: fixture.actor.id,
            teamId: fixture.team.id, connectionId: fixture.connection.id, expectedRevision: fixture.connection.revision, env: {} };
        let result: Awaited<ReturnType<typeof removeTeamIdentityConnectionForActor>> | undefined;
        let failure: unknown;
        try { result = await removeTeamIdentityConnectionForActor(input, dependencies); }
        catch (error) { failure = error; }
        finally { db.$transaction = transaction; }
        const retained = await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: fixture.connection.id } });
        expect(deleted).toBe(true);
        expect(acquisitionFailed).toBe(true);
        expect(retained.enabled).toBe(false);
        expect(failure).toBeUndefined();
        expect(result).toEqual({ ok: true, value: { outcome: "disabled_pending_completion" } });
        expect(await removeTeamIdentityConnectionForActor({ ...input, expectedRevision: retained.revision }, dependencies))
            .toEqual({ ok: true, value: { outcome: "removed" } });
        expect(await db.teamIdentityConnection.findUnique({ where: { id: fixture.connection.id } })).toBeNull();
    });

    it("creates Home company bindings without a Team and keeps administrator mutations closed", async () => {
        const owner = await db.account.create({ data: { homeRole: "owner" } });
        const otherOwner = await db.account.create({ data: { homeRole: "owner" } });
        const admin = await db.account.create({ data: { homeRole: "admin" } });
        const dependencies = platform({} as WorkOS);
        const teamCount = await db.team.count();
        const [created, concurrent] = await Promise.all([owner, otherOwner].map((actor) => createTeamWorkosConnection({
            ...interactiveAuthentication, v: 1, teamId: null,
            actorAccountId: actor.id, displayName: "Company SSO", env: {},
        }, dependencies)));
        expect(created.ok).toBe(true);
        if (!created.ok) throw new Error(created.error);
        expect(concurrent).toEqual(created);
        expect(created.value).toMatchObject({ teamId: null, provider: { kind: "workos_sso", displayName: "Company SSO" } });
        expect(await db.team.count()).toBe(teamCount);
        expect(await db.identityProviderInstance.findUnique({ where: { id: created.value.provider.id } }))
            .toMatchObject({ ownerTeamId: null });
        expect(await createTeamWorkosConnection({
            ...interactiveAuthentication, v: 1, teamId: null,
            actorAccountId: owner.id, displayName: "Company SSO", env: {},
        }, dependencies)).toEqual(created);
        expect(await listTeamIdentityConnectionsForActor({ teamId: null, actorAccountId: admin.id, env: {} }))
            .toMatchObject({ ok: true, value: { items: [{ id: created.value.id, allowedActions: [] }] } });
        dependencies.resolvePlatform.mockClear();
        expect(await createTeamWorkosAdminPortalLink({
            ...interactiveAuthentication, actorAccountId: admin.id, teamId: null,
            connectionId: created.value.id, intent: "sso", env: {},
        }, dependencies)).toEqual({ ok: false, error: "home_forbidden" });
        expect(dependencies.resolvePlatform).not.toHaveBeenCalled();
        expect(await db.homeAdministrationEvent.findFirst({ where: { targetId: created.value.provider.id } }))
            .toMatchObject({ action: "identity_provider.create" });
    });

    it("authorizes the Team actor before resolving the platform or calling WorkOS", async () => {
        const fixture = await createFixture({
            organizationId: "org_exact",
            connectionId: null,
            member: false,
        });
        const dependencies = platform({} as WorkOS);

        await expect(createTeamWorkosAdminPortalLink({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            intent: "sso",
            env: { HAPPIER_WEBAPP_URL: "https://app.example.test" },
        }, dependencies)).resolves.toEqual({ ok: false, error: "team_not_found" });

        expect(dependencies.resolvePlatform).not.toHaveBeenCalled();
        expect(dependencies.resolveServerIdentityId).not.toHaveBeenCalled();

        await expect(createTeamWorkosConnection({
            ...interactiveAuthentication,
            v: 1,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            env: {},
        }, dependencies)).resolves.toEqual({ ok: false, error: "team_not_found" });
        expect(dependencies.resolvePlatform).not.toHaveBeenCalled();
        await expect(db.identityProviderInstance.count({
            where: { ownerTeamId: fixture.team.id, kind: "workos_sso" },
        })).resolves.toBe(1);
    });

    it("starts and consumes a disabled Home test without admitting an identity, then refuses stale results", async () => {
        const owner = await db.account.create({ data: { homeRole: "owner" } });
        const provider = await db.identityProviderInstance.create({ data: {
            ownerTeamId: null, kind: "workos_sso", displayName: "Home test SSO", enabled: true,
            config: { v: 1, kind: "workos_sso" },
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: null, providerInstanceId: provider.id,
            externalReference: { v: 1, kind: "workos_sso", organizationId: "org_home_test", connectionId: "conn_home_test" },
            settings: { v: 1, kind: "workos_sso" }, createdByAccountId: owner.id,
        } });
        const readAdmissionState = async () => await Promise.all([
            db.account.count(), db.accountIdentity.count(), db.team.count(), db.teamMembership.count(),
            db.accountApiToken.count(), db.teamProvisionedIdentity.count(), db.teamDirectorySource.count(),
        ]);
        const before = await readAdmissionState();
        const env = {
            WORKOS_API_KEY: "sk_test_exact", WORKOS_CLIENT_ID: "client_exact",
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test", HAPPIER_WEBAPP_URL: "https://app.example.test",
        };
        const input = {
            ...interactiveAuthentication, v: 1 as const, actorAccountId: owner.id, teamId: null,
            connectionId: connection.id, env,
        };
        const result = await startTeamIdentityConnectionTestForActor({
            ...input, expectedRevision: 1,
        });
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(new URL(result.value.authorizeUrl).searchParams.get("connection")).toBe("conn_home_test");
        const stored = await db.repeatKey.findUniqueOrThrow({ where: { key: `oauth_state_${result.value.attemptId}` } });
        expect(JSON.parse(stored.value)).toMatchObject({ securityBinding: {
            provider: { id: provider.id, context: { kind: "home" } },
            connection: { id: connection.id, revision: 1 }, purpose: "identity_connection_test",
        } });
        expect(await readAdmissionState()).toEqual(before);
        const securityBinding = oauthSecurityBindingSchema.parse(JSON.parse(stored.value).securityBinding);
        const testedAt = new Date();
        const createResult = async () => await createIdentityConnectionTestResult({
            initiatorAccountId: owner.id, securityBinding, providerUserId: "profile_home_test",
            testedAt, expiresAt: stored.expiresAt,
        });
        const successful = await createResult();
        expect(await consumeTeamIdentityConnectionTestForActor({ ...input, resultHandle: successful.resultHandle }))
            .toMatchObject({ ok: true, value: { connection: { id: connection.id, teamId: null, enabled: false } } });
        expect(await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: connection.id } }))
            .toMatchObject({ enabled: false, firstEnabledAt: null, revision: 1, lastSuccessfulTestAt: testedAt });
        expect(await readAdmissionState()).toEqual(before);
        expect(await consumeTeamIdentityConnectionTestForActor({ ...input, resultHandle: successful.resultHandle }))
            .toEqual({ ok: false, error: "identity_connection_test_invalid" });

        const stale = await createResult();
        expect(await inTx((tx) => updateTeamIdentityConnectionInTx(tx, {
            id: connection.id, teamId: null, expectedRevision: 1,
            settings: { v: 1, kind: "workos_sso" },
        }))).toMatchObject({ status: "applied" });
        expect(await consumeTeamIdentityConnectionTestForActor({ ...input, resultHandle: stale.resultHandle }))
            .toEqual({ ok: false, error: "identity_connection_test_invalid" });
        expect(await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: connection.id } }))
            .toMatchObject({ enabled: false, firstEnabledAt: null, revision: 2, lastSuccessfulTestAt: testedAt });
        expect(await readAdmissionState()).toEqual(before);
    });

    it("uses the shared Home Portal, selection and disable/removal lifecycle while rejecting Directory Sync", async () => {
        const owner = await db.account.create({ data: { homeRole: "owner" } });
        const provider = await db.identityProviderInstance.create({ data: {
            ownerTeamId: null, kind: "workos_sso", displayName: "Company lifecycle SSO", enabled: true,
            config: { v: 1, kind: "workos_sso" },
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: null, providerInstanceId: provider.id,
            externalReference: { v: 1, kind: "workos_sso", organizationId: null, connectionId: null },
            settings: { v: 1, kind: "workos_sso" }, createdByAccountId: owner.id,
        } });
        const env = {
            WORKOS_API_KEY: "sk_test_exact", WORKOS_CLIENT_ID: "client_exact",
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test", HAPPIER_WEBAPP_URL: "https://app.example.test",
        };
        const generateLink = vi.fn(async () => ({ link: "https://setup.workos.test/portal" }));
        const getConnection = vi.fn(async () => ({
            id: "conn_home_lifecycle", organizationId: "org_home_lifecycle", name: "Company SSO", type: "SAML", state: "active",
        }));
        const deleteConnection = vi.fn(async () => undefined);
        const dependencies = platform({
            organizations: { getOrganizationByExternalId: vi.fn(async () => ({ id: "org_home_lifecycle", name: "Company" })) },
            adminPortal: { generateLink }, sso: { getConnection, deleteConnection },
        } as unknown as WorkOS);
        const input = { ...interactiveAuthentication, teamId: null, actorAccountId: owner.id, connectionId: connection.id, env };
        expect(await createTeamWorkosAdminPortalLink({ ...input, intent: "dsync" }, dependencies))
            .toEqual({ ok: false, error: "identity_connection_invalid" });
        expect(generateLink).not.toHaveBeenCalled();
        expect(await createTeamWorkosAdminPortalLink({ ...input, intent: "sso" }, dependencies)).toMatchObject({ ok: true });
        expect(generateLink).toHaveBeenCalledWith({
            organization: "org_home_lifecycle", intent: "sso",
            returnUrl: `https://app.example.test/settings/home/server_home/sign-in-providers/connections/${connection.id}?purpose=workos_admin_portal`,
        });
        const selected = await setTeamWorkosConnection({ ...input, expectedRevision: 2, workosConnectionId: "conn_home_lifecycle" }, dependencies);
        expect(selected.ok).toBe(true);
        if (!selected.ok) throw new Error(selected.error);
        expect(selected.value.allowedActions).toContain("home.identity.connections.test.start");
        const enabled = await setTeamIdentityConnectionEnabledForActor({ ...input, v: 1, expectedRevision: selected.value.revision, enabled: true }, dependencies);
        expect(enabled.ok).toBe(true);
        if (!enabled.ok) throw new Error(enabled.error);
        const disabled = await setTeamIdentityConnectionEnabledForActor({ ...input, v: 1, expectedRevision: enabled.value.revision, enabled: false }, dependencies);
        expect(disabled.ok).toBe(true);
        if (!disabled.ok) throw new Error(disabled.error);
        expect(await removeTeamIdentityConnectionForActor({ ...input, v: 1, expectedRevision: disabled.value.revision }, dependencies))
            .toEqual({ ok: true, value: { outcome: "removed" } });
        expect(await db.teamIdentityConnection.findUnique({ where: { id: connection.id } })).toBeNull();
        expect(deleteConnection).toHaveBeenCalledWith("conn_home_lifecycle");
        expect(await db.homeAdministrationEvent.findMany({ where: { targetId: provider.id }, select: { action: true } }))
            .toEqual(expect.arrayContaining([{ action: "identity_provider.enable" }, { action: "identity_provider.disable" }, { action: "identity_provider.remove" }]));
    });

    it("protects shared provider bindings and Team Home-method choices before Home removal", async () => {
        const owner = await db.account.create({ data: { homeRole: "owner" } });
        const provider = await db.identityProviderInstance.create({ data: {
            ownerTeamId: null, kind: "workos_sso", displayName: "Shared Home SSO", enabled: true,
            config: { v: 1, kind: "workos_sso" },
        } });
        const externalReference = { v: 1, kind: "workos_sso", organizationId: "org_shared", connectionId: "conn_shared" };
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: null, providerInstanceId: provider.id, externalReference,
            settings: { v: 1, kind: "workos_sso" }, createdByAccountId: owner.id,
        } });
        const team = await db.team.create({ data: { name: "Shared Home authentication", authenticationPolicy: {
            v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: provider.id }],
        } } });
        await db.teamIdentityConnection.create({ data: {
            teamId: team.id, providerInstanceId: provider.id, externalReference,
            settings: { v: 1, kind: "workos_sso" },
        } });
        const result = await preflightTeamIdentityConnectionRemovalForActor({
            ...interactiveAuthentication, v: 1, teamId: null, actorAccountId: owner.id,
            connectionId: connection.id, expectedRevision: 1, env: {},
        });
        expect(result).toMatchObject({ ok: true, value: { canRemove: false,
            blockers: expect.arrayContaining(["identity_connection_in_use", "team_authentication_policy_in_use"]),
        } });
        const dependencies = platform({} as WorkOS);
        expect(await removeTeamIdentityConnectionForActor({
            ...interactiveAuthentication, v: 1, teamId: null, actorAccountId: owner.id,
            connectionId: connection.id, expectedRevision: 1, env: {},
        }, dependencies)).toEqual({ ok: false, error: "identity_provider_in_use" });
        expect(dependencies.resolvePlatform).not.toHaveBeenCalled();
        expect(await db.teamIdentityConnection.count({ where: { providerInstanceId: provider.id } })).toBe(2);
    });

    it("opens the Home's WorkOS organization only for who may manage sign-in for the Home", async () => {
        const admin = await db.account.create({ data: {} });
        const homeOwner = await db.account.create({ data: { homeRole: "owner" } });
        const env = { WORKOS_API_KEY: "sk_test_exact", WORKOS_CLIENT_ID: "client_exact",
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test", HAPPIER_WEBAPP_URL: "https://app.example.test" };
        const connect = async (teamId: string | null, providerInstanceId: string, organizationId: string) => await db.teamIdentityConnection.create({ data: {
            teamId, providerInstanceId, settings: { v: 1, kind: "workos_sso" },
            externalReference: { v: 1, kind: "workos_sso", organizationId, connectionId: null },
        } });
        const homeProvider = async () => await db.identityProviderInstance.create({ data: {
            ownerTeamId: null, kind: "workos_sso", displayName: "Company SSO", enabled: true, config: { v: 1, kind: "workos_sso" } } });
        const team = await db.team.create({ data: { name: "Company Team" } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: admin.id, role: TeamRole.owner, status: TeamMembershipStatus.active },
            { teamId: team.id, accountId: homeOwner.id, role: TeamRole.owner, status: TeamMembershipStatus.active },
        ] });
        const shared = await homeProvider();
        const ownOnly = await homeProvider();
        await connect(null, shared.id, "org_home_portal");
        const throughHome = await connect(team.id, shared.id, "org_home_portal");
        const ownOrganization = await connect(team.id, ownOnly.id, "org_team_portal");
        const generateLink = vi.fn(async () => ({ link: "https://setup.workos.test/portal" }));
        const dependencies = platform({ adminPortal: { generateLink } } as unknown as WorkOS);
        const open = (actorAccountId: string, connectionId: string) => createTeamWorkosAdminPortalLink({
            ...interactiveAuthentication, actorAccountId, teamId: team.id, connectionId, intent: "sso", env }, dependencies);

        expect(await open(admin.id, throughHome.id)).toEqual({ ok: false, error: "home_forbidden" });
        expect(dependencies.resolvePlatform).not.toHaveBeenCalled();
        expect(generateLink).not.toHaveBeenCalled();
        const listed = await listTeamIdentityConnectionsForActor({ teamId: team.id, actorAccountId: admin.id, env, ...interactiveAuthentication });
        if (!listed.ok) throw new Error(listed.error);
        const actions = new Map(listed.value.items.map(item => [item.id, item.allowedActions]));
        expect(actions.get(throughHome.id)).not.toContain("teams.identity.workos.adminPortalLink.create");
        expect(actions.get(throughHome.id)).toContain("teams.identity.workos.reconcile");
        // The Team's own organization stays theirs, also when the Home owns the provider.
        expect(actions.get(ownOrganization.id)).toContain("teams.identity.workos.adminPortalLink.create");

        expect(await open(homeOwner.id, throughHome.id)).toMatchObject({ ok: true });
        expect(await open(admin.id, ownOrganization.id)).toMatchObject({ ok: true });
        expect(generateLink.mock.calls).toMatchObject([[{ organization: "org_home_portal" }], [{ organization: "org_team_portal" }]]);
    });

    it("binds directory-recovery portal links to the exact current WorkOS source", async () => {
        const fixture = await createFixture({ organizationId: "org_exact", connectionId: null });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: fixture.team.id,
                kind: "workos_directory",
                state: "needs_attention",
                displayName: "Primary directory",
                externalSourceKey: "workos:org_exact:directory_exact",
                bindingConfig: { v: 1, kind: "workos_directory", workosDirectoryId: "directory_exact" },
                teamIdentityConnectionId: fixture.connection.id,
            },
        });
        const otherProvider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: fixture.team.id,
                kind: "workos_sso",
                displayName: "Other WorkOS",
                enabled: true,
                config: { v: 1, kind: "workos_sso" },
            },
        });
        const otherConnection = await db.teamIdentityConnection.create({
            data: {
                teamId: fixture.team.id,
                providerInstanceId: otherProvider.id,
                externalReference: {
                    v: 1,
                    kind: "workos_sso",
                    organizationId: "org_other",
                    connectionId: null,
                },
                settings: { v: 1, kind: "workos_sso" },
                createdByAccountId: fixture.actor.id,
            },
        });
        const portalDependencies = platform({} as WorkOS);
        // The provider call is intentionally irrelevant to these failures: the
        // current source binding must fail before any external work begins.
        await expect(createTeamWorkosAdminPortalLink({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: otherConnection.id,
            directorySourceId: source.id,
            intent: "dsync",
            env: {},
        }, portalDependencies)).resolves.toEqual({ ok: false, error: "identity_connection_invalid" });
        expect(portalDependencies.resolvePlatform).not.toHaveBeenCalled();

        const generateLink = vi.fn(async () => ({ link: "https://setup.workos.test/dsync" }));
        const exactDependencies = platform({
            adminPortal: { generateLink },
        } as unknown as WorkOS);
        await expect(createTeamWorkosAdminPortalLink({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            directorySourceId: source.id,
            intent: "dsync",
            env: { HAPPIER_WEBAPP_URL: "https://app.example.test" },
        }, exactDependencies)).resolves.toEqual({
            ok: true,
            value: { url: "https://setup.workos.test/dsync" },
        });
        expect(generateLink).toHaveBeenCalledWith(expect.objectContaining({
            organization: "org_exact",
            intent: "dsync",
            returnUrl: `https://app.example.test/settings/teams/server_home/${fixture.team.id}/authentication/directory/${source.id}?purpose=workos_admin_portal`,
        }));
        await expect(createTeamWorkosAdminPortalLink({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            intent: "dsync",
            env: { HAPPIER_WEBAPP_URL: "https://app.example.test" },
        }, exactDependencies)).resolves.toMatchObject({ ok: true });
        expect(generateLink).toHaveBeenLastCalledWith(expect.objectContaining({
            organization: "org_exact",
            intent: "dsync",
            returnUrl: `https://app.example.test/settings/teams/server_home/${fixture.team.id}/authentication/directory?purpose=workos_admin_portal`,
        }));
    });

    it("removes a replaced WorkOS connection only when nothing else signs in through it", async () => {
        const old = await createFixture({ organizationId: "org_replaced", connectionId: "conn_same" });
        const replacementProvider = await db.identityProviderInstance.create({ data: {
            ownerTeamId: old.team.id, kind: "workos_sso", displayName: "New SSO", enabled: true, config: { v: 1, kind: "workos_sso" } } });
        const reference = { v: 1, kind: "workos_sso", organizationId: "org_replaced" };
        const replacement = await db.teamIdentityConnection.create({ data: {
            teamId: old.team.id, providerInstanceId: replacementProvider.id, enabled: true, firstEnabledAt: new Date("2026-11-01T00:00:00.000Z"),
            externalReference: { ...reference, connectionId: "conn_same" }, settings: { v: 1, kind: "workos_sso" },
        } });
        await db.teamIdentityConnection.update({ where: { id: old.connection.id }, data: { enabled: true, firstEnabledAt: new Date("2026-10-01T00:00:00.000Z") } });
        const deleteConnection = vi.fn(async () => undefined);
        const dependencies = platform({ sso: { deleteConnection, getConnection: vi.fn(async (id: string) => ({
            id, organizationId: "org_replaced", name: "Acme SSO", type: "SAML", state: "active" })) } } as unknown as WorkOS);
        const input = { ...interactiveAuthentication, v: 1 as const, actorAccountId: old.actor.id, teamId: old.team.id,
            connectionId: old.connection.id, expectedRevision: old.connection.revision, env: {} };

        expect(await preflightTeamIdentityConnectionRemovalForActor(input))
            .toMatchObject({ ok: true, value: { canRemove: false, blockers: ["identity_connection_in_use"] } });
        expect(await removeTeamIdentityConnectionForActor(input, dependencies)).toEqual({ ok: false, error: "identity_provider_in_use" });
        expect(deleteConnection).not.toHaveBeenCalled();
        expect(await db.teamIdentityConnection.findUnique({ where: { id: old.connection.id } })).toMatchObject({ enabled: true });

        // With its own connection at WorkOS, the replacement keeps signing people in while the old one goes.
        const separate = await db.teamIdentityConnection.update({ where: { id: replacement.id }, data: {
            externalReference: { ...reference, connectionId: "conn_new" } } });
        expect(await removeTeamIdentityConnectionForActor(input, dependencies)).toEqual({ ok: true, value: { outcome: "removed" } });
        expect(deleteConnection.mock.calls).toEqual([["conn_same"]]);
        expect(await db.teamIdentityConnection.findUnique({ where: { id: replacement.id } })).toEqual(separate);
    });

    it("removes a Team's own use of a company sign-in that another Team uses too", async () => {
        const provider = await db.identityProviderInstance.create({ data: {
            ownerTeamId: null, kind: "oidc", displayName: "Company OIDC", enabled: true, config: { v: 1, kind: "oidc",
                issuer: "https://id.example.test", clientId: "happier", clientAuthenticationMethod: "client_secret_post",
                scopes: "openid profile email", httpTimeoutSeconds: 30, allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                claims: { login: "preferred_username", email: "email", groups: "groups" }, fetchUserInfo: false, storeRefreshToken: false,
                ui: { buttonColor: null, iconHint: "oidc" } },
        } });
        const actor = await db.account.create({ data: {} });
        const [team, otherTeam] = await Promise.all(["One", "Two"].map(name => db.team.create({ data: { name } })));
        await db.teamMembership.create({ data: { teamId: team!.id, accountId: actor.id, role: TeamRole.owner, status: TeamMembershipStatus.active } });
        const [connection, other] = await Promise.all([team!, otherTeam!].map(({ id }) => db.teamIdentityConnection.create({ data: {
            teamId: id, providerInstanceId: provider.id, externalReference: { v: 1, kind: "oidc" },
            settings: { v: 1, kind: "oidc", allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [] },
        } })));
        expect(await removeTeamIdentityConnectionForActor({ ...interactiveAuthentication, v: 1, actorAccountId: actor.id, teamId: team!.id,
            connectionId: connection!.id, expectedRevision: connection!.revision, env: {} })).toEqual({ ok: true, value: { outcome: "removed" } });
        expect(await db.teamIdentityConnection.findUnique({ where: { id: other!.id } })).toEqual(other);
        expect(await db.identityProviderInstance.findUnique({ where: { id: provider.id } })).toMatchObject({ enabled: true });
    });

    it("does not create a provider or draft when the Home WorkOS platform is unavailable", async () => {
        const actor = await db.account.create({ data: {} });
        const team = await db.team.create({ data: { name: "Unavailable WorkOS" } });
        await db.teamMembership.create({ data: {
            teamId: team.id,
            accountId: actor.id,
            role: TeamRole.owner,
            status: TeamMembershipStatus.active,
        } });

        await expect(createTeamWorkosConnection({
            ...interactiveAuthentication,
            v: 1,
            actorAccountId: actor.id,
            teamId: team.id,
            env: {},
        }, {
            resolvePlatform: () => ({
                available: false,
                code: "workos_platform_unavailable",
                reason: "not_configured",
            }),
        })).resolves.toEqual({ ok: false, error: "workos_platform_unavailable" });
        await expect(db.identityProviderInstance.count({ where: { ownerTeamId: team.id } })).resolves.toBe(0);
        await expect(db.teamIdentityConnection.count({ where: { teamId: team.id } })).resolves.toBe(0);
    });

    it("reuses the one canonical WorkOS provider and Team connection on create replay", async () => {
        const actor = await db.account.create({ data: {} });
        const team = await db.team.create({ data: { name: "Idempotent WorkOS" } });
        await db.teamMembership.create({ data: {
            teamId: team.id,
            accountId: actor.id,
            role: TeamRole.owner,
            status: TeamMembershipStatus.active,
        } });
        const dependencies = platform({} as WorkOS);
        const input = {
            v: 1 as const,
            actorAccountId: actor.id,
            teamId: team.id,
            env: {},
            authenticationAuthority: "present_user" as const,
        };

        const created = await createTeamWorkosConnection(input, dependencies);
        expect(created.ok).toBe(true);
        if (!created.ok) return;
        const changeAfterCreate = await db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: actor.id,
                    kind: "account",
                    entityId: TEAM_CHANGE_ENTITY_ID,
                },
            },
        });
        await expect(createTeamWorkosConnection(input, dependencies)).resolves.toEqual(created);
        await expect(db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: actor.id,
                    kind: "account",
                    entityId: TEAM_CHANGE_ENTITY_ID,
                },
            },
        })).resolves.toMatchObject({ cursor: changeAfterCreate.cursor });
        await expect(db.identityProviderInstance.count({
            where: { ownerTeamId: team.id, kind: "workos_sso" },
        })).resolves.toBe(1);
        await expect(db.teamIdentityConnection.count({ where: { teamId: team.id } })).resolves.toBe(1);
    });

    it("recovers an activated namespace with a coexisting new provider connection and leaves the old one immutable", async () => {
        const actor = await db.account.create({ data: {} });
        const team = await db.team.create({ data: { name: "Recovering WorkOS" } });
        await db.teamMembership.create({ data: {
            teamId: team.id,
            accountId: actor.id,
            role: TeamRole.owner,
            status: TeamMembershipStatus.active,
        } });
        let upstream = [
            { id: "conn_old", organizationId: "org_recover", name: "Acme Okta", type: "SAML", state: "active" },
        ];
        const dependencies = platform({
            organizations: {
                getOrganizationByExternalId: vi.fn(async () => ({ id: "org_recover", name: "Recovering WorkOS" })),
                createOrganization: vi.fn(),
            },
            adminPortal: { generateLink: vi.fn(async () => ({ link: "https://setup.workos.test/portal" })) },
            sso: {
                listConnections: vi.fn(async () => ({ data: upstream, listMetadata: { after: null } })),
                getConnection: vi.fn(async (id: string) => upstream.find((row) => row.id === id)),
            },
        } as unknown as WorkOS);
        const input = {
            ...interactiveAuthentication,
            v: 1 as const,
            actorAccountId: actor.id,
            teamId: team.id,
            env: { HAPPIER_WEBAPP_URL: "https://app.example.test" },
        };
        const setUp = async (connectionId: string) => {
            await expect(createTeamWorkosAdminPortalLink({ ...input, connectionId, intent: "sso" }, dependencies))
                .resolves.toMatchObject({ ok: true });
            const { revision } = await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: connectionId } });
            return await reconcileTeamWorkosConnection({ ...input, connectionId, expectedRevision: revision }, dependencies);
        };

        const original = await createTeamWorkosConnection(input, dependencies);
        if (!original.ok) throw new Error(`create failed: ${original.error}`);
        await expect(setUp(original.value.id)).resolves.toMatchObject({ ok: true, value: { outcome: "connected" } });
        const configured = await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: original.value.id } });
        await expect(inTx((tx) => setTeamIdentityConnectionEnabledInTx(tx, {
            id: original.value.id,
            teamId: team.id,
            expectedRevision: configured.revision,
            enabled: true,
        }))).resolves.toMatchObject({ status: "applied" });

        // The IdP connection is replaced upstream. The activated namespace is retained for diagnosis.
        upstream = [{ id: "conn_new", organizationId: "org_recover", name: "Acme Entra", type: "SAML", state: "active" }];
        const enabled = await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: original.value.id } });
        await expect(reconcileTeamWorkosConnection({
            ...input,
            connectionId: original.value.id,
            expectedRevision: enabled.revision,
        }, dependencies)).resolves.toMatchObject({ ok: true, value: { outcome: "needs_attention" } });

        // Recovery creates a new provider instance/Team connection beside the old one (child 03 §6.3.7).
        const replacement = await createTeamWorkosConnection(input, dependencies);
        if (!replacement.ok) throw new Error(`replacement failed: ${replacement.error}`);
        expect(replacement.value.id).not.toBe(original.value.id);
        expect(replacement.value.provider.id).not.toBe(original.value.provider.id);
        await expect(createTeamWorkosConnection(input, dependencies)).resolves.toMatchObject({
            ok: true,
            value: { id: replacement.value.id },
        });
        await expect(setUp(replacement.value.id)).resolves.toMatchObject({
            ok: true,
            value: {
                outcome: "connected",
                connection: { externalReference: { organizationId: "org_recover", connectionId: "conn_new" } },
            },
        });

        const old = await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: original.value.id } });
        expect(old.externalReference).toEqual({
            v: 1,
            kind: "workos_sso",
            organizationId: "org_recover",
            connectionId: "conn_old",
        });
        expect(old.enabled).toBe(true);
        expect(old.firstEnabledAt).not.toBeNull();
        await expect(db.teamIdentityConnection.count({ where: { teamId: team.id } })).resolves.toBe(2);
        await expect(db.identityProviderInstance.count({
            where: { ownerTeamId: team.id, kind: "workos_sso" },
        })).resolves.toBe(2);
    });

    it("resumes deterministic organization setup and returns an unpersisted exact-Team portal link", async () => {
        const fixture = await createFixture({ organizationId: null, connectionId: null });
        const getOrganizationByExternalId = vi.fn(async () => ({ id: "org_exact", name: "Acme Team" }));
        const generateLink = vi.fn(async () => ({ link: "https://setup.workos.test/portal" }));
        const dependencies = platform({
            organizations: { getOrganizationByExternalId, createOrganization: vi.fn() },
            adminPortal: { generateLink },
            sso: { listConnections: vi.fn(), getConnection: vi.fn() },
        } as unknown as WorkOS);

        await expect(createTeamWorkosAdminPortalLink({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            intent: "sso",
            env: { HAPPIER_WEBAPP_URL: "https://app.example.test" },
        }, dependencies)).resolves.toEqual({
            ok: true,
            value: { url: "https://setup.workos.test/portal" },
        });

        expect(dependencies.resolvePlatform).toHaveBeenCalledWith(
            expect.anything(),
            { timeoutMs: 30_000, maxRetries: 2 },
        );
        expect(getOrganizationByExternalId).toHaveBeenCalledWith(
            `happier:server_home:team:${fixture.team.id}`,
        );
        expect(generateLink).toHaveBeenCalledWith({
            organization: "org_exact",
            intent: "sso",
            returnUrl: `https://app.example.test/settings/teams/server_home/${fixture.team.id}/authentication/${fixture.connection.id}?purpose=workos_admin_portal`,
        });
        const stored = await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: fixture.connection.id } });
        expect(stored.externalReference).toEqual({
            v: 1,
            kind: "workos_sso",
            organizationId: "org_exact",
            connectionId: null,
        });
        expect(stored.revision).toBe(2);
        expect(JSON.stringify(stored)).not.toContain("setup.workos.test");
    });

    it("requires explicit selection among multiple exact active connections and persists only the fetched choice", async () => {
        const fixture = await createFixture({ organizationId: "org_exact", connectionId: null });
        const rows = [
            { id: "conn_one", organizationId: "org_exact", name: "Acme Okta", type: "SAML", state: "active" },
            { id: "conn_two", organizationId: "org_exact", name: "Acme Entra", type: "SAML", state: "active" },
        ];
        const listConnections = vi.fn(async () => ({ data: rows, listMetadata: { after: null } }));
        const getConnection = vi.fn(async (id: string) => rows.find((row) => row.id === id));
        const dependencies = platform({
            organizations: { getOrganizationByExternalId: vi.fn(), createOrganization: vi.fn() },
            adminPortal: { generateLink: vi.fn() },
            sso: { listConnections, getConnection },
        } as unknown as WorkOS);

        const reconciled = await reconcileTeamWorkosConnection({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            expectedRevision: 1,
            env: {},
        }, dependencies);
        expect(reconciled).toMatchObject({
            ok: true,
            value: {
                outcome: "selection_required",
                connection: { revision: 1 },
                candidates: [
                    { connectionId: "conn_one", displayName: "Acme Okta", status: "active" },
                    { connectionId: "conn_two", displayName: "Acme Entra", status: "active" },
                ],
            },
        });
        expect(getConnection).not.toHaveBeenCalled();

        await expect(setTeamWorkosConnection({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            expectedRevision: 1,
            workosConnectionId: "conn_two",
            env: {},
        }, dependencies)).resolves.toMatchObject({
            ok: true,
            value: {
                revision: 2,
                externalReference: { organizationId: "org_exact", connectionId: "conn_two" },
                lastObservation: {
                    presentation: { displayName: "Acme Entra", status: "active" },
                },
            },
        });
    });

    it("maps a malformed WorkOS connection page to the canonical unavailable result without mutating the binding", async () => {
        const fixture = await createFixture({ organizationId: "org_exact", connectionId: null });
        const dependencies = platform({
            organizations: { getOrganizationByExternalId: vi.fn(), createOrganization: vi.fn() },
            adminPortal: { generateLink: vi.fn() },
            sso: {
                listConnections: vi.fn(async () => ({ data: [] })),
                getConnection: vi.fn(),
            },
        } as unknown as WorkOS);

        await expect(reconcileTeamWorkosConnection({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            expectedRevision: 1,
            env: {},
        }, dependencies)).resolves.toEqual({
            ok: false,
            error: "identity_provider_unavailable",
        });
        await expect(db.teamIdentityConnection.findUniqueOrThrow({
            where: { id: fixture.connection.id },
        })).resolves.toMatchObject({
            revision: 1,
            externalReference: {
                v: 1,
                kind: "workos_sso",
                organizationId: "org_exact",
                connectionId: null,
            },
        });
    });

    it("lets an explicit selection correct a draft choice until the namespace is activated", async () => {
        const fixture = await createFixture({ organizationId: "org_exact", connectionId: "conn_wrong" });
        const rows = [
            { id: "conn_wrong", organizationId: "org_exact", name: "Acme Sandbox", type: "SAML", state: "active" },
            { id: "conn_right", organizationId: "org_exact", name: "Acme Okta", type: "SAML", state: "active" },
        ];
        const getConnection = vi.fn(async (id: string) => rows.find((row) => row.id === id));
        const dependencies = platform({
            organizations: { getOrganizationByExternalId: vi.fn(), createOrganization: vi.fn() },
            adminPortal: { generateLink: vi.fn() },
            sso: { listConnections: vi.fn(), getConnection },
        } as unknown as WorkOS);

        // Never enabled and never linked: child 03 §6.3.7 lets the admin replace the
        // draft choice, and the connection lifecycle owner is what decides that.
        await expect(setTeamWorkosConnection({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            expectedRevision: 1,
            workosConnectionId: "conn_right",
            env: {},
        }, dependencies)).resolves.toMatchObject({
            ok: true,
            value: {
                revision: 2,
                externalReference: { organizationId: "org_exact", connectionId: "conn_right" },
                lastObservation: { presentation: { displayName: "Acme Okta", status: "active" } },
            },
        });

        // Once the exact connection has been enabled it defines the provider
        // namespace that existing AccountIdentity rows were issued under, so the
        // same explicit selection must now fail closed rather than rebind it.
        await db.teamIdentityConnection.update({
            where: { id: fixture.connection.id },
            data: { firstEnabledAt: new Date("2026-09-08T00:00:00.000Z") },
        });
        await expect(setTeamWorkosConnection({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            expectedRevision: 2,
            workosConnectionId: "conn_wrong",
            env: {},
        }, dependencies)).resolves.toEqual({
            ok: false,
            error: "workos_connection_mismatch",
        });
        const unchanged = await db.teamIdentityConnection.findUniqueOrThrow({
            where: { id: fixture.connection.id },
            select: { externalReference: true },
        });
        expect(unchanged.externalReference).toMatchObject({ connectionId: "conn_right" });
    });

    it("retains a missing exact connection as an immutable namespace needing attention", async () => {
        const fixture = await createFixture({ organizationId: "org_exact", connectionId: "conn_stale" });
        const dependencies = platform({
            organizations: { getOrganizationByExternalId: vi.fn(), createOrganization: vi.fn() },
            adminPortal: { generateLink: vi.fn() },
            sso: {
                listConnections: vi.fn(async () => ({ data: [], listMetadata: { after: null } })),
                getConnection: vi.fn(),
            },
        } as unknown as WorkOS);

        const reconciled = await reconcileTeamWorkosConnection({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            expectedRevision: 1,
            // The projected state reads platform availability and the callback
            // origin from the environment, exactly as the list does; the
            // injected client only answers requests.
            env: {
                WORKOS_API_KEY: "sk_test_exact",
                WORKOS_CLIENT_ID: "client_exact",
                HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            },
        }, dependencies);

        expect(reconciled).toMatchObject({
            ok: true,
            value: {
                outcome: "needs_attention",
                connection: {
                    externalReference: { organizationId: "org_exact", connectionId: "conn_stale" },
                    state: "needs_attention",
                },
            },
        });
        await expect(db.teamIdentityConnection.findUniqueOrThrow({
            where: { id: fixture.connection.id },
        })).resolves.toMatchObject({
            externalReference: { v: 1, kind: "workos_sso", organizationId: "org_exact", connectionId: "conn_stale" },
        });
    });

    it("observes the exact selected connection without reopening selection when other active connections exist", async () => {
        const fixture = await createFixture({ organizationId: "org_exact", connectionId: "conn_selected" });
        const dependencies = platform({
            organizations: { getOrganizationByExternalId: vi.fn(), createOrganization: vi.fn() },
            adminPortal: { generateLink: vi.fn() },
            sso: {
                listConnections: vi.fn(async () => ({ data: [
                    { id: "conn_other", organizationId: "org_exact", name: "Other IdP", type: "SAML", state: "active" },
                    { id: "conn_selected", organizationId: "org_exact", name: "Selected IdP", type: "SAML", state: "active" },
                ], listMetadata: { after: null } })),
                getConnection: vi.fn(),
            },
        } as unknown as WorkOS);

        await expect(reconcileTeamWorkosConnection({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            expectedRevision: 1,
            env: {},
        }, dependencies)).resolves.toMatchObject({
            ok: true,
            value: {
                outcome: "connected",
                connection: {
                    externalReference: { connectionId: "conn_selected" },
                    lastObservation: { presentation: { displayName: "Selected IdP" } },
                },
            },
        });
    });

    it("does not rebind a missing exact selection to the only remaining active connection", async () => {
        const fixture = await createFixture({ organizationId: "org_exact", connectionId: "conn_missing" });
        const dependencies = platform({
            organizations: { getOrganizationByExternalId: vi.fn(), createOrganization: vi.fn() },
            adminPortal: { generateLink: vi.fn() },
            sso: {
                listConnections: vi.fn(async () => ({ data: [
                    { id: "conn_replacement", organizationId: "org_exact", name: "Replacement IdP", type: "SAML", state: "active" },
                ], listMetadata: { after: null } })),
                getConnection: vi.fn(),
            },
        } as unknown as WorkOS);

        await expect(reconcileTeamWorkosConnection({
            ...interactiveAuthentication,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            expectedRevision: 1,
            // The projected state reads platform availability and the callback
            // origin from the environment, exactly as the list does; the
            // injected client only answers requests.
            env: {
                WORKOS_API_KEY: "sk_test_exact",
                WORKOS_CLIENT_ID: "client_exact",
                HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            },
        }, dependencies)).resolves.toMatchObject({
            ok: true,
            value: {
                outcome: "needs_attention",
                connection: {
                    externalReference: { connectionId: "conn_missing" },
                    state: "needs_attention",
                },
            },
        });
    });

    it("applies allowed Team provider kinds only to Team bindings across administration, projection and auth", async () => {
        await db.homeGovernancePolicy.create({ data: {
            id: "home", teamProviderPolicy: {
                v: 1, allowedTeamProviderKinds: ["oidc"], teamJitAllowed: false, approvedGitHubEnterpriseOrigins: [],
            },
        } });
        try {
            const owner = await db.account.create({ data: { homeRole: "owner" } });
            const provider = await db.identityProviderInstance.create({ data: {
                kind: "workos_sso", displayName: "Home policy SSO", enabled: true,
                config: { v: 1, kind: "workos_sso" },
            } });
            const connection = await db.teamIdentityConnection.create({ data: {
                teamId: null, providerInstanceId: provider.id, enabled: true, firstEnabledAt: new Date(),
                externalReference: { v: 1, kind: "workos_sso", organizationId: "org_policy", connectionId: "conn_policy" },
                settings: { v: 1, kind: "workos_sso" },
            } });
            const env = {
                WORKOS_API_KEY: "sk_test", WORKOS_CLIENT_ID: "client_test",
                HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test", HAPPIER_WEBAPP_URL: "https://app.example.test",
            };
            expect(await listTeamIdentityConnectionsForActor({ teamId: null, actorAccountId: owner.id, env }))
                .toMatchObject({ ok: true, value: { items: expect.arrayContaining([expect.objectContaining({
                    id: connection.id, state: "connected", allowedActions: expect.arrayContaining(["home.identity.connections.test.start"]),
                })]) } });
            const generateLink = vi.fn(async () => ({ link: "https://setup.workos.test/portal" }));
            const dependencies = platform({ adminPortal: { generateLink } } as unknown as WorkOS);
            expect(await createTeamWorkosAdminPortalLink({
                ...interactiveAuthentication, actorAccountId: owner.id, teamId: null,
                connectionId: connection.id, intent: "sso", env,
            }, dependencies)).toMatchObject({ ok: true });
            expect((await listProviderDescriptors(env)).some(({ reference }) => reference.id === provider.id)).toBe(true);
            expect(await resolveOAuthRuntimeById(env, provider.id)).not.toBeNull();

            const team = await createFixture({ organizationId: "org_team_policy", connectionId: "conn_team_policy" });
            expect(await createTeamWorkosAdminPortalLink({
                ...interactiveAuthentication, actorAccountId: team.actor.id, teamId: team.team.id,
                connectionId: team.connection.id, intent: "sso", env,
            }, dependencies)).toEqual({ ok: false, error: "team_identity_not_allowed" });
            expect(await resolveOAuthRuntimeById(env, team.provider.id, { kind: "team", teamId: team.team.id })).toBeNull();
        } finally {
            await db.homeGovernancePolicy.deleteMany({});
        }
    });

    it("starts one non-mutating test attempt bound to the exact connection revision", async () => {
        const fixture = await createFixture({ organizationId: "org_exact", connectionId: "conn_exact" });
        const env = {
            WORKOS_API_KEY: "sk_test_exact",
            WORKOS_CLIENT_ID: "client_exact",
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://app.example.test",
        };

        const result = await startTeamIdentityConnectionTestForActor({
            ...interactiveAuthentication,
            v: 1,
            actorAccountId: fixture.actor.id,
            teamId: fixture.team.id,
            connectionId: fixture.connection.id,
            expectedRevision: 1,
            env,
        });
        expect(result).toMatchObject({ ok: true, value: { authorizeUrl: expect.any(String), attemptId: expect.any(String) } });
        if (!result.ok) throw new Error("test attempt was not created");
        expect(new URL(result.value.authorizeUrl).searchParams.get("connection"))
            .toBe("conn_exact");
        const stored = await db.repeatKey.findUniqueOrThrow({
            where: { key: `oauth_state_${result.value.attemptId}` },
        });
        expect(JSON.parse(stored.value)).toMatchObject({
            securityBinding: {
                provider: {
                    id: fixture.provider.id,
                    context: { kind: "team", teamId: fixture.team.id },
                },
                connection: { id: fixture.connection.id, revision: 1 },
                purpose: "identity_connection_test",
            },
        });
        expect(await db.accountIdentity.count()).toBe(0);
    });
});

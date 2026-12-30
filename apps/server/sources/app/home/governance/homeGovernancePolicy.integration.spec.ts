import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AccountStatusV1, HomeRoleV1, HomeTeamProviderPolicyV1 } from "@happier-dev/protocol";

import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/changes";

import { db } from "@/storage/db";
import { hashPasswordMaterial } from "@/app/auth/password/passwordMaterialVerifier";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { resolveManagedIdentityNetworkPolicy } from "@/app/auth/providers/managed/managedIdentityNetworkPolicy";
import { readHomeConfigEnv, readStoredHomeSettingsForStartup, setHomeSettings } from "@/app/home/settings/homeSettings";
import { clearRuntimeHomeBaseEnv, freezeRuntimeHomeBaseEnv, loadStartupHomeEnv } from "@/app/home/settings/startupHomeEnv";
import { resolveEffectiveHomeAuthMethods } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { resolveMtlsHomeAdmissionForDecisions } from "@/app/auth/methods/mtlsHomeAdmission";
import { publishHomeGovernanceChangedInTx } from "./governanceChanges";
import { readHomeGovernanceProjectionInTx } from "./homeGovernanceService";

import {
    HOME_GOVERNANCE_POLICY_ID,
    readHomeGovernancePolicy,
    resolveTeamProviderKindPolicy,
    setHomeGovernancePolicy,
    setHomeGovernancePolicyInTx,
} from "./governancePolicy";
import {
    PERSONAL_HOME_RUNTIME_PURPOSE,
    claimHomeOwnerInTx,
    reconcilePersonalHomeInitialOwnerInTx,
} from "./ownerAssignment";

let sequence = 0;
let harness: LightSqliteHarness;

async function createAccount(
    homeRole: HomeRoleV1 = "member",
    status: AccountStatusV1 = "active",
): Promise<string> {
    sequence += 1;
    const created = await db.account.create({
        data: { publicKey: `home-policy-${sequence}`, homeRole, status },
        select: { id: true },
    });
    return created.id;
}

const POLICY_ENV: NodeJS.ProcessEnv = {
    HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
};

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-home-governance-policy-",
        initAuth: false,
        initEncrypt: false,
        initFiles: false,
    });
});
afterAll(async () => await harness.close());
afterEach(async () => {
    await db.homeGovernancePolicy.deleteMany({});
    await db.machine.deleteMany({});
    await db.account.deleteMany({});
});

describe("Home governance policy singleton", () => {
    it("keeps an unseen visibility change when a profile publication replaces the governance row", async () => {
        const owner = await createAccount("owner");
        const admin = await createAccount("admin");
        const findChange = (accountId: string) => db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId, kind: "account", entityId: HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } },
        });
        const publishProfile = () => inTx(tx => publishHomeGovernanceChangedInTx(tx, { facet: "profile" }));
        await publishProfile();
        await expect(findChange(owner)).resolves.toMatchObject({
            hint: { homeGovernance: { v: 1, facet: "profile", sessionVisibilityChangedAtCursor: null } },
        });

        await setHomeGovernancePolicy({
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 0, teamsVisibleToMembers: false },
        });
        const policyByViewer = await Promise.all([findChange(owner), findChange(admin)]);
        for (const row of policyByViewer) {
            expect(row.hint).toEqual({ homeGovernance: { v: 1, facet: "policy", sessionVisibilityChangedAtCursor: row.cursor } });
        }

        await publishProfile();
        for (const previous of policyByViewer) {
            const row = await findChange(previous.accountId);
            expect(row.cursor).toBeGreaterThan(previous.cursor);
            expect(row.hint).toEqual({ homeGovernance: { v: 1, facet: "profile", sessionVisibilityChangedAtCursor: previous.cursor } });
        }
    });

    it("reads the restrictive deployment default without writing a row", async () => {
        await expect(readHomeGovernancePolicy()).resolves.toEqual({
            revision: 0,
            teamCreationPolicy: "managed_only",
            teamsVisibleToMembers: true,
            authentication: { status: "inherited" },
            teamProviders: { status: "inherited" },
            identityNetwork: { status: "inherited" },
        });
        await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);
    });

    it("creates the row on the first patch and advances the revision", async () => {
        const owner = await createAccount("owner");
        const created = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 0, teamCreationPolicy: "self_service" },
        }));
        expect(created).toEqual({
            status: "applied",
            policy: {
                revision: 1,
                teamCreationPolicy: "self_service",
                teamsVisibleToMembers: true,
                authentication: { status: "inherited" },
                teamProviders: { status: "inherited" },
                identityNetwork: { status: "inherited" },
            },
        });

        let accountCredentialScans = 0;
        const stopObserving = observeSqliteRequests({ after: ({ model }, result) => {
            if (model === "Account" && Array.isArray(result)
                && result.some(row => row && typeof row === "object" && "AccountIdentity" in row)) {
                accountCredentialScans += 1;
            }
        } });
        const narrowed = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 1, authenticationPolicy: { v: 1, admission: "invitation_only" } },
        })).finally(stopObserving);
        expect(narrowed).toEqual({
            status: "applied",
            policy: {
                revision: 2,
                teamCreationPolicy: "self_service",
                teamsVisibleToMembers: true,
                authentication: { status: "narrowed", policy: { v: 1, admission: "invitation_only" } },
                teamProviders: { status: "inherited" },
                identityNetwork: { status: "inherited" },
            },
        });
        expect(accountCredentialScans).toBe(0);
    });

    it("keeps the Home policy revision, audit and publication quiet on an equivalent save", async () => {
        const owner = await createAccount("owner");
        const patch = (expectedRevision: number) => setHomeGovernancePolicy({
            actorAccountId: owner, env: POLICY_ENV, patch: { expectedRevision, teamCreationPolicy: "self_service" },
        });
        const seq = async () => (await db.account.findUniqueOrThrow({ where: { id: owner }, select: { seq: true } })).seq;
        const audit = () => db.homeAdministrationEvent.count({ where: { actorAccountId: owner, action: "home.policy.set" } });
        const before = await seq();
        expect(await patch(0)).toMatchObject({ status: "applied", policy: { revision: 1 } });
        expect(await seq() - before).toBe(1);
        expect(await audit()).toBe(1);
        const repeated = await patch(1);
        expect({ repeated, publishes: await seq() - before, events: await audit() }).toMatchObject({
            repeated: { status: "applied", policy: { revision: 1 } }, publishes: 1, events: 1,
        });
        expect(await patch(0)).toMatchObject({ status: "revision_conflict", policy: { revision: 1 } });
    });

    it("persists Home Session defaults through the Home-admin authority", async () => {
        const owner = await createAccount("owner");
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner, metadata: "{}" } });
        const defaults = { placement: { kind: "machine" as const, target: { serverId: "home", machineId: machine.id } } };
        const applied = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 0, sessionDefaults: defaults },
        }));
        expect(applied).toMatchObject({ status: "applied", policy: { revision: 1, sessionDefaults: defaults } });
        await expect(readHomeGovernancePolicy()).resolves.toMatchObject({ sessionDefaults: defaults });

        const member = await createAccount("member");
        await expect(inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: member,
            env: POLICY_ENV,
            patch: { expectedRevision: 1, sessionDefaults: null },
        }))).resolves.toEqual({ status: "forbidden" });
    });

    it("keeps a newer Home default during a legacy replacement and clears an explicitly edited map", async () => {
        const owner = await createAccount("owner");
        const settings = { coordinationHelperQuietReport: { afterMinutes: null } };
        const target = "agent:example.agent/example";
        const preset = { kind: "preset" as const, homeId: "home", presetId: "old" };
        const write = (expectedRevision: number, sessionDefaults: NonNullable<Parameters<typeof setHomeGovernancePolicyInTx>[1]["patch"]["sessionDefaults"]>) =>
            inTx(tx => setHomeGovernancePolicyInTx(tx, { emailDeliveryReady: false, actorAccountId: owner, env: POLICY_ENV,
                patch: { expectedRevision, sessionDefaults } }));
        expect(await write(0, { placement: preset, settings })).toMatchObject({ status: "applied" });
        const neighbour = { permissionModeByAgentTargetKey: { [target]: "read-only" as const } };
        expect(await write(1, neighbour)).toMatchObject({ status: "applied" });
        expect((await readHomeGovernancePolicy()).sessionDefaults).toEqual({ ...neighbour, settings });
        expect(await write(2, { ...neighbour, settings: {} })).toMatchObject({ status: "applied" });
        expect((await readHomeGovernancePolicy()).sessionDefaults?.settings ?? {}).toEqual({});
    });

    it("allows a different Home default to change after the unchanged Machine loses member access", async () => {
        const owner = await createAccount("owner");
        const member = await createAccount("member");
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner, metadata: "{}" } });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id, accountId: member,
            accessLevel: "view", createdByAccountId: owner } });
        const placement = { kind: "machine" as const, target: { serverId: "home", machineId: machine.id } };
        const write = (expectedRevision: number, sessionDefaults: { placement: typeof placement; permissionModeByAgentTargetKey?: Record<string, "read-only"> }) =>
            inTx(tx => setHomeGovernancePolicyInTx(tx, { emailDeliveryReady: false, actorAccountId: owner, env: POLICY_ENV,
                patch: { expectedRevision, sessionDefaults } }));
        expect(await write(0, { placement })).toMatchObject({ status: "applied" });
        await db.machineGrant.deleteMany({ where: { machineId: machine.id, accountId: member } });
        const updated = { placement, permissionModeByAgentTargetKey: { "agent:example.agent/example": "read-only" as const } };
        expect(await write(1, updated)).toMatchObject({ status: "applied", policy: { sessionDefaults: updated } });
        const other = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner, metadata: "{}" } });
        expect(await write(2, { placement: { ...placement, target: { ...placement.target, machineId: other.id } } }))
            .toEqual({ status: "refused", code: "managed_default_machine_not_member_usable" });
        expect(await readHomeGovernancePolicy()).toMatchObject({ revision: 2, sessionDefaults: updated });
    });

    it("refuses a Home Machine default until every active Account has shared Use access", async () => {
        const owner = await createAccount("owner");
        const member = await createAccount("member");
        await createAccount("member", "suspended");
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner, metadata: "{}" } });
        const defaults = { placement: { kind: "machine" as const, target: { serverId: "home", machineId: machine.id } } };
        const write = () => inTx(tx => setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false, actorAccountId: owner, env: POLICY_ENV,
            patch: { expectedRevision: 0, sessionDefaults: defaults },
        }));
        expect(await write()).toEqual({ status: "refused", code: "managed_default_machine_not_member_usable" });
        expect(await db.homeGovernancePolicy.count()).toBe(0);
        await db.machineGrant.create({ data: { principalKind: 'account',
            machineId: machine.id, accountId: member, accessLevel: "view", createdByAccountId: owner,
        } });
        expect(await write()).toMatchObject({ status: "applied", policy: { sessionDefaults: defaults } });
    });

    it("inherits the deployment ceiling for a fresh Home and fails an unreadable ceiling closed", async () => {
        // Absent policy means "inherit the deployment ceiling" (teams-lane-01/02 :230, :234):
        // the Home adds no narrowing, while each provider kind's deployment runtime still
        // decides whether it can actually be set up.
        const inherited = await readHomeGovernancePolicy();
        expect(inherited.teamProviders).toEqual({ status: "inherited" });
        expect(resolveTeamProviderKindPolicy(inherited, "oidc")).toBe("allowed");
        expect(resolveTeamProviderKindPolicy(inherited, "workos_sso")).toBe("allowed");

        await db.homeGovernancePolicy.create({
            data: {
                id: HOME_GOVERNANCE_POLICY_ID,
                teamProviderPolicy: { v: 999, allowedTeamProviderKinds: ["oidc"] },
            },
        });
        const unreadable = await readHomeGovernancePolicy();
        expect(resolveTeamProviderKindPolicy(unreadable, "oidc")).toBe("unavailable");
    });

    it("lets a fresh Home save its first Team-provider narrowing within the deployment ceiling", async () => {
        const owner = await createAccount("owner");
        // This deployment serves managed OIDC/GitHub callbacks but has no WorkOS platform.
        const env = { ...POLICY_ENV, HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test" };
        const beyondCeiling = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env,
            patch: {
                expectedRevision: 0,
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["oidc", "workos_sso"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
        }));
        expect(beyondCeiling).toEqual({ status: "invalid_policy" });
        await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);

        const providerPolicy: HomeTeamProviderPolicyV1 = {
            v: 1,
            allowedTeamProviderKinds: ["oidc", "github_app_identity"],
            teamJitAllowed: true,
            approvedGitHubEnterpriseOrigins: ["https://github.corp.example:8443"],
        };
        await expect(inTx(tx => setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 0, teamProviderPolicy: providerPolicy },
        }))).resolves.toEqual({ status: "invalid_policy" });
        await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);

        const created = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env,
            patch: { expectedRevision: 0, teamProviderPolicy: providerPolicy },
        }));
        expect(created).toMatchObject({
            status: "applied",
            policy: { revision: 1, teamProviders: { status: "narrowed", policy: providerPolicy } },
        });
        if (created.status !== "applied") throw new Error("expected the first narrowing to apply");
        expect(resolveTeamProviderKindPolicy(created.policy, "oidc")).toBe("allowed");
        expect(resolveTeamProviderKindPolicy(created.policy, "workos_sso")).toBe("prohibited");

        // Resetting to inheritance is always a recoverable write.
        await expect(inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env,
            patch: { expectedRevision: 1, teamProviderPolicy: null },
        }))).resolves.toMatchObject({ status: "applied", policy: { revision: 2, teamProviders: { status: "inherited" } } });
    });

    it("recovers an unreadable Team-provider policy by writing a valid narrowing", async () => {
        const owner = await createAccount("owner");
        await db.homeGovernancePolicy.create({
            data: {
                id: HOME_GOVERNANCE_POLICY_ID,
                revision: 3,
                teamProviderPolicy: { v: 999, allowedTeamProviderKinds: ["oidc"] },
            },
        });
        const providerPolicy: HomeTeamProviderPolicyV1 = {
            v: 1,
            allowedTeamProviderKinds: ["oidc"],
            teamJitAllowed: false,
            approvedGitHubEnterpriseOrigins: [],
        };
        await expect(inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: { ...POLICY_ENV, HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test" },
            patch: { expectedRevision: 3, teamProviderPolicy: providerPolicy },
        }))).resolves.toMatchObject({
            status: "applied",
            policy: { revision: 4, teamProviders: { status: "narrowed", policy: providerPolicy } },
        });
    });

    it("retains existing Team providers when a deployment loses its public URL", async () => {
        const owner = await createAccount("owner");
        await db.homeGovernancePolicy.create({
            data: {
                id: HOME_GOVERNANCE_POLICY_ID,
                revision: 4,
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["oidc", "github_app_identity"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
        });
        const providerPolicy: HomeTeamProviderPolicyV1 = {
            v: 1,
            allowedTeamProviderKinds: ["oidc", "github_app_identity"],
            teamJitAllowed: false,
            approvedGitHubEnterpriseOrigins: ["https://github.corp.example:8443"],
        };

        const result = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 4, teamProviderPolicy: providerPolicy },
        }));

        expect(result).toMatchObject({
            status: "applied",
            policy: { revision: 5, teamProviders: { status: "narrowed", policy: providerPolicy } },
        });
    });

    it("rejects malformed identity-network CIDRs before creating the policy row", async () => {
        const owner = await createAccount("owner");

        const result = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: {
                ...POLICY_ENV,
                HAPPIER_FEATURE_AUTH_MANAGED_IDENTITY__PRIVATE_NETWORK_ENABLED: "1",
            },
            patch: {
                expectedRevision: 0,
                identityNetworkPolicy: {
                    v: 1,
                    mode: "private_allowlist",
                    hostnames: ["issuer.internal.example"],
                    cidrs: ["not-a-cidr"],
                    ports: [443],
                },
            },
        }));

        expect(result).toEqual({ status: "invalid_policy" });
        await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);
        await expect(readHomeGovernancePolicy()).resolves.toMatchObject({
            revision: 0,
            identityNetwork: { status: "inherited" },
        });
    });

    it("rejects a private identity-network policy outside the deployment ceiling without advancing revision", async () => {
        const owner = await createAccount("owner");
        const created = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: {
                expectedRevision: 0,
                identityNetworkPolicy: { v: 1, mode: "public_only" },
            },
        }));
        expect(created).toMatchObject({ status: "applied", policy: { revision: 1 } });

        const result = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: {
                expectedRevision: 1,
                identityNetworkPolicy: {
                    v: 1,
                    mode: "private_allowlist",
                    hostnames: ["issuer.internal.example"],
                    cidrs: ["10.20.0.0/16"],
                    ports: [443],
                },
            },
        }));

        expect(result).toEqual({ status: "invalid_policy" });
        await expect(readHomeGovernancePolicy()).resolves.toMatchObject({
            revision: 1,
            identityNetwork: {
                status: "narrowed",
                policy: { v: 1, mode: "public_only" },
            },
        });
    });

    it("persists a valid private identity-network policy when the deployment ceiling permits it", async () => {
        const owner = await createAccount("owner");
        const enabledEnv = {
            ...POLICY_ENV,
            HAPPIER_FEATURE_AUTH_MANAGED_IDENTITY__PRIVATE_NETWORK_ENABLED: "true",
        };
        const policy = {
            v: 1 as const,
            mode: "private_allowlist" as const,
            hostnames: ["issuer.internal.example"],
            cidrs: ["10.20.0.0/16"],
            ports: [443],
        };

        const result = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: enabledEnv,
            patch: { expectedRevision: 0, identityNetworkPolicy: policy },
        }));

        expect(result).toMatchObject({
            status: "applied",
            policy: {
                revision: 1,
                identityNetwork: { status: "narrowed", policy },
            },
        });
        if (result.status !== "applied") throw new Error("expected applied policy");
        expect(resolveManagedIdentityNetworkPolicy({
            env: enabledEnv,
            timeoutSeconds: 30,
            home: result.policy,
        }).policy.address).toEqual({
            kind: "privateAllowlist",
            hostnames: policy.hostnames,
            cidrs: policy.cidrs,
        });
        expect(resolveManagedIdentityNetworkPolicy({
            env: POLICY_ENV,
            timeoutSeconds: 30,
            home: result.policy,
        }).policy.address).toEqual({ kind: "publicOnly" });
    });

    it("reads the Home settings and provider catalog once when assessing a changed sign-in policy", async () => {
        const actorAccountId = await createAccount("owner");
        const env = await readHomeConfigEnv({ ...POLICY_ENV, HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test" });
        const reads = { HomeGovernancePolicy: 0, HomeSettings: 0, IdentityProviderInstance: 0 };
        const stop = observeSqliteRequests({ before: ({ model, action }) => {
            if (action !== "findUnique" && action !== "findMany") return;
            if (model === "HomeGovernancePolicy" || model === "HomeSettings" || model === "IdentityProviderInstance") reads[model]++;
        } });
        const result = await inTx(tx => setHomeGovernancePolicyInTx(tx, {
            actorAccountId, env, emailDeliveryReady: false,
            patch: { expectedRevision: 0, authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge"] } },
        })).finally(stop);
        expect(result).toMatchObject({ status: "applied" });
        expect(reads).toEqual({ HomeGovernancePolicy: 2, HomeSettings: 1, IdentityProviderInstance: 1 });
    });

    it("refuses a stale revision and preserves the current policy", async () => {
        const owner = await createAccount("owner");
        await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 0, teamCreationPolicy: "self_service" },
        }));

        const conflict = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 0, teamCreationPolicy: "disabled" },
        }));
        expect(conflict).toEqual({
            status: "revision_conflict",
            policy: {
                revision: 1,
                teamCreationPolicy: "self_service",
                teamsVisibleToMembers: true,
                authentication: { status: "inherited" },
                teamProviders: { status: "inherited" },
                identityNetwork: { status: "inherited" },
            },
        });
        await expect(readHomeGovernancePolicy()).resolves.toMatchObject({
            revision: 1,
            teamCreationPolicy: "self_service",
        });
    });

    it.each([
        { deploymentEnabled: "1", certificateOn: true, enabledMethodIds: ["key_challenge", "mtls"] },
        { deploymentEnabled: "0", certificateOn: false, enabledMethodIds: ["key_challenge"] },
    ])("distinguishes a fixed certificate setting of $deploymentEnabled before the first sign-in policy save", async ({
        deploymentEnabled, certificateOn, enabledMethodIds,
    }) => {
        const owner = await createAccount("owner");
        const env = {
            ...POLICY_ENV,
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: deploymentEnabled,
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
        };
        const read = (deployment: NodeJS.ProcessEnv) => inTx(tx => readHomeGovernanceProjectionInTx(tx, {
            viewerAccountId: owner, env: deployment, emailDeliveryReady: false, teamsEnabled: false,
        }));

        const initial = await read(env);
        expect(initial).toMatchObject({ status: "ok", result: { policy: { revision: 0, authentication: { status: "inherited" } } } });
        const method = initial.status === "ok" ? initial.result.authenticationOptions.methods.find(({ id }) => id === "mtls") : undefined;
        expect(method).toMatchObject({
            fixedBy: "HAPPIER_FEATURE_AUTH_MTLS__ENABLED",
            actions: expect.arrayContaining([expect.objectContaining({ id: "connect", enabled: false })]),
        });
        expect(method?.unavailable).toEqual(certificateOn
            ? { requires: ["HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS"] }
            : undefined);

        expect(await setHomeGovernancePolicy({
            actorAccountId: owner, env, patch: { expectedRevision: 0, authenticationPolicy: { v: 1, enabledMethodIds } },
        })).toMatchObject({ status: "applied" });

        await expect(read({ ...env, HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1" })).resolves.toMatchObject({
            status: "ok", result: {
                policy: { revision: 1, authentication: { status: "narrowed", enabledMethodIds } },
                authenticationOptions: { methods: expect.arrayContaining([
                    expect.objectContaining({ id: "mtls",
                        actions: expect.arrayContaining([expect.objectContaining({ id: "connect", enabled: certificateOn })]) }),
                ]) },
            },
        });
    });

    it("keeps unavailable stored methods through save and restores certificate Connect after repair", async () => {
        const owner = await createAccount("owner");
        const env = {
            ...POLICY_ENV,
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
        };
        const enabledMethodIds = ["key_challenge", "mtls", "retired_method"];
        // This is a stored policy left by a deployment that used to offer the retired method.
        await db.homeGovernancePolicy.create({ data: {
            id: HOME_GOVERNANCE_POLICY_ID, revision: 1, authenticationPolicy: { v: 1, enabledMethodIds },
        } });
        const read = (deployment: NodeJS.ProcessEnv) => inTx(tx => readHomeGovernanceProjectionInTx(tx, {
            viewerAccountId: owner, env: deployment, emailDeliveryReady: false, teamsEnabled: false,
        }));
        const unavailable = await read(env);
        expect(unavailable).toMatchObject({
            status: "ok", result: { authenticationOptions: { methods: expect.arrayContaining([
                expect.objectContaining({ id: "mtls", fixedBy: "HAPPIER_FEATURE_AUTH_MTLS__ENABLED",
                    actions: expect.arrayContaining([expect.objectContaining({ id: "connect", enabled: false })]) }),
            ]) } },
        });
        expect(await setHomeGovernancePolicy({
            actorAccountId: owner, env, patch: {
                expectedRevision: 1,
                authenticationPolicy: { v: 1, enabledMethodIds, admission: "invitation_only" },
            },
        })).toMatchObject({ status: "applied" });

        const repairedEnv = { ...env, HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1" };
        const reopened = await read(repairedEnv);
        expect(reopened).toMatchObject({
            status: "ok", result: {
                policy: { revision: 2, authentication: { status: "narrowed", enabledMethodIds } },
                authenticationOptions: { methods: expect.arrayContaining([
                    expect.objectContaining({ id: "mtls",
                        actions: expect.arrayContaining([expect.objectContaining({ id: "connect", enabled: true })]) }),
                ]) },
            },
        });
        expect(await setHomeGovernancePolicy({
            actorAccountId: owner, env: repairedEnv, patch: {
                expectedRevision: 2,
                authenticationPolicy: { v: 1, enabledMethodIds: [...enabledMethodIds, "unlisted_method"], admission: "invitation_only" },
            },
        })).toMatchObject({ status: "invalid_policy" });
        expect(await setHomeGovernancePolicy({
            actorAccountId: owner, env: repairedEnv, patch: {
                expectedRevision: 2,
                authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge", "mtls"], admission: "invitation_only" },
            },
        })).toMatchObject({ status: "applied" });
    });

    it("reports a stale authentication-policy editor as a revision conflict before validating its draft", async () => {
        const owner = await createAccount("owner");
        await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 0, teamCreationPolicy: "self_service" },
        }));

        const conflict = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: {
                expectedRevision: 0,
                authenticationPolicy: { v: 1, enabledMethodIds: ["unknown-method"] },
            },
        }));

        expect(conflict).toEqual({
            status: "revision_conflict",
            policy: {
                revision: 1,
                teamCreationPolicy: "self_service",
                teamsVisibleToMembers: true,
                authentication: { status: "inherited" },
                teamProviders: { status: "inherited" },
                identityNetwork: { status: "inherited" },
            },
        });
        await expect(readHomeGovernancePolicy()).resolves.toMatchObject({
            revision: 1,
            authentication: { status: "inherited" },
        });
    });

    it("lets only one of two editors at the same revision win", async () => {
        const owner = await createAccount("owner");
        await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 0, teamCreationPolicy: "managed_only" },
        }));

        const outcomes = await Promise.all([
            inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
                emailDeliveryReady: false,
                actorAccountId: owner,
                env: POLICY_ENV,
                patch: { expectedRevision: 1, teamCreationPolicy: "self_service" },
            }), { isolationLevel: "Serializable" }),
            inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
                emailDeliveryReady: false,
                actorAccountId: owner,
                env: POLICY_ENV,
                patch: { expectedRevision: 1, teamCreationPolicy: "disabled" },
            }), { isolationLevel: "Serializable" }),
        ]);

        expect(outcomes.filter((outcome) => outcome.status === "applied")).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome.status === "revision_conflict")).toHaveLength(1);
        await expect(readHomeGovernancePolicy()).resolves.toMatchObject({ revision: 2 });
    });

    it("settles two concurrent first-writer CAS attempts after the losing transaction rolls back", async () => {
        const owner = await createAccount("owner");
        const outcomes = await Promise.all([
            setHomeGovernancePolicy({
                actorAccountId: owner,
                env: POLICY_ENV,
                patch: { expectedRevision: 0, teamCreationPolicy: "self_service" },
            }),
            setHomeGovernancePolicy({
                actorAccountId: owner,
                env: POLICY_ENV,
                patch: { expectedRevision: 0, teamCreationPolicy: "disabled" },
            }),
        ]);

        expect(outcomes.filter((outcome) => outcome.status === "applied")).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome.status === "revision_conflict")).toHaveLength(1);
        await expect(readHomeGovernancePolicy()).resolves.toMatchObject({ revision: 1 });
    });

    it("checks every changed field before applying any of them", async () => {
        const admin = await createAccount("admin");
        const rejected = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: admin,
            env: POLICY_ENV,
            patch: {
                expectedRevision: 0,
                teamCreationPolicy: "self_service",
                authenticationPolicy: { v: 1, admission: "closed" },
            },
        }));

        expect(rejected).toEqual({ status: "forbidden" });
        await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);
        await expect(readHomeGovernancePolicy()).resolves.toMatchObject({ teamCreationPolicy: "managed_only" });
    });

    it("clears an authentication narrowing back to inheritance", async () => {
        const owner = await createAccount("owner");
        await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            patch: { expectedRevision: 0, authenticationPolicy: { v: 1, admission: "closed" } },
        }));

        const cleared = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: POLICY_ENV,
            // Clearing a narrowing re-offers what it closed: a widening the owner confirms (§3.4).
            patch: { expectedRevision: 1, confirmWidening: true, authenticationPolicy: null },
        }));
        expect(cleared).toMatchObject({
            status: "applied",
            policy: { revision: 2, authentication: { status: "inherited" } },
        });
    });

    it("rejects a policy that strands an active member even while the owner keeps a route", async () => {
        const owner = await createAccount("owner");
        await db.account.createMany({ data: Array.from({ length: 1_000 }, (_, index) => ({
            publicKey: `retained-key-challenge-${index}`, status: "active", homeRole: "member",
        })) });
        sequence += 1;
        const member = await db.account.create({
            data: {
                publicKey: null,
                homeRole: "member",
                status: "active",
                encryptionMode: "plain",
                AccountIdentity: {
                    create: {
                        provider: "email",
                        providerUserId: `member-password-only-${sequence}@example.test`,
                        eligibilityStatus: "eligible",
                    },
                },
                AccountPasswordCredential: {
                    create: {
                        credential: { v: 1, kind: "password_verifier", kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: "test-only" } },
                    },
                },
            },
            select: { id: true },
        });

        let accountCredentialRows = 0;
        const stopObserving = observeSqliteRequests({ after: ({ model }, result) => {
            if (model === "Account" && Array.isArray(result)) {
                accountCredentialRows += result.filter(row => row && typeof row === "object" && "AccountIdentity" in row).length;
            }
        } });
        const result = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner,
            env: {
                ...POLICY_ENV,
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
            patch: {
                expectedRevision: 0,
                authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge"] },
            },
        })).finally(stopObserving);

        expect(result).toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });
        expect(accountCredentialRows).toBe(1);
        await expect(db.account.findUnique({ where: { id: member.id } })).resolves.not.toBeNull();
        await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);
    });

    it.each(["password", "recovery key"] as const)("keeps certificate login until the Account has a usable %s", async (fallback) => {
        const owner = await createAccount("owner");
        const member = await db.account.create({
            data: {
                homeRole: "member",
                status: "active",
                encryptionMode: "plain",
                AccountIdentity: { create: {
                    provider: "mtls",
                    providerUserId: "certificate-only@example.test",
                    eligibilityStatus: "eligible",
                } },
            },
        });

        const policy = {
            actorAccountId: owner,
            env: {
                ...POLICY_ENV,
                HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
                HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
            patch: {
                expectedRevision: 0,
                authenticationPolicy: { v: 1 as const, enabledMethodIds: ["key_challenge" as const, "email_password" as const] },
            },
        };

        expect(await setHomeGovernancePolicy(policy)).toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });
        await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);
        if (fallback === "password") {
            await db.accountIdentity.create({ data: {
                accountId: member.id, provider: "email", providerUserId: "certificate-only@example.test",
            } });
            await db.accountPasswordCredential.create({ data: {
                accountId: member.id,
                credential: {
                    v: 1,
                    kind: "password_verifier",
                    kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("member backup password")) },
                },
            } });
        } else {
            await db.account.update({
                where: { id: member.id },
                data: { publicKey: "member-restored-with-recovery-key" },
            });
        }
        expect(await setHomeGovernancePolicy(policy)).toMatchObject({ status: "applied" });
    });

    it.each(["mtls", "github"] as const)("keeps a member whose only sign-in is %s when encryption becomes required at the next start", async (provider) => {
        const owner = await createAccount("owner");
        const deployment = harness.resetEnv({
            ...POLICY_ENV,
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: "github",
            GITHUB_CLIENT_ID: "client",
            GITHUB_CLIENT_SECRET: "secret",
            GITHUB_REDIRECT_URL: "https://home.example.test/v1/oauth/github/callback",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: undefined,
        });
        const restart = async () => {
            const startup = await loadStartupHomeEnv({
                env: { ...deployment }, readStored: readStoredHomeSettingsForStartup, log: () => {},
            });
            freezeRuntimeHomeBaseEnv(startup.env);
        };
        const enabledMethodIds = ["key_challenge", "mtls", "github"];
        const savePolicy = async (expectedRevision: number, storagePolicy: "optional" | "required_e2ee", methods = enabledMethodIds) => setHomeGovernancePolicy({
            actorAccountId: owner,
            env: await readHomeConfigEnv(),
            patch: { expectedRevision, authenticationPolicy: { v: 1, enabledMethodIds: methods, storagePolicy } },
        });

        try {
            await restart();
            expect(await savePolicy(0, "optional")).toMatchObject({ status: "applied" });
            await restart();
            const createMember = () => db.account.create({ data: {
                homeRole: "member", encryptionMode: "plain",
                AccountIdentity: { create: { provider, providerUserId: "member@example.test", eligibilityStatus: "eligible" } },
            } });
            const member = await createMember();

            expect(await savePolicy(1, "required_e2ee")).toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });
            await expect(readHomeGovernancePolicy()).resolves.toMatchObject({
                revision: 1, authentication: { status: "narrowed", policy: { storagePolicy: "optional" } },
            });

            await db.account.delete({ where: { id: member.id } });
            expect(await savePolicy(1, "required_e2ee")).toMatchObject({ status: "applied" });

            // A waiting change that would already lock somebody out can always be taken back.
            await createMember();
            expect(await savePolicy(2, "required_e2ee", ["key_challenge", "email_password", "mtls", "github"]))
                .toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });
            expect(await savePolicy(2, "optional")).toMatchObject({ status: "applied" });
        } finally {
            clearRuntimeHomeBaseEnv();
            await loadStartupHomeEnv({ env: {}, readStored: async () => ({ values: {}, secrets: {} }), log: () => {} });
            harness.restoreEnv();
        }
    });

    it.each(["proxy first", "password first", "proxy awaiting activation"] as const)(
        "preserves a member login with %s across a gateway restart", async (order) => {
            const owner = await createAccount("owner");
            const deployment = harness.resetEnv({
                ...POLICY_ENV,
                HAPPIER_SERVER_TRUST_PROXY: undefined,
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
                HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            });
            const proxyKey = "HAPPIER_SERVER_TRUST_PROXY";
            const restart = async () => {
                const startup = await loadStartupHomeEnv({
                    env: { ...deployment }, readStored: readStoredHomeSettingsForStartup, log: () => {},
                });
                freezeRuntimeHomeBaseEnv(startup.env);
            };
            const saveProxy = (expectedRevision: number, value: string) => setHomeSettings({
                actorAccountId: owner,
                write: {
                    expectedRevision, values: {
                        [proxyKey]: value,
                        ...(expectedRevision === 0 && order === "proxy first"
                            ? { HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "Example CA,Backup CA" }
                            : {}),
                    },
                },
            });
            const savePolicy = async (keepPassword: boolean) => setHomeGovernancePolicy({
                actorAccountId: owner,
                env: await readHomeConfigEnv(),
                patch: {
                    expectedRevision: 0,
                    authenticationPolicy: {
                        v: 1,
                        enabledMethodIds: keepPassword ? ["key_challenge", "email_password", "mtls"] : ["key_challenge", "mtls"],
                    },
                },
            });
            const certificateAvailable = async () => {
                const methods = await resolveEffectiveHomeAuthMethods({ env: await readHomeConfigEnv() });
                if (methods.status !== "ready") throw new Error(methods.status);
                return resolveMtlsHomeAdmissionForDecisions(methods.decisions).keylessLogin;
            };
            const refused = { status: "refused", code: "account_would_lose_all_login_routes" };

            try {
                const pendingAddition = order === "proxy awaiting activation";
                if (!pendingAddition) {
                    expect(await saveProxy(0, "127.0.0.1")).toMatchObject({ status: "applied" });
                }
                await restart();
                await db.account.create({ data: {
                    homeRole: "member", encryptionMode: "plain",
                    AccountIdentity: { create: [
                        { provider: "mtls", providerUserId: "member@example.test", eligibilityStatus: "eligible" },
                        { provider: "email", providerUserId: "member@example.test", eligibilityStatus: "eligible" },
                    ] },
                    AccountPasswordCredential: { create: { credential: {
                        v: 1, kind: "password_verifier",
                        kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" },
                        authVerifier: { v: 1, hash: "test-only" },
                    } } },
                } });
                expect(await certificateAvailable()).toBe(!pendingAddition);
                if (order === "password first") {
                    expect(await savePolicy(false)).toMatchObject({ status: "applied" });
                    expect(await saveProxy(1, "false")).toEqual(refused);
                    await expect(db.homeSettings.findUniqueOrThrow({ where: { id: "home" } })).resolves.toMatchObject({ revision: 1 });
                } else {
                    const value = pendingAddition ? "127.0.0.1" : "false";
                    const revision = pendingAddition ? 0 : 1;
                    expect(await saveProxy(revision, value)).toMatchObject({ status: "applied" });
                    expect(await certificateAvailable()).toBe(!pendingAddition);
                    expect(await savePolicy(false)).toEqual(refused);
                    await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);
                    expect(await savePolicy(true)).toMatchObject({ status: "applied" });
                    if (order === "proxy first") {
                        expect(await setHomeSettings({
                            actorAccountId: owner,
                            write: { expectedRevision: 2, values: { HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: true } },
                        })).toMatchObject({ status: "applied" });
                        expect(await setHomeSettings({
                            actorAccountId: owner,
                            write: { expectedRevision: 3, values: { HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "Backup CA,Example CA" } },
                        })).toMatchObject({ status: "applied" });
                    }
                }
                await restart();
                expect(await certificateAvailable()).toBe(order !== "proxy first");
            } finally {
                clearRuntimeHomeBaseEnv();
                await loadStartupHomeEnv({ env: {}, readStored: async () => ({ values: {}, secrets: {} }), log: () => {} });
                harness.restoreEnv();
                await db.homeSettings.deleteMany({});
            }
        },
    );

    it("assesses a certificate disable against trust saved after the request was captured", async () => {
        const owner = await createAccount("owner");
        const env = await readHomeConfigEnv({
            ...POLICY_ENV,
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        });
        await db.homeSettings.create({
            data: {
                id: "home",
                revision: 1,
                values: { HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: true },
            },
        });
        try {
            await db.account.create({
                data: {
                    homeRole: "member",
                    status: "active",
                    encryptionMode: "plain",
                    AccountIdentity: { create: {
                        provider: "mtls",
                        providerUserId: "newly-eligible-certificate@example.test",
                        eligibilityStatus: "eligible",
                    } },
                },
            });
            await expect(setHomeGovernancePolicy({
                actorAccountId: owner,
                env,
                patch: { expectedRevision: 0, authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge"] } },
            })).resolves.toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });
            await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);
        } finally {
            await db.homeSettings.delete({ where: { id: "home" } });
        }
    });

    it("rejects a policy that strands the last active Home administrator", async () => {
        sequence += 1;
        const owner = await db.account.create({
            data: {
                publicKey: null,
                homeRole: "owner",
                status: "active",
                encryptionMode: "plain",
                AccountIdentity: {
                    create: {
                        provider: "email",
                        providerUserId: `last-admin-password-only-${sequence}@example.test`,
                        eligibilityStatus: "eligible",
                    },
                },
                AccountPasswordCredential: {
                    create: {
                        credential: { v: 1, kind: "password_verifier", kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: "test-only" } },
                    },
                },
            },
            select: { id: true },
        });

        const result = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner.id,
            env: {
                ...POLICY_ENV,
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
            patch: {
                expectedRevision: 0,
                authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge"] },
            },
        }));

        expect(result).toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });
        await expect(db.account.findUnique({ where: { id: owner.id } })).resolves.not.toBeNull();
        await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);
    });

    it("allows an already-stranded Home to repair its authentication policy", async () => {
        sequence += 1;
        const owner = await db.account.create({
            data: {
                publicKey: null,
                homeRole: "owner",
                status: "active",
                encryptionMode: "plain",
                AccountIdentity: {
                    create: {
                        provider: "email",
                        providerUserId: `stranded-owner-${sequence}@example.test`,
                        eligibilityStatus: "eligible",
                    },
                },
                AccountPasswordCredential: {
                    create: {
                        credential: { v: 1, kind: "password_verifier", kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: "test-only" } },
                    },
                },
            },
            select: { id: true },
        });
        await db.homeGovernancePolicy.create({
            data: {
                id: HOME_GOVERNANCE_POLICY_ID,
                revision: 1,
                authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge"] },
            },
        });

        const repaired = await inTx(async (tx) => await setHomeGovernancePolicyInTx(tx, {
            emailDeliveryReady: false,
            actorAccountId: owner.id,
            env: {
                ...POLICY_ENV,
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
            patch: {
                expectedRevision: 1,
                // Repairing restores a sign-in route, which widens: the owner confirms it (§3.4).
                confirmWidening: true,
                authenticationPolicy: { v: 1, enabledMethodIds: ["email_password"] },
            },
        }));

        expect(repaired).toMatchObject({
            status: "applied",
            policy: {
                revision: 2,
                authentication: {
                    status: "narrowed",
                    policy: { enabledMethodIds: ["email_password"] },
                },
            },
        });
    });

    it("never reads a stored document it cannot parse as inherited or self-service", async () => {
        await db.homeGovernancePolicy.create({
            data: {
                id: HOME_GOVERNANCE_POLICY_ID,
                revision: 4,
                teamCreationPolicy: "managed_only",
                authenticationPolicy: { v: 9, enabledMethodIds: [] },
            },
        });

        await expect(readHomeGovernancePolicy()).resolves.toEqual({
            revision: 4,
            teamCreationPolicy: "managed_only",
            teamsVisibleToMembers: true,
            authentication: { status: "unreadable" },
            teamProviders: { status: "inherited" },
            identityNetwork: { status: "inherited" },
        });
    });
});

describe("Zero-owner claim service", () => {
    it("assigns one explicit active Account as the first owner", async () => {
        const account = await createAccount("member");

        await expect(inTx(async (tx) => await claimHomeOwnerInTx(tx, { targetAccountId: account, via: "deployment_command" })))
            .resolves.toEqual({ status: "claimed", ownerAccountId: account });
        await expect(db.account.findUniqueOrThrow({ where: { id: account }, select: { homeRole: true } }))
            .resolves.toEqual({ homeRole: "owner" });
    });

    it("keeps trusted Account creation, owner claim, and invalidation in one transaction", async () => {
        sequence += 1;
        const publicKey = `managed-home-provision-${sequence}`;
        let rolledBackAccountId = "";

        await expect(inTx(async (tx) => {
            const account = await tx.account.create({
                data: { publicKey, homeRole: "member", status: "active", encryptionMode: "plain" },
                select: { id: true },
            });
            rolledBackAccountId = account.id;
            await expect(claimHomeOwnerInTx(tx, { targetAccountId: account.id, via: "deployment_command" }))
                .resolves.toEqual({ status: "claimed", ownerAccountId: account.id });
            throw new Error("simulate provisioner failure after owner claim");
        }, { isolationLevel: "Serializable" })).rejects.toThrow("simulate provisioner failure");

        expect(rolledBackAccountId).not.toBe("");
        await expect(db.account.findUnique({ where: { id: rolledBackAccountId } })).resolves.toBeNull();
        await expect(db.accountChange.count({ where: { accountId: rolledBackAccountId } })).resolves.toBe(0);

        const committed = await inTx(async (tx) => {
            const account = await tx.account.create({
                data: { publicKey, homeRole: "member", status: "active", encryptionMode: "plain" },
                select: { id: true },
            });
            return {
                accountId: account.id,
                claim: await claimHomeOwnerInTx(tx, { targetAccountId: account.id, via: "deployment_command" }),
            };
        }, { isolationLevel: "Serializable" });

        expect(committed.claim).toEqual({ status: "claimed", ownerAccountId: committed.accountId });
        await expect(db.account.findUniqueOrThrow({
            where: { id: committed.accountId },
            select: { homeRole: true, status: true },
        })).resolves.toEqual({ homeRole: "owner", status: "active" });
        await expect(db.accountChange.count({ where: { accountId: committed.accountId } })).resolves.toBe(1);
    });

    it("refuses an inactive or absent target", async () => {
        const suspended = await createAccount("member", "suspended");
        const retired = await createAccount("member", "disabled");

        await expect(inTx(async (tx) => await claimHomeOwnerInTx(tx, { targetAccountId: suspended, via: "deployment_command" })))
            .resolves.toEqual({ status: "target_inactive" });
        await expect(inTx(async (tx) => await claimHomeOwnerInTx(tx, { targetAccountId: retired, via: "deployment_command" })))
            .resolves.toEqual({ status: "target_inactive" });
        await expect(inTx(async (tx) => await claimHomeOwnerInTx(tx, { targetAccountId: "missing", via: "deployment_command" })))
            .resolves.toEqual({ status: "target_not_found" });
        await expect(db.account.count({ where: { homeRole: "owner" } })).resolves.toBe(0);
    });

    it("refuses to claim a Home that already has an active owner", async () => {
        await createAccount("owner");
        const other = await createAccount("member");

        await expect(inTx(async (tx) => await claimHomeOwnerInTx(tx, { targetAccountId: other, via: "deployment_command" })))
            .resolves.toEqual({ status: "already_owned", activeOwnerCount: 1 });
        await expect(db.account.findUniqueOrThrow({ where: { id: other }, select: { homeRole: true } }))
            .resolves.toEqual({ homeRole: "member" });
    });

    it("still claims when the only owner row is inactive, which is the recovery path", async () => {
        await createAccount("owner", "disabled");
        const candidate = await createAccount("member");

        await expect(inTx(async (tx) => await claimHomeOwnerInTx(tx, { targetAccountId: candidate, via: "deployment_command" })))
            .resolves.toEqual({ status: "claimed", ownerAccountId: candidate });
    });

    it("yields exactly one owner transition under concurrent claims", async () => {
        const first = await createAccount("member");
        const second = await createAccount("member");

        const outcomes = await Promise.all([
            inTx(async (tx) => await claimHomeOwnerInTx(tx, { targetAccountId: first, via: "deployment_command" }), { isolationLevel: "Serializable" }),
            inTx(async (tx) => await claimHomeOwnerInTx(tx, { targetAccountId: second, via: "deployment_command" }), { isolationLevel: "Serializable" }),
        ]);

        expect(outcomes.filter((outcome) => outcome.status === "claimed")).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome.status === "already_owned")).toHaveLength(1);
        await expect(db.account.count({ where: { homeRole: "owner", status: "active" } })).resolves.toBe(1);
    });
});

describe("Personal Home initial owner reconciliation", () => {
    it("refuses any runtime that is not positively a Personal Home", async () => {
        const account = await createAccount("member");

        for (const runtimePurpose of [null, "", "personal_home", "generic-relay"]) {
            await expect(inTx(async (tx) => await reconcilePersonalHomeInitialOwnerInTx(tx, {
                runtimePurpose,
                accountId: account,
            }))).resolves.toEqual({ status: "not_personal_home" });
        }
        await expect(db.account.count({ where: { homeRole: "owner" } })).resolves.toBe(0);
    });

    it("assigns the sole bootstrap Account and then does nothing", async () => {
        const account = await createAccount("member");

        await expect(inTx(async (tx) => await reconcilePersonalHomeInitialOwnerInTx(tx, {
            runtimePurpose: PERSONAL_HOME_RUNTIME_PURPOSE,
            accountId: account,
        }))).resolves.toEqual({ status: "claimed", ownerAccountId: account });

        const invited = await createAccount("member");
        await expect(inTx(async (tx) => await reconcilePersonalHomeInitialOwnerInTx(tx, {
            runtimePurpose: PERSONAL_HOME_RUNTIME_PURPOSE,
            accountId: invited,
        }))).resolves.toEqual({ status: "already_owned", activeOwnerCount: 1 });
        await expect(db.account.findUniqueOrThrow({ where: { id: invited }, select: { homeRole: true } }))
            .resolves.toEqual({ homeRole: "member" });
    });

    it("never promotes an Account in a multi-Account ownerless Home", async () => {
        const first = await createAccount("member");
        await createAccount("member");

        await expect(inTx(async (tx) => await reconcilePersonalHomeInitialOwnerInTx(tx, {
            runtimePurpose: PERSONAL_HOME_RUNTIME_PURPOSE,
            accountId: first,
        }))).resolves.toEqual({ status: "setup_required", accountCount: 2 });
        await expect(db.account.count({ where: { homeRole: "owner" } })).resolves.toBe(0);
    });

    it("reconciles the sole active legacy Account even when retired Accounts remain", async () => {
        await createAccount("owner", "disabled");
        await createAccount("member", "suspended");
        const soleActive = await createAccount("member", "active");

        await expect(inTx(async (tx) => await reconcilePersonalHomeInitialOwnerInTx(tx, {
            runtimePurpose: PERSONAL_HOME_RUNTIME_PURPOSE,
            accountId: soleActive,
        }))).resolves.toEqual({ status: "claimed", ownerAccountId: soleActive });
        await expect(db.account.findUniqueOrThrow({
            where: { id: soleActive },
            select: { homeRole: true },
        })).resolves.toEqual({ homeRole: "owner" });
    });

    it("reports setup required when no active legacy Account can own the Home", async () => {
        const suspended = await createAccount("member", "suspended");
        await createAccount("owner", "disabled");

        await expect(inTx(async (tx) => await reconcilePersonalHomeInitialOwnerInTx(tx, {
            runtimePurpose: PERSONAL_HOME_RUNTIME_PURPOSE,
            accountId: suspended,
        }))).resolves.toEqual({ status: "setup_required", accountCount: 0 });
        await expect(db.account.count({ where: { homeRole: "owner", status: "active" } })).resolves.toBe(0);
    });
});

// Coordination's 2026-11-11 authorization: only Session defaults are member-readable.
describe('Home member Session defaults projection', () => {
    it('discloses defaults without admin fields to an active member, and refuses non-members', async () => {
        const owner = await createAccount('owner');
        const member = await createAccount('member');
        const suspended = await createAccount('member', 'suspended');
        const defaults = { permissionModeByAgentTargetKey: { 'agent:example.agent/example': 'read-only' as const } };
        await setHomeGovernancePolicy({ actorAccountId: owner, env: POLICY_ENV,
            patch: { expectedRevision: 0, sessionDefaults: defaults } });
        const { readHomeGovernanceProjectionInTx } = await import('./homeGovernanceService');
        const read = (viewerAccountId: string) => {
            const input = { viewerAccountId, teamsEnabled: false, env: POLICY_ENV, emailDeliveryReady: false, projection: 'session_defaults' as const };
            return inTx(tx => readHomeGovernanceProjectionInTx(tx, input));
        };
        expect(await read(member)).toEqual({ status: 'ok', result: { homeDefaults: defaults } });
        expect(await read(owner)).toEqual({ status: 'ok', result: { homeDefaults: defaults } });
        expect(await read('not-a-home-member')).toEqual({ status: 'rejected', code: 'home_governance_forbidden' });
        expect(await read(suspended)).toEqual({ status: 'rejected', code: 'home_governance_forbidden' });
        expect(await inTx(tx => readHomeGovernanceProjectionInTx(tx, {
            viewerAccountId: member, teamsEnabled: false, env: POLICY_ENV, emailDeliveryReady: false,
        }))).toEqual({ status: 'rejected', code: 'home_governance_forbidden' });
    });
});

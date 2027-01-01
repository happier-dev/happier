import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TeamPolicySetInputV1Schema, buildManagedSessionDefaultsContext, resolveLeveledSettingV1 } from "@happier-dev/protocol/teams";
import type { LeveledSettingChoicesV1 } from "@happier-dev/protocol/teams/leveledSettingsV1";

import { HOME_GOVERNANCE_POLICY_ID } from "@/app/home/governance/governancePolicy";
import { db } from "@/storage/db";
import { observePrismaReads } from "@/testkit/observePrismaReads";
import { inTx } from "@/storage/inTx";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createDisabledAuthEmailDelivery } from "@/app/auth/email/authEmailAdapters";
import { resolveAuthEntry } from "@/app/auth/entry/resolveAuthEntry";
import { acceptTeamInvitationInTx } from "./invitations/accept";
import { createTeamInvitationForActorInTx } from "./invitations/invitationService";
import { registerTeamInvitationRoutes } from "./invitations/registerTeamInvitationRoutes";
import { createTeamInvitationPostAuthContinuationInTx } from "./invitations/postAuthContinuation";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { createTeamInTx, readTeamSummaryForActorInTx } from "./lifecycle";
import { authorizeTeamPolicyPatch, setTeamPolicyInTx } from "./policy";
import { listTeamsForActorInTx } from "./queries";
import { getTeamGroupForActorInTx } from "./groups/groupService";

/**
 * Accepted-authentication narrowing at its own owner.
 *
 * These run against the service rather than the transport so a producer fault
 * surfaces as a stack trace instead of a 500 body, and so the applicability
 * contract is pinned independently of any route.
 */
describe("Team accepted-authentication policy (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-team-auth-policy-",
            initAuth: false,
            env: {
                HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
                WORKOS_API_KEY: "sk_test_exact",
                WORKOS_CLIENT_ID: "client_exact",
            },
        });
        await db.homeGovernancePolicy.upsert({
            where: { id: HOME_GOVERNANCE_POLICY_ID },
            create: {
                id: HOME_GOVERNANCE_POLICY_ID,
                revision: 1,
                teamCreationPolicy: "self_service",
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["workos_sso"],
                    teamJitAllowed: true,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
            update: {
                teamCreationPolicy: "self_service",
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["workos_sso"],
                    teamJitAllowed: true,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
        });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    async function ownedTeam() {
        const owner = await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" },
        });
        const created = await inTx(tx => createTeamInTx(tx, {
            actorAccountId: owner.id,
            name: `Auth ${crypto.randomUUID()}`,
            requestKey: crypto.randomUUID(),
        }));
        if (!created.ok) throw new Error(`fixture Team creation failed: ${created.error}`);
        return { owner, teamId: created.team.id };
    }

    it("validates only newly added Team policy reviewers", async () => {
        const { owner, teamId } = await ownedTeam();
        const suspended = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const active = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const save = (requiredReviewerAccountIds: readonly string[]) => inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id, teamId, requiredReviewerAccountIds: [...requiredReviewerAccountIds],
        }));

        expect(await save([suspended.id])).toMatchObject({ ok: true });
        await db.account.update({ where: { id: suspended.id }, data: { status: "suspended" } });
        expect(await save([suspended.id, active.id])).toMatchObject({ ok: true });

        await db.account.update({ where: { id: active.id }, data: { status: "suspended" } });
        expect(await save([suspended.id])).toMatchObject({ ok: true });
        const newlyAddedSuspended = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain", status: "suspended" } });
        expect(await save([suspended.id, newlyAddedSuspended.id])).toEqual({ ok: false, error: "invalid_team_input" });
    });

    it("persists independent Review creation intent without rewriting Session policy", async () => {
        const { owner, teamId } = await ownedTeam();
        const input = { actorAccountId: owner.id, teamId, reviewCreationPolicy: "team_required" as const };
        const result = await inTx(tx => setTeamPolicyInTx(tx, input));
        expect(result).toMatchObject({ ok: true, team: { policy: {
            reviewCreationPolicy: "team_required", sessionCreationPolicy: "private_default",
        } } });
        const fresh = await inTx(tx => readTeamSummaryForActorInTx(tx, { actorAccountId: owner.id, teamId }));
        expect(fresh).toMatchObject({ ok: true, team: { policy: { reviewCreationPolicy: "team_required" } } });
    });

    it("publishes a changed Team policy once across three equivalent saves", async () => {
        const { owner, teamId } = await ownedTeam();
        const input = { actorAccountId: owner.id, teamId, reviewCreationPolicy: "team_required" as const };
        const seq = async () => (await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).seq;
        const before = await seq();
        const save = () => inTx(tx => setTeamPolicyInTx(tx, input));
        const changed = await save();
        expect(changed).toMatchObject({ ok: true, team: { policy: { reviewCreationPolicy: "team_required" } } });
        expect(await seq() - before).toBe(1);
        await expect(save()).resolves.toEqual(changed);
        await expect(save()).resolves.toEqual(changed);
        await expect(save()).resolves.toEqual(changed);
        expect(await seq() - before).toBe(1);
    });

    it("persists managed defaults and patches one active Group without replacing sibling defaults", async () => {
        const { owner, teamId } = await ownedTeam();
        const first = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("First") } });
        const second = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("Second") } });
        const { source } = await addCurrentWorkosAdmissionEvidence(teamId);
        await db.teamExternalGroupBinding.create({ data: {
            teamId, teamGroupId: second.id, directorySourceId: source.id,
            externalGroupId: "directory-owned-group", bindingMode: "directory_created",
        } });
        const defaults = { team: {}, groups: { [first.id]: {}, [second.id]: {} } };
        const input = { actorAccountId: owner.id, teamId, managedDefaults: defaults };
        const result = await inTx(tx => setTeamPolicyInTx(tx, input));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.team.policy.managedDefaults).toEqual(defaults);
        const patch = { actorAccountId: owner.id, teamId,
            managedGroupDefaults: { teamGroupId: first.id, defaults: null } };
        const updated = await inTx(tx => setTeamPolicyInTx(tx, patch));
        expect(updated.ok).toBe(true);
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults)
            .toEqual({ team: {}, groups: { [second.id]: {} }, managedDefaultsRevision: 2 });
        const directoryPatch = { actorAccountId: owner.id, teamId,
            managedGroupDefaults: { teamGroupId: second.id, defaults: {} } };
        expect((await inTx(tx => setTeamPolicyInTx(tx, directoryPatch))).ok).toBe(true);
        const directoryGroup = await inTx(tx => getTeamGroupForActorInTx(tx, { teamId, actorAccountId: owner.id, groupId: second.id }));
        expect(directoryGroup.ok).toBe(true);
        if (directoryGroup.ok) expect(directoryGroup.value.capabilities.updateMetadata).toBe(false);
    });

    it("clears a Group default after an unchanged Team Machine loses member access", async () => {
        const { owner, teamId } = await ownedTeam();
        const member = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const membership = await db.teamMembership.create({ data: { teamId, accountId: member.id, role: "member" } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "{}" } });
        await db.machineGrant.create({ data: { principalKind: 'team', machineId: machine.id, teamId, accessLevel: "view", createdByAccountId: owner.id } });
        const first = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("First") } });
        await db.teamGroupMembership.create({ data: { teamId, teamGroupId: first.id, teamMembershipId: membership.id,
            nativeContribution: true, sessionAccessStartsAt: new Date() } });
        const sibling = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("Sibling") } });
        const placement = { kind: "machine" as const, target: { serverId: "server-a", machineId: machine.id } };
        const defaults = { team: { placement }, groups: { [first.id]: {}, [sibling.id]: {} } };
        expect((await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId, managedDefaults: defaults }))).ok).toBe(true);
        await db.machineGrant.deleteMany({ where: { machineId: machine.id, teamId } });
        const clear = await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId,
            managedGroupDefaults: { teamGroupId: first.id, defaults: null } }));
        expect(clear.ok).toBe(true);
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults)
            .toEqual({ team: { placement }, groups: { [sibling.id]: {} }, managedDefaultsRevision: 2 });
        const changed = await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId,
            managedGroupDefaults: { teamGroupId: first.id, defaults: { placement } } }));
        expect(changed).toEqual({ ok: false, error: "managed_default_machine_not_member_usable" });
    });

    it.each(["team", "group"] as const)("refuses a %s Machine default shared only with the admin", async layer => {
        const { owner, teamId } = await ownedTeam();
        const member = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        await db.teamMembership.create({ data: { teamId, accountId: member.id, role: "member" } });
        const custodian = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id, metadata: "{}" } });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id, accountId: owner.id,
            accessLevel: "view", createdByAccountId: custodian.id } });
        const group = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("Engineering") } });
        const membership = await db.teamMembership.findUniqueOrThrow({ where: { teamId_accountId: { teamId, accountId: member.id } } });
        await db.teamGroupMembership.create({ data: { teamId, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true, sessionAccessStartsAt: new Date() } });
        const values = { placement: { kind: "machine" as const, target: { serverId: "server-a", machineId: machine.id } } };
        const defaults = { team: layer === "team" ? values : {}, groups: layer === "group" ? { [group.id]: values } : {} };
        expect(await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId, managedDefaults: defaults })))
            .toEqual({ ok: false, error: "managed_default_machine_not_member_usable" });
        await db.machineGrant.create({ data: { principalKind: 'team', machineId: machine.id, teamId, accessLevel: "view", createdByAccountId: owner.id } });
        expect((await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId, managedDefaults: defaults }))).ok).toBe(true);
    });

    it.each(["team", "group"] as const)("allows a %s Machine default when only a guest lacks Use access", async (layer) => {
        const { owner, teamId } = await ownedTeam();
        const member = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const guest = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const membership = await db.teamMembership.create({ data: { teamId, accountId: member.id, role: "member" } });
        const guestMembership = await db.teamMembership.create({ data: { teamId, accountId: guest.id, role: "guest" } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "{}" } });
        // Team grants give the member Use access, but intentionally exclude guests.
        await db.machineGrant.create({ data: { principalKind: 'team', machineId: machine.id, teamId, accessLevel: "view", createdByAccountId: owner.id } });
        const group = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("Default audience") } });
        for (const teamMembershipId of [membership.id, guestMembership.id]) {
            await db.teamGroupMembership.create({ data: {
                teamId, teamGroupId: group.id, teamMembershipId,
                nativeContribution: true, sessionAccessStartsAt: new Date(),
            } });
        }
        const defaults = { placement: { kind: "machine" as const,
            target: { serverId: "server-a", machineId: machine.id } } };
        const result = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id, teamId,
            ...(layer === "team"
                ? { managedDefaults: { team: defaults, groups: {} } }
                : { managedGroupDefaults: { teamGroupId: group.id, defaults } }),
        }));
        expect(result.ok).toBe(true);
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults)
            .toEqual(layer === "team"
                ? { team: defaults, groups: {}, managedDefaultsRevision: 1 }
                : { team: {}, groups: { [group.id]: defaults }, managedDefaultsRevision: 1 });
    });

    it("keeps budgets, Session defaults and the browser setting apart in the one policy document", async () => {
        const { owner, teamId } = await ownedTeam();
        const [admin, member] = await Promise.all((["admin", "member"] as const).map(async role => {
            const account = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
            await db.teamMembership.create({ data: { teamId, accountId: account.id, role } });
            return account.id;
        }));
        const save = (actorAccountId: string, patch: Partial<Parameters<typeof setTeamPolicyInTx>[1]>) =>
            inTx(tx => setTeamPolicyInTx(tx, { actorAccountId, teamId, ...patch }));
        const stored = async () => (await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults;
        const forTeam = { subject: { kind: "team" as const }, monthlyUsd: 3000 };
        const forMember = { subject: { kind: "member" as const, accountId: member! }, monthlyUsd: 700 };
        const harbor = { kind: "project" as const, keys: [{ accountId: member!, key: "a" }, { accountId: admin!, key: "b" }] };
        const defaults = { team: { permissionModeByAgentTargetKey: { "agent:example.agent/example": "safe-yolo" as const } }, groups: {} };

        expect(await save(owner.id, { managedDefaults: defaults, userBrowserExtension: "deny" })).toMatchObject({ ok: true });
        expect(await save(owner.id, { usageBudgets: [forTeam] })).toMatchObject({ ok: true, team: { policy: { managedDefaults: defaults, userBrowserExtension: "deny" } } });
        // Another admin's amount joins the first one instead of replacing it.
        const second = await save(admin!, { usageBudgets: [forMember, { subject: harbor, monthlyUsd: 500 }] });
        expect(await stored()).toEqual({ ...defaults, managedDefaultsRevision: 1, userBrowserExtension: "deny", usageBudgets: [forTeam, forMember, { subject: harbor, monthlyUsd: 500 }] });
        // Every member receives the Team's policy; amounts are for owners and admins.
        expect(JSON.stringify(second)).not.toMatch(/udget|3000/);

        // A Project is the same one when any of its keys is.
        const grown = { subject: { kind: "project" as const, keys: [{ accountId: admin!, key: "b" }, { accountId: owner.id, key: "c" }] }, monthlyUsd: 600 };
        expect((await save(owner.id, { usageBudgets: [grown, { ...forTeam, monthlyUsd: null }] })).ok).toBe(true);
        expect(await stored()).toMatchObject({ usageBudgets: [forMember, grown] });

        expect(await save(member!, { usageBudgets: [forTeam] })).toEqual({ ok: false, error: "team_forbidden" });
        // Clearing the defaults leaves the amounts, and the emptied document still reads as "no defaults".
        expect(await save(owner.id, { managedDefaults: null })).toMatchObject({ ok: true, team: { policy: { managedDefaults: null, managedDefaultsStatus: "available" } } });
        expect(await stored()).toEqual({ managedDefaultsRevision: 2, userBrowserExtension: "deny", usageBudgets: [forMember, grown] });
    });

    it("writes a fixed Team choice through the revisioned Team policy and projects it to members", async () => {
        const { owner, teamId } = await ownedTeam();
        const member = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        await db.teamMembership.create({ data: { teamId, accountId: member.id, role: "member" } });
        const settingId = "coordinationHelperQuietReport";
        const update = TeamPolicySetInputV1Schema.parse({ v: 1, teamId, managedFixedSetting: {
            settingId, mode: "fixed", value: { afterMinutes: 1 }, expectedRevision: 0,
        } });
        const save = (actorAccountId: string, patch: Partial<Parameters<typeof setTeamPolicyInTx>[1]>) =>
            inTx(tx => setTeamPolicyInTx(tx, { actorAccountId, teamId, ...patch }));
        expect(await save(member.id, update)).toEqual({ ok: false, error: "team_forbidden" });
        expect(await save(owner.id, update)).toMatchObject({ ok: true, team: { policy: { managedDefaultsRevision: 1,
            managedDefaults: { team: { fixedSettings: { [settingId]: { afterMinutes: 1 } } } },
        } } });
        const read = await inTx(tx => readTeamSummaryForActorInTx(tx, { actorAccountId: member.id, teamId }));
        if (!read.ok) throw new Error(read.error);
        const context = buildManagedSessionDefaultsContext({ team: read.team, primaryTeamId: teamId,
            projectSourceDefaults: { sourceId: "source", owner: { kind: "team", teamId },
                defaults: { settings: { [settingId]: { afterMinutes: 5 } } } },
        });
        expect(resolveLeveledSettingV1({ ...context, id: settingId, memberDefaults: { settings: { [settingId]: { afterMinutes: 2 } } } }))
            .toMatchObject({ status: "available", source: "team", value: { afterMinutes: 1 }, lock: { organization: read.team.name } });
        // Team defaults never reach a guest, so a fixed one must not stop the guest's own starts.
        const guest = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        await db.teamMembership.create({ data: { teamId, accountId: guest.id, role: "guest" } });
        expect(await inTx(tx => readTeamSummaryForActorInTx(tx, { actorAccountId: guest.id, teamId })))
            .toMatchObject({ ok: true, team: { policy: { managedDefaults: null, managedDefaultsStatus: "available" } } });
        expect(await save(owner.id, { managedFixedSetting: { settingId, mode: "member_choice", expectedRevision: 0 } }))
            .toEqual({ ok: false, error: "team_conflict" });
        expect(await save(owner.id, { managedFixedSetting: { settingId, mode: "member_choice", expectedRevision: 1 } }))
            .toMatchObject({ ok: true, team: { policy: { managedDefaultsRevision: 2, managedDefaultsStatus: "available" } } });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults)
            .not.toMatchObject({ team: { fixedSettings: expect.anything() } });
    });

    it("keeps one value per Team setting while it is fixed, changed, freed and taken out", async () => {
        const { owner, teamId } = await ownedTeam();
        const settingId = "coordinationHelperQuietReport";
        const newer = { settingFromANewerRelease: { on: true } };
        await db.team.update({ where: { id: teamId }, data: { managedDefaults: { team: { settings: newer, fixedSettings: newer }, groups: {} } } });
        const save = (patch: Partial<Parameters<typeof setTeamPolicyInTx>[1]>) =>
            inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId, ...patch }));
        const start = async () => {
            const read = await inTx(tx => readTeamSummaryForActorInTx(tx, { actorAccountId: owner.id, teamId }));
            if (!read.ok) throw new Error(read.error);
            return resolveLeveledSettingV1({ ...buildManagedSessionDefaultsContext({ team: read.team, primaryTeamId: teamId }), id: settingId });
        };
        const choose = (settings: LeveledSettingChoicesV1, expectedRevision: number) =>
            save({ managedSettings: { target: { kind: "team" }, settings: { ...newer, ...settings }, expectedRevision } });

        expect(await save({ managedFixedSetting: { settingId, mode: "fixed", value: { afterMinutes: 20 }, expectedRevision: 0 } })).toMatchObject({ ok: true });
        expect(await start()).toMatchObject({ value: { afterMinutes: 20 }, source: "team", lock: expect.anything() });
        expect(await choose({ [settingId]: { afterMinutes: 5 }, settingFromANewerRelease: { on: false } }, 1))
            .toMatchObject({ ok: true, team: { policy: { managedDefaults: { team: { fixedSettings: newer } } } } });
        expect(await start()).toMatchObject({ value: { afterMinutes: 5 }, source: "team", lock: expect.anything() });

        // Freed, the newest value goes on as a suggestion.
        expect(await save({ managedFixedSetting: { settingId, mode: "member_choice", expectedRevision: 2 } })).toMatchObject({ ok: true });
        expect(await start()).toMatchObject({ value: { afterMinutes: 5 }, source: "team", lock: null });

        expect(await save({ managedFixedSetting: { settingId, mode: "fixed", value: { afterMinutes: null }, expectedRevision: 3 } })).toMatchObject({ ok: true });
        expect(await choose({}, 4)).toMatchObject({ ok: true });
        expect(await start()).toMatchObject({ source: "default", lock: null });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults)
            .toMatchObject({ team: { settings: newer, fixedSettings: newer } });
    });

    it("removes only the selected contributed value and lock by explicit reset", async () => {
        const { owner, teamId } = await ownedTeam();
        const other = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        await db.teamMembership.create({ data: { teamId, accountId: other.id, role: "member" } });
        const id = "example.absent/settings/account/preferences/fields/mode";
        const siblingId = "example.other/settings/account/preferences/fields/mode";
        const stored = { [id]: "on", [siblingId]: "off" };
        const known = { coordinationHelperQuietReport: { afterMinutes: 5 } };
        await db.team.update({ where: { id: teamId }, data: { managedDefaults: { team: { settings: stored, fixedSettings: stored }, groups: {} } } });
        const save = (actorAccountId: string, settings: LeveledSettingChoicesV1, expectedRevision: number, settingId?: string) =>
            inTx(tx => setTeamPolicyInTx(tx, { actorAccountId, teamId, managedSettings: {
                target: { kind: "team" }, settings, expectedRevision, ...(settingId === undefined ? {} : { settingId }),
            } }));
        const read = () => db.team.findUniqueOrThrow({ where: { id: teamId }, select: { managedDefaults: true } });
        const seq = () => db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } });

        expect(await save(owner.id, { ...stored, ...known }, 0)).toMatchObject({ ok: true });
        expect(await save(other.id, { ...known, [siblingId]: "off" }, 1, id)).toEqual({ ok: false, error: "team_forbidden" });
        expect(await read()).toMatchObject({ managedDefaults: { team: { settings: { ...stored, ...known }, fixedSettings: stored } } });
        const remaining = { ...known, [siblingId]: "off" };
        expect(await save(owner.id, remaining, 1, id)).toMatchObject({ ok: true });
        expect(await read()).toMatchObject({ managedDefaults: {
            team: { settings: remaining, fixedSettings: { [siblingId]: "off" } }, managedDefaultsRevision: 2,
        } });
        expect((await read()).managedDefaults).not.toMatchObject({ team: { settings: { [id]: expect.anything() } } });
        expect((await read()).managedDefaults).not.toMatchObject({ team: { fixedSettings: { [id]: expect.anything() } } });
        const afterReset = await seq();
        expect(await save(owner.id, remaining, 2, id)).toMatchObject({ ok: true });
        expect(await seq()).toEqual(afterReset);
    });

    it("validates Team choices using the editing Account’s declaration", async () => {
        const { owner, teamId } = await ownedTeam();
        const editor = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        await db.teamMembership.create({ data: { teamId, accountId: editor.id, role: "admin" } });
        const group = await db.teamGroup.create({ data: { teamId, name: "Settings place" } });
        const pluginId = "example.team-settings";
        const id = pluginId + "/settings/account/preferences/fields/mode";
        const version = "1.0.0";
        await db.accountPluginRelease.create({ data: {
            accountId: owner.id, pluginId, version, archiveDigestSha256: "sha256:" + "a".repeat(64),
            collectionContracts: [], uiSlots: [],
            normalizedManifest: { schemaVersion: 2, id: pluginId, version, displayName: "Team choices",
                engines: { happier: ">=0.3.0" }, runtime: { apiVersion: 1 }, contributes: { agents: [{
                    id: "agent", title: "Agent", runtime: { kind: "custom" }, primary: "sessions",
                    capabilities: { sessions: { open: ["create"], delivery: ["newTurn"], cancel: true } },
                }], settings: [{
                    id: "preferences", scope: "account", target: { kind: "agent", agent: "agent" }, title: "Preferences",
                    fields: [{ id: "mode", title: "Mode", schema: { type: "string", enum: ["off", "auto"] },
                        default: "auto", levels: { scope: "agent", places: ["team"] } }],
                }] } },
        } });
        await db.accountPluginIntent.create({ data: {
            accountId: owner.id, pluginId, enabled: true, desiredVersion: version, writableCollections: [],
        } });
        const fixed = (actorAccountId: string, value: string, expectedRevision = 0) => inTx(tx => setTeamPolicyInTx(tx, {
            teamId, actorAccountId, managedFixedSetting: { settingId: id, mode: "fixed", value, expectedRevision },
        }));
        expect(await fixed(owner.id, "always")).toEqual({ ok: false, error: "invalid_setting_value" });
        expect(await inTx(tx => setTeamPolicyInTx(tx, { teamId, actorAccountId: owner.id, managedSettings: {
            target: { kind: "group", groupId: group.id }, settings: { [id]: "off" }, expectedRevision: 0, settingId: id,
        } }))).toEqual({ ok: false, error: "setting_target_mismatch" });
        expect(await fixed(owner.id, "off")).toMatchObject({ ok: true, team: { policy: { managedDefaults: {
            team: { settings: { [id]: "off" }, fixedSettings: { [id]: "off" } },
        } } } });
        expect(await fixed(editor.id, "auto", 1)).toEqual({ ok: false, error: "setting_declaration_unavailable" });
        expect(await inTx(tx => setTeamPolicyInTx(tx, { teamId, actorAccountId: editor.id, managedSettings: {
            target: { kind: "team" }, settings: { [id]: "auto" }, expectedRevision: 1, settingId: id,
        } }))).toEqual({ ok: false, error: "setting_declaration_unavailable" });
        expect(await inTx(tx => readTeamSummaryForActorInTx(tx, { actorAccountId: owner.id, teamId })))
            .toMatchObject({ ok: true, team: { policy: { managedDefaults: {
                team: { settings: { [id]: "off" }, fixedSettings: { [id]: "off" } },
            } } } });
        expect(await inTx(tx => setTeamPolicyInTx(tx, { teamId, actorAccountId: editor.id, managedSettings: {
            target: { kind: "team" }, settings: {}, expectedRevision: 1, settingId: id,
        } }))).toMatchObject({ ok: true });
    });

    it("keeps newer Team and Group choices and opaque Team policy fields during legacy replacements", async () => {
        const { owner, teamId } = await ownedTeam();
        const group = await db.teamGroup.create({ data: { teamId, name: "Defaults" } });
        const save = (patch: Partial<Parameters<typeof setTeamPolicyInTx>[1]>) =>
            inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId, ...patch }));
        const settings = { coordinationHelperQuietReport: { afterMinutes: null }, futureSetting: { value: "retain" } };
        const fixedSettings = { coordinationHelperQuietReport: { afterMinutes: null } };
        const initial = {
            team: { settings, fixedSettings, approvalProfileId: null },
            groups: { [group.id]: { settings, approvalProfileId: null } },
        };
        await db.team.update({ where: { id: teamId }, data: { managedDefaults: initial } });
        const defaults = { subagentsCrewId: "crew" };
        const assertDecision = async (needsRepair: boolean) => {
            const read = await inTx(tx => readTeamSummaryForActorInTx(tx, { actorAccountId: owner.id, teamId }));
            expect(read).toMatchObject({ ok: true, team: { policy: { managedDefaultsStatus: needsRepair ? "repair_required" : "available" } } });
            if (!read.ok) throw new Error(read.error);
            for (const projectDefault of [{ afterMinutes: 5 }, undefined]) {
                const context = buildManagedSessionDefaultsContext({ team: read.team, primaryTeamId: teamId,
                    projectSourceDefaults: { sourceId: "source", owner: { kind: "team", teamId },
                        defaults: projectDefault ? { settings: { coordinationHelperQuietReport: projectDefault } } : null },
                });
                expect(resolveLeveledSettingV1({ ...context, id: "coordinationHelperQuietReport" }))
                    .toMatchObject(needsRepair ? { status: "repair_required", source: "team" }
                        : { status: "available", source: "team", value: { afterMinutes: null }, lock: { organization: read.team.name } });
            }
        };
        await assertDecision(false);
        expect(await save({ managedTeamDefaults: defaults })).toMatchObject({ ok: true, team: { policy: { managedDefaultsStatus: "available" } } });
        expect(await save({ managedGroupDefaults: { teamGroupId: group.id, defaults } })).toMatchObject({ ok: true });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults).toEqual({
            team: { ...defaults, settings, fixedSettings }, groups: { [group.id]: { ...defaults, settings } }, managedDefaultsRevision: 2,
        });
        expect(await save({ managedDefaults: { team: {}, groups: {} } })).toMatchObject({ ok: true });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults).toEqual({
            team: { settings, fixedSettings }, groups: { [group.id]: { settings } }, managedDefaultsRevision: 3,
        });
        await assertDecision(false);

        await db.team.update({ where: { id: teamId }, data: { managedDefaults: {
            team: { settings }, groups: { [group.id]: { fixedSettings } },
        } } });
        await assertDecision(true);
        for (const target of [{ kind: "team" }, { kind: "group", groupId: group.id }] as const) {
            expect(await save({ managedSettings: { target, expectedRevision: 0,
                settings: { coordinationHelperQuietReport: { afterMinutes: 5 } },
            } })).toEqual({ ok: false, error: "invalid_team_input" });
        }
        expect(await save({ managedGroupDefaults: { teamGroupId: group.id, defaults } })).toMatchObject({ ok: true });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults)
            .toMatchObject({ groups: { [group.id]: { ...defaults, fixedSettings } } });
        await assertDecision(true);
    });

    it("leaves a Team without budgets as it was before them, and unreadable Session defaults to their own repair", async () => {
        const { owner, teamId } = await ownedTeam();
        const save = (monthlyUsd: number | null) => inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId,
            usageBudgets: [{ subject: { kind: "team" }, monthlyUsd }] }));
        expect((await save(50)).ok).toBe(true);
        expect((await save(null)).ok).toBe(true);
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults).toBeNull();

        await db.team.update({ where: { id: teamId }, data: { managedDefaults: { team: "broken" } } });
        expect(await save(50)).toEqual({ ok: false, error: "invalid_team_input" });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults).toEqual({ team: "broken" });
    });

    it("refuses member writes and foreign or archived Group targets without changing defaults", async () => {
        const { owner, teamId } = await ownedTeam();
        const member = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        await db.teamMembership.create({ data: { teamId, accountId: member.id, role: "member" } });
        const foreign = await ownedTeam();
        const other = await db.teamGroup.create({ data: { teamId: foreign.teamId, name: storedPlainPrivateLabel("Foreign") } });
        const archived = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("Archived"), archivedAt: new Date() } });
        const denied = { actorAccountId: member.id, teamId, managedDefaults: { team: {}, groups: {} } };
        expect(await inTx(tx => setTeamPolicyInTx(tx, denied))).toEqual({ ok: false, error: "team_forbidden" });
        for (const group of [other, archived]) {
            const patch = { actorAccountId: owner.id, teamId,
                managedGroupDefaults: { teamGroupId: group.id, defaults: {} } };
            expect((await inTx(tx => setTeamPolicyInTx(tx, patch))).ok).toBe(false);
        }
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults).toBeNull();
    });

    it("refuses an enrolled Group member before disclosing the policy revision or target", async () => {
        const { owner, teamId } = await ownedTeam();
        const member = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const membership = await db.teamMembership.create({ data: { teamId, accountId: member.id, role: "member" } });
        const manager = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        await db.teamMembership.create({ data: { teamId, accountId: manager.id, role: "admin" } });
        const group = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("Group") } });
        await db.teamGroupMembership.create({ data: { teamId, teamGroupId: group.id, teamMembershipId: membership.id,
            nativeContribution: true, sessionAccessStartsAt: new Date() } });
        const set = (actorAccountId: string, expectedRevision: number, settings: LeveledSettingChoicesV1, groupId = group.id) =>
            inTx(tx => setTeamPolicyInTx(tx, { actorAccountId, teamId,
                managedSettings: { target: { kind: "group", groupId }, expectedRevision, settings } }));
        const read = () => db.team.findUniqueOrThrow({ where: { id: teamId }, select: { managedDefaults: true } });
        const accountSeq = () => db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } });
        const settings = { coordinationHelperQuietReport: { afterMinutes: 12 } };
        expect(await set(manager.id, 0, settings)).toMatchObject({ ok: true, team: { policy: { managedDefaultsRevision: 1 } } });
        const before = await read();
        const beforeSeq = await accountSeq();

        for (const revision of [1, 0]) {
            expect(await set(member.id, revision, {})).toEqual({ ok: false, error: "team_forbidden" });
        }
        expect(await set(member.id, 1, {}, crypto.randomUUID())).toEqual({ ok: false, error: "team_forbidden" });
        expect(await read()).toEqual(before);
        expect(await accountSeq()).toEqual(beforeSeq);
        expect(await set(manager.id, 1, {})).toMatchObject({ ok: true, team: { policy: {
            managedDefaultsRevision: 2, managedDefaults: { groups: { [group.id]: { settings: {} } } },
        } } });
    });

    it("retains unchanged archived Group defaults when the Team layer changes, but refuses archived edits", async () => {
        const { owner, teamId } = await ownedTeam();
        const group = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("Retained") } });
        const groupDefaults = { permissionModeByAgentTargetKey: { "agent:example.agent/example": "read-only" as const } };
        const retainedGroupDefaults = { ...groupDefaults, settings: { coordinationHelperQuietReport: { afterMinutes: 12 } } };
        const initial = { actorAccountId: owner.id, teamId,
            managedDefaults: { team: {}, groups: { [group.id]: retainedGroupDefaults } } };
        expect((await inTx(tx => setTeamPolicyInTx(tx, initial))).ok).toBe(true);
        await db.teamGroup.update({ where: { id: group.id }, data: { archivedAt: new Date() } });
        const teamDefaults = { permissionModeByAgentTargetKey: { "agent:example.agent/example": "safe-yolo" as const } };
        const replacement = { actorAccountId: owner.id, teamId,
            managedDefaults: { team: teamDefaults, groups: { [group.id]: groupDefaults } } };
        expect(await inTx(tx => setTeamPolicyInTx(tx, replacement))).toMatchObject({ ok: true });
        const changed = { actorAccountId: owner.id, teamId,
            managedDefaults: { team: teamDefaults, groups: { [group.id]: { ...groupDefaults, settings: {} } } } };
        expect(await inTx(tx => setTeamPolicyInTx(tx, changed))).toEqual({ ok: false, error: 'group_archived' });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).managedDefaults).toEqual({
            team: teamDefaults, groups: { [group.id]: retainedGroupDefaults }, managedDefaultsRevision: 2,
        });
    });

    it("projects only the member's effective Group defaults and exposes malformed storage for repair", async () => {
        const { owner, teamId } = await ownedTeam();
        const member = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const membership = await db.teamMembership.create({ data: { teamId, accountId: member.id, role: "member" } });
        const own = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("Own") } });
        const other = await db.teamGroup.create({ data: { teamId, name: storedPlainPrivateLabel("Other") } });
        await db.teamGroupMembership.create({ data: {
            teamId, teamGroupId: own.id, teamMembershipId: membership.id,
            nativeContribution: true, sessionAccessStartsAt: new Date(),
        } });
        const input = { actorAccountId: owner.id, teamId,
            managedDefaults: { team: {}, groups: { [own.id]: {}, [other.id]: {} } } };
        expect((await inTx(tx => setTeamPolicyInTx(tx, input))).ok).toBe(true);
        const projected = await inTx(tx => readTeamSummaryForActorInTx(tx, { teamId, actorAccountId: member.id }));
        expect(projected.ok).toBe(true);
        if (!projected.ok) return;
        expect(projected.team.managedDefaultsGroupIds).toEqual([own.id]);
        expect(projected.team.policy.managedDefaults).toEqual({ team: {}, groups: { [own.id]: {} } });
        const directory = await inTx(tx => listTeamsForActorInTx(tx, {
            v: 1, scope: "member", archived: "active", actorAccountId: member.id,
        }));
        expect(directory.ok).toBe(true);
        if (directory.ok) {
            const listed = directory.page.items.find(team => team.id === teamId);
            expect(listed?.managedDefaultsGroupIds).toEqual([own.id]);
            expect(listed?.policy.managedDefaults).toEqual(projected.team.policy.managedDefaults);
        }
        await db.$executeRaw`UPDATE "Team" SET "managedDefaults" = '{"invalid":true}' WHERE "id" = ${teamId}`;
        const broken = await inTx(tx => readTeamSummaryForActorInTx(tx, { teamId, actorAccountId: owner.id }));
        expect(broken.ok).toBe(true);
        if (!broken.ok) return;
        expect(broken.team.policy.managedDefaults).toBeNull();
        expect(broken.team.policy.managedDefaultsStatus).toBe("repair_required");
        const repair = { actorAccountId: owner.id, teamId, managedDefaults: null };
        expect((await inTx(tx => setTeamPolicyInTx(tx, repair))).ok).toBe(true);
    });

    async function addCurrentWorkosAdmissionEvidence(teamId: string) {
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: teamId,
                kind: "workos_sso",
                displayName: "Admission WorkOS",
                enabled: true,
                firstEnabledAt: new Date("2026-09-12T00:00:00.000Z"),
                config: { v: 1, kind: "workos_sso" },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId,
                providerInstanceId: provider.id,
                externalReference: {
                    v: 1,
                    kind: "workos_sso",
                    organizationId: `org_${teamId}`,
                    connectionId: `conn_${teamId}`,
                },
                settings: { v: 1, kind: "workos_sso" },
                enabled: true,
                firstEnabledAt: new Date("2026-09-12T00:00:00.000Z"),
            },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId,
                kind: "workos_directory",
                state: "active",
                displayName: "Admission directory",
                externalSourceKey: `directory_${teamId}`,
                bindingConfig: { v: 1, kind: "workos_directory", workosDirectoryId: `directory_${teamId}` },
                teamIdentityConnectionId: connection.id,
            },
        });
        return { provider, connection, source };
    }

    it("withdraws bearer and held invitation offers while first sign-in owns admission", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_TEAMS__ENABLED: "1" });
        const app = createAuthenticatedTestApp();
        registerTeamInvitationRoutes(app, {
            resolveJoinLinkTarget: async () => ({ applicationOrigin: "https://app.example.test", homeTarget: "test-home" }),
            resolveJoinScreenHomeIdentity: async () => ({ serverId: "test-home", displayName: "Test Home", storageMode: "plain", hosting: null }),
            email: { delivery: createDisabledAuthEmailDelivery(), isDeliveryReady: () => false },
        });
        try {
            const { owner, teamId } = await ownedTeam();
            await addCurrentWorkosAdmissionEvidence(teamId);
            const entrant = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
            const created = await inTx(tx => createTeamInvitationForActorInTx(tx, {
                teamId, actorAccountId: owner.id, role: "member", historyAccess: "from_membership",
                recipientEmailNormalized: null, requestKey: crypto.randomUUID(),
                emailDeliveryAvailable: false, linkDeliveryAvailable: true,
            }));
            if (!created.ok || !created.value.token) throw new Error("Invitation fixture did not issue a link");
            const token = created.value.token;
            const invitation = await db.teamInvitation.findUniqueOrThrow({ where: { id: created.value.invitation.id } });
            const continuation = await inTx(tx => createTeamInvitationPostAuthContinuationInTx(tx, {
                accountId: entrant.id, teamId, invitationId: invitation.id,
                tokenHash: Buffer.from(invitation.tokenHash).toString("hex"), expiresAt: invitation.expiresAt,
            }));
            const preview = async () => {
                const response = await app.inject({ method: "POST", url: "/v1/team-invitations/preview", payload: { v: 1, token } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const bearerEntry = (accountId: string) => resolveAuthEntry(
                { v: 1, scope: { kind: "invitation", token } }, { env: process.env, principal: { accountId } },
            );
            const heldEntry = () => resolveAuthEntry(
                { v: 1, scope: { kind: "invitation", continuation } }, { env: process.env, principal: { accountId: entrant.id } },
            );
            const setMode = (admissionMode: "jit" | "invite_only") =>
                inTx(tx => setTeamPolicyInTx(tx, { teamId, actorAccountId: owner.id, admissionMode }));
            const accept = () => inTx(tx => acceptTeamInvitationInTx(tx, { token, accountId: entrant.id }));

            expect(await preview()).toMatchObject({ outcome: "ok" });
            expect(await setMode("jit")).toMatchObject({ ok: true });
            expect(await accept()).toEqual({ outcome: "not_found" });
            const unavailable = { state: "unavailable", reason: "invitation_unavailable" };
            expect({
                preview: await preview(), bearer: await bearerEntry(entrant.id), held: await heldEntry(),
            }).toMatchObject({ preview: { outcome: "unavailable" }, bearer: unavailable, held: unavailable });
            expect(await bearerEntry(owner.id)).toMatchObject({ state: "already_member", team: { teamId } });
            expect(await setMode("invite_only")).toMatchObject({ ok: true });
            expect(await preview()).toMatchObject({ outcome: "ok" });
            expect(await heldEntry()).toMatchObject({ state: "admission_required", preview: { state: "active" } });
            expect(await accept()).toMatchObject({ outcome: "joined", teamId });
        } finally {
            await app.close();
            harness.restoreEnv();
        }
    });

    it("refuses a selection naming a connection this Home does not have", async () => {
        const { owner, teamId } = await ownedTeam();

        const result = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            previousAuthenticationPolicy: null,
            authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "team_connection", connectionId: "connection-z" }],
            },
        }));

        // An unknown connection is an unusable choice, not a crash and not a
        // silent narrowing to something the Home cannot actually satisfy.
        expect(result).toEqual({ ok: false, error: "team_authentication_policy_unavailable" });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).authenticationPolicy).toBeNull();
    });

    it("refuses a selection naming a home method this Home does not offer", async () => {
        const { owner, teamId } = await ownedTeam();

        const result = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            previousAuthenticationPolicy: null,
            authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "not_a_configured_method" }],
            },
        }));

        expect(result).toEqual({ ok: false, error: "team_authentication_policy_unavailable" });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).authenticationPolicy).toBeNull();
    });

    it("leaves an unrelated Session-default patch unaffected by authentication narrowing", async () => {
        const { owner, teamId } = await ownedTeam();

        const result = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            externalSharingPolicy: "disabled",
        }));

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.team.policy.externalSharingPolicy).toBe("disabled");
        expect(result.team.policy.authenticationPolicy).toBeNull();
    });

    it("accepts a restricted policy when the editor credential proves an accepted native method", async () => {
        const { owner, teamId } = await ownedTeam();

        const result = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            previousAuthenticationPolicy: null,
            authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "key_challenge" }],
            },
            authentication: {
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
                authenticationAuthority: "present_user",
            },
        }));

        expect(result.ok).toBe(true);
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).authenticationPolicy).toEqual({
            v: 1,
            mode: "restricted",
            accepted: [{ kind: "home_method", methodId: "key_challenge" }],
        });
    });

    it("publishes a Team authentication change to each shared Session with one recipient census", async () => {
        const { owner, teamId } = await ownedTeam();
        const sessionIds = Array.from({ length: 16 }, () => crypto.randomUUID());
        await db.session.createMany({ data: sessionIds.map(id => ({
            id, accountId: owner.id, tag: id, metadata: "{}", encryptionMode: "e2ee",
        })) });
        await db.sessionGrant.createMany({ data: sessionIds.map(sessionId => ({
            principalKind: "team", sessionId, teamId, createdByAccountId: owner.id,
            accessLevel: "view", effectiveAt: new Date(),
        })) });

        const observed = await inTx(async tx => {
            const observed = observePrismaReads(tx, ["session"]);
            expect(await setTeamPolicyInTx(observed.tx, {
                actorAccountId: owner.id, teamId, previousAuthenticationPolicy: null,
                authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }] },
                authentication: {
                    authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
                    authenticationAuthority: "present_user",
                },
            })).toMatchObject({ ok: true });
            return observed;
        });

        const changes = await db.accountChange.findMany({
            where: { accountId: owner.id, kind: "session", entityId: { in: sessionIds } },
            select: { entityId: true },
        });
        expect(changes.map(change => change.entityId).sort()).toEqual(sessionIds.sort());
        // Admission reads remain set-oriented too. A singleton recipient census per Session
        // would alone exceed this bound before counting any admission queries.
        expect(observed.reads.filter(read => read === "session.findMany").length).toBeLessThan(sessionIds.length);
    });

    it("authorizes Session defaults and admission/authentication through their distinct capabilities", () => {
        const base = {
            viewTeam: true,
            viewRoster: true,
            manageSettings: false,
            manageMembers: false,
            manageGroups: false,
            manageInvitations: false,
            manageOwners: false,
            archiveTeam: false,
            restoreTeam: false,
            leave: false,
        };
        const managesPolicy = { ...base, managePolicy: true, manageAuthentication: false };
        const managesAuthentication = { ...base, managePolicy: false, manageAuthentication: true };

        expect(authorizeTeamPolicyPatch(managesPolicy, { sessionCreationPolicy: "team_default" })).toBe(true);
        expect(authorizeTeamPolicyPatch(managesPolicy, { admissionMode: "jit" })).toBe(false);
        expect(authorizeTeamPolicyPatch(managesAuthentication, { admissionMode: "jit" })).toBe(true);
        expect(authorizeTeamPolicyPatch(managesAuthentication, { externalSharingPolicy: "disabled" })).toBe(false);
        expect(authorizeTeamPolicyPatch(managesPolicy, {
            externalSharingPolicy: "disabled",
            authenticationPolicy: { v: 1, mode: "inherit" },
        })).toBe(false);
    });

    it("persists provisioned and JIT modes only with current canonical evidence", async () => {
        const { owner, teamId } = await ownedTeam();
        const evidence = await addCurrentWorkosAdmissionEvidence(teamId);

        const provisioned = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            admissionMode: "provisioned",
        }));
        expect(provisioned.ok).toBe(true);

        const jit = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            admissionMode: "jit",
        }));
        expect(jit.ok).toBe(true);
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).admissionMode).toBe("jit");

        await db.teamDirectorySource.update({
            where: { id: evidence.source.id },
            data: {
                activeReconcileRunId: "run_in_progress",
                activeReconcileStartedAt: new Date(),
            },
        });
        const fencedMixedPatch = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            admissionMode: "provisioned",
            externalSharingPolicy: "disabled",
        }));
        expect(fencedMixedPatch).toEqual({ ok: false, error: "team_authentication_policy_unavailable" });
        expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({
            admissionMode: "jit",
            externalSharingPolicy: "allowed",
        });

        await db.teamIdentityConnection.update({
            where: { id: evidence.connection.id },
            data: { enabled: false, revision: { increment: 1 } },
        });
        const disabledMixedPatch = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            admissionMode: "jit",
            externalSharingPolicy: "disabled",
        }));
        expect(disabledMixedPatch).toEqual({ ok: false, error: "team_authentication_policy_unavailable" });

        expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({
            admissionMode: "jit",
            externalSharingPolicy: "allowed",
        });
    });

    it("qualifies every direct policy mutation against the current restricted Team policy", async () => {
        const { owner, teamId } = await ownedTeam();
        await db.team.update({
            where: { id: teamId },
            data: {
                authenticationPolicy: {
                    v: 1,
                    mode: "restricted",
                    accepted: [{ kind: "home_method", methodId: "key_challenge" }],
                },
            },
        });

        const denied = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            externalSharingPolicy: "disabled",
        }));
        expect(denied).toEqual({ ok: false, error: "team_authentication_required" });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).externalSharingPolicy).toBe("allowed");

        const qualified = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            externalSharingPolicy: "disabled",
            authentication: {
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
                authenticationAuthority: "present_user",
            },
        }));
        expect(qualified.ok).toBe(true);
    });

    it("keeps malformed persisted authentication policy readable and repairs it only from an observed repair basis", async () => {
        const { owner, teamId } = await ownedTeam();
        await db.team.update({ where: { id: teamId }, data: { authenticationPolicy: { v: 99, mode: "restricted" } } });

        const unrelated = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            externalSharingPolicy: "disabled",
        }));
        expect(unrelated).toEqual({ ok: false, error: "team_authentication_unavailable" });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).externalSharingPolicy).toBe("allowed");

        const mixedRepair = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            previousAuthenticationPolicy: { v: 1, status: "repair_required" },
            authenticationPolicy: { v: 1, mode: "inherit" },
            externalSharingPolicy: "disabled",
        }));
        expect(mixedRepair).toEqual({ ok: false, error: "team_authentication_unavailable" });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).externalSharingPolicy).toBe("allowed");

        expect(await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            previousAuthenticationPolicy: null,
            authenticationPolicy: { v: 1, mode: "inherit" },
        }))).toEqual({ ok: false, error: "team_authentication_policy_conflict" });

        const repaired = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            previousAuthenticationPolicy: { v: 1, status: "repair_required" },
            authenticationPolicy: { v: 1, mode: "inherit" },
            authentication: { authenticationAuthority: "present_user" },
        }));
        expect(repaired.ok).toBe(true);
        if (!repaired.ok) return;
        expect(repaired.team.policy).toMatchObject({
            authenticationPolicy: null,
            authenticationPolicyStatus: "available",
        });
    });

    it("commits no policy mutation while Teams is disabled", async () => {
        const { owner, teamId } = await ownedTeam();
        const result = await inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: owner.id,
            teamId,
            externalSharingPolicy: "disabled",
            env: { ...process.env, HAPPIER_BUILD_FEATURES_DENY: "teams" },
        }));
        expect(result).toEqual({ ok: false, error: "teams_unavailable" });
        expect((await db.team.findUniqueOrThrow({ where: { id: teamId } })).externalSharingPolicy).toBe("allowed");
    });
});

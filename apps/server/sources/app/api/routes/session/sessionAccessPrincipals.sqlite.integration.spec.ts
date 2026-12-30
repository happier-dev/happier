import { plainPrivateLabel, storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { projectPrivateLabelForRecipientV1 } from "@happier-dev/protocol/crypto/privateLabelV1";
import { TeamGroupNameProjectionV1Schema } from "@happier-dev/protocol/teams";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { admitTeamMemberInTx } from "@/app/teams/memberships/membershipService";
import { resolveSessionAccessPrincipalsInTx } from "@/app/session/access/sessionAccessPrincipalResolution";
import { registerSessionAccessGrantRoutes } from "./registerSessionAccessGrantRoutes";
import { SessionAccessCandidatesInspectResponseV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';

function expectedPlainGroupName(value: string, recipientAccountId: string) {
    return TeamGroupNameProjectionV1Schema.parse({
        kind: "available",
        label: projectPrivateLabelForRecipientV1({ stored: plainPrivateLabel(value), recipientAccountId }),
    });
}

describe("Selected Session access principals (SQLite HTTP integration)", () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-access-principals-",
            initAuth: false,
            env: { HAPPIER_FEATURE_SHARING__SESSION__ENABLED: "1", HAPPIER_FEATURE_TEAMS__ENABLED: "1" },
        });
        app = createAuthenticatedTestApp();
        registerSessionAccessGrantRoutes(app);
        await app.ready();
    }, 180_000);

    afterAll(async () => {
        if (app) await app.close();
        if (harness) await harness.close();
    });

    it("returns only requested visible identities, deduplicated, without exposing hidden profiles", async () => {
        const account = (username: string) => db.account.create({ data: {
            publicKey: crypto.randomUUID(), encryptionMode: "plain", username,
        } });
        const actor = await account("principal-actor");
        const friend = await account("principal-friend");
        const hidden = await account("principal-hidden");
        await db.userRelationship.create({ data: {
            fromUserId: actor.id, toUserId: friend.id, status: "friend",
        } });
        const team = await db.team.create({ data: { name: "Visible Team" } });
        const hiddenTeam = await db.team.create({ data: { name: "Hidden Team" } });
        await inTx(async (tx) => {
            const result = await admitTeamMemberInTx(tx, {
                teamId: team.id, accountId: actor.id, role: "owner", historyAccess: "all_existing",
            });
            if (!result.ok) throw new Error("fixture membership admission failed");
        });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Visible Group") } });
        const hiddenGroup = await db.teamGroup.create({ data: { teamId: hiddenTeam.id, name: storedPlainPrivateLabel("Hidden Group") } });
        const unrequestedGroup = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Not requested") } });
        const response = await app.inject({
            method: "POST", url: "/v1/session-access/principals/resolve",
            headers: { "x-test-user-id": actor.id },
            payload: { v: 1, subjects: [
                { kind: "account", accountId: friend.id },
                { kind: "account", accountId: friend.id },
                { kind: "account", accountId: hidden.id },
                { kind: "team", teamId: team.id },
                { kind: "team", teamId: hiddenTeam.id },
                { kind: "group", teamId: team.id, groupId: group.id },
                { kind: "group", teamId: hiddenTeam.id, groupId: hiddenGroup.id },
                // A valid Group id cannot be used to claim another parent Team.
                { kind: "group", teamId: team.id, groupId: hiddenGroup.id },
            ] },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ v: 1, principals: [
            { kind: "account", accountId: friend.id, name: null, username: "principal-friend", firstName: null, lastName: null, avatarUrl: null },
            { kind: "team", teamId: team.id, name: "Visible Team" },
            { kind: "group", teamId: team.id, groupId: group.id, name: expectedPlainGroupName("Visible Group", actor.id), teamName: "Visible Team" },
        ] });
        expect(response.body).not.toContain(hidden.username);
        expect(response.body).not.toContain(unrequestedGroup.id);
        await inTx(async tx => {
            const membershipReads = vi.fn(tx.teamMembership.findMany.bind(tx.teamMembership));
            const instrumentedTx = Object.assign(Object.create(tx), {
                teamMembership: Object.assign(Object.create(tx.teamMembership), { findMany: membershipReads }),
            });
            const resolved = await resolveSessionAccessPrincipalsInTx({
                tx: instrumentedTx, actorAccountId: actor.id,
                subjects: [{ kind: "team", teamId: team.id }, { kind: "group", teamId: team.id, groupId: group.id }],
            });
            expect(resolved.principals).toHaveLength(2);
            // One membership read answers for every Team and Group asked about.
            expect(membershipReads).toHaveBeenCalledTimes(1);
        });
        const unauthorized = await app.inject({ method: "POST", url: "/v1/session-access/principals/resolve", payload: { v: 1, subjects: [] } });
        expect(unauthorized.statusCode).toBe(401);
    });

    it("qualifies selected collective identities against the current credential and membership", async () => {
        const actor = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        const team = await db.team.create({ data: {
            name: "Restricted selected Team",
            authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }] },
        } });
        await inTx((tx) => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: actor.id, role: "member", historyAccess: "all_existing",
        }));
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Restricted selected Group") } });
        const payload = { v: 1, subjects: [
            { kind: "team", teamId: team.id },
            { kind: "group", teamId: team.id, groupId: group.id },
        ] };
        const resolve = (qualified: boolean) => app.inject({
            method: "POST", url: "/v1/session-access/principals/resolve", payload,
            headers: {
                "x-test-user-id": actor.id,
                ...(qualified ? { "x-test-authentication-evidence": JSON.stringify([{ kind: "home_method", methodId: "key_challenge" }]) } : {}),
            },
        });
        const denied = await resolve(false);
        expect(denied.statusCode).toBe(200);
        expect(denied.json()).toEqual({ v: 1, principals: [] });
        const admitted = await resolve(true);
        expect(admitted.statusCode).toBe(200);
        expect(admitted.json().principals).toEqual([
            { kind: "team", teamId: team.id, name: team.name },
            { kind: "group", teamId: team.id, groupId: group.id, name: expectedPlainGroupName("Restricted selected Group", actor.id), teamName: team.name },
        ]);
        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: actor.id } }, data: { status: "suspended" } });
        expect((await resolve(true)).json()).toEqual({ v: 1, principals: [] });
        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: actor.id } }, data: { status: "active", role: "guest" } });
        expect((await resolve(true)).json().principals).toEqual(admitted.json().principals);
        await db.account.update({ where: { id: actor.id }, data: { status: "suspended" } });
        expect((await resolve(true)).json()).toEqual({ v: 1, principals: [] });
        await db.account.update({ where: { id: actor.id }, data: { status: "active", homeRole: "owner" } });
        await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: actor.id } } });
        expect((await resolve(true)).json()).toEqual({ v: 1, principals: [] });
        const otherTeam = await db.team.create({ data: { name: "Another selected Team" } });
        await db.teamMembership.create({ data: { teamId: otherTeam.id, accountId: actor.id, role: "admin" } });
        expect((await resolve(true)).json()).toEqual({ v: 1, principals: [] });
    });

    it("returns the server-owned creation decision for a selected primary Team without loading a directory", async () => {
        const actor = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: {
            name: "Creation decision Team", sessionCreationPolicy: "team_required", externalSharingPolicy: "team_admins_only",
        } });
        await inTx((tx) => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: actor.id, role: "owner", historyAccess: "all_existing",
        }));
        const response = await app.inject({
            method: "POST", url: "/v1/session-access/principals/resolve",
            headers: { "x-test-user-id": actor.id },
            payload: { v: 1, subjects: [], creationTeamId: team.id },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ v: 1, principals: [], creationDecision: {
            v: 1, teamId: team.id, teamName: team.name, requiredByPolicy: true,
            defaultGrant: { accessLevel: "edit", canApprovePermissions: false },
            externalSharingPolicy: "team_admins_only",
        } });
    });

    it("allows a qualifying member, explains a refused sign-in to a member, and hides the Team from a non-member", async () => {
        const accepted = [{ kind: "home_method", methodId: "key_challenge" }];
        // Recovery-key evidence is current only for an Account that can use that method.
        const member = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        const outsider = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        const restricted = await db.team.create({ data: {
            name: "Willow Design Studio", sessionCreationPolicy: "team_required",
            authenticationPolicy: { v: 1, mode: "restricted", accepted },
        } });
        const open = await db.team.create({ data: { name: "Open studio" } });
        for (const teamId of [restricted.id, open.id]) {
            await inTx((tx) => admitTeamMemberInTx(tx, { teamId, accountId: member.id, role: "member", historyAccess: "all_existing" }));
        }
        const decide = (actorId: string, teamId: string, qualified: boolean) => app.inject({
            method: "POST", url: "/v1/session-access/principals/resolve",
            headers: {
                "x-test-user-id": actorId,
                ...(qualified ? { "x-test-authentication-evidence": JSON.stringify(accepted) } : {}),
            },
            payload: { v: 1, subjects: [], creationTeamId: teamId },
        });

        const refused = await decide(member.id, restricted.id, false);
        expect(refused.statusCode).toBe(200);
        expect(refused.json()).toEqual({ v: 1, principals: [], creationDecision: null, creationRefusal: {
            v: 1, teamId: restricted.id, teamName: restricted.name,
            code: "session_access_authentication_required", accepted,
        } });

        const qualified = await decide(member.id, restricted.id, true);
        expect(qualified.statusCode).toBe(200);
        expect(qualified.json()).toEqual({ v: 1, principals: [], creationDecision: {
            v: 1, teamId: restricted.id, teamName: restricted.name, requiredByPolicy: true,
            defaultGrant: { accessLevel: "edit", canApprovePermissions: false },
            externalSharingPolicy: "allowed",
        } });

        const unrestricted = await decide(member.id, open.id, false);
        expect(unrestricted.statusCode).toBe(200);
        expect(unrestricted.json().creationDecision).toMatchObject({ teamId: open.id });
        expect(unrestricted.json()).not.toHaveProperty("creationRefusal");

        // A non-member learns nothing about the Team or its sign-in rule.
        for (const qualified of [false, true]) {
            const stranger = await decide(outsider.id, restricted.id, qualified);
            expect(stranger.statusCode).toBe(200);
            expect(stranger.json()).toEqual({ v: 1, principals: [], creationDecision: null });
        }
    });

    it.each([
        {
            label: "repair-required sign-in",
            policy: { v: 1, mode: "restricted", accepted: [] },
            code: "session_access_authentication_unavailable",
            offered: [],
        },
        {
            label: "one offered sign-in",
            policy: { v: 1, mode: "restricted", accepted: [
                { kind: "home_method", methodId: "key_challenge" },
                { kind: "home_method", methodId: "unconfigured-provider" },
            ] },
            code: "session_access_authentication_required",
            offered: [{ kind: "home_method", methodId: "key_challenge" }],
        },
    ])("projects the creation refusal for $label only to a current member", async ({ policy, code, offered }) => {
        const account = () => db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        const [owner, stranger] = await Promise.all([account(), account()]);
        const team = await db.team.create({ data: { name: "Private creation context", authenticationPolicy: policy } });
        await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: owner.id, role: "owner", historyAccess: "all_existing",
        }));
        const resolve = (accountId: string) => app.inject({
            method: "POST", url: "/v1/session-access/principals/resolve",
            headers: { "x-test-user-id": accountId },
            payload: { v: 1, subjects: [{ kind: "team", teamId: team.id }], creationTeamId: team.id },
        });
        const refusal = await resolve(owner.id);
        expect(refusal.statusCode).toBe(200);
        expect(refusal.json()).toEqual({ v: 1, principals: [], creationDecision: null, creationRefusal: {
            v: 1, teamId: team.id, teamName: team.name, code, accepted: offered,
        } });
        const hidden = await resolve(stranger.id);
        expect(hidden.statusCode).toBe(200);
        expect(hidden.json()).toEqual({ v: 1, principals: [], creationDecision: null });
        await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() } });
        const archived = await resolve(owner.id);
        expect(archived.statusCode).toBe(200);
        expect(archived.json()).toEqual({ v: 1, principals: [], creationDecision: null });
    });

    it("rejects authority fields and incomplete Group references at the strict request boundary", async () => {
        const actor = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        for (const payload of [
            { v: 1, subjects: [], actorAccountId: actor.id },
            { v: 1, subjects: [{ kind: "group", groupId: "group" }] },
            { v: 1, subjects: [{ kind: "team", teamId: "team", name: "untrusted" }] },
        ]) {
            const response = await app.inject({ method: "POST", url: "/v1/session-access/principals/resolve", headers: { "x-test-user-id": actor.id }, payload });
            expect(response.statusCode).toBe(400);
        }
    });

    it("projects the writer's context-policy verdict for each candidate, including an archived context", async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const inside = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const outside = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Product Reliability', externalSharingPolicy: 'disabled' } });
        for (const accountId of [owner.id, inside.id]) await inTx((tx) => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId, role: accountId === owner.id ? 'owner' : 'member', historyAccess: 'all_existing',
        }));
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', agentState: '{}', primaryTeamId: team.id,
        } });
        const subjects = [{ kind: 'account', accountId: inside.id }, { kind: 'account', accountId: outside.id }];
        const inspect = (actorAccountId = owner.id) => app.inject({
            method: 'POST', url: '/v2/sessions/access-candidates/inspect',
            headers: { 'x-test-user-id': actorAccountId }, payload: { v: 1, sessionId: session.id, subjects },
        });
        const active = await inspect();
        expect(active.statusCode).toBe(200);
        expect(SessionAccessCandidatesInspectResponseV1Schema.parse(active.json())).toEqual({ v: 1, context: {
            teamId: team.id, name: team.name, archived: false, externalSharingReason: 'session_access_external_sharing_disabled',
        }, candidates: [
            { subject: subjects[0], reason: null },
            { subject: subjects[1], reason: 'session_access_external_sharing_disabled' },
        ] });
        expect((await inspect(stranger.id)).statusCode).toBe(403);
        await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() } });
        const archived = await inspect();
        expect(archived.statusCode).toBe(200);
        expect(archived.json().context).toMatchObject({ name: team.name, archived: true });
        expect(archived.json().candidates.map((candidate: { reason: string | null }) => candidate.reason))
            .toEqual(['session_access_external_sharing_disabled', 'session_access_external_sharing_disabled']);
    });

    it("reports current transcript access for the listed Accounts when the manager opts in", async () => {
        const account = () => db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const [owner, direct, teammate, groupmate, unshared, revoked, signInMember] = await Promise.all(
            Array.from({ length: 7 }, account),
        );
        const [team, groupTeam, signInTeam] = await Promise.all([
            db.team.create({ data: { name: "Readers" } }),
            db.team.create({ data: { name: "Review Team" } }),
            db.team.create({ data: {
                name: "Sign-in Team",
                authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }] },
            } }),
        ]);
        for (const [member, memberTeam] of [[teammate, team], [groupmate, groupTeam], [signInMember, signInTeam]]) {
            await inTx(tx => admitTeamMemberInTx(tx, {
                teamId: memberTeam.id, accountId: member.id, role: "member", historyAccess: "all_existing",
            }));
        }
        const membership = await db.teamMembership.findUniqueOrThrow({
            where: { teamId_accountId: { teamId: groupTeam.id, accountId: groupmate.id } },
        });
        const group = await db.teamGroup.create({
            data: { teamId: groupTeam.id, name: storedPlainPrivateLabel("Reviewers") },
        });
        await db.teamGroupMembership.create({
            data: { teamId: groupTeam.id, teamGroupId: group.id, teamMembershipId: membership.id },
        });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted",
        } });
        const grant = { sessionId: session.id, createdByAccountId: owner.id, accessLevel: "view" as const };
        await db.sessionGrant.createMany({ data: [
            { ...grant, principalKind: "account", accountId: direct.id, accessLevel: "edit" },
            { ...grant, principalKind: "account", accountId: revoked.id },
            { ...grant, principalKind: "team", teamId: team.id, effectiveAt: new Date() },
            { ...grant, principalKind: "group", teamGroupId: group.id, effectiveAt: new Date() },
            { ...grant, principalKind: "team", teamId: signInTeam.id, accessLevel: "edit", effectiveAt: new Date() },
        ] });
        const accountSubjects = [direct, teammate, groupmate, unshared, revoked, signInMember].map(
            ({ id: accountId }) => ({ kind: "account" as const, accountId }),
        );
        const subjects = [...accountSubjects, { kind: "team", teamId: team.id }, accountSubjects[0]];
        const headers = { "x-test-user-id": owner.id };
        const inspect = (includeRecipientReadAccess?: boolean, includeTeamSignIn = false) => app.inject({
            method: "POST",
            url: `/v2/sessions/access-candidates/inspect${includeTeamSignIn ? "?includeTeamSignIn=1" : ""}`,
            headers,
            payload: { v: 1, sessionId: session.id, subjects, includeRecipientReadAccess },
        });
        const legacy = await inspect();
        expect(legacy.statusCode, legacy.body).toBe(200);
        expect(legacy.json().candidates).toEqual(subjects.slice(0, -1).map(subject => ({ subject, reason: null })));

        const expected = (revokedCanRead: boolean) => [
            ...[true, true, true, false, revokedCanRead].map((canReadSession, index) => ({
                subject: accountSubjects[index], reason: null, canReadSession, canAnswerQuestion: index === 0,
            })),
            { subject: accountSubjects[5], reason: null },
            { subject: subjects[6], reason: null },
        ];
        const before = await inspect(true);
        expect(before.statusCode, before.body).toBe(200);
        expect(SessionAccessCandidatesInspectResponseV1Schema.parse(before.json()).candidates).toEqual(expected(true));
        const audience = await inspect(true, true);
        expect(audience.statusCode, audience.body).toBe(200);
        const withTeamSignIn = expected(true).map((candidate, index) =>
            index === 5 ? { ...candidate, canReadSessionAfterTeamSignIn: true } : candidate);
        expect(audience.json().candidates).toEqual(withTeamSignIn);

        const removed = await app.inject({
            method: "POST", url: "/v2/sessions/access-grants/remove", headers,
            payload: { sessionId: session.id, subject: { kind: "account", accountId: revoked.id } },
        });
        expect(removed.statusCode, removed.body).toBe(200);
        expect(removed.json()).toMatchObject({ changed: true });
        const after = await inspect(true);
        expect(after.statusCode, after.body).toBe(200);
        expect(after.json().candidates).toEqual(expected(false));
    });

    it("preserves manager admission refusals and returns no candidate rows", async () => {
        const account = () => db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        const [owner, reader, unqualifiedAdmin, stranger] = await Promise.all(Array.from({ length: 4 }, account));
        const team = await db.team.create({ data: {
            name: "Restricted administrators",
            authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }] },
        } });
        await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: unqualifiedAdmin.id, role: "admin", historyAccess: "all_existing",
        }));
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), metadata: "{}", currentStorageState: "hosted",
        } });
        await db.sessionGrant.createMany({ data: [
            { sessionId: session.id, principalKind: "account", createdByAccountId: owner.id, accountId: reader.id, accessLevel: "view" },
            { sessionId: session.id, principalKind: "team", teamId: team.id, accessLevel: "admin", effectiveAt: new Date() },
        ] });
        const missingSessionId = crypto.randomUUID();
        const inspect = (actorAccountId: string, sessionId: string, includeRecipientReadAccess?: boolean) => app.inject({
            method: "POST", url: "/v2/sessions/access-candidates/inspect", headers: { "x-test-user-id": actorAccountId },
            payload: { v: 1, sessionId, subjects: [{ kind: "account", accountId: reader.id }], includeRecipientReadAccess },
        });
        const answer = (response: Awaited<ReturnType<typeof inspect>>) => ({ status: response.statusCode, body: response.json() });
        for (const includeRecipientReadAccess of [undefined, true]) {
            for (const viewer of [reader, stranger]) {
                const expected = { status: 403, body: { error: "session_access_forbidden" } };
                expect(answer(await inspect(viewer.id, missingSessionId, includeRecipientReadAccess))).toEqual(expected);
                expect(answer(await inspect(viewer.id, session.id, includeRecipientReadAccess))).toEqual(expected);
            }
            expect(answer(await inspect(unqualifiedAdmin.id, session.id, includeRecipientReadAccess))).toEqual({
                status: 403, body: { error: "session_access_authentication_required" },
            });
        }
        const response = await inspect(owner.id, session.id, true);
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json().candidates[0]).toMatchObject({ canReadSession: true });
    });
});

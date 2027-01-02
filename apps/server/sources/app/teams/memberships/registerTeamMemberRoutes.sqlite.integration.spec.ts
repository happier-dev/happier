import type { InjectOptions } from "fastify";
import { plainPrivateLabel, storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import { decodeBase64 } from "privacy-kit";
import {
    NO_TEAM_CAPABILITIES_V1,
    TEAM_FIXED_SETTINGS_HTTP_PROJECTION_V1,
    TeamMemberAddResultV1Schema,
    TeamSummaryV1Schema,
    TeamsPageV1Schema,
    openEncryptedDataKeyEnvelopeV1,
    sealEncryptedDataKeyEnvelopeV1,
    signAccountContentKeyBindingV1,
} from "@happier-dev/protocol";

import { getActionSpec } from "@happier-dev/protocol/actions";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { HOME_GOVERNANCE_POLICY_ID } from "@/app/home/governance/governancePolicy";
import { sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { resolveEffectiveSessionAccess } from "@/app/session/access/sessionAccess";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { registerTeamGroupRoutes } from "../groups/registerTeamGroupRoutes";
import { listTeamsForActorInTx, resolveGrantableTeamForActorInTx } from "../queries";
import { registerTeamRoutes } from "../registerTeamRoutes";
import { admitTeamMemberInTx } from "./membershipService";
import { registerTeamMemberRoutes } from "./registerTeamMemberRoutes";

describe("Team member and Group routes (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-team-member-routes-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
        app = createAuthenticatedTestApp();
        registerTeamRoutes(app);
        registerTeamMemberRoutes(app);
        registerTeamGroupRoutes(app);
        await app.ready();
    }, 180_000);

    afterAll(async () => {
        if (app) await app.close();
        if (harness) await harness.close();
    });

    async function account() {
        return db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" },
        });
    }

    async function encryptedAccount() {
        const signing = tweetnacl.sign.keyPair();
        const content = tweetnacl.box.keyPair();
        const contentPublicKey = new Uint8Array(content.publicKey);
        const account = await db.account.create({ data: {
            publicKey: Buffer.from(signing.publicKey).toString("hex"),
            encryptionMode: "e2ee",
            contentPublicKey: Buffer.from(contentPublicKey),
            contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey,
                contentPublicKey,
            })),
        } });
        return { account, contentPublicKey, contentSecretKey: new Uint8Array(content.secretKey) };
    }

    function seal(dataKey: Uint8Array, recipientPublicKey: Uint8Array): Uint8Array {
        return new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'private-label',
            suite: 'legacy',
            dataKey,
            recipientPublicKey,
            randomBytes: (length) => tweetnacl.randomBytes(length),
        }));
    }

    async function post(url: string, actorAccountId: string | null, payload: InjectOptions["payload"], accept?: string) {
        return app.inject({
            method: "POST",
            url,
            headers: {
                ...(actorAccountId === null ? {} : { "x-test-user-id": actorAccountId }),
                ...(accept === undefined ? {} : { accept }),
            },
            payload,
        });
    }

    async function request(
        method: "GET" | "PATCH",
        url: string,
        actorAccountId: string | null,
        payload?: InjectOptions["payload"],
    ) {
        return app.inject({
            method,
            url,
            headers: actorAccountId === null ? {} : { "x-test-user-id": actorAccountId },
            ...(payload === undefined ? {} : { payload }),
        });
    }

    async function teamWithOwner(name: string) {
        const owner = await account();
        const team = await db.team.create({ data: { name } });
        const admitted = await inTx((tx) => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: owner.id, role: "owner", historyAccess: "all_existing",
        }));
        if (!admitted.ok) throw new Error("owner admission failed");
        return { teamId: team.id, ownerAccountId: owner.id };
    }

    it("requires authentication on every membership and Group route", async () => {
        const { teamId } = await teamWithOwner("Auth");
        // Bodies are valid so the refusal can only come from authentication;
        // an invalid body would be rejected first and prove nothing.
        for (const [url, payload] of [
            ["/v1/teams/members/leave", { v: 1, teamId }],
            ["/v1/teams/members/list", { v: 1, teamId, filter: "all" }],
            ["/v1/teams/members/add", {
                v: 1, teamId, accountId: "someone", role: "member", historyAccess: "all_existing",
            }],
            ["/v1/teams/members/groups/list", { v: 1, teamId, membershipId: "membership" }],
            ["/v1/teams/groups/list", { v: 1, teamId, archived: "active" }],
            ["/v1/teams/groups/members/add", {
                v: 1, teamId, groupId: "g", accountId: "someone", historyAccess: "all_existing",
            }],
        ] as const) {
            const response = await post(url, null, payload);
            expect(response.statusCode).toBe(401);
        }
    });

    it("leaves the acting membership via the Team-only action route and withdraws directory membership", async () => {
        const { teamId, ownerAccountId } = await teamWithOwner("Leave route");
        const person = await account();
        const admitted = await inTx((tx) => admitTeamMemberInTx(tx, { teamId, accountId: person.id, role: "member", historyAccess: "from_membership" }));
        if (!admitted.ok || admitted.outcome === "seat_pending") throw new Error("member admission failed");
        const before = await inTx((tx) => listTeamsForActorInTx(tx, { v: 1, actorAccountId: person.id, scope: "member", archived: "active" }));
        expect(before.ok && before.page.items.find((item) => item.id === teamId)?.capabilities.leave).toBe(true);
        const badInput = await post("/v1/teams/members/leave", person.id, { v: 1, teamId, membershipId: "other" });
        expect(badInput.statusCode).toBe(400);
        const owner = await post("/v1/teams/members/leave", ownerAccountId, { v: 1, teamId });
        expect(owner.statusCode).toBe(409);
        expect(owner.json()).toEqual({ error: "team_owner_transfer_required" });
        const outsider = await account();
        for (const hiddenTeamId of [teamId, crypto.randomUUID()]) {
            const hidden = await post("/v1/teams/members/leave", outsider.id, { v: 1, teamId: hiddenTeamId });
            expect(hidden.statusCode).toBe(404);
            expect(hidden.json()).toEqual({ error: "team_not_found" });
        }
        const removed = await post("/v1/teams/members/leave", person.id, { v: 1, teamId });
        expect(removed.statusCode).toBe(200);
        expect(removed.json()).toEqual({ status: "removed", membershipId: admitted.membership.teamMembershipId });
        expect(await db.teamMembership.count({ where: { teamId, accountId: person.id } })).toBe(0);
        expect(await db.teamMembership.count({ where: { teamId, accountId: ownerAccountId } })).toBe(1);
        const after = await inTx((tx) => listTeamsForActorInTx(tx, { v: 1, actorAccountId: person.id, scope: "member", archived: "active" }));
        expect(after).toMatchObject({ ok: true, page: { items: [] } });
    });

    it("proves only a fresh Team, Group, or membership creation in the mutation receipt", async () => {
        await db.homeGovernancePolicy.upsert({
            where: { id: HOME_GOVERNANCE_POLICY_ID },
            create: { id: HOME_GOVERNANCE_POLICY_ID, revision: 1, teamCreationPolicy: "self_service" },
            update: { teamCreationPolicy: "self_service" },
        });
        const owner = await account();
        const person = await account();
        async function expectFreshThenReplay(
            actionId: "teams.create" | "teams.groups.create" | "teams.members.add",
            url: string,
            payload: InjectOptions["payload"],
        ) {
            const spec = getActionSpec(actionId);
            const accept = actionId === "teams.create" ? TEAM_FIXED_SETTINGS_HTTP_PROJECTION_V1 : undefined;
            const outputSchema = spec.outputSchema;
            if (!outputSchema) throw new Error(`Missing Action output schema for ${actionId}`);
            const project = (body: unknown) => {
                const result = outputSchema.parse(body);
                return spec.sessionAllowedOutcome
                    ? spec.sessionAllowedOutcome({ ok: true, allowedInSession: true, result }, payload)
                    : undefined;
            };
            const first = await post(url, owner.id, payload, accept);
            expect(first.statusCode, first.body).toBe(200);
            const { createdByRequest, ...created } = first.json();
            expect.soft(createdByRequest, url).toBe(true);
            expect.soft(project(first.json()), url).toBe("done");

            const replay = await post(url, owner.id, payload, accept);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(created);
            expect(project(replay.json())).toBeUndefined();
            return created;
        }

        const { id: teamId } = await expectFreshThenReplay("teams.create", "/v1/teams/create", {
            v: 1, name: "Fresh Team receipt", requestKey: crypto.randomUUID(),
        });
        await expectFreshThenReplay("teams.groups.create", "/v1/teams/groups/create", {
            v: 1, teamId, groupId: crypto.randomUUID(),
            name: plainPrivateLabel("Fresh Group receipt"), requestKey: crypto.randomUUID(),
        });
        await expectFreshThenReplay("teams.members.add", "/v1/teams/members/add", {
            v: 1, teamId, accountId: person.id, role: "member", historyAccess: "all_existing",
        });
    });

    it("shows a suspended person their Team without access, and only an admin ends the membership", async () => {
        const { teamId, ownerAccountId } = await teamWithOwner("Suspended leave");
        const person = await account();
        const added = await post("/v1/teams/members/add", ownerAccountId, {
            v: 1, teamId, accountId: person.id, role: "member", historyAccess: "all_existing",
        });
        expect(added.statusCode).toBe(200);
        const membershipId = added.json().id as string;
        const group = await post("/v1/teams/groups/create", ownerAccountId, {
            v: 1,
            teamId,
            groupId: crypto.randomUUID(),
            name: plainPrivateLabel("Developers"),
            requestKey: crypto.randomUUID(),
        });
        expect(group.statusCode).toBe(200);
        expect((await post("/v1/teams/groups/members/add", ownerAccountId, {
            v: 1, teamId, groupId: group.json().id, accountId: person.id, historyAccess: "all_existing",
        })).statusCode).toBe(200);
        const session = await db.session.create({ data: {
            accountId: ownerAccountId, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: "{}",
            grants: { create: [{ principalKind: 'team',  teamId, accessLevel: "view", effectiveAt: new Date(0)  }, { principalKind: 'group',  teamGroupId: group.json().id, accessLevel: "view", effectiveAt: new Date(0)  }] },
            
        } });
        const access = () => resolveEffectiveSessionAccess(db, {
            sessionId: session.id, accountId: person.id,
            authentication: createPresentUserSessionAccessAuthentication({ authenticationEvidence: [] }),
        });
        expect(await access()).not.toBeNull();
        expect((await post("/v1/teams/members/suspend", ownerAccountId, {
            v: 1, teamId, membershipId,
        })).statusCode).toBe(200);

        const page = await post("/v1/teams/list", person.id, { v: 1, scope: "member", archived: "active" });
        expect(page.statusCode).toBe(200);
        const listed = TeamsPageV1Schema.parse(page.json()).items.find((item) => item.id === teamId);
        expect(listed).toMatchObject({
            viewerRole: "member", capabilities: NO_TEAM_CAPABILITIES_V1, counts: null,
        });
        const detail = await post("/v1/teams/get", person.id, { v: 1, teamId });
        expect(detail.statusCode).toBe(200);
        // Only the list says whether this sign-in satisfies the Team's authentication policy.
        const { authenticationQualification, ...summary } = listed!;
        expect(authenticationQualification).toEqual({ ok: true });
        expect(TeamSummaryV1Schema.parse(detail.json())).toEqual(summary);
        for (const [url, payload] of [
            ["/v1/teams/members/list", { v: 1, teamId, filter: "all" }],
            ["/v1/teams/members/get", { v: 1, teamId, membershipId }],
            ["/v1/teams/groups/list", { v: 1, teamId, archived: "active" }],
        ] as const) {
            expect((await post(url, person.id, payload)).statusCode).toBe(404);
        }
        for (const [url, payload] of [
            ["/v1/teams/update", { v: 1, teamId, name: "Not permitted" }],
            ["/v1/teams/archive", { v: 1, teamId }],
            ["/v1/teams/restore", { v: 1, teamId }],
            ["/v1/teams/policy/set", { v: 1, teamId, externalSharingPolicy: "disabled" }],
            ["/v1/teams/logo/remove", { v: 1, teamId }],
        ] as const) {
            const denied = await post(url, person.id, payload);
            expect(denied.statusCode).toBe(403);
            expect(denied.json()).toEqual({ error: "team_forbidden" });
        }
        expect(await inTx((tx) => resolveGrantableTeamForActorInTx(tx, {
            actorAccountId: person.id, teamId,
        }))).toBeNull();
        expect(await access()).toBeNull();

        const left = await post("/v1/teams/members/leave", person.id, { v: 1, teamId });
        expect(left.statusCode).toBe(403);
        expect(left.json()).toEqual({ error: "team_forbidden" });
        const removed = await post("/v1/teams/members/remove", ownerAccountId, { v: 1, teamId, membershipId });
        expect(removed.json()).toEqual({ status: "removed", membershipId });
        expect(await db.teamGroupMembership.count({ where: { teamMembershipId: membershipId } })).toBe(0);
        const after = await post("/v1/teams/list", person.id, { v: 1, scope: "member", archived: "active" });
        expect(TeamsPageV1Schema.parse(after.json()).items).toEqual([]);
        expect((await post("/v1/teams/get", person.id, { v: 1, teamId })).statusCode).toBe(404);
        const rejoined = await post("/v1/teams/members/add", ownerAccountId, {
            v: 1, teamId, accountId: person.id, role: "member", historyAccess: "from_membership",
        });
        expect(rejoined.statusCode).toBe(200);
        expect(rejoined.json()).toMatchObject({ status: "active", historyAccess: "from_membership" });
        expect(rejoined.json().id).not.toBe(membershipId);
        expect(await db.teamGroupMembership.count({ where: { teamMembershipId: rejoined.json().id } })).toBe(0);
        expect(await access()).toBeNull();
    });

    it("keeps Team authentication qualification on leaving, and on a suspended person's Team page", async () => {
        const { teamId, ownerAccountId } = await teamWithOwner("Qualified suspended leave");
        const person = await account();
        const admitted = await inTx((tx) => admitTeamMemberInTx(tx, {
            teamId, accountId: person.id, role: "member", historyAccess: "from_membership",
        }));
        if (!admitted.ok || admitted.outcome === "seat_pending") throw new Error("member admission failed");
        await db.team.update({ where: { id: teamId }, data: {
            authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "team_connection", connectionId: "required-sso" }] },
        } });
        const refused = async (url: string) => {
            const response = await post(url, person.id, { v: 1, teamId });
            expect(response.statusCode).toBe(503);
            expect(response.json()).toMatchObject({ error: "team_authentication_unavailable" });
        };
        await refused("/v1/teams/members/leave");
        await db.teamMembership.update({ where: { id: admitted.membership.teamMembershipId }, data: { status: "suspended" } });
        const page = await post("/v1/teams/list", person.id, { v: 1, scope: "member", archived: "active" });
        expect(page.statusCode).toBe(200);
        expect(TeamsPageV1Schema.parse(page.json()).items.find((item) => item.id === teamId)?.capabilities)
            .toEqual(NO_TEAM_CAPABILITIES_V1);
        await refused("/v1/teams/get");
        expect(await db.teamMembership.findUnique({ where: { id: admitted.membership.teamMembershipId } })).not.toBeNull();
    });

    it("carries one member through add, role, suspend, reactivate, and remove", async () => {
        const { teamId, ownerAccountId } = await teamWithOwner("Member routes");
        const person = await account();

        const added = await post("/v1/teams/members/add", ownerAccountId, {
            v: 1, teamId, accountId: person.id, role: "member", historyAccess: "from_membership",
        });
        expect(added.statusCode).toBe(200);
        expect(added.json()).toMatchObject({
            v: 1,
            teamId,
            accountId: person.id,
            role: "member",
            status: "active",
            historyAccess: "from_membership",
        });

        const listed = await post("/v1/teams/members/list", ownerAccountId, {
            v: 1, teamId, filter: "members",
        });
        expect(listed.statusCode).toBe(200);
        const roster = listed.json();
        expect(roster.items).toHaveLength(1);
        const membershipId = roster.items[0].id;
        expect(roster.items[0].historyAccess).toBe("from_membership");
        // The wire projection never carries the raw cutoff.
        expect(roster.items[0].sessionAccessStartsAt).toBeUndefined();

        const promoted = await post("/v1/teams/members/role/set", ownerAccountId, {
            v: 1, teamId, membershipId, role: "admin",
        });
        expect(promoted.statusCode).toBe(200);
        expect(promoted.json().role).toBe("admin");

        const suspended = await post("/v1/teams/members/suspend", ownerAccountId, {
            v: 1, teamId, membershipId,
        });
        expect(suspended.statusCode).toBe(200);
        expect(suspended.json().status).toBe("suspended");

        const reactivated = await post("/v1/teams/members/reactivate", ownerAccountId, {
            v: 1, teamId, membershipId,
        });
        expect(reactivated.statusCode).toBe(200);
        expect(reactivated.json().status).toBe("active");

        const removed = await post("/v1/teams/members/remove", ownerAccountId, {
            v: 1, teamId, membershipId,
        });
        expect(removed.statusCode).toBe(200);
        expect(removed.json()).toEqual({ status: "removed", membershipId });
    });

    it("returns a schema-valid pending seat instead of a paid membership", async () => {
        const { teamId, ownerAccountId } = await teamWithOwner("Paid pending route");
        await db.team.update({ where: { id: teamId }, data: { paidSeats: 1 } });
        const target = await account();
        vi.stubEnv("HAPPIER_FEATURE_PLANS__ENABLED", "true");
        vi.stubEnv("HAPPIER_PLANS__CONFIG", "cloud");
        vi.stubEnv("POLAR_ACCESS_TOKEN", "test-token");
        try {
            const response = await post("/v1/teams/members/add", ownerAccountId, {
                v: 1, teamId, accountId: target.id, role: "member", historyAccess: "from_membership",
            });
            expect(response.statusCode).toBe(200);
            expect(TeamMemberAddResultV1Schema.parse(response.json()))
                .toMatchObject({ outcome: "seat_pending", requestId: expect.any(String) });
            expect(await db.teamMembership.findUnique({
                where: { teamId_accountId: { teamId, accountId: target.id } },
            })).toBeNull();
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("maps each domain refusal to its one wire status", async () => {
        const { teamId, ownerAccountId } = await teamWithOwner("Refusals");
        const ownerRoster = await post("/v1/teams/members/list", ownerAccountId, {
            v: 1, teamId, filter: "all",
        });
        const ownerMembershipId = ownerRoster.json().items[0].id;
        const stranger = await account();

        // A Team the caller cannot see is absent, not forbidden.
        const hidden = await post("/v1/teams/members/list", stranger.id, {
            v: 1, teamId, filter: "all",
        });
        expect(hidden.statusCode).toBe(404);
        expect(hidden.json()).toEqual({ error: "team_not_found" });

        // The last active owner cannot be demoted through ordinary administration.
        const stranded = await post("/v1/teams/members/role/set", ownerAccountId, {
            v: 1, teamId, membershipId: ownerMembershipId, role: "member",
        });
        expect(stranded.statusCode).toBe(409);
        expect(stranded.json()).toEqual({ error: "team_owner_transfer_required" });

        const unknown = await post("/v1/teams/members/get", ownerAccountId, {
            v: 1, teamId, membershipId: "does-not-exist",
        });
        expect(unknown.statusCode).toBe(404);
        expect(unknown.json()).toEqual({ error: "membership_not_found" });

        // Owner is not an admissible direct-add role at the wire.
        const ownerAdd = await post("/v1/teams/members/add", ownerAccountId, {
            v: 1, teamId, accountId: stranger.id, role: "owner", historyAccess: "all_existing",
        });
        expect(ownerAdd.statusCode).toBe(400);
    });

    it("carries a Group through create, roster, archive, and restore", async () => {
        const { teamId, ownerAccountId } = await teamWithOwner("Group routes");
        const person = await account();
        const memberAdded = await post("/v1/teams/members/add", ownerAccountId, {
            v: 1, teamId, accountId: person.id, role: "member", historyAccess: "from_membership",
        });
        const membershipId = memberAdded.json().id;

        const created = await post("/v1/teams/groups/create", ownerAccountId, {
            v: 1,
            teamId,
            groupId: crypto.randomUUID(),
            name: plainPrivateLabel("Developers"),
            requestKey: crypto.randomUUID(),
        });
        expect(created.statusCode).toBe(200);
        const group = created.json();
        expect(group.name).toEqual({
            kind: "available",
            label: { content: { t: "plain", v: "Developers" }, recipientEnvelope: null },
        });
        expect(group.memberCount).toBe(0);

        const added = await post("/v1/teams/groups/members/add", ownerAccountId, {
            v: 1, teamId, groupId: group.id, accountId: person.id, historyAccess: "all_existing",
        });
        expect(added.statusCode).toBe(200);
        expect(added.json().status).toBe("added");
        expect(added.json().member.contributions).toEqual({ native: true, external: [] });

        const roster = await post("/v1/teams/groups/members/list", ownerAccountId, {
            v: 1, teamId, groupId: group.id,
        });
        expect(roster.statusCode).toBe(200);
        expect(roster.json().items).toHaveLength(1);

        const memberGroups = await post("/v1/teams/members/groups/list", ownerAccountId, {
            v: 1, teamId, membershipId,
        });
        expect(memberGroups.statusCode).toBe(200);
        expect(memberGroups.json().items.map((item: { id: string }) => item.id)).toEqual([group.id]);

        const removed = await post("/v1/teams/groups/members/remove", ownerAccountId, {
            v: 1, teamId, groupId: group.id, accountId: person.id,
        });
        expect(removed.statusCode).toBe(200);
        expect(removed.json()).toEqual({ status: "removed" });

        const archived = await post("/v1/teams/groups/archive", ownerAccountId, {
            v: 1, teamId, groupId: group.id,
        });
        expect(archived.statusCode).toBe(200);
        expect(archived.json().archivedAt).not.toBeNull();

        const blocked = await post("/v1/teams/groups/members/add", ownerAccountId, {
            v: 1, teamId, groupId: group.id, accountId: person.id, historyAccess: "all_existing",
        });
        expect(blocked.statusCode).toBe(409);
        expect(blocked.json()).toEqual({ error: "group_archived" });

        const restored = await post("/v1/teams/groups/restore", ownerAccountId, {
            v: 1, teamId, groupId: group.id,
        });
        expect(restored.statusCode).toBe(200);
        expect(restored.json().archivedAt).toBeNull();
    });

    /**
     * The nested membership-history envelope addresses.
     *
     * These assert the transports exist at their exact approved paths and hand
     * the subject to the one envelope service; what that service decides is
     * proven against a real database in its own suite.
     */
    it("mounts both nested membership-history envelope addresses behind authentication", async () => {
        const { teamId, ownerAccountId } = await teamWithOwner("History mount");
        const person = await account();
        await post("/v1/teams/members/add", ownerAccountId, {
            v: 1, teamId, accountId: person.id, role: "member", historyAccess: "all_existing",
        });
        const roster = await post("/v1/teams/members/list", ownerAccountId, { v: 1, teamId, filter: "members" });
        const membershipId = roster.json().items[0].id;
        const created = await post("/v1/teams/groups/create", ownerAccountId, {
            v: 1,
            teamId,
            groupId: crypto.randomUUID(),
            name: plainPrivateLabel("History"),
            requestKey: crypto.randomUUID(),
        });
        const groupId = created.json().id;
        await post("/v1/teams/groups/members/add", ownerAccountId, {
            v: 1, teamId, groupId, accountId: person.id, historyAccess: "all_existing",
        });

        const teamUrl = `/v2/teams/${teamId}/members/${membershipId}/sessions/data-key/envelopes`;
        const groupUrl = `/v2/teams/${teamId}/groups/${groupId}/members/${person.id}/sessions/data-key/envelopes`;

        // An unauthenticated caller is refused by authentication, not by a
        // missing route: a 404 here would mean the transport is not mounted.
        for (const url of [teamUrl, groupUrl]) {
            expect((await request("GET", url, null)).statusCode).toBe(401);
        }

        // A plain recipient is a stable whole-page state, not per-Session work.
        for (const url of [teamUrl, groupUrl]) {
            const page = await request("GET", url, ownerAccountId);
            expect(page.statusCode).toBe(200);
            expect(page.json()).toEqual({
                status: "recipient_unavailable",
                recipientAccountId: person.id,
                contentKey: { status: "unavailable", reason: "plain_account" },
            });
        }

        // The membership subject conceals an id that is not addressable here.
        const unknown = await request(
            "GET",
            `/v2/teams/${teamId}/members/${crypto.randomUUID()}/sessions/data-key/envelopes`,
            ownerAccountId,
        );
        expect(unknown.statusCode).toBe(404);
        expect(unknown.json()).toEqual({ error: "membership_not_found" });

        // Boundary validation belongs to this resource's own vocabulary.
        // Fastify's global invalid-params body must not leak through either
        // nested address (nor fail response serialization as a 500).
        for (const url of [teamUrl, groupUrl]) {
            const malformed = await request("PATCH", url, ownerAccountId, { entries: [] });
            expect(malformed.statusCode).toBe(400);
            expect(malformed.json()).toEqual({ error: "invalid_request" });

            const invalidCursor = await request("GET", `${url}?cursor=not-a-data-key-cursor`, ownerAccountId);
            expect(invalidCursor.statusCode).toBe(400);
            expect(invalidCursor.json()).toEqual({ error: "invalid_cursor" });
        }
    });

    it("completes real Team and Group GET -> open/seal -> PATCH -> recipient-open journeys through the mounted routes", async () => {
        const manager = await encryptedAccount();
        const rotated = await createRotatedE2eeAccount({ seed: 71 });
        const { recipient } = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [rotated.accountId]))).get(rotated.accountId)!;
        const target = { account: { id: rotated.accountId } };
        const team = await db.team.create({ data: { name: "Mounted encrypted history" } });
        const admitted = await inTx(async (tx) => ({
            manager: await admitTeamMemberInTx(tx, {
                teamId: team.id,
                accountId: manager.account.id,
                role: "owner",
                historyAccess: "all_existing",
            }),
            target: await admitTeamMemberInTx(tx, {
                teamId: team.id,
                accountId: target.account.id,
                role: "member",
                historyAccess: "all_existing",
            }),
        }));
        if (!admitted.manager.ok || !admitted.target.ok || admitted.target.outcome === "seat_pending") {
            throw new Error("encrypted membership admission failed");
        }

        const group = await db.teamGroup.create({ data: {
            teamId: team.id,
            name: storedPlainPrivateLabel("Mounted encrypted group"),
        } });
        await db.teamGroupMembership.create({ data: {
            teamId: team.id,
            teamGroupId: group.id,
            teamMembershipId: admitted.target.membership.teamMembershipId,
            sessionAccessStartsAt: null,
        } });

        const teamSession = await db.session.create({ data: {
            accountId: manager.account.id,
            tag: crypto.randomUUID(),
            encryptionMode: "e2ee",
            metadata: JSON.stringify({ t: "encrypted", c: "" }),
            seq: 1,
        } });
        await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: teamSession.id,
            teamId: team.id,
            accessLevel: "view",
            effectiveAt: new Date(0),
        } });
        const groupSession = await db.session.create({ data: {
            accountId: manager.account.id,
            tag: crypto.randomUUID(),
            encryptionMode: "e2ee",
            metadata: JSON.stringify({ t: "encrypted", c: "" }),
            seq: 1,
        } });
        await db.sessionGrant.create({ data: { principalKind: 'group',
            sessionId: groupSession.id,
            teamGroupId: group.id,
            accessLevel: "view",
            effectiveAt: new Date(0),
        } });
        const subjects = [
            {
                session: teamSession,
                url: `/v2/teams/${team.id}/members/${admitted.target.membership.teamMembershipId}/sessions/data-key/envelopes`,
            },
            {
                session: groupSession,
                url: `/v2/teams/${team.id}/groups/${group.id}/members/${target.account.id}/sessions/data-key/envelopes`,
            },
        ];

        for (const subject of subjects) {
            const dataKey = new Uint8Array(tweetnacl.randomBytes(32));
            await db.sessionDataKeyEnvelope.create({ data: {
                sessionId: subject.session.id,
                recipientAccountId: manager.account.id,
                encryptedDataKey: Buffer.from(seal(dataKey, manager.contentPublicKey)),
            } });

            const get = await request("GET", subject.url, manager.account.id);
            expect(get.statusCode).toBe(200);
            const page = get.json();
            expect(page.items.map((item: { sessionId: string }) => item.sessionId)).toEqual([subject.session.id]);
            const openedByManager = openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(page.items[0].callerDataKeyEnvelope),
                recipientSecretKeyOrSeed: manager.contentSecretKey,
            });
            expect(openedByManager).toEqual(dataKey);

            const { recipientAccountId: _targetId, ...envelope } = await sealAccountRecipientDataKey({
                purpose: "session", dataKey: openedByManager!, recipient: { kind: "other", recipient }, randomBytes: tweetnacl.randomBytes,
            });
            const patch = await request("PATCH", subject.url, manager.account.id, {
                recipientAccountId: target.account.id,
                entries: [{ sessionId: subject.session.id, ...envelope }],
            });
            expect(patch.statusCode).toBe(200);
            expect(patch.json()).toEqual({ appliedCount: 1 });

            const stored = await db.sessionDataKeyEnvelope.findUniqueOrThrow({ where: {
                sessionId_recipientAccountId: {
                    sessionId: subject.session.id,
                    recipientAccountId: target.account.id,
                },
            } });
            expect(openEncryptedDataKeyEnvelopeV1({
                envelope: new Uint8Array(stored.encryptedDataKey),
                purpose: "session", recipient: rotated.currentRecipient, kem: await loadXWingDraft11(),
            })).toEqual(dataKey);
        }
    });

    it("applies identical viewer admission on POST /v1/teams/groups/list and POST /v1/teams/groups/list-batch", async () => {
        const owner = await account();
        const outsider = await account();
        const memberTeam = await db.team.create({ data: { name: "Batch Viewer Parity" } });
        const foreignTeam = await db.team.create({ data: { name: "Foreign Team" } });
        await inTx(async (tx) => {
            await admitTeamMemberInTx(tx, {
                teamId: memberTeam.id,
                accountId: owner.id,
                role: "owner",
                historyAccess: "all_existing",
            });
            await admitTeamMemberInTx(tx, {
                teamId: foreignTeam.id,
                accountId: outsider.id,
                role: "owner",
                historyAccess: "all_existing",
            });
        });
        const createdGroup = await post("/v1/teams/groups/create", owner.id, {
            v: 1,
            teamId: memberTeam.id,
            groupId: crypto.randomUUID(),
            name: plainPrivateLabel("Parity Group"),
            requestKey: crypto.randomUUID(),
        });
        expect(createdGroup.statusCode).toBe(200);
        const groupId = createdGroup.json().id;

        const nonPresentHeaders = {
            "x-test-user-id": owner.id,
            "x-test-auth-token-kind": "terminal",
        };
        const single = await app.inject({
            method: "POST",
            url: "/v1/teams/groups/list",
            headers: nonPresentHeaders,
            payload: { v: 1, teamId: memberTeam.id, archived: "active" },
        });
        const batch = await app.inject({
            method: "POST",
            url: "/v1/teams/groups/list-batch",
            headers: nonPresentHeaders,
            payload: {
                v: 1,
                archived: "active",
                items: [{ teamId: memberTeam.id }, { teamId: foreignTeam.id }],
            },
        });
        expect(single.statusCode).toBe(200);
        expect(batch.statusCode).toBe(200);
        expect(single.json().items.map((item: { id: string }) => item.id)).toEqual([groupId]);
        expect(batch.json()).toEqual({
            v: 1,
            results: [
                { teamId: memberTeam.id, ok: true, ...single.json() },
                { teamId: foreignTeam.id, ok: false, error: "team_not_found" },
            ],
        });

        const singleForeign = await app.inject({
            method: "POST",
            url: "/v1/teams/groups/list",
            headers: nonPresentHeaders,
            payload: { v: 1, teamId: foreignTeam.id, archived: "active" },
        });
        expect(singleForeign.statusCode).toBe(404);
        expect(singleForeign.json()).toEqual({ error: "team_not_found" });
    });
});

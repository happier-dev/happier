import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import {
    openEncryptedDataKeyEnvelopeV1,
    sealEncryptedDataKeyEnvelopeV1,
    SessionAccessGrantsListResponseV1Schema,
    SessionCurrentProjectionRecordV1Schema,
    V2SessionByIdResponseSchema,
} from "@happier-dev/protocol";
import { sealPreparedSessionGrantRecipientV1 } from "@happier-dev/protocol/sessions/access/sessionRecipientEnvelopeBindingV1";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { db } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { auth } from "@/app/auth/auth";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { sessionPendingRoutes } from "./pendingRoutes";
import { sessionRoutes } from "./sessionRoutes";

describe("Session access HTTP and initial creation (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-access-http-", initAuth: true,
            env: {
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
        await getOrCreateServerIdentityId();
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); vi.unstubAllEnvs(); });
    afterEach(async () => {
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(), () => db.userKVStore.deleteMany(),
            () => db.session.deleteMany(), () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(), () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(), () => db.userRelationship.deleteMany(), () => db.account.deleteMany(),
        ]);
    });

    async function fixture() {
        const owner = await db.account.create({ data: { encryptionMode: "plain", publicKey: `owner-${crypto.randomUUID()}` } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain", publicKey: `recipient-${crypto.randomUUID()}` } });
        const team = await db.team.create({ data: { name: "Engineering" } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: "owner" },
            { teamId: team.id, accountId: recipient.id, role: "member" },
        ] });
        return { owner, recipient, team };
    }
    const headers = (accountId: string) => ({
        "x-test-user-id": accountId, "x-happier-account-stored-content-protocol": "2",
    });
    const body = (tag: string) => ({
        tag, metadataLayoutVersion: 1,
        sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
        ownerMetadata: { t: "plain", v: { v: 1 } },
        encryptionMode: "plain", dataEncryptionKey: null,
    });

    it("stops sharing a Task only with direct View recipients, reading promoted and protected grants under the lock", async () => {
        const { owner, recipient: view, team } = await fixture();
        const [edit, approve, outsider, promoted] = await Promise.all(
            ["edit", "approve", "outsider", "promoted"].map(role => db.account.create({
                data: { encryptionMode: "plain", publicKey: `${role}-${crypto.randomUUID()}` },
            })),
        );
        await db.team.update({ where: { id: team.id }, data: { sessionCreationPolicy: "team_required" } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: "conditional-task-stop", encryptionMode: "plain", metadata: "{}",
            currentStorageState: "hosted", primaryTeamId: team.id,
        } });
        await db.sessionGrant.createMany({ data: [
            ...[view, edit, approve, outsider, promoted].map(account => ({
                principalKind: 'account' as const, sessionId: session.id, createdByAccountId: owner.id, accountId: account.id,
                accessLevel: account === edit ? 'edit' as const : 'view' as const, canApprovePermissions: account === approve,
            })),
            { principalKind: 'team', sessionId: session.id, teamId: team.id, accessLevel: 'view', requiredByTeamPolicy: true, effectiveAt: new Date() },
        ] });
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const remove = (subject: { kind: 'account'; accountId: string } | { kind: 'team'; teamId: string },
                options: { onlyUnapprovedView?: true } = { onlyUnapprovedView: true }) => app.inject({
                method: 'POST', url: '/v2/sessions/access-grants/remove', headers: headers(owner.id),
                payload: { sessionId: session.id, subject, ...options },
            });
            const snapshot = await db.sessionGrant.findMany({ where: { sessionId: session.id } });
            expect(snapshot.find(row => row.accountId === promoted.id)?.accessLevel).toBe('view');
            await db.sessionGrant.updateMany({ where: { sessionId: session.id, accountId: promoted.id }, data: { accessLevel: 'edit' } });
            for (const [account, changed] of [[view, true], [edit, false], [approve, false], [promoted, false]] as const) {
                const subject = { kind: 'account' as const, accountId: account.id };
                const response = await remove(subject);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toEqual({ subject, changed });
            }
            const teamSubject = { kind: 'team' as const, teamId: team.id };
            const protectedGrant = await remove(teamSubject);
            expect(protectedGrant.statusCode, protectedGrant.body).toBe(200);
            expect(protectedGrant.json()).toEqual({ subject: teamSubject, changed: false });
            const remaining = await db.sessionGrant.findMany({ where: { sessionId: session.id } });
            expect(remaining.map(row => [row.accountId, row.accessLevel, row.canApprovePermissions])).toEqual(expect.arrayContaining([
                [edit.id, 'edit', false], [promoted.id, 'edit', false], [approve.id, 'view', true], [outsider.id, 'view', false],
            ]));
            expect(remaining).toHaveLength(5);
            const ordinary = await remove({ kind: 'account', accountId: edit.id }, {});
            expect(ordinary.statusCode, ordinary.body).toBe(200);
            expect(ordinary.json()).toMatchObject({ changed: true });
        });
    });

    it('refuses an unknown Session grant removal condition at the direct Home route', async () => {
        const { owner, recipient: view } = await fixture();
        const edit = await db.account.create({ data: { encryptionMode: 'plain', publicKey: 'invalid-stop-condition-edit' } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: 'invalid-stop-condition', encryptionMode: 'plain', metadata: '{}',
            currentStorageState: 'hosted',
        } });
        await db.sessionGrant.createMany({ data: [
            { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id, accountId: view.id, accessLevel: 'view' },
            { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id, accountId: edit.id, accessLevel: 'edit' },
        ] });
        const token = await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const requestHeaders = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '2' };
        const before = await db.sessionGrant.findMany({ where: { sessionId: session.id }, orderBy: { id: 'asc' } });
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            for (const accountId of [view.id, edit.id]) {
                const input = {
                    sessionId: session.id,
                    subject: { kind: 'account', accountId },
                    unknownRemovalCondition: true,
                };
                const direct = await app.inject({
                    method: 'POST', url: '/v2/sessions/access-grants/remove',
                    headers: requestHeaders, payload: input,
                });
                expect(direct.statusCode, direct.body).toBe(400);
                expect(direct.json()).toMatchObject({ error: 'invalid-params' });
            }
        }, { authentication: 'real' });
        const after = await db.sessionGrant.findMany({ where: { sessionId: session.id }, orderBy: { id: 'asc' } });
        expect(after).toEqual(before);
    });

    function observeInspectionReads() {
        let reads = 0;
        const restore = observeSqliteRequests({
            before: ({ action }) => {
                if (action.startsWith("find") || ["count", "aggregate", "groupBy"].includes(action)) reads += 1;
            },
        });
        return { count: () => reads, restore };
    }

    it.each(["allowed", "disabled"] as const)("batches inspection reads for 1/100/500 Account grants under %s external sharing", async (externalSharingPolicy) => {
        const { owner, recipient, team } = await fixture();
        await db.team.update({ where: { id: team.id }, data: { externalSharingPolicy } });
        const recipients: Array<Pick<typeof recipient, "id" | "publicKey" | "encryptionMode" | "status">> = Array.from({ length: 500 }, (_, index) => ({
            id: crypto.randomUUID(), publicKey: `batch-recipient-${crypto.randomUUID()}`,
            encryptionMode: "plain" as const, status: index === 1 ? "suspended" as const : "active" as const,
        }));
        recipients[0] = { ...recipients[0]!, id: recipient.id };
        await db.account.createMany({ data: recipients.slice(1) });
        const measured: { grants: number; reads: number }[] = [];
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const observer = observeInspectionReads();
            try {
                for (const count of [1, 100, 500]) {
                    const session = await db.session.create({ data: {
                        accountId: owner.id, tag: `batch-${count}`, encryptionMode: "plain", metadata: "{}",
                        currentStorageState: "hosted", primaryTeamId: team.id,
                    } });
                    await db.sessionGrant.createMany({ data: (recipients.slice(0, count).map((account) => ({
                        sessionId: session.id, createdByAccountId: owner.id, accountId: account.id,
                        accessLevel: "edit" as const,
                    }))).map(data => ({ ...data, principalKind: 'account' })) });
                    const before = observer.count();
                    const response = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(owner.id), payload: { sessionId: session.id } });
                    measured.push({ grants: count, reads: observer.count() - before });
                    expect(response.statusCode, response.body).toBe(200);
                    const result = SessionAccessGrantsListResponseV1Schema.parse(response.json());
                    expect(result.grants).toHaveLength(count);
                    const byId = new Map(result.grants.flatMap((row) => row.grant.subject.kind === "account" ? [[row.grant.subject.accountId, row.allowedTransitions] as const] : []));
                    expect(byId.get(recipient.id)).toEqual({ accessLevels: ["view", "edit", "admin"], canChangePermissionDelegation: true, canRemove: true });
                    if (count > 1) {
                        expect(byId.get(recipients[1]!.id)).toEqual({ accessLevels: [], canChangePermissionDelegation: false, canRemove: true, reason: "session_access_subject_ineligible" });
                        expect(byId.get(recipients[2]!.id)).toEqual(externalSharingPolicy === "disabled"
                            ? { accessLevels: ["view", "edit"], canChangePermissionDelegation: false, canRemove: true, reason: "session_access_external_sharing_disabled" }
                            : { accessLevels: ["view", "edit", "admin"], canChangePermissionDelegation: true, canRemove: true });
                    }
                }
            } finally { observer.restore(); }
        });
        console.info("Account grant inspection database reads", { externalSharingPolicy, measured });
        expect(measured[0]!.reads).toBeGreaterThan(0);
        expect(measured, JSON.stringify(measured)).toEqual(measured.map(({ grants }) => ({ grants, reads: measured[0]!.reads })));
    });

    it("batches inspection reads for 1/100/500 retained Team and Group grants", async () => {
        const { owner, team } = await fixture();
        await db.team.update({ where: { id: team.id }, data: { sessionCreationPolicy: "team_required", externalSharingPolicy: "disabled" } });
        const teams = Array.from({ length: 500 }, (_, index) => ({
            id: index === 0 ? team.id : crypto.randomUUID(), name: `Batch Team ${index}`,
            archivedAt: index === 1 ? new Date() : null,
        }));
        await db.team.createMany({ data: teams.slice(1) });
        const groups = teams.map((parent, index) => ({ id: crypto.randomUUID(), teamId: parent.id, name: storedPlainPrivateLabel(`Group ${index}`), archivedAt: index === 2 ? new Date() : null }));
        await db.teamGroup.createMany({ data: groups });
        const measured: { grants: number; reads: number }[] = [];
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const observer = observeInspectionReads();
            try {
                for (const count of [1, 100, 500]) {
                    const session = await db.session.create({ data: {
                        accountId: owner.id, tag: `collective-batch-${count}`, encryptionMode: "plain", metadata: "{}",
                        currentStorageState: "hosted", primaryTeamId: team.id,
                    } });
                    await db.sessionGrant.createMany({ data: (teams.slice(0, count).map((parent) => ({ sessionId: session.id, teamId: parent.id, accessLevel: "edit" as const, requiredByTeamPolicy: true, effectiveAt: new Date() }))).map(data => ({ ...data, principalKind: 'team' })) });
                    await db.sessionGrant.createMany({ data: (groups.slice(0, count).map((group) => ({ sessionId: session.id, teamGroupId: group.id, accessLevel: "edit" as const, effectiveAt: new Date() }))).map(data => ({ ...data, principalKind: 'group' })) });
                    const before = observer.count();
                    const response = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(owner.id), payload: { sessionId: session.id } });
                    measured.push({ grants: count, reads: observer.count() - before });
                    expect(response.statusCode, response.body).toBe(200);
                    const result = SessionAccessGrantsListResponseV1Schema.parse(response.json());
                    expect(result.grants).toHaveLength(count * 2);
                    const byId = new Map(result.grants.map((row) => [row.grant.subject.kind === "team" ? row.grant.subject.teamId : row.grant.subject.kind === "group" ? row.grant.subject.groupId : row.grant.subject.accountId, row.allowedTransitions]));
                    expect(byId.get(team.id)).toMatchObject({ canRemove: false, reason: "session_access_team_policy_required" });
                    expect(byId.get(groups[0]!.id)).toEqual({ accessLevels: ["view", "edit", "admin"], canChangePermissionDelegation: true, canRemove: true });
                    if (count > 1) {
                        for (const id of [teams[1]!.id, groups[1]!.id, groups[2]!.id]) expect(byId.get(id)).toEqual({ accessLevels: [], canChangePermissionDelegation: false, canRemove: true, reason: "session_access_subject_ineligible" });
                        for (const id of [teams[2]!.id, groups[3]!.id]) expect(byId.get(id)).toEqual({ accessLevels: ["view", "edit"], canChangePermissionDelegation: false, canRemove: true, reason: "session_access_external_sharing_disabled" });
                    }
                }
            } finally { observer.restore(); }
        });
        console.info("Team/Group grant inspection database reads", measured);
        expect(measured[0]!.reads).toBeGreaterThan(0);
        expect(measured, JSON.stringify(measured)).toEqual(measured.map(({ grants }) => ({ grants, reads: measured[0]!.reads })));
    });

    it("refuses a Team Session read to a person who has never belonged to the Team", async () => {
        const { owner, recipient: member, team } = await fixture();
        const guest = await db.account.create({ data: { encryptionMode: "plain", publicKey: `guest-${crypto.randomUUID()}` } });
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const created = await app.inject({ method: "POST", url: "/v1/sessions", headers: headers(owner.id), payload: {
                ...body("team-only"), initialAccess: { grants: [{ subject: { kind: "team", teamId: team.id },
                    accessLevel: "view", canApprovePermissions: false }] },
            } });
            expect(created.statusCode, created.body).toBe(200);
            const url = `/v2/sessions/${created.json().session.id}?accessProjectionVersion=1`;
            const accepted = await app.inject({ method: "GET", url, headers: headers(member.id) });
            expect(accepted.statusCode, accepted.body).toBe(200);
            const refused = await app.inject({ method: "GET", url, headers: headers(guest.id) });
            expect(refused.statusCode, refused.body).toBe(404);
        });
    });

    it("keeps guest Account and explicit Group grants usable through HTTP create/change/revoke while whole-Team access stays excluded", async () => {
        const { owner, recipient: guest, team } = await fixture();
        const membership = await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: guest.id } },
            data: { role: 'guest', sessionAccessStartsAt: null } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Guests' } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
            teamMembershipId: membership.id, sessionAccessStartsAt: null } });
        await withAuthenticatedTestApp(app => {
            sessionRoutes(app);
            sessionPendingRoutes(app);
        }, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(owner.id), payload: {
                ...body('guest-three-principals'), initialAccess: { grants: [{ subject: { kind: 'team', teamId: team.id },
                    accessLevel: 'view', canApprovePermissions: false }] },
            } });
            expect(created.statusCode, created.body).toBe(200);
            const sessionId = created.json().session.id;
            const detail = () => app.inject({ method: 'GET', url: `/v2/sessions/${sessionId}?accessProjectionVersion=1`, headers: headers(guest.id) });
            expect((await detail()).statusCode).toBe(404);
            for (const subject of [{ kind: 'account', accountId: guest.id }, { kind: 'group', teamId: team.id, groupId: group.id }]) {
                for (const [accessLevel, inputAllowed] of [['view', false], ['edit', true]] as const) {
                    const changed = await app.inject({ method: 'POST', url: '/v2/sessions/access-grants/set', headers: headers(owner.id),
                        payload: { sessionId, subject, accessLevel, canApprovePermissions: false } });
                    expect(changed.statusCode, changed.body).toBe(200);
                    const response = await detail();
                    expect(response.statusCode, response.body).toBe(200);
                    const record = SessionCurrentProjectionRecordV1Schema.parse(V2SessionByIdResponseSchema.parse(response.json()).session);
                    expect(record.effectiveAccess).toMatchObject({ level: accessLevel,
                        capabilities: { readTranscript: true, submitAgentInput: inputAllowed } });
                }
                if (subject.kind === "group") {
                    await db.team.update({ where: { id: team.id }, data: { paidSeats: 1 } });
                    const response = await detail();
                    expect(response.statusCode, response.body).toBe(200);
                    const record = SessionCurrentProjectionRecordV1Schema.parse(V2SessionByIdResponseSchema.parse(response.json()).session);
                    expect(record.effectiveAccess).toMatchObject({ level: "view",
                        capabilities: { readTranscript: true, submitAgentInput: false } });
                    const send = await app.inject({ method: "POST", url: `/v2/sessions/${sessionId}/pending`,
                        headers: headers(guest.id), payload: { localId: crypto.randomUUID(), ciphertext: "test-input" } });
                    expect(send.statusCode, send.body).toBe(403);
                    expect(send.json()).toEqual({ error: "team_seat_required" });
                }
                const removed = await app.inject({ method: 'POST', url: '/v2/sessions/access-grants/remove', headers: headers(owner.id),
                    payload: { sessionId, subject } });
                expect(removed.statusCode, removed.body).toBe(200);
                expect((await detail()).statusCode).toBe(404);
            }
            const teamChanged = await app.inject({ method: 'POST', url: '/v2/sessions/access-grants/set', headers: headers(owner.id),
                payload: { sessionId, subject: { kind: 'team', teamId: team.id }, accessLevel: 'edit', canApprovePermissions: false } });
            expect(teamChanged.statusCode, teamChanged.body).toBe(200);
            expect((await detail()).statusCode).toBe(404);
            const teamRemoved = await app.inject({ method: 'POST', url: '/v2/sessions/access-grants/remove', headers: headers(owner.id),
                payload: { sessionId, subject: { kind: 'team', teamId: team.id } } });
            expect(teamRemoved.statusCode, teamRemoved.body).toBe(200);
            expect((await detail()).statusCode).toBe(404);
            expect(await db.sessionDataKeyEnvelope.count({ where: { sessionId } })).toBe(0);
        });
    });

    it("serves serialized owner detail accepted by the current CLI reader schemas", async () => {
        const { owner } = await fixture();
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const created = await app.inject({
                method: "POST", url: "/v1/sessions", headers: headers(owner.id),
                payload: body("cli-current-detail"),
            });
            expect(created.statusCode, created.body).toBe(200);
            const sessionId = created.json().session.id;
            const detail = await app.inject({
                method: "GET", url: `/v2/sessions/${sessionId}?accessProjectionVersion=1`,
                headers: headers(owner.id),
            });
            expect(detail.statusCode, detail.body).toBe(200);
            // These are the exact two schemas used by both CLI detail readers.
            // Real creation, access admission, mapping and serialization stay live.
            const envelope = V2SessionByIdResponseSchema.parse(detail.json());
            expect(SessionCurrentProjectionRecordV1Schema.parse(envelope.session)).toMatchObject({
                id: sessionId, responsibleAccountId: null, responsibleAccount: null,
                effectiveAccess: { level: "owner" },
            });
        });
    });

    it("sets complete desired grants, redacts inspection and removes idempotently through the real routes", async () => {
        const { owner, recipient } = await fixture();
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: "existing", encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted",
        } });
        const grant = { sessionId: session.id, subject: { kind: "account", accountId: recipient.id }, accessLevel: "view", canApprovePermissions: false };
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const first = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/set", headers: headers(owner.id), payload: grant });
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json()).toMatchObject({ changed: true, grant: { subject: grant.subject } });
            const again = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/set", headers: headers(owner.id), payload: grant });
            expect(again.json()).toMatchObject({ changed: false });
            const full = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(owner.id), payload: { sessionId: session.id } });
            expect(full.statusCode, full.body).toBe(200);
            expect(SessionAccessGrantsListResponseV1Schema.parse(full.json())).toMatchObject({ visibility: "complete", grants: [{ grant: { subject: grant.subject } }] });
            const own = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(recipient.id), payload: { sessionId: session.id } });
            expect(own.statusCode, own.body).toBe(200);
            expect(SessionAccessGrantsListResponseV1Schema.parse(own.json())).toMatchObject({ visibility: "self", grants: [], effectiveAccess: { level: "view" } });
            const denied = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/remove", headers: headers(recipient.id), payload: { sessionId: session.id, subject: grant.subject } });
            expect(denied.statusCode).toBe(403);
            for (const changed of [true, false]) {
                const removed = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/remove", headers: headers(owner.id), payload: { sessionId: session.id, subject: grant.subject } });
                expect(removed.statusCode, removed.body).toBe(200);
                expect(removed.json()).toEqual({ changed, subject: grant.subject });
            }
        });
    });

    it("keeps a person's existing Edit grant when asked for at least View", async () => {
        const { owner, recipient } = await fixture();
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const created = await app.inject({ method: "POST", url: "/v1/sessions", headers: headers(owner.id), payload: body("minimum-view") });
            expect(created.statusCode, created.body).toBe(200);
            const session = created.json().session as { id: string };
            const grant = { sessionId: session.id, subject: { kind: "account", accountId: recipient.id }, canApprovePermissions: false };
            const set = (payload: object) => app.inject({
                method: "POST", url: "/v2/sessions/access-grants/set", headers: headers(owner.id), payload,
            });
            expect((await set({ ...grant, accessLevel: "edit" })).statusCode).toBe(200);
            const minimum = await set({ ...grant, accessLevel: "view", atLeastView: true });
            expect(minimum.statusCode, minimum.body).toBe(200);
            expect(minimum.json()).toMatchObject({ changed: false, grant: { accessLevel: "edit" }, canOpen: true, alreadyHadAccess: true });
            const detail = await app.inject({ method: "GET", url: `/v2/sessions/${session.id}`, headers: headers(recipient.id) });
            expect(detail.statusCode, detail.body).toBe(200);
            const denied = await app.inject({
                method: "POST", url: "/v2/sessions/access-grants/set", headers: headers(recipient.id),
                payload: { ...grant, accessLevel: "view", atLeastView: true },
            });
            expect(denied.statusCode).toBe(403);
            expect(denied.json()).toMatchObject({ error: "session_access_forbidden" });
        });
    });

    it("acknowledges existing collective access without returning a direct grant", async () => {
        const { owner, recipient, team } = await fixture();
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const created = await app.inject({
                method: "POST", url: "/v1/sessions", headers: headers(owner.id), payload: body("minimum-collective"),
            });
            expect(created.statusCode, created.body).toBe(200);
            const { id: sessionId } = created.json().session;
            const set = (subject: object, atLeastView?: true) => app.inject({
                method: "POST", url: "/v2/sessions/access-grants/set", headers: headers(owner.id),
                payload: { sessionId, subject, accessLevel: "view", canApprovePermissions: false, atLeastView },
            });
            const collective = await set({ kind: "team", teamId: team.id });
            expect(collective.statusCode, collective.body).toBe(200);
            const subject = { kind: "account", accountId: recipient.id };
            const minimum = await set(subject, true);
            expect(minimum.statusCode, minimum.body).toBe(200);
            expect(minimum.json()).toEqual({ changed: false, alreadyHadAccess: true, subject });
        });
    });

    it("withholds the recipient read verdict and refuses minimum View until import", async () => {
        const { owner, recipient, team } = await fixture();
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const created = await app.inject({
                method: "POST", url: "/v1/sessions", headers: headers(owner.id), payload: body("minimum-after-import"),
            });
            expect(created.statusCode, created.body).toBe(200);
            const { id: sessionId } = created.json().session;
            await db.session.update({ where: { id: sessionId }, data: { currentStorageState: "machine_only" } });
            const write = (route: string, value: object) => app.inject({
                method: "POST", url: "/v2/sessions/access-grants/" + route, headers: headers(owner.id),
                payload: { sessionId, ...value },
            });
            const grant = { accessLevel: "view", canApprovePermissions: false };
            const collective = { kind: "team", teamId: team.id };
            const account = { kind: "account", accountId: recipient.id };
            const put = await write("set", { ...grant, subject: collective });
            expect(put.statusCode, put.body).toBe(200);
            expect(put.json()).toMatchObject({ changed: true });
            const inspect = await app.inject({
                method: "POST", url: "/v2/sessions/access-candidates/inspect", headers: headers(owner.id),
                payload: { v: 1, sessionId, subjects: [account], includeRecipientReadAccess: true },
            });
            expect(inspect.statusCode, inspect.body).toBe(200);
            const minimum = await write("set", { ...grant, subject: account, atLeastView: true });
            const withdrawn = await write("remove", { subject: collective });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect(withdrawn.json()).toMatchObject({ changed: true });
            await db.session.update({ where: { id: sessionId }, data: { currentStorageState: "snapshot_complete",
                materializationPublicationId: "import-1", materializedThroughSourceAt: 1_700_000_000_000n, publishedThroughServerSeq: 0 } });
            const detail = await app.inject({ method: "GET", url: `/v2/sessions/${sessionId}`, headers: headers(recipient.id) });

            expect.soft(inspect.json().candidates).toEqual([{ subject: account, reason: null }]);
            expect.soft(minimum.statusCode, minimum.body).toBe(409);
            expect.soft(minimum.json()).toEqual({ error: "session_transcript_not_shareable" });
            expect.soft(detail.statusCode, detail.body).toBe(404);
        });
    });

    it("notes that a person added before the import sees the Session after it, and then shows it without adding them again", async () => {
        const { owner, recipient } = await fixture();
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const created = await app.inject({ method: "POST", url: "/v1/sessions", headers: headers(owner.id), payload: body("import-later") });
            const session = created.json().session as { id: string };
            await db.session.update({ where: { id: session.id }, data: { currentStorageState: "machine_only" } });
            const set = () => app.inject({ method: "POST", url: "/v2/sessions/access-grants/set", headers: headers(owner.id), payload: {
                sessionId: session.id, subject: { kind: "account", accountId: recipient.id }, accessLevel: "view", canApprovePermissions: false,
            } });
            const open = async () => (await app.inject({ method: "GET", url: `/v2/sessions/${session.id}`, headers: headers(recipient.id) })).statusCode;

            expect((await set()).json()).toMatchObject({ changed: true, note: { code: "session_transcript_not_shareable" } });
            expect(await open()).toBe(404);

            await db.session.update({ where: { id: session.id }, data: { currentStorageState: "snapshot_complete",
                materializationPublicationId: "import-1", materializedThroughSourceAt: 1_700_000_000_000n, publishedThroughServerSeq: 0 } });
            expect(await open()).toBe(200);
            expect((await set()).json()).not.toHaveProperty("note");
        });
    });

    it("inspects exact recipient access through current direct grants without treating view as input authority", async () => {
        const { owner, recipient } = await fixture();
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: "recipient-access", encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted",
        } });
        await db.sessionGrant.create({ data: { principalKind: 'account',
            sessionId: session.id, createdByAccountId: owner.id, accountId: recipient.id, accessLevel: "edit",
        } });
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const inspect = async () => {
                const response = await app.inject({
                    method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(owner.id),
                    payload: { sessionId: session.id, recipientAccountId: recipient.id },
                });
                expect(response.statusCode, response.body).toBe(200);
                return SessionAccessGrantsListResponseV1Schema.parse(response.json());
            };
            expect(await inspect()).toMatchObject({ visibility: "complete", recipientAccess: {
                accountId: recipient.id, effectiveAccess: { level: "edit", capabilities: { readTranscript: true, submitAgentInput: true } },
            } });
            await db.sessionGrant.updateMany({ where: { principalKind: 'account', sessionId: session.id }, data: { accessLevel: "view" } });
            expect(await inspect()).toMatchObject({ recipientAccess: {
                accountId: recipient.id, effectiveAccess: { level: "view", capabilities: { readTranscript: true, submitAgentInput: false } },
            } });
            await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: session.id } });
            expect(await inspect()).toMatchObject({ recipientAccess: { accountId: recipient.id, effectiveAccess: null } });
        });
    });

    it("refuses recipient access probing by an admitted non-manager", async () => {
        const { owner, recipient } = await fixture();
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: "recipient-access-private", encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted",
        } });
        await db.sessionGrant.create({ data: { principalKind: 'account',
            sessionId: session.id, createdByAccountId: owner.id, accountId: recipient.id, accessLevel: "edit",
        } });
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            for (const recipientAccountId of [recipient.id, owner.id, "missing-account"]) {
                const response = await app.inject({
                    method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(recipient.id),
                    payload: { sessionId: session.id, recipientAccountId },
                });
                expect(response.statusCode, response.body).toBe(403);
                expect(response.json()).toEqual({ error: "session_access_forbidden" });
            }
        });
    });

    it("inspects recipient access without borrowing manager authentication for a restricted Team", async () => {
        const { owner, recipient, team } = await fixture();
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: "recipient-access-team", encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted",
        } });
        await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: session.id, teamId: team.id, accessLevel: "edit", effectiveAt: new Date(),
        } });
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const inspect = async () => {
                const response = await app.inject({
                    method: "POST", url: "/v2/sessions/access-grants/list",
                    headers: { ...headers(owner.id), "x-test-authentication-evidence": JSON.stringify([{ kind: "home_method", methodId: "key_challenge" }]) },
                    payload: { sessionId: session.id, recipientAccountId: recipient.id },
                });
                expect(response.statusCode, response.body).toBe(200);
                return SessionAccessGrantsListResponseV1Schema.parse(response.json());
            };
            expect(await inspect()).toMatchObject({ recipientAccess: {
                accountId: recipient.id, effectiveAccess: { level: "edit", capabilities: { submitAgentInput: true } },
            } });
            await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
                v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }],
            } } });
            expect(await inspect()).toMatchObject({ recipientAccess: { accountId: recipient.id, effectiveAccess: null } });
            vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "0");
            try {
                expect(await inspect()).toMatchObject({ recipientAccess: { accountId: recipient.id, effectiveAccess: null } });
            } finally {
                vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "1");
            }
            await db.sessionGrant.create({ data: { principalKind: 'account',
                sessionId: session.id, createdByAccountId: owner.id, accountId: recipient.id, accessLevel: "view",
            } });
            expect(await inspect()).toMatchObject({ recipientAccess: {
                accountId: recipient.id, effectiveAccess: { level: "view", capabilities: { submitAgentInput: false } },
            } });
        });
    });

    it("projects exactly the full writer transitions for every valid stored grant state", async () => {
        const { owner, recipient, team } = await fixture();
        const manager = await db.account.create({
            data: { encryptionMode: "plain", publicKey: `manager-${crypto.randomUUID()}` },
        });
        const editableRecipient = await db.account.create({
            data: { encryptionMode: "plain", publicKey: `editable-${crypto.randomUUID()}` },
        });
        const viewer = await db.account.create({
            data: { encryptionMode: "plain", publicKey: `viewer-${crypto.randomUUID()}` },
        });
        const editor = await db.account.create({
            data: { encryptionMode: "plain", publicKey: `editor-${crypto.randomUUID()}` },
        });
        const administrator = await db.account.create({
            data: { encryptionMode: "plain", publicKey: `administrator-${crypto.randomUUID()}` },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: manager.id, role: "member" },
                { teamId: team.id, accountId: editableRecipient.id, role: "member" },
                { teamId: team.id, accountId: viewer.id, role: "member" },
                { teamId: team.id, accountId: editor.id, role: "member" },
                { teamId: team.id, accountId: administrator.id, role: "member" },
            ],
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: "delegation-transition-projection",
                encryptionMode: "plain",
                metadata: "{}",
                currentStorageState: "hosted",
            },
        });
        await db.sessionGrant.createMany({
            data: [
                { principalKind: 'account',
                    sessionId: session.id,
                    createdByAccountId: owner.id,
                    accountId: manager.id,
                    accessLevel: "admin",
                    canApprovePermissions: false,
                },
                { principalKind: 'account',
                    sessionId: session.id,
                    createdByAccountId: owner.id,
                    accountId: recipient.id,
                    accessLevel: "admin",
                    canApprovePermissions: true,
                },
                { principalKind: 'account',
                    sessionId: session.id,
                    createdByAccountId: owner.id,
                    accountId: editableRecipient.id,
                    accessLevel: "edit",
                    canApprovePermissions: true,
                },
                { principalKind: 'account',
                    sessionId: session.id,
                    createdByAccountId: owner.id,
                    accountId: viewer.id,
                    accessLevel: "view",
                    canApprovePermissions: false,
                },
                { principalKind: 'account',
                    sessionId: session.id,
                    createdByAccountId: owner.id,
                    accountId: editor.id,
                    accessLevel: "edit",
                    canApprovePermissions: false,
                },
                { principalKind: 'account',
                    sessionId: session.id,
                    createdByAccountId: owner.id,
                    accountId: administrator.id,
                    accessLevel: "admin",
                    canApprovePermissions: false,
                },
            ],
        });
        await db.sessionGrant.create({
            data: { principalKind: 'team',
                sessionId: session.id,
                teamId: team.id,
                accessLevel: "admin",
                canApprovePermissions: false,
                effectiveAt: new Date(),
            },
        });

        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const response = await app.inject({
                method: "POST",
                url: "/v2/sessions/access-grants/list",
                headers: headers(manager.id),
                payload: { sessionId: session.id },
            });
            expect(response.statusCode, response.body).toBe(200);
            const parsed = SessionAccessGrantsListResponseV1Schema.parse(response.json());
            expect(parsed.visibility).toBe("complete");
            if (parsed.visibility !== "complete") return;
            const byAccountId = new Map(parsed.grants.flatMap((row) =>
                row.grant.subject.kind === "account"
                    ? [[row.grant.subject.accountId, row] as const]
                    : [],
            ));

            const expected = [
                [viewer.id, ["view", "edit", "admin"], false],
                [editor.id, ["view", "edit", "admin"], false],
                [editableRecipient.id, ["view", "edit"], true],
                [administrator.id, ["view", "edit", "admin"], false],
                [recipient.id, ["view", "edit", "admin"], true],
            ] as const;
            for (const [accountId, accessLevels, canChangePermissionDelegation] of expected) {
                expect(byAccountId.get(accountId)?.allowedTransitions, accountId).toEqual({
                    accessLevels,
                    canChangePermissionDelegation,
                    canRemove: true,
                });
            }
            expect(byAccountId.get(manager.id)?.allowedTransitions).toEqual({
                accessLevels: [],
                canChangePermissionDelegation: false,
                canRemove: false,
                reason: "session_access_self_grant_invalid",
            });

            await db.sessionGrant.delete({
                where: { principalKind: 'account',
                    sessionId_accountId: {
                        sessionId: session.id,
                        accountId: manager.id,
                    },
                },
            });
            const absentSelfRemoval = await app.inject({
                method: "POST",
                url: "/v2/sessions/access-grants/remove",
                headers: headers(manager.id),
                payload: {
                    sessionId: session.id,
                    subject: { kind: "account", accountId: manager.id },
                },
            });
            expect(absentSelfRemoval.statusCode, absentSelfRemoval.body).toBe(400);
            expect(absentSelfRemoval.json()).toEqual({
                error: "session_access_self_grant_invalid",
            });
        });
    });

    it("returns Team authentication continuation when direct Edit cannot manage access", async () => {
        const { owner, recipient, team } = await fixture();
        const recipientBinding = createSignedAccountContentBinding();
        await db.account.update({
            where: { id: recipient.id },
            data: {
                encryptionMode: "e2ee",
                publicKey: recipientBinding.publicKey,
                contentPublicKey: Buffer.from(recipientBinding.contentPublicKey),
                contentPublicKeySig: Buffer.from(recipientBinding.contentPublicKeySig),
            },
        });
        const target = await db.account.create({ data: { encryptionMode: "plain", publicKey: `target-${crypto.randomUUID()}` } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: target.id, role: "member" } });
        await db.team.update({
            where: { id: team.id },
            data: { authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "key_challenge" }],
            } },
        });
        const session = await db.session.create({ data: {
            accountId: owner.id,
            tag: "capability-auth-continuation",
            encryptionMode: "plain",
            metadata: "{}",
            currentStorageState: "hosted",
        } });
        await db.sessionGrant.create({ data: { principalKind: 'account',
            sessionId: session.id,
            createdByAccountId: owner.id,
            accountId: recipient.id,
            accessLevel: "edit",
        } });
        await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: session.id,
            teamId: team.id,
            accessLevel: "admin",
            effectiveAt: new Date(),
        } });
        const payload = {
            sessionId: session.id,
            subject: { kind: "account", accountId: target.id },
            accessLevel: "view",
            canApprovePermissions: false,
        };

        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const unqualified = await app.inject({
                method: "POST",
                url: "/v2/sessions/access-grants/set",
                headers: headers(recipient.id),
                payload,
            });
            expect(unqualified.statusCode, unqualified.body).toBe(403);
            expect(unqualified.json()).toEqual({ error: "session_access_authentication_required" });

            vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "0");
            const unavailable = await app.inject({
                method: "POST",
                url: "/v2/sessions/access-grants/set",
                headers: headers(recipient.id),
                payload,
            });
            expect(unavailable.statusCode, unavailable.body).toBe(503);
            expect(unavailable.json()).toEqual({ error: "session_access_authentication_unavailable" });

            vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "1");
            const qualified = await app.inject({
                method: "POST",
                url: "/v2/sessions/access-grants/set",
                headers: {
                    ...headers(recipient.id),
                    "x-test-authentication-evidence": JSON.stringify([
                        { kind: "home_method", methodId: "key_challenge" },
                    ]),
                },
                payload,
            });
            expect(qualified.statusCode, qualified.body).toBe(200);
            expect(qualified.json()).toMatchObject({ changed: true, grant: { subject: payload.subject } });
        });
    });

    it("names the granting Team for an active member who needs sign-in and hides it from other Accounts", async () => {
        const { owner, recipient, team } = await fixture();
        const outsider = await db.account.create({ data: { encryptionMode: "plain", publicKey: `outsider-${crypto.randomUUID()}` } });
        const primaryTeam = await db.team.create({ data: { name: "Unrelated context" } });
        const recipientBinding = createSignedAccountContentBinding();
        await db.account.update({
            where: { id: recipient.id },
            data: {
                encryptionMode: "e2ee",
                publicKey: recipientBinding.publicKey,
                contentPublicKey: Buffer.from(recipientBinding.contentPublicKey),
                contentPublicKeySig: Buffer.from(recipientBinding.contentPublicKeySig),
            },
        });
        await db.team.update({
            where: { id: team.id },
            data: { authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "key_challenge" }],
            } },
        });
        const session = await db.session.create({ data: {
            accountId: owner.id, primaryTeamId: primaryTeam.id, tag: "grant-inspection-sign-in",
            encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted",
        } });
        await db.sessionGrant.create({ data: {
            principalKind: "team", sessionId: session.id, teamId: team.id, accessLevel: "view", effectiveAt: new Date(),
        } });

        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const inspect = (accountId: string, evidence?: string) => app.inject({
                method: "POST",
                url: "/v2/sessions/access-grants/list",
                headers: { ...headers(accountId), ...(evidence ? { "x-test-authentication-evidence": evidence } : {}) },
                payload: { sessionId: session.id },
            });
            const hidden = await inspect(outsider.id);
            expect(hidden.statusCode).toBe(403);
            expect(hidden.json()).toEqual({ error: "session_access_forbidden" });
            const needsSignIn = await inspect(recipient.id);
            expect(needsSignIn.statusCode).toBe(403);
            expect(needsSignIn.json()).toEqual({ error: "session_access_authentication_required", signInTeamId: team.id });
            const signedIn = await inspect(recipient.id, JSON.stringify([{ kind: "home_method", methodId: "key_challenge" }]));
            expect(signedIn.statusCode, signedIn.body).toBe(200);
            expect(signedIn.json()).toMatchObject({ visibility: "self", grants: [] });
        });
    });

    it("returns unavailable when Team-only grant inspection cannot use its accepted authentication method", async () => {
        const { owner, recipient, team } = await fixture();
        await db.team.update({
            where: { id: team.id },
            data: { authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "key_challenge" }],
            } },
        });
        const session = await db.session.create({ data: {
            accountId: owner.id,
            tag: "grant-inspection-auth-unavailable",
            encryptionMode: "plain",
            metadata: "{}",
            currentStorageState: "hosted",
        } });
        await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: session.id,
            teamId: team.id,
            accessLevel: "admin",
            effectiveAt: new Date(),
        } });

        vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "0");
        try {
            await withAuthenticatedTestApp(sessionRoutes, async (app) => {
                const response = await app.inject({
                    method: "POST",
                    url: "/v2/sessions/access-grants/list",
                    headers: headers(recipient.id),
                    payload: { sessionId: session.id },
                });
                expect(response.statusCode, response.body).toBe(503);
                expect(response.json()).toEqual({ error: "session_access_authentication_unavailable" });
            });
        } finally {
            vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "1");
        }
    });

    it("accepts initial access and Team context on the strict v1 create route", async () => {
        const { owner, team } = await fixture();
        const initialAccess = { grants: [] };
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const created = await app.inject({ method: "POST", url: "/v1/sessions", headers: headers(owner.id), payload: { ...body("atomic"), initialAccess, primaryTeamId: team.id } });
            expect(created.statusCode, created.body).toBe(200);
            expect(await db.session.findFirst({ where: { accountId: owner.id, tag: "atomic" }, select: { primaryTeamId: true } })).toMatchObject({ primaryTeamId: team.id });
        });
    });

    it.each(["non-member", "archived Team", "suspended membership"] as const)(
        "refuses primary Team creation for %s and rolls back initial access",
        async (scenario) => {
            const { recipient, team } = await fixture();
            const membership = { teamId_accountId: { teamId: team.id, accountId: recipient.id } };
            await db.team.update({
                where: { id: team.id },
                data: {
                    sessionCreationPolicy: "team_required",
                    archivedAt: scenario === "archived Team" ? new Date() : null,
                },
            });
            if (scenario === "non-member") {
                await db.teamMembership.delete({ where: membership });
            } else if (scenario === "suspended membership") {
                await db.teamMembership.update({ where: membership, data: { status: "suspended" } });
            }

            const tag = "refused-primary-team";
            await withAuthenticatedTestApp(sessionRoutes, async (app) => {
                const response = await app.inject({
                    method: "POST", url: "/v1/sessions", headers: headers(recipient.id),
                    payload: { ...body(tag), primaryTeamId: team.id },
                });
                expect.soft(response.statusCode, response.body).toBe(400);
                expect.soft(response.json()).toEqual({ error: "session_access_subject_ineligible" });
            });
            expect.soft(await db.session.findUnique({
                where: { accountId_tag: { accountId: recipient.id, tag } },
            })).toBeNull();
            expect(await db.sessionGrant.count({ where: { principalKind: "team", teamId: team.id } })).toBe(0);
        },
    );

    it("accepts primary Team creation for an active member and stores the required Edit grant", async () => {
        const { recipient, team } = await fixture();
        await db.team.update({ where: { id: team.id }, data: { sessionCreationPolicy: "team_required" } });

        const tag = "accepted-primary-team";
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const response = await app.inject({
                method: "POST", url: "/v1/sessions", headers: headers(recipient.id),
                payload: { ...body(tag), primaryTeamId: team.id },
            });
            expect(response.statusCode, response.body).toBe(200);
        });
        const session = await db.session.findUniqueOrThrow({
            where: { accountId_tag: { accountId: recipient.id, tag } },
            select: { primaryTeamId: true, grants: { where: { principalKind: "team" } } },
        });
        expect(session.primaryTeamId).toBe(team.id);
        expect(session.grants).toHaveLength(1);
        expect(session.grants[0]).toMatchObject({
            teamId: team.id, accessLevel: "edit", canApprovePermissions: false, requiredByTeamPolicy: true,
        });
    });

    async function restrictedTeamFixture() {
        const data = await fixture();
        const binding = createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey);
        await db.account.update({ where: { id: data.recipient.id }, data: {
            encryptionMode: "e2ee", publicKey: binding.publicKey,
            contentPublicKey: Buffer.from(binding.contentPublicKey),
            contentPublicKeySig: Buffer.from(binding.contentPublicKeySig),
        } });
        await db.team.update({ where: { id: data.team.id }, data: {
            sessionCreationPolicy: "team_required",
            authenticationPolicy: {
                v: 1, mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "key_challenge" }],
            },
        } });
        return data;
    }

    const restrictedBody = (tag: string) => ({
        ...body(tag),
        ownerMetadata: { t: "encrypted", c: "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==" },
    });

    const keyChallengeHeaders = (accountId: string) => ({
        ...headers(accountId),
        "x-test-authentication-evidence": JSON.stringify([{ kind: "home_method", methodId: "key_challenge" }]),
    });

    async function signedHeaders(accountId: string, kind: "account" | "terminal", keyChallenge = false) {
        const token = await auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
            kind,
            authority: kind === "account" ? "present_user" : "account_automation",
            ...(keyChallenge ? { authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }] } : {}),
        });
        return { authorization: `Bearer ${token}`, "x-happier-account-stored-content-protocol": "2" };
    }

    it("records statements for an accepted restricted primary Team creation", async () => {
        const { recipient, team } = await restrictedTeamFixture();
        const qualified = await signedHeaders(recipient.id, "account", true);
        const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        const statements: string[] = [];
        onDbClientQuery(client, ({ query }) => statements.push(query));
        const originalTransaction = db.$transaction;
        try {
            await withAuthenticatedTestApp(sessionRoutes, async (app) => {
                db.$transaction = client.$transaction.bind(client);
                for (const mode of ["restricted", "inherit"] as const) {
                    if (mode === "inherit") await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: { v: 1, mode } } });
                    statements.length = 0;
                    const response = await app.inject({
                        method: "POST", url: "/v1/sessions", headers: qualified,
                        payload: { ...restrictedBody(`measure-${mode}-team-create`), primaryTeamId: team.id },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    const reads = statements.filter(query => /^SELECT\b/i.test(query)).length;
                    expect(reads).toBeGreaterThan(0);
                    console.info("Primary Team creation statements", { mode, total: statements.length, reads });
                }
            }, { authentication: "real" });
        } finally {
            db.$transaction = originalTransaction;
            await client.$disconnect();
        }
    });

    it.each(["account", "terminal"] as const)("qualifies restricted primary Team creation for a %s credential", async (kind) => {
        const { recipient, team } = await restrictedTeamFixture();
        const tag = "restricted-primary-team";
        const unqualified = await signedHeaders(recipient.id, kind);
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const create = (credential: Record<string, string>, sessionTag = tag) => app.inject({
                method: "POST", url: "/v1/sessions", headers: credential,
                payload: { ...restrictedBody(sessionTag), primaryTeamId: team.id },
            });
            const rejected = await create(unqualified);
            expect.soft(rejected.statusCode, rejected.body).toBe(403);
            expect.soft(rejected.json()).toEqual({ error: "session_access_authentication_required" });
            expect.soft(await db.session.count({ where: { accountId: recipient.id, tag } })).toBe(0);
            expect.soft(await db.sessionGrant.count({ where: { principalKind: "team", teamId: team.id } })).toBe(0);
            if (kind === "terminal") {
                await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: { v: 1, mode: "inherit" } } });
            }
            const accepted = await create(kind === "terminal"
                ? unqualified
                : await signedHeaders(recipient.id, kind, true), "qualified-primary-team");
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(await db.session.findUnique({
                where: { accountId_tag: { accountId: recipient.id, tag: "qualified-primary-team" } },
                select: { primaryTeamId: true, grants: { select: { teamId: true, requiredByTeamPolicy: true } } },
            })).toEqual({ primaryTeamId: team.id, grants: [{ teamId: team.id, requiredByTeamPolicy: true }] });
        }, { authentication: "real" });
    });

    it("qualifies a new child of an attached Session and rejoins the admitted child with the same tag", async () => {
        const { recipient, team } = await restrictedTeamFixture();
        const qualified = await signedHeaders(recipient.id, "account", true);
        const unqualified = await signedHeaders(recipient.id, "terminal");
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const create = (payload: ReturnType<typeof restrictedBody> & Record<string, unknown>, credential = qualified) => app.inject({
                method: "POST", url: "/v1/sessions", headers: credential, payload: { ...payload, primaryTeamId: team.id },
            });
            const parent = await create(restrictedBody("restricted-parent"));
            expect(parent.statusCode, parent.body).toBe(200);
            const parentRow = await db.session.findUniqueOrThrow({
                where: { accountId_tag: { accountId: recipient.id, tag: "restricted-parent" } },
            });
            const child = { ...restrictedBody("restricted-child"), originKind: "session", originSessionId: parentRow.id, workDepth: 1 };
            const rejected = await create(child, unqualified);
            expect.soft(rejected.statusCode, rejected.body).toBe(403);
            expect.soft(rejected.json()).toEqual({ error: "session_access_authentication_required" });
            const admitted = await create(child);
            expect(admitted.statusCode, admitted.body).toBe(200);
            const retry = await create(child, unqualified);
            expect(retry.statusCode, retry.body).toBe(200);
            const children = await db.session.findMany({
                where: { accountId: recipient.id, tag: child.tag },
                select: { primaryTeamId: true, originSessionId: true },
            });
            expect(children).toEqual([{ primaryTeamId: team.id, originSessionId: parentRow.id }]);
        }, { authentication: "real" });
    });

    it("qualifies the actor when setting a restricted primary Team", async () => {
        const { recipient, team } = await restrictedTeamFixture();
        const session = await db.session.create({ data: {
            accountId: recipient.id, tag: "reattach-restricted-team", encryptionMode: "plain",
            metadata: "{}", currentStorageState: "hosted",
        } });
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const setContext = (credential: Record<string, string>) => app.inject({
                method: "POST", url: "/v2/sessions/access-context/set", headers: credential,
                payload: { sessionId: session.id, primaryTeamId: team.id },
            });
            const rejected = await setContext(headers(recipient.id));
            expect.soft(rejected.statusCode, rejected.body).toBe(403);
            expect.soft(rejected.json()).toEqual({ error: "session_access_authentication_required" });
            expect.soft(await db.session.findUnique({ where: { id: session.id }, select: { primaryTeamId: true } }))
                .toEqual({ primaryTeamId: null });
            expect.soft(await db.sessionGrant.count({ where: { sessionId: session.id } })).toBe(0);
            const accepted = await setContext(keyChallengeHeaders(recipient.id));
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toMatchObject({ primaryTeamId: team.id });
        });
    });

    it.each(["initial access", "grant mutation"] as const)("qualifies a new restricted Team grant through %s", async (entry) => {
        const { recipient, team } = await restrictedTeamFixture();
        const grant = { subject: { kind: "team", teamId: team.id }, accessLevel: "view", canApprovePermissions: false };
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const session = entry === "grant mutation" ? await db.session.create({ data: {
                accountId: recipient.id, tag: "share-with-restricted-team", encryptionMode: "plain",
                metadata: "{}", currentStorageState: "hosted",
            } }) : null;
            const share = (credential: Record<string, string>, tag: string) => session
                ? app.inject({
                    method: "POST", url: "/v2/sessions/access-grants/set", headers: credential,
                    payload: { sessionId: session.id, ...grant },
                })
                : app.inject({
                    method: "POST", url: "/v1/sessions", headers: credential,
                    payload: { ...restrictedBody(tag), initialAccess: { grants: [grant] } },
                });
            const rejected = await share(headers(recipient.id), "unqualified-team-share");
            expect.soft(rejected.statusCode, rejected.body).toBe(403);
            expect.soft(rejected.json()).toEqual({ error: "session_access_authentication_required" });
            expect.soft(await db.sessionGrant.count({ where: { principalKind: "team", teamId: team.id } })).toBe(0);
            const accepted = await share(keyChallengeHeaders(recipient.id), "qualified-team-share");
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(await db.sessionGrant.count({ where: { principalKind: "team", teamId: team.id } })).toBe(1);
        });
    });

    it("serves collaboration wherever Session sharing is enabled; the retired collaboration switch no longer withdraws it", async () => {
        const { owner, team } = await fixture();
        // The server-only `sessions.collaboration` bit is retired: its env switch
        // is not read any more, so setting it cannot close the routes.
        vi.stubEnv("HAPPIER_FEATURE_SESSIONS_COLLABORATION__ENABLED", "0");
        try {
            await withAuthenticatedTestApp(sessionRoutes, async (app) => {
                const created = await app.inject({
                    method: "POST",
                    url: "/v1/sessions",
                    headers: headers(owner.id),
                    payload: {
                        ...body("collaboration-switch-retired"),
                        initialAccess: { grants: [{ subject: { kind: "team", teamId: team.id }, accessLevel: "view", canApprovePermissions: false }] },
                        primaryTeamId: team.id,
                    },
                });
                expect(created.statusCode, created.body).toBe(200);
                const session = await db.session.findUniqueOrThrow({ where: { accountId_tag: { accountId: owner.id, tag: "collaboration-switch-retired" } } });
                const listed = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(owner.id), payload: { sessionId: session.id } });
                expect(listed.statusCode, listed.body).toBe(200);
                expect(SessionAccessGrantsListResponseV1Schema.parse(listed.json()).grants.map((row) => row.grant.subject))
                    .toEqual([{ kind: "team", teamId: team.id }]);
            });
        } finally {
            vi.stubEnv("HAPPIER_FEATURE_SESSIONS_COLLABORATION__ENABLED", "");
        }
    });

    it("refuses access-bearing creation and withdraws the grant routes when Session sharing is denied", async () => {
        const { owner, team } = await fixture();
        const session = await db.session.create({ data: { accountId: owner.id, tag: "existing", encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted" } });
        vi.stubEnv("HAPPIER_BUILD_FEATURES_DENY", "sharing.session");
        try {
            await withAuthenticatedTestApp(sessionRoutes, async (app) => {
                const response = await app.inject({
                    method: "POST",
                    url: "/v1/sessions",
                    headers: headers(owner.id),
                    payload: {
                        ...body("sharing-denied"),
                        initialAccess: { grants: [{ subject: { kind: "team", teamId: team.id }, accessLevel: "view", canApprovePermissions: false }] },
                        primaryTeamId: team.id,
                    },
                });
                expect(response.statusCode, response.body).toBe(409);
                // The cause is the Home's own sharing decision, not an older component.
                expect(response.json()).toEqual({ error: "session_access_sharing_unavailable" });
                const listed = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(owner.id), payload: { sessionId: session.id } });
                expect(listed.statusCode, listed.body).toBe(404);
            });
            expect(await db.session.findUnique({ where: { accountId_tag: { accountId: owner.id, tag: "sharing-denied" } } })).toBeNull();
        } finally {
            vi.stubEnv("HAPPIER_BUILD_FEATURES_DENY", "");
        }
    });

    it("materializes initial Account and Team grants atomically with fresh creation and no primary Team", async () => {
        const { owner, recipient, team } = await fixture();
        const initialAccess = {
            grants: [
                { subject: { kind: "account", accountId: recipient.id }, accessLevel: "view", canApprovePermissions: false },
                { subject: { kind: "team", teamId: team.id }, accessLevel: "edit", canApprovePermissions: false },
            ],
        } as const;
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const created = await app.inject({ method: "POST", url: "/v1/sessions", headers: headers(owner.id), payload: {
                ...body("atomic-grants"), initialAccess, primaryTeamId: null,
            } });
            expect(created.statusCode, created.body).toBe(200);
            const session = await db.session.findUniqueOrThrow({ where: { accountId_tag: { accountId: owner.id, tag: "atomic-grants" } } });
            expect(session.primaryTeamId).toBeNull();
            expect(await db.sessionGrant.findUnique({ where: { principalKind: 'account', sessionId_accountId: { sessionId: session.id, accountId: recipient.id } }, select: { accessLevel: true } }))
                .toEqual({ accessLevel: "view" });
            expect(await db.sessionGrant.findUnique({ where: { principalKind: 'team', sessionId_teamId: { sessionId: session.id, teamId: team.id } }, select: { accessLevel: true } }))
                .toEqual({ accessLevel: "edit" });
            const recipientView = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(recipient.id), payload: { sessionId: session.id } });
            expect(recipientView.statusCode, recipientView.body).toBe(200);
            expect(recipientView.json()).toMatchObject({ visibility: "self", effectiveAccess: { level: "edit" } });
        });
    });

    it("skips the protected owner tuple on the held grant writer", async () => {
        const { owner, recipient } = await fixture();
        await createRotatedE2eeAccount({ existingAccountId: recipient.id });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: "held-grant", encryptionMode: "e2ee",
            metadata: "{}", currentStorageState: "hosted",
        } });
        const homeId = await getOrCreateServerIdentityId();
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const reads: string[] = [];
            const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
                if (model === "SessionDataKeyEnvelope" && action === "findUnique") reads.push(JSON.stringify(args));
            } });
            try {
                const prepare = await app.inject({
                    method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(owner.id),
                    payload: { sessionId: session.id, recipientAccountId: recipient.id, prepareRecipientEnvelope: true },
                });
                expect(prepare.statusCode, prepare.body).toBe(200);
                const accountEnvelopeInput = await sealPreparedSessionGrantRecipientV1({
                    prepared: prepare.json(), accountId: recipient.id, homeId,
                    dataKey: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes,
                });
                if (!accountEnvelopeInput) throw new Error("Missing enrolled recipient key");
                const grant = await app.inject({
                    method: "POST", url: "/v2/sessions/access-grants/set", headers: headers(owner.id),
                    payload: { sessionId: session.id, subject: { kind: "account", accountId: recipient.id },
                        accessLevel: "view", canApprovePermissions: false, accountEnvelopeInput },
                });
                expect(grant.statusCode, grant.body).toBe(200);
                expect(reads.filter(read => read.includes(owner.id))).toHaveLength(0);
                expect(reads.filter(read => read.includes(recipient.id))).toHaveLength(1);
            } finally { stop(); }
        });
    });

    it("commits a ready recipient's openable Session DEK envelope with the fresh Session", async () => {
        const { owner, recipient } = await fixture();
        const { currentRecipient } = await createRotatedE2eeAccount({ existingAccountId: recipient.id });
        const sessionDataKey = tweetnacl.randomBytes(32);
        const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({
            purpose: 'session',
            suite: 'legacy',
            dataKey: sessionDataKey,
            recipientPublicKey: tweetnacl.box.keyPair().publicKey,
            randomBytes: length => tweetnacl.randomBytes(length),
        });
        const homeId = await getOrCreateServerIdentityId();

        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const missingEnvelope = await app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: headers(owner.id),
                payload: {
                    ...body("atomic-e2ee-missing-envelope"),
                    encryptionMode: "e2ee",
                    dataEncryptionKey: Buffer.from(ownerEnvelope).toString("base64"),
                    initialAccess: {
                        grants: [{
                            subject: { kind: "account", accountId: recipient.id },
                            accessLevel: "view",
                            canApprovePermissions: false,
                        }],
                    },
                },
            });
            expect(missingEnvelope.statusCode, missingEnvelope.body).toBe(400);
            expect(missingEnvelope.json()).toEqual({ error: "recipient_envelope_required" });
            expect(await db.session.findUnique({
                where: {
                    accountId_tag: {
                        accountId: owner.id,
                        tag: "atomic-e2ee-missing-envelope",
                    },
                },
            })).toBeNull();

            const prepared = await app.inject({
                method: "POST", url: "/v2/sessions/access-grants/prepare-initial-recipient", headers: headers(owner.id),
                payload: { recipientAccountId: recipient.id },
            });
            expect(prepared.statusCode, prepared.body).toBe(200);
            const accountEnvelopeInput = await sealPreparedSessionGrantRecipientV1({
                prepared: prepared.json(), accountId: recipient.id, homeId,
                dataKey: sessionDataKey, randomBytes: tweetnacl.randomBytes,
            });
            if (!accountEnvelopeInput) throw new Error("Missing enrolled recipient key");
            const created = await app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: headers(owner.id),
                payload: {
                    ...body("atomic-e2ee-recipient"),
                    encryptionMode: "e2ee",
                    dataEncryptionKey: Buffer.from(ownerEnvelope).toString("base64"),
                    initialAccess: {
                        grants: [{
                            subject: { kind: "account", accountId: recipient.id },
                            accessLevel: "view",
                            canApprovePermissions: false,
                            accountEnvelopeInput,
                        }],
                    },
                },
            });
            expect(created.statusCode, created.body).toBe(200);
            const session = await db.session.findUniqueOrThrow({
                where: { accountId_tag: { accountId: owner.id, tag: "atomic-e2ee-recipient" } },
            });
            expect(await db.sessionGrant.count({
                where: { principalKind: 'account', sessionId: session.id, accountId: recipient.id },
            })).toBe(1);
            const storedEnvelope = await db.sessionDataKeyEnvelope.findUniqueOrThrow({
                where: {
                    sessionId_recipientAccountId: {
                        sessionId: session.id,
                        recipientAccountId: recipient.id,
                    },
                },
            });
            expect(openEncryptedDataKeyEnvelopeV1({
                envelope: new Uint8Array(storedEnvelope.encryptedDataKey),
                recipient: currentRecipient, purpose: "session", kem: await loadXWingDraft11(),
            })).toEqual(sessionDataKey);
            const subject = { kind: 'account', accountId: recipient.id };
            const stopped = await app.inject({
                method: 'POST', url: '/v2/sessions/access-grants/remove', headers: headers(owner.id),
                payload: { sessionId: session.id, subject, onlyUnapprovedView: true },
            });
            expect(stopped.statusCode, stopped.body).toBe(200);
            expect(stopped.json()).toEqual({ subject, changed: true });
            expect(await db.sessionGrant.count({
                where: { principalKind: 'account', sessionId: session.id, accountId: recipient.id },
            })).toBe(0);
            const revokedRead = await app.inject({
                method: 'GET', url: `/v2/sessions/${session.id}`, headers: headers(recipient.id),
            });
            expect(revokedRead.statusCode, revokedRead.body).toBe(404);
        });
    });

    it("rejects external initial access with forbidden and leaves no Session when the primary Team disables sharing", async () => {
        const { owner, team } = await fixture();
        const outsider = await db.account.create({
            data: { encryptionMode: "plain", publicKey: `initial-outsider-${crypto.randomUUID()}` },
        });
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: outsider.id, status: "friend" },
        });
        await db.team.update({
            where: { id: team.id },
            data: { externalSharingPolicy: "disabled" },
        });

        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const response = await app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: headers(owner.id),
                payload: {
                    ...body("external-initial-access-disabled"),
                    primaryTeamId: team.id,
                    initialAccess: {
                        grants: [{
                            subject: { kind: "account", accountId: outsider.id },
                            accessLevel: "view",
                            canApprovePermissions: false,
                        }],
                    },
                },
            });

            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ error: "session_access_external_sharing_disabled" });
        });
        await expect(db.session.findUnique({
            where: { accountId_tag: { accountId: owner.id, tag: "external-initial-access-disabled" } },
        })).resolves.toBeNull();
    });

    it("returns unavailable for external initial access when the primary Team authentication method is unavailable", async () => {
        const { owner, team } = await fixture();
        const outsider = await db.account.create({
            data: { encryptionMode: "plain", publicKey: `initial-auth-outsider-${crypto.randomUUID()}` },
        });
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: outsider.id, status: "friend" },
        });
        await db.team.update({
            where: { id: team.id },
            data: {
                externalSharingPolicy: "team_admins_only",
                authenticationPolicy: {
                    v: 1,
                    mode: "restricted",
                    accepted: [{ kind: "home_method", methodId: "key_challenge" }],
                },
            },
        });

        vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "0");
        try {
            await withAuthenticatedTestApp(sessionRoutes, async (app) => {
                const response = await app.inject({
                    method: "POST",
                    url: "/v1/sessions",
                    headers: headers(owner.id),
                    payload: {
                        ...body("external-initial-access-auth-unavailable"),
                        primaryTeamId: team.id,
                        initialAccess: {
                            grants: [{
                                subject: { kind: "account", accountId: outsider.id },
                                accessLevel: "view",
                                canApprovePermissions: false,
                            }],
                        },
                    },
                });

                expect(response.statusCode, response.body).toBe(503);
                expect(response.json()).toEqual({ error: "session_access_authentication_unavailable" });
            });
        } finally {
            vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "1");
        }
        await expect(db.session.findUnique({
            where: { accountId_tag: { accountId: owner.id, tag: "external-initial-access-auth-unavailable" } },
        })).resolves.toBeNull();
    });

    it("keeps released Team-only list/detail unavailable and resolves them through access projection v1", async () => {
        const { owner, recipient, team } = await fixture();
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const created = await app.inject({ method: "POST", url: "/v1/sessions", headers: headers(owner.id), payload: body("team-by-id") });
            expect(created.statusCode, created.body).toBe(200);
            const session = await db.session.findUniqueOrThrow({ where: { accountId_tag: { accountId: owner.id, tag: "team-by-id" } }, select: { id: true } });
            await db.sessionGrant.create({ data: { principalKind: 'team',
                sessionId: session.id, teamId: team.id, accessLevel: "view", effectiveAt: new Date(1),
            } });
            const releasedDetail = await app.inject({ method: "GET", url: `/v2/sessions/${session.id}`, headers: headers(recipient.id) });
            expect(releasedDetail.statusCode, releasedDetail.body).toBe(404);
            const currentDetail = await app.inject({ method: "GET", url: `/v2/sessions/${session.id}?accessProjectionVersion=1`, headers: headers(recipient.id) });
            expect(currentDetail.statusCode, currentDetail.body).toBe(200);
            expect(currentDetail.json()).toMatchObject({ session: {
                id: session.id,
                effectiveAccess: { v: 1, level: "view", sources: [{ kind: "team", teamId: team.id }] },
            } });

            const releasedList = await app.inject({ method: "GET", url: "/v2/sessions", headers: headers(recipient.id) });
            expect(releasedList.statusCode, releasedList.body).toBe(200);
            expect(releasedList.json()).toMatchObject({ sessions: [] });
            const versionedReleasedList = await app.inject({ method: "GET", url: "/v2/sessions?accessProjectionVersion=1", headers: headers(recipient.id) });
            expect(versionedReleasedList.statusCode, versionedReleasedList.body).toBe(200);
            expect(versionedReleasedList.json()).toMatchObject({ sessions: [] });

            await db.session.update({
                where: { id: session.id },
                data: { active: true, archivedAt: null, lastActiveAt: new Date() },
            });
            const releasedActive = await app.inject({ method: "GET", url: "/v2/sessions/active", headers: headers(recipient.id) });
            expect(releasedActive.statusCode, releasedActive.body).toBe(200);
            expect(releasedActive.json()).toMatchObject({ sessions: [] });
            const versionedReleasedActive = await app.inject({ method: "GET", url: "/v2/sessions/active?accessProjectionVersion=1", headers: headers(recipient.id) });
            expect(versionedReleasedActive.statusCode, versionedReleasedActive.body).toBe(200);
            expect(versionedReleasedActive.json()).toMatchObject({ sessions: [] });

            await db.session.update({
                where: { id: session.id },
                data: { active: false, archivedAt: new Date() },
            });
            const releasedArchived = await app.inject({ method: "GET", url: "/v2/sessions/archived", headers: headers(recipient.id) });
            expect(releasedArchived.statusCode, releasedArchived.body).toBe(200);
            expect(releasedArchived.json()).toMatchObject({ sessions: [] });
            const versionedReleasedArchived = await app.inject({ method: "GET", url: "/v2/sessions/archived?accessProjectionVersion=1", headers: headers(recipient.id) });
            expect(versionedReleasedArchived.statusCode, versionedReleasedArchived.body).toBe(200);
            expect(versionedReleasedArchived.json()).toMatchObject({ sessions: [] });
        });
    });

    it("filters unrepresentable rows before released list pagination while exact detail stays update-scoped", async () => {
        const { owner } = await fixture();
        const createOwned = async (tag: string, activityAt: number, metadataLayoutVersion: 0 | 1) =>
            await db.session.create({ data: {
                accountId: owner.id,
                tag,
                encryptionMode: "plain",
                metadata: metadataLayoutVersion === 1 ? JSON.stringify({ v: 1 }) : "{}",
                metadataLayoutVersion,
                ownerMetadata: metadataLayoutVersion === 1
                    ? JSON.stringify({ t: "plain", v: { v: 1 } })
                    : null,
                currentStorageState: "hosted",
                meaningfulActivityAt: new Date(activityAt),
                updatedAt: new Date(activityAt),
            } });
        const newest = await createOwned("legacy-visible-newest", 4_000, 0);
        const unrepresentable = await createOwned("current-only-interleaved", 3_000, 1);
        const middle = await createOwned("legacy-visible-middle", 2_000, 0);
        const oldest = await createOwned("legacy-visible-oldest", 1_000, 0);
        const legacyHeaders = { "x-test-user-id": owner.id };

        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const unpaged = await app.inject({
                method: "GET",
                url: "/v2/sessions",
                headers: legacyHeaders,
            });
            expect(unpaged.statusCode, unpaged.body).toBe(200);
            expect(unpaged.json().sessions.map((row: { id: string }) => row.id))
                .toEqual([newest.id, middle.id, oldest.id]);

            const first = await app.inject({
                method: "GET",
                url: "/v2/sessions?limit=2",
                headers: legacyHeaders,
            });
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json().sessions.map((row: { id: string }) => row.id))
                .toEqual([newest.id, middle.id]);
            expect(first.json()).toMatchObject({ hasNext: true, nextCursor: expect.any(String) });

            const second = await app.inject({
                method: "GET",
                url: `/v2/sessions?limit=2&cursor=${encodeURIComponent(first.json().nextCursor)}`,
                headers: legacyHeaders,
            });
            expect(second.statusCode, second.body).toBe(200);
            expect(second.json().sessions.map((row: { id: string }) => row.id))
                .toEqual([oldest.id]);
            expect(second.json()).toMatchObject({ hasNext: false, nextCursor: null });

            await db.session.updateMany({
                where: { id: { in: [newest.id, unrepresentable.id] } },
                data: { active: true, lastActiveAt: new Date() },
            });
            const active = await app.inject({
                method: "GET",
                url: "/v2/sessions/active?limit=2",
                headers: legacyHeaders,
            });
            expect(active.statusCode, active.body).toBe(200);
            expect(active.json().sessions.map((row: { id: string }) => row.id))
                .toEqual([newest.id]);

            await db.session.updateMany({
                where: { id: { in: [newest.id, unrepresentable.id] } },
                data: { active: false, archivedAt: new Date() },
            });
            const archived = await app.inject({
                method: "GET",
                url: "/v2/sessions/archived?limit=2",
                headers: legacyHeaders,
            });
            expect(archived.statusCode, archived.body).toBe(200);
            expect(archived.json().sessions.map((row: { id: string }) => row.id))
                .toEqual([newest.id]);

            const detail = await app.inject({
                method: "GET",
                url: `/v2/sessions/${unrepresentable.id}`,
                headers: legacyHeaders,
            });
            expect(detail.statusCode, detail.body).toBe(426);
            expect(detail.json()).toMatchObject({ error: "client-upgrade-required" });
        });
    });

    it("projects the same stronger overlapping grant in point and relational current reads", async () => {
        const { owner, recipient, team } = await fixture();
        const membership = await db.teamMembership.findUniqueOrThrow({
            where: { teamId_accountId: { teamId: team.id, accountId: recipient.id } },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Reviewers") },
        });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id },
        });
        const session = await db.session.create({ data: {
            accountId: owner.id,
            tag: "overlapping-access",
            encryptionMode: "plain",
            metadata: JSON.stringify({ v: 1 }),
            metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
            currentStorageState: "hosted",
        } });
        await db.sessionGrant.create({ data: { principalKind: 'account',
            sessionId: session.id,
            createdByAccountId: owner.id,
            accountId: recipient.id,
            accessLevel: "view",
        } });
        await db.sessionGrant.create({ data: { principalKind: 'group',
            sessionId: session.id,
            teamGroupId: group.id,
            accessLevel: "edit",
            effectiveAt: new Date(1),
        } });

        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const detail = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}?accessProjectionVersion=1`,
                headers: headers(recipient.id),
            });
            expect(detail.statusCode, detail.body).toBe(200);
            expect(detail.json()).toMatchObject({ session: {
                id: session.id,
                share: { accessLevel: "view" },
                effectiveAccess: {
                    v: 1,
                    level: "edit",
                    sources: [{ kind: "group", groupId: group.id, teamId: team.id }],
                },
            } });

            const listed = await app.inject({
                method: "GET",
                url: "/v2/sessions?accessProjectionVersion=1",
                headers: headers(recipient.id),
            });
            expect(listed.statusCode, listed.body).toBe(200);
            expect(listed.json().sessions).toContainEqual(expect.objectContaining({
                id: session.id,
                share: expect.objectContaining({ accessLevel: "view" }),
                effectiveAccess: expect.objectContaining({ v: 1, level: "view" }),
            }));
        });
    });

    it("refuses a primary Team update by a Session owner outside the Team", async () => {
        const { recipient, team } = await fixture();
        await db.teamMembership.delete({
            where: { teamId_accountId: { teamId: team.id, accountId: recipient.id } },
        });
        const session = await db.session.create({ data: {
            accountId: recipient.id, tag: "refused-context", encryptionMode: "plain",
            metadata: "{}", currentStorageState: "hosted",
        } });
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const response = await app.inject({
                method: "POST", url: "/v2/sessions/access-context/set", headers: headers(recipient.id),
                payload: { sessionId: session.id, primaryTeamId: team.id },
            });
            expect.soft(response.statusCode, response.body).toBe(400);
            expect.soft(response.json()).toEqual({ error: "session_access_subject_ineligible" });
        });
        expect(await db.session.findUniqueOrThrow({
            where: { id: session.id }, select: { primaryTeamId: true },
        })).toEqual({ primaryTeamId: null });
    });

    it("changes the explicit Team context through the access route without granting access", async () => {
        const { owner, recipient, team } = await fixture();
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: "context", encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted",
        } });
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const first = await app.inject({
                method: "POST", url: "/v2/sessions/access-context/set", headers: headers(owner.id),
                payload: { sessionId: session.id, primaryTeamId: team.id },
            });
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json()).toEqual({ changed: true, primaryTeamId: team.id, teamGrants: [] });
            expect(await db.session.findUnique({ where: { id: session.id }, select: { primaryTeamId: true, grants: { where: { principalKind: 'team' } } } }))
                .toMatchObject({ primaryTeamId: team.id, grants: [] });

            const again = await app.inject({
                method: "POST", url: "/v2/sessions/access-context/set", headers: headers(owner.id),
                payload: { sessionId: session.id, primaryTeamId: team.id },
            });
            expect(again.statusCode, again.body).toBe(200);
            expect(again.json()).toEqual({ changed: false, primaryTeamId: team.id, teamGrants: [] });

            const denied = await app.inject({
                method: "POST", url: "/v2/sessions/access-context/set", headers: headers(recipient.id),
                payload: { sessionId: session.id, primaryTeamId: null },
            });
            expect(denied.statusCode).toBe(403);

            const cleared = await app.inject({
                method: "POST", url: "/v2/sessions/access-context/set", headers: headers(owner.id),
                payload: { sessionId: session.id, primaryTeamId: null },
            });
            expect(cleared.statusCode, cleared.body).toBe(200);
            expect(cleared.json()).toEqual({ changed: true, primaryTeamId: null, teamGrants: [] });
        });
    });


    it("reports the Team Edit grant that remains after clearing a relaxed primary Team", async () => {
        const { owner, team } = await fixture();
        await db.team.update({ where: { id: team.id }, data: { sessionCreationPolicy: "team_required" } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: "retained-context-grant", encryptionMode: "plain",
            metadata: "{}", currentStorageState: "hosted",
        } });
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const setContext = (primaryTeamId: string | null) => app.inject({
                method: "POST", url: "/v2/sessions/access-context/set", headers: headers(owner.id),
                payload: { sessionId: session.id, primaryTeamId },
            });
            const set = await setContext(team.id);
            expect(set.statusCode, set.body).toBe(200);
            const teamGrants = [{ teamId: team.id, name: team.name, accessLevel: "edit" }];
            expect(set.json()).toEqual({ changed: true, primaryTeamId: team.id, teamGrants });

            await db.team.update({ where: { id: team.id }, data: { sessionCreationPolicy: "team_default" } });
            const cleared = await setContext(null);
            expect(cleared.statusCode, cleared.body).toBe(200);
            expect(cleared.json()).toEqual({ changed: true, primaryTeamId: null, teamGrants });
        });
    });

    it("previews the Team credential selections a grant removal or context move would break", async () => {
        const { owner, recipient, team } = await fixture();
        const other = await db.team.create({ data: { name: "Design" } });
        await db.teamMembership.create({ data: { teamId: other.id, accountId: owner.id, role: "owner" } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: "credential-consequences", encryptionMode: "plain", metadata: "{}",
            currentStorageState: "hosted", primaryTeamId: team.id,
        } });
        await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: session.id, teamId: team.id, accessLevel: "view", canApprovePermissions: false,
            effectiveAt: new Date(),
        } });
        const resourceOf = async (input: { teamId: string; displayName: string; sessionUsePolicy: string }) =>
            await db.teamCredentialResource.create({ data: {
                teamId: input.teamId, custodianAccountId: owner.id, displayName: JSON.stringify({
                    content: { t: "plain", v: input.displayName }, recipients: [],
                }),
                disclosureCeiling: "brokered_only", sessionUsePolicy: input.sessionUsePolicy,
                sourceBindingJson: JSON.stringify({ kind: "saved_secret", savedSecretId: "s" }),
            } });
        const bound = await resourceOf({ teamId: team.id, displayName: "Prod deploy key", sessionUsePolicy: "team_visibility_required" });
        const contextual = await resourceOf({ teamId: team.id, displayName: "Prod registry", sessionUsePolicy: "team_context_required" });
        const personal = await resourceOf({ teamId: team.id, displayName: "Personal key", sessionUsePolicy: "personal_allowed" });
        const ungranted = await resourceOf({ teamId: other.id, displayName: "Design key", sessionUsePolicy: "team_visibility_required" });
        let slot = 0;
        for (const resource of [bound, contextual, personal, ungranted]) {
            await db.sessionTeamCredentialBinding.create({ data: {
                sessionId: session.id, slotKind: "agent_provider", slotKey: Buffer.from(`slot-${slot++}`),
                resourceId: resource.id, resourceRevision: resource.revision,
            } });
        }
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const manager = await app.inject({
                method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(owner.id),
                payload: { sessionId: session.id },
            });
            expect(manager.statusCode, manager.body).toBe(200);
            const projection = SessionAccessGrantsListResponseV1Schema.parse(manager.json());
            expect(projection.visibility).toBe("complete");
            expect(projection.visibility === "complete" ? projection.credentialBindingConsequences : undefined)
                .toEqual(expect.arrayContaining([
                    {
                        resourceId: bound.id, teamId: team.id, policy: "team_visibility_required",
                        displayName: { content: { t: "plain", v: "Prod deploy key" }, recipientEnvelope: null },
                    },
                    {
                        resourceId: contextual.id, teamId: team.id, policy: "team_context_required",
                        displayName: { content: { t: "plain", v: "Prod registry" }, recipientEnvelope: null },
                    },
                ]));
            expect(projection.visibility === "complete" ? projection.credentialBindingConsequences?.length : 0).toBe(2);
            expect(JSON.stringify(projection)).not.toContain(personal.id);
            expect(JSON.stringify(projection)).not.toContain(ungranted.id);

            const viewer = await app.inject({
                method: "POST", url: "/v2/sessions/access-grants/list", headers: headers(recipient.id),
                payload: { sessionId: session.id },
            });
            expect(viewer.statusCode, viewer.body).toBe(200);
            expect(viewer.json()).not.toHaveProperty("credentialBindingConsequences");
        });
    });

    it("returns forbidden when a primary Team disables an external grant increase", async () => {
        const { owner, team } = await fixture();
        const outsider = await db.account.create({
            data: { encryptionMode: "plain", publicKey: `outsider-${crypto.randomUUID()}` },
        });
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: outsider.id, status: "friend" },
        });
        await db.team.update({
            where: { id: team.id },
            data: { externalSharingPolicy: "disabled" },
        });
        const session = await db.session.create({ data: {
            accountId: owner.id,
            tag: "external-grant-disabled",
            primaryTeamId: team.id,
            encryptionMode: "plain",
            metadata: "{}",
            currentStorageState: "hosted",
        } });

        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const response = await app.inject({
                method: "POST",
                url: "/v2/sessions/access-grants/set",
                headers: headers(owner.id),
                payload: {
                    sessionId: session.id,
                    subject: { kind: "account", accountId: outsider.id },
                    accessLevel: "view",
                    canApprovePermissions: false,
                },
            });

            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ error: "session_access_external_sharing_disabled" });
        });
        await expect(db.sessionGrant.findUnique({
            where: { principalKind: 'account',
                sessionId_accountId: {
                    sessionId: session.id,
                    accountId: outsider.id,
                },
            },
        })).resolves.toBeNull();
    });

    it("returns forbidden when selecting a primary Team would reclassify an existing external audience", async () => {
        const { owner, team } = await fixture();
        const outsider = await db.account.create({
            data: { encryptionMode: "plain", publicKey: `outsider-${crypto.randomUUID()}` },
        });
        await db.team.update({
            where: { id: team.id },
            data: { externalSharingPolicy: "disabled" },
        });
        const session = await db.session.create({ data: {
            accountId: owner.id,
            tag: "external-context-disabled",
            encryptionMode: "plain",
            metadata: "{}",
            currentStorageState: "hosted",
        } });
        await db.sessionGrant.create({
            data: { principalKind: 'account',
                sessionId: session.id,
                createdByAccountId: owner.id,
                accountId: outsider.id,
                accessLevel: "view",
            },
        });

        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const response = await app.inject({
                method: "POST",
                url: "/v2/sessions/access-context/set",
                headers: headers(owner.id),
                payload: { sessionId: session.id, primaryTeamId: team.id },
            });

            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ error: "session_access_external_sharing_disabled" });
        });
        await expect(db.session.findUnique({
            where: { id: session.id },
            select: { primaryTeamId: true },
        })).resolves.toEqual({ primaryTeamId: null });
    });

    it.each(["same Team Group", "direct guest", "foreign Group"] as const)(
        "preserves grant provenance when placing a Session shared with a %s", async audience => {
            const { owner, team } = await fixture();
            await db.team.update({ where: { id: team.id }, data: { externalSharingPolicy: "disabled" } });
            const guest = await db.account.create({ data: { encryptionMode: "plain", publicKey: crypto.randomUUID() } });
            const guestMembership = await db.teamMembership.create({ data: { accountId: guest.id, teamId: team.id, role: "guest" } });
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Readers") } });
            await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: guestMembership.id } });
            const session = await db.session.create({ data: {
                accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted",
            } });
            const grant = { sessionId: session.id, createdByAccountId: owner.id, accessLevel: "view" as const, effectiveAt: new Date() };
            await db.sessionGrant.create({ data: { ...grant, principalKind: 'group', teamGroupId: group.id } });
            if (audience === "direct guest") {
                await db.sessionGrant.create({ data: { sessionId: session.id, createdByAccountId: owner.id,
                    accessLevel: "view", principalKind: 'account', accountId: guest.id } });
            }
            if (audience === "foreign Group") {
                const foreign = await db.team.create({ data: { name: "Other Team" } });
                const foreignMember = await db.teamMembership.create({ data: { accountId: guest.id, teamId: foreign.id, role: "guest" } });
                const foreignGroup = await db.teamGroup.create({ data: { teamId: foreign.id, name: storedPlainPrivateLabel("Other readers") } });
                await db.teamGroupMembership.create({ data: {
                    teamId: foreign.id, teamGroupId: foreignGroup.id, teamMembershipId: foreignMember.id,
                } });
                await db.sessionGrant.create({ data: { ...grant, principalKind: 'group', teamGroupId: foreignGroup.id } });
            }
            await withAuthenticatedTestApp(sessionRoutes, async app => {
                const response = await app.inject({
                    method: "POST", url: "/v2/sessions/access-context/set", headers: headers(owner.id),
                    payload: { sessionId: session.id, primaryTeamId: team.id },
                });
                expect(response.statusCode, response.body).toBe(audience === "same Team Group" ? 200 : 403);
                if (audience !== "same Team Group") {
                    expect(response.json()).toEqual({ error: "session_access_external_sharing_disabled" });
                }
            });
        },
    );

    it("atomically applies the required Team Edit floor when selecting a Team that requires one", async () => {
        const { owner, team } = await fixture();
        await db.team.update({ where: { id: team.id }, data: { sessionCreationPolicy: "team_required" } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: "required-context", encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted",
        } });
        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const response = await app.inject({
                method: "POST", url: "/v2/sessions/access-context/set", headers: headers(owner.id),
                payload: { sessionId: session.id, primaryTeamId: team.id },
            });
            expect(response.statusCode, response.body).toBe(200);
            const teamGrants = [{ teamId: team.id, name: team.name, accessLevel: "edit" }];
            expect(response.json()).toEqual({ changed: true, primaryTeamId: team.id, teamGrants });
            expect(await db.session.findUnique({ where: { id: session.id }, select: { primaryTeamId: true } }))
                .toMatchObject({ primaryTeamId: team.id });
            expect(await db.sessionGrant.findUnique({
                where: { principalKind: 'team', sessionId_teamId: { sessionId: session.id, teamId: team.id } },
                select: { accessLevel: true, canApprovePermissions: true, requiredByTeamPolicy: true },
            })).toMatchObject({ accessLevel: "edit", canApprovePermissions: false, requiredByTeamPolicy: true });

            const accepted = await app.inject({
                method: "POST", url: "/v2/sessions/access-context/set", headers: headers(owner.id),
                payload: { sessionId: session.id, primaryTeamId: team.id },
            });
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toEqual({ changed: false, primaryTeamId: team.id, teamGrants });
            expect(await db.sessionGrant.findUnique({ where: { principalKind: 'team', sessionId_teamId: { sessionId: session.id, teamId: team.id } }, select: { requiredByTeamPolicy: true } }))
                .toMatchObject({ requiredByTeamPolicy: true });

            const blocked = await app.inject({
                method: "POST", url: "/v2/sessions/access-context/set", headers: headers(owner.id),
                payload: { sessionId: session.id, primaryTeamId: null },
            });
            expect(blocked.statusCode, blocked.body).toBe(409);
            expect(blocked.json()).toEqual({ error: "session_access_team_policy_required" });
        });
    });
});

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as privacyKit from "privacy-kit";
import type { AuthTokenAuthenticationEvidenceV1 } from "@happier-dev/protocol/auth/authToken";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import { encodeArtifactKindV1, getArtifactTeamResourceStoredKindsV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from "@happier-dev/protocol/artifacts/deploymentArtifactKindsV1";

import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";

import { admitArtifactHintBatchInTx, listArtifactAccessGrantsInTx, listArtifactHeaderPageForCaller, readArtifactBatchForCaller, readArtifactForCaller, resolveArtifactAccessInTx, resolveArtifactAudiencesInTx } from "./artifactAccessService";
import { readAccessibleArtifactIdsInTx } from "./artifactGrantStorageAdapter";
import { countTeamSharedArtifactsInTx } from "./artifactTeamResourceQuery";
import { updateArtifactHintsBatch } from "./artifactWriteService";

describe("Team shared Artifact pages on SQLite", () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: "happier-team-artifact-batch-", initAuth: false });
    }, 180_000);

    afterAll(async () => {
        await sqlite?.close();
    });

    it("pages and counts a large Team grant set with the exact member, admin and outsider scopes", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        const admin = await db.account.create({ data: { encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Large Artifact Team" } });
        const otherTeam = await db.team.create({ data: { name: "Other Artifact Team" } });
        const memberMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member" } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "owner" },
                { teamId: team.id, accountId: admin.id, role: "admin" },
                { teamId: otherTeam.id, accountId: member.id, role: "member" },
            ],
        });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Group") } });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: memberMembership.id, nativeContribution: true },
        });

        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const base = {
            accountId: owner.id,
            header: bytes({ title: "Doc" }),
            body: bytes("Body"),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            headerVersion: 1,
            bodyVersion: 1,
        };
        const kinds = getArtifactTeamResourceStoredKindsV1();
        const baseTime = 1_700_000_000_000;
        const teamArtifacts = Array.from({ length: 1_050 }, (_, i) => ({
            ...base,
            id: `batch-art-${String(i).padStart(4, "0")}-${randomUUID().slice(0, 6)}`,
            kind: kinds.prompts[0]!,
            updatedAt: new Date(baseTime + i * 1_000),
        }));
        const groupOnly = { ...base, id: `batch-art-group-only-${randomUUID().slice(0, 6)}`, kind: null, updatedAt: new Date(baseTime + 2_000_000) };
        const groupWithDirectAdmin = { ...base, id: `batch-art-group-admin-${randomUUID().slice(0, 6)}`, kind: "v1:other:custom.v1", updatedAt: new Date(baseTime + 3_000_000) };
        const otherTeamArt = { ...base, id: `batch-art-other-${randomUUID().slice(0, 6)}`, kind: null, updatedAt: new Date(baseTime + 4_000_000) };

        for (const chunk of portableQueryChunks({ values: [...teamArtifacts, groupOnly, groupWithDirectAdmin, otherTeamArt], bindingsPerValue: 8 })) {
            await db.artifact.createMany({ data: [...chunk] });
        }
        const grants = [
            ...teamArtifacts.map((a) => ({
                artifactId: a.id,
                principalKind: "team",
                teamId: team.id,
                accessLevel: "edit" as const,
                createdByAccountId: owner.id,
            })),
            { artifactId: groupOnly.id, principalKind: "group", teamGroupId: group.id, accessLevel: "view" as const, createdByAccountId: owner.id },
            { artifactId: groupWithDirectAdmin.id, principalKind: "group", teamGroupId: group.id, accessLevel: "view" as const, createdByAccountId: owner.id },
            { artifactId: groupWithDirectAdmin.id, principalKind: "account", accountId: admin.id, accessLevel: "view" as const, createdByAccountId: owner.id },
            { artifactId: otherTeamArt.id, principalKind: "team", teamId: otherTeam.id, accessLevel: "view" as const, createdByAccountId: owner.id },
        ];
        for (const chunk of portableQueryChunks({ values: grants, bindingsPerValue: 6 })) {
            await db.artifactGrant.createMany({ data: [...chunk] });
        }

        const batchAdmission = await inReadSnapshot(tx => admitArtifactHintBatchInTx(tx, member.id,
            teamArtifacts.map(artifact => artifact.id), "content", () => tx.artifact.findMany({
                where: { id: { in: teamArtifacts.map(artifact => artifact.id) } },
                select: { id: true, accountId: true, ownerTeamId: true, kind: true, sharedFolderId: true, _count: { select: { grants: true } } },
            })));
        expect(batchAdmission.access.size).toBe(teamArtifacts.length);
        expect([...batchAdmission.access.values()].every(access => access?.level === "edit")).toBe(true);

        const read = (actorAccountId: string, cursor: { updatedAt: Date; id: string } | null = null) =>
            listArtifactHeaderPageForCaller({ actorAccountId, sharedWithTeamId: team.id, limit: 3, cursor });
        const candidateIds = new Set<string>();
        const stopPage = observePrismaRequests(db, { after: ({ action }, result) => {
            if (action !== "queryRaw" || !Array.isArray(result)) return;
            for (const row of result) {
                if (row && typeof row === "object" && ("principalKind" in row || ("team" in row && "group" in row)) && "artifactId" in row
                    && typeof row.artifactId === "string") candidateIds.add(row.artifactId);
            }
        } });
        const first = await read(member.id).finally(stopPage);

        expect(first.items.map(item => item.id)).toEqual([groupWithDirectAdmin.id, groupOnly.id, teamArtifacts[1_049]!.id]);
        expect(first.items.map(item => item.sharedWithTeamScope)).toEqual(["group", "group", "team"]);
        const last = first.items.at(-1)!;
        const second = await read(member.id, { id: last.id, updatedAt: last.updatedAt });
        expect(second.items.map(item => item.id)).toEqual(teamArtifacts.slice(-4, -1).reverse().map(artifact => artifact.id));

        const adminPage = await read(admin.id);
        expect(adminPage.items.map(item => item.id)).toEqual([groupWithDirectAdmin.id, teamArtifacts[1_049]!.id, teamArtifacts[1_048]!.id]);
        expect((await read(outsider.id)).items).toEqual([]);

        const listInput = { actorAccountId: member.id, sharedWithTeamId: team.id, limit: 3, cursor: null } as const;
        const received = await listArtifactHeaderPageForCaller({ ...listInput, audience: "received" });
        expect(received.coverage).toEqual({ status: "partial", unclassifiedCount: 1, reason: "unclassified_legacy_rows" });
        const prompts = await listArtifactHeaderPageForCaller({ ...listInput, teamResourceKind: "prompts" });
        expect(prompts.items.map(item => item.id)).toEqual(teamArtifacts.slice(-3).reverse().map(artifact => artifact.id));

        const counted = await inReadSnapshot(tx => countTeamSharedArtifactsInTx(tx, {
            actorAccountId: member.id, sharedWithTeamId: team.id,
        }));
        expect(counted).toMatchObject({
            ok: true, counts: { projectDocuments: 0, prompts: 1_050, workflows: 0, reviews: 0, otherArtifacts: 2 },
        });

        let nonOwnerHeaderPointReads = 0;
        const stop = observePrismaRequests(db, { before: ({ model, action }) => {
            if (model === "Artifact" && action === "findFirst") nonOwnerHeaderPointReads += 1;
        } });
        try {
            const updated = await updateArtifactHintsBatch({
                actorUserId: member.id,
                items: teamArtifacts.slice(0, 4).map(artifact => ({
                    artifactId: artifact.id, expectedHeaderVersion: 1, kind: artifact.kind,
                })),
            });
            expect(updated).toMatchObject(teamArtifacts.slice(0, 4).map(() => ({ ok: true, didWrite: true })));
        } finally {
            stop();
        }
        expect.soft(nonOwnerHeaderPointReads).toBe(0);
        expect.soft(candidateIds.size).toBe(first.items.length);
    });

    it("opens a Team-owned Artifact that carries a deployment kind for its Team only", async () => {
        const [member, outsider] = await Promise.all([1, 2].map(() => db.account.create({ data: { encryptionMode: "plain" } })));
        const team = await db.team.create({ data: { name: "Deployment kind owners" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: member!.id, role: "member" } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), ownerTeamId: team.id, teamEncryptionMode: "plain",
            kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "Environment" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const read = (actorAccountId: string) => inReadSnapshot(tx => resolveArtifactAccessInTx(tx, { actorAccountId, artifactId: artifact.id }));

        expect(await read(member!.id)).toMatchObject({ owner: { kind: "team", teamId: team.id }, level: "view" });
        expect(await read(outsider!.id)).toBeNull();
    });

    it("names the Team's sign-in only to an active member it keeps from the Team's Artifact", async () => {
        const [member, suspended, guest, outsider] = await Promise.all([1, 2, 3, 4].map(() =>
            db.account.create({ data: { encryptionMode: "plain", publicKey: randomUUID() } })));
        const team = await db.team.create({ data: { name: "Signed in", authenticationPolicy: {
            v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }] } } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: member!.id, role: "member" },
            { teamId: team.id, accountId: suspended!.id, role: "member", status: "suspended" },
            { teamId: team.id, accountId: guest!.id, role: "guest" }] });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), ownerTeamId: team.id, teamEncryptionMode: "plain", kind: "workflow-definition.v1",
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "Handbook" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "Welcome" })), headerVersion: 1, bodyVersion: 1,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const read = async (actorAccountId: string, authenticationEvidence?: AuthTokenAuthenticationEvidenceV1[]) => {
            const authentication = createPresentUserSessionAccessAuthentication({ authenticationEvidence });
            const inBatch = (await readArtifactBatchForCaller({ actorAccountId, artifactIds: [artifact.id], authentication }))[0]!.read;
            const single = await readArtifactForCaller({ actorAccountId, artifactId: artifact.id, authentication });
            expect(single.ok ? { ok: true } : single).toEqual(inBatch.ok ? { ok: true } : inBatch);
            return inBatch;
        };

        expect(await read(member!.id)).toEqual({ ok: false, error: "artifact_not_found", signInTeamId: team.id });
        expect(await read(member!.id, [{ kind: "home_method", methodId: "key_challenge" }])).toMatchObject({ ok: true, artifact: { id: artifact.id } });
        for (const other of [suspended!, guest!, outsider!]) expect(await read(other.id)).toEqual({ ok: false, error: "artifact_not_found" });
    });

    it.each(["team", "group", "folder"] as const)("asks for the Team's sign-in on a person's Doc shared with that %s", async (sharedWith) => {
        const [owner, member] = await Promise.all([1, 2].map(() =>
            db.account.create({ data: { encryptionMode: "plain", publicKey: randomUUID() } })));
        const team = await db.team.create({ data: { name: "Signed in", authenticationPolicy: {
            v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }] } } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member!.id, role: "member" } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: "Developers" } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });
        const folder = await db.artifactSharedFolder.create({ data: { accountId: owner!.id, name: "Handbooks" } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner!.id,
            ...(sharedWith === "folder" ? { sharedFolderId: folder.id, kind: encodeArtifactKindV1({ kind: "prompt", kindHint: null }) } : {}),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "Handbook", kind: "markdown" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "Welcome" })), headerVersion: 1, bodyVersion: 1,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const principal = sharedWith === "group" ? { principalKind: "group", teamGroupId: group.id } as const
            : { principalKind: "team", teamId: team.id } as const;
        if (sharedWith === "folder") await db.artifactSharedFolderGrant.create({ data: { folderId: folder.id, accessLevel: "view", createdByAccountId: owner!.id, ...principal } });
        else await db.artifactGrant.create({ data: { artifactId: artifact.id, accessLevel: "view", createdByAccountId: owner!.id, ...principal } });
        const signedIn: AuthTokenAuthenticationEvidenceV1[] = [{ kind: "home_method", methodId: "key_challenge" }];
        const read = (actorAccountId: string, authenticationEvidence?: AuthTokenAuthenticationEvidenceV1[]) => readArtifactForCaller({ actorAccountId,
            artifactId: artifact.id, authentication: createPresentUserSessionAccessAuthentication({ authenticationEvidence }) });
        const accessible = async (authenticationEvidence?: AuthTokenAuthenticationEvidenceV1[]) => [...await inReadSnapshot(tx => readAccessibleArtifactIdsInTx(tx, {
            actorAccountId: member!.id, artifactIds: [artifact.id], authentication: createPresentUserSessionAccessAuthentication({ authenticationEvidence }) }))];

        expect(await read(member!.id, signedIn)).toMatchObject({ ok: true });
        expect(await accessible(signedIn)).toEqual([artifact.id]);
        // Their own computer holds the sign-in it was connected with, and no person is present.
        const computer = (authenticationEvidence?: AuthTokenAuthenticationEvidenceV1[]) => readArtifactForCaller({ actorAccountId: member!.id,
            artifactId: artifact.id, authentication: { env: process.env, authority: "account_automation", authenticationEvidence } });
        expect(await computer(signedIn)).toMatchObject({ ok: true });
        expect(await computer()).toMatchObject({ ok: false, signInTeamId: team.id });
        expect(await read(member!.id)).toEqual({ ok: false, error: "artifact_not_found", signInTeamId: team.id });
        expect(await accessible()).toEqual([]);
        // Its owner, and whoever is reached in the background, need no sign-in.
        expect(await read(owner!.id)).toMatchObject({ ok: true });
        expect(await inReadSnapshot(tx => resolveArtifactAudiencesInTx(tx, [artifact.id]))).toEqual(new Map([[artifact.id, [member!.id, owner!.id].sort()]]));
        expect(await inReadSnapshot(tx => resolveArtifactAccessInTx(tx, { actorAccountId: member!.id, artifactId: artifact.id }))).toMatchObject({ level: "view" });

        // A share of their own, or another Team's, opens it without this Team's sign-in.
        const other = await db.team.create({ data: { name: "Open" } });
        await db.teamMembership.create({ data: { teamId: other.id, accountId: member!.id, role: "member" } });
        for (const way of [{ principalKind: "account", accountId: member!.id }, { principalKind: "team", teamId: other.id }] as const) {
            const grant = await db.artifactGrant.create({ data: { artifactId: artifact.id, accessLevel: "view", createdByAccountId: owner!.id, ...way } });
            expect(await read(member!.id)).toMatchObject({ ok: true });
            await db.artifactGrant.delete({ where: { id: grant.id } });
        }
    });

    it("tells a caller which of their own Teams reach a Team's Workflow, never a guest's Team or another share", async () => {
        const [member, guest, neighbour, neighbourGuest] = await Promise.all([1, 2, 3, 4].map(() =>
            db.account.create({ data: { encryptionMode: "plain" } })));
        const [owners, neighbours, strangers] = await Promise.all(["Workflow owners", "Neighbours", "Strangers"].map(name =>
            db.team.create({ data: { name } })));
        await db.teamMembership.createMany({ data: [{ teamId: owners!.id, accountId: member!.id, role: "member" },
            { teamId: owners!.id, accountId: guest!.id, role: "guest" },
            { teamId: neighbours!.id, accountId: neighbour!.id, role: "member" },
            { teamId: neighbours!.id, accountId: neighbourGuest!.id, role: "guest" }] });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), ownerTeamId: owners!.id, teamEncryptionMode: "plain",
            kind: "workflow-definition.v1",
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "Grade apples" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        await db.artifactGrant.createMany({ data: [
            ...[guest!, neighbourGuest!].map(account => ({ artifactId: artifact.id, principalKind: "account" as const, accountId: account.id,
                accessLevel: "edit" as const, createdByAccountId: member!.id })),
            ...[neighbours!, strangers!].map(team => ({ artifactId: artifact.id, principalKind: "team" as const, teamId: team.id,
                accessLevel: "view" as const, createdByAccountId: member!.id }))] });
        const read = (actorAccountId: string) => inReadSnapshot(tx => listArtifactAccessGrantsInTx(tx, { actorAccountId, artifactId: artifact.id }));

        expect(await read(member!.id)).toMatchObject({ ok: true, value: { memberTeamIds: [owners!.id], grants: [] } });
        expect(await read(neighbour!.id)).toMatchObject({ ok: true, value: { memberTeamIds: [neighbours!.id], grants: [] } });
        for (const outsider of [guest!, neighbourGuest!]) {
            const seen = await read(outsider.id);
            expect(seen).toMatchObject({ ok: true, value: { owner: { kind: "team", teamId: owners!.id }, access: "edit" } });
            expect(seen).not.toHaveProperty("value.memberTeamIds");
        }
    });
});

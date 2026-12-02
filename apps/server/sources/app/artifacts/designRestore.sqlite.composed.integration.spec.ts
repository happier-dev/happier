import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as privacyKit from "privacy-kit";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from "@happier-dev/protocol";
import { AUTHORITY_CEILING_HEADER_V1 } from "@happier-dev/protocol/actions/invocationAuthority";
import { DesignWorkV1Schema, restoreDesignWork } from "../../../../../packages/plugins/design/src/artifacts/designWorkV1";
import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { readArtifactForCaller } from "./artifactAccessService";
import { listArtifactBodyRevisions } from "./artifactRevisionService";
import { createArtifact, updateArtifact } from "./artifactWriteService";

const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));

describe("Shared Design revision restore", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-design-restore-", initAuth: true, initEncrypt: true, initFiles: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it("admits a present person's revision-aware Team DesignWork restore and refuses automation", async () => {
        const first = DesignWorkV1Schema.parse({
            v: 1, kind: "design_work.v1", roots: ["desktop"], viewports: [], themeModes: [], assets: [],
            nodes: { desktop: { kind: "frame", title: "Desktop", children: [] } },
            frames: { desktop: { frameId: "desktop", frameRevision: 1, styles: {}, stylesheet: "",
                layerTree: { roots: ["label"], nodes: { label: { kind: "text", text: "Original" } } } } },
        });
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Design Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const work = { artifactId: crypto.randomUUID(), actorUserId: owner.id };
        expect(await createArtifact({
            ...work, header: bytes({ kind: "design_work.v1", title: "Design" }),
            body: bytes({ body: JSON.stringify(first) }), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        await db.artifactGrant.create({ data: {
            artifactId: work.artifactId, principalKind: "team", teamId: team.id, accessLevel: "edit", createdByAccountId: owner.id,
        } });
        const latest = DesignWorkV1Schema.parse({ ...first, frames: { desktop: {
            ...first.frames.desktop, frameRevision: 2,
            layerTree: { roots: ["label"], nodes: { label: { kind: "text", text: "Changed" } } },
        } } });
        expect(await updateArtifact({ ...work, authentication: createPresentUserSessionAccessAuthentication(),
            body: { expectedVersion: 1, bytes: bytes({ body: JSON.stringify(latest) }) },
        })).toMatchObject({ ok: true, didWrite: true, body: { version: 2 } });

        const target = { actorAccountId: work.actorUserId, artifactId: work.artifactId };
        const history = await listArtifactBodyRevisions({ ...target, bodyVersion: 1 });
        if (!history.ok || !history.revisions[0]) throw new Error("Expected retained DesignWork");
        const selected = decodePlainArtifactStoredContent(privacyKit.encodeBase64(history.revisions[0].body));
        if (!selected || typeof selected !== "object" || !("body" in selected) || typeof selected.body !== "string") {
            throw new Error("Expected an inline DesignWork body");
        }
        const prepared = restoreDesignWork(latest, DesignWorkV1Schema.parse(JSON.parse(selected.body)), 3);
        const header = encodePlainArtifactStoredContent({ kind: "design_work.v1", title: "Restored design" });
        const body = encodePlainArtifactStoredContent({ body: JSON.stringify(prepared) });
        const token = await auth.createToken(work.actorUserId, undefined, {
            signIn: { none: "readiness" }, kind: "account", authority: "present_user",
        });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const rawRestore = await app.inject({
                method: "POST", url: `/v1/artifacts/${work.artifactId}/revisions/1/restore`,
                headers: { authorization: `Bearer ${token}` },
                payload: { header, expectedHeaderVersion: 1, expectedBodyVersion: 2 },
            });
            expect(rawRestore.statusCode, rawRestore.body).toBe(400);

            const restore = (authority: "present_user" | "account_automation") => app.inject({
                method: "POST", url: `/v1/artifacts/${work.artifactId}`,
                headers: { authorization: `Bearer ${token}`, [AUTHORITY_CEILING_HEADER_V1]: authority },
                payload: { header, body, expectedHeaderVersion: 1, expectedBodyVersion: 2 },
            });
            const automation = await restore("account_automation");
            expect(automation.statusCode, automation.body).toBe(403);
            expect(automation.json()).toEqual({ error: "artifact_access_forbidden" });

            const person = await restore("present_user");
            expect(person.statusCode, person.body).toBe(200);
            expect(person.json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 3 });
        }, { authentication: "real" });
        const restored = await readArtifactForCaller(target);
        if (!restored.ok) throw new Error(restored.error);
        expect(restored.artifact).toMatchObject({ headerVersion: 2, bodyVersion: 3 });
        expect(privacyKit.encodeBase64(restored.artifact.body)).toBe(body);
        expect(prepared.frames.desktop).toMatchObject({
            frameRevision: 3, layerTree: { nodes: { label: { text: "Original" } } },
        });
    });
});

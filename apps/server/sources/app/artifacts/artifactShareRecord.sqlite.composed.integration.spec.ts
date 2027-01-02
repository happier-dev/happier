import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createActionExecutor, type ActionExecutorDeps } from "@happier-dev/protocol/actions/actionExecutor";
import type { ActionId } from "@happier-dev/protocol/actions/actionIds";
import { openEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { deriveArtifactStoredKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import { deriveDiscussionIdV1 } from "@happier-dev/protocol/discussions/sealedIdentityV1";
import { projectSourceShareIdV1 } from "@happier-dev/protocol/artifacts/artifactProjectSourceV1";
import { buildItemSharesKvKeyV1 } from "@happier-dev/protocol/teams/itemShareRecordV1";

import { readArtifactAccountEncryptionMigrationInventoryInTx } from "./artifactAccountEncryptionMigrationInventory";
import { mutateArtifactSharedFolderGrantInTx } from "./artifactSharedFolderService";
import { registerDiscussionRoutes } from "@/app/api/routes/discussions/registerDiscussionRoutes";
import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { taskRoutes } from "@/app/api/routes/todos/taskRoutes";
import { kvRoutes } from "@/app/api/routes/kv/kvRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";

type Credentials = Readonly<{ token: string; encryption: Readonly<{ type: "dataKey"; machineKey: Uint8Array; publicKey: Uint8Array; contentRoot: Uint8Array }> }>;
type Cli = Readonly<{
    createCliActionDeps(input: Readonly<Record<string, unknown>>): Partial<ActionExecutorDeps>;
    createAccountServerActionDeps(input: Readonly<Record<string, unknown>>): Partial<ActionExecutorDeps>;
    createUnavailableActionTransportDeps(): ActionExecutorDeps;
    createCredentialedAccountArtifactStore(credentials: Credentials, options: Readonly<{ serverIdentityId: string }>): Readonly<{
        create(input: Readonly<{ header: Record<string, unknown>; body: string }>): Promise<Readonly<{ artifactId: string }>> }>;
    runWithServerHttpBaseUrl<T>(url: string, run: () => Promise<T>): Promise<T>;
    openResourceDataKeyEnvelope(input: Readonly<{ credentials: Credentials; dataEncryptionKey: string; purpose: "artifact" }>): Promise<Uint8Array | null>;
    encryptWithDataKey(value: unknown, dataKey: Uint8Array): Uint8Array;
    decryptWithDataKey(value: Uint8Array, dataKey: Uint8Array): unknown;
}>;
// Crosses workspace source roots only at runtime, so the server typecheck stays local.
const load = async (specifier: string): Promise<object> => await import(specifier) as object;
const loadCli = async () => Object.assign({}, ...await Promise.all(["session/actions/createCliActionDeps", "testkit/actionTransportDeps",
    "api/accountServerActionDeps", "api/artifacts/accountArtifactStore", "api/client/serverHttpBaseUrl", "api/encryption/resourceDataKey", "api/encryption.ts"].map(path => load(`../../../../cli/src/${path}`)))) as Cli;

describe("the record of a shared Artifact (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "artifact-share-record-", initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional", HAPPIER_FEATURE_TEAMS__ENABLED: "1" } });
    }, 180_000);
    afterAll(async () => harness.close());

    it("lets the owner's computer name an item, record its share and its placement while it carries them out, and gives keys to those people only", async () => {
        const secret = tweetnacl.randomBytes(32);
        const { secretKey: machineKey, publicKey } = tweetnacl.box.keyPair();
        const { id: ownerId } = await db.account.create({ data: { encryptionMode: "e2ee",
            ...createSignedAccountContentBinding(publicKey, tweetnacl.sign.keyPair.fromSeed(secret)) } });
        await enrollE2eeFixtureAccount(ownerId, secret);
        const [chosen, inFolder, unchosen, above, throughAbove] = [await createRotatedE2eeAccount(), await createRotatedE2eeAccount(), await createRotatedE2eeAccount(),
            await createRotatedE2eeAccount(), await createRotatedE2eeAccount()];
        for (const { accountId } of [chosen, inFolder, unchosen, above, throughAbove])
            await db.userRelationship.create({ data: { fromUserId: ownerId, toUserId: accountId, status: "friend" } });
        const signingKey = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: ownerId, metadata: "encrypted-test-metadata",
            active: true, installationId, installationMlDsa65PublicKey: new Uint8Array(signingKey.publicKey) } });
        const token = await auth.createToken(ownerId, undefined, { kind: "account", authority: "present_user", signIn: { none: "readiness" } });
        const app = createAuthenticatedTestApp({ authentication: "real" });
        const kvRequests: string[] = [];
        app.addHook("onResponse", async (request, reply) => {
            if (request.url.startsWith("/v1/kv")) kvRequests.push(`${request.method}:${reply.statusCode}:${request.externalActionExecutionAuthorized === true}`);
        });
        registerAccountEncryptionRoutes(app);
        artifactsRoutes(app);
        kvRoutes(app);
        taskRoutes(app);
        registerDiscussionRoutes(app);
        // The CLI reads the Home's id here before it checks a Task recipient.
        featuresRoutes(app);
        const serverHttpBaseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
        try {
            const cli = await loadCli();
            const serverIdentityId = await getOrCreateServerIdentityId(process.env);
            const credentials: Credentials = { token, encryption: { type: "dataKey", machineKey, publicKey, contentRoot: deriveAccountContentRootV2(secret) } };
            const home = { token, credentials, serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl,
                externalActionMachineRequestPrivateKey: signingKey.secretKey, externalActionMachineInstallationId: installationId };
            const deps = { ...cli.createUnavailableActionTransportDeps(), ...cli.createAccountServerActionDeps(home),
                ...cli.createCliActionDeps({ ...home, sessionId: "cli-global", mode: "e2ee", ctx: null, runtimeActionMachineId: machine.id }) };
            const readHeader = async (id: string) => {
                const { header, dataEncryptionKey } = await db.artifact.findUniqueOrThrow({ where: { id }, select: { header: true, dataEncryptionKey: true } });
                const dataKey = await cli.openResourceDataKeyEnvelope({ credentials, dataEncryptionKey: Buffer.from(dataEncryptionKey).toString("base64"), purpose: "artifact" });
                if (!dataKey) throw new Error("Expected the owner's own key");
                return { dataKey, header: cli.decryptWithDataKey(new Uint8Array(header), dataKey) as Record<string, unknown> };
            };
            /** An item whose header an earlier version wrote, so it doesn't say which item it belongs to. */
            const createUnnamed = async (title: string) => {
                const { artifactId: id } = await cli.runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
                    cli.createCredentialedAccountArtifactStore(credentials, { serverIdentityId }).create({ header: { kind: "markdown", title }, body: title }));
                const { header: { sealedFor: _name, ...header }, dataKey } = await readHeader(id);
                // A folder passes its people on only to items whose kind the Home knows.
                await db.artifact.update({ where: { id }, data: { kind: deriveArtifactStoredKindV1({ kind: "markdown" }), header: new Uint8Array(cli.encryptWithDataKey(header, dataKey)) } });
                return id;
            };
            const artifactId = await createUnnamed("Plan");
            const placedOnly = await createUnnamed("Draft");
            // The owner can't see this folder, but its people come along with everything placed below it.
            const parent = await db.artifactSharedFolder.create({ data: { accountId: above.accountId, name: "Company" } });
            await db.artifactSharedFolderGrant.create({ data: { folderId: parent.id, principalKind: "account", accountId: throughAbove.accountId, accessLevel: "view", createdByAccountId: above.accountId } });
            const folder = await db.artifactSharedFolder.create({ data: { accountId: ownerId, name: "Plans", parentId: parent.id } });
            await db.artifactSharedFolderGrant.create({ data: { folderId: folder.id, principalKind: "account", accountId: inFolder.accountId, accessLevel: "view", createdByAccountId: ownerId } });
            // The Home alone says that this person may read the item. The owner never chose them.
            await db.artifactGrant.create({ data: { artifactId, principalKind: "account", accountId: unchosen.accountId, accessLevel: "view", createdByAccountId: ownerId } });

            const press = async (actionId: ActionId, input: object, surface: "agent" | "cli" = "agent") => {
                const target = { kind: "machine" as const, machineId: machine.id };
                const requestId = crypto.randomUUID();
                const owner = await db.account.findUniqueOrThrow({ where: { id: ownerId } });
                const root = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId, accountId: ownerId,
                    authentication: { kind: "account", tokenEpoch: owner.tokenEpoch }, actionId, machineId: machine.id, target, requestId,
                    // As the Home's own route does it: the proof names the one Discussion it is for.
                    ...("discussionId" in input && typeof input.discussionId === "string" ? { discussionId: input.discussionId } : {}),
                    requestEnvelopeDigest: "a".repeat(43) }, { input });
                return await createActionExecutor(deps).execute(actionId, input, { surface, bypassApprovals: true, actionRequestId: requestId,
                    serverId: serverIdentityId, serverIdentityId, externalActionTarget: target, externalActionContinuation: true, externalActionExecutionAuthorization: root });
            };
            const shared = await press("artifact.access.grants.set", { artifactId, principal: { kind: "account", accountId: chosen.accountId }, accessLevel: "view" });
            expect(shared, JSON.stringify({ shared, kvRequests })).toMatchObject({ ok: true });
            expect((await readHeader(artifactId)).header).toMatchObject({ title: "Plan", sealedFor: { artifactId, ownerAccountId: ownerId } });
            const preview = await press("artifact.folders.shared.placement.preview", { artifactId, folderId: folder.id });
            const gained = [inFolder, above, throughAbove].map(person => person.accountId).sort();
            expect(preview, JSON.stringify(preview)).toMatchObject({ ok: true, result: { accessGained: gained.map(accountId => ({ accountId })) } });
            const placed = await press("artifact.folders.shared.placement.set", { artifactId, folderId: folder.id });
            expect(placed, JSON.stringify({ placed, kvRequests })).toMatchObject({ ok: true, result: { accessGained: gained.map(accountId => ({ accountId })), keyPreparation: { preparedPairs: 3, failedArtifactIds: [] } } });
            const second = await press("artifact.folders.shared.placement.set", { artifactId: placedOnly, folderId: folder.id });
            expect(second, JSON.stringify(second)).toMatchObject({ ok: true, result: { keyPreparation: { preparedPairs: 3, failedArtifactIds: [] } } });
            expect((await readHeader(placedOnly)).header).toMatchObject({ title: "Draft", sealedFor: { artifactId: placedOnly, ownerAccountId: ownerId } });
            expect((await db.artifactKeyEnvelope.findMany({ where: { artifactId: placedOnly } })).map(key => key.recipientAccountId).sort()).toEqual(gained);
            // A folder made inside another one is recorded with its parent, so sharing the parent later reaches what lies in it.
            const inner = await press("artifact.folders.shared.create", { name: "Inside", parentId: folder.id });
            const innerFolder = await db.artifactSharedFolder.findFirstOrThrow({ where: { name: "Inside", parentId: folder.id } });
            expect(inner, JSON.stringify(inner)).toMatchObject({ ok: true, result: { id: innerFolder.id } });
            const innerItem = await createUnnamed("Inner");
            expect(await press("artifact.folders.shared.placement.set", { artifactId: innerItem, folderId: innerFolder.id })).toMatchObject({ ok: true });
            expect(await press("artifact.folders.shared.grants.set", { folderId: folder.id, principal: { kind: "account", accountId: chosen.accountId }, accessLevel: "view" })).toMatchObject({ ok: true });
            expect((await db.artifactKeyEnvelope.findMany({ where: { artifactId: innerItem } })).map(key => key.recipientAccountId).sort()).toEqual([chosen.accountId, ...gained].sort());

            // An admin of the owner's folder shares it with somebody else. The owner learns that this person waits, and lets them in.
            const team = await db.artifactSharedFolder.create({ data: { accountId: ownerId, name: "Together" } });
            expect(await press("artifact.folders.shared.grants.set", { folderId: team.id, principal: { kind: "account", accountId: chosen.accountId }, accessLevel: "admin" })).toMatchObject({ ok: true });
            await db.userRelationship.create({ data: { fromUserId: chosen.accountId, toUserId: unchosen.accountId, status: "friend" } });
            expect(await inTx(tx => mutateArtifactSharedFolderGrantInTx(tx, { actorAccountId: chosen.accountId, folderId: team.id,
                principal: { kind: "account", accountId: unchosen.accountId }, accessLevel: "view" }))).toMatchObject({ ok: true });
            const joint = await createUnnamed("Joint");
            const people = { accessGained: [{ accountId: chosen.accountId }], accessWaiting: [{ accountId: unchosen.accountId }] };
            for (const step of ["preview", "set"] as const) {
                const result = await press(`artifact.folders.shared.placement.${step}`, { artifactId: joint, folderId: team.id });
                expect(result, JSON.stringify({ result, kvRequests })).toMatchObject({ ok: true, result: people });
            }
            const jointKeys = async () => await db.artifactKeyEnvelope.findMany({ where: { artifactId: joint } });
            expect((await jointKeys()).map(key => key.recipientAccountId)).toEqual([chosen.accountId]);
            expect(await press("artifact.access.grants.set", { artifactId: joint, principal: { kind: "account", accountId: unchosen.accountId }, accessLevel: "view" })).toMatchObject({ ok: true });
            const opened = (await jointKeys()).find(key => key.recipientAccountId === unchosen.accountId)!.encryptedDataKey;
            expect(openEncryptedDataKeyEnvelopeV1({ envelope: new Uint8Array(opened), recipient: unchosen.currentRecipient, purpose: "artifact", kem: await loadXWingDraft11() }))
                .toEqual((await readHeader(joint)).dataKey);
            // Moving a folder there: somebody who opens its Document through the Document's own share waits for nothing.
            for (const sharedItself of [true, false]) {
                const moving = await db.artifactSharedFolder.create({ data: { accountId: ownerId, name: "Moving" } });
                const nested = await createUnnamed("Nested");
                expect(await press("artifact.folders.shared.placement.set", { artifactId: nested, folderId: moving.id })).toMatchObject({ ok: true });
                if (sharedItself) expect(await press("artifact.access.grants.set", { artifactId: nested,
                    principal: { kind: "account", accountId: unchosen.accountId }, accessLevel: "view" })).toMatchObject({ ok: true });
                const moved = await press("artifact.folders.shared.reparent", { folderId: moving.id, parentId: team.id });
                expect(moved, JSON.stringify({ moved, kvRequests })).toMatchObject({ ok: true, result: { accessGained: people.accessGained } });
                expect((moved as { result: { accessWaiting?: unknown } }).result.accessWaiting).toEqual(sharedItself ? undefined
                    : [expect.objectContaining({ accountId: unchosen.accountId })]);
                expect((await db.artifactKeyEnvelope.findMany({ where: { artifactId: nested } })).map(key => key.recipientAccountId).sort())
                    .toEqual([chosen.accountId, ...(sharedItself ? [unchosen.accountId] : [])].sort());
            }
            expect(kvRequests.every(entry => entry.endsWith(":true"))).toBe(true);

            // The same press step for a Task: the Home alone lists one person, the owner chooses another.
            const scope = { serverId: serverIdentityId, accountId: ownerId };
            const task = async (actionId: ActionId, input: object) => await createActionExecutor(deps).execute(actionId, input,
                { surface: "agent", bypassApprovals: true, serverId: serverIdentityId, serverIdentityId });
            const made = await task("tasks.internal.create", { fields: { title: "Water the plants" } });
            const { todo } = (made as { result?: { todo?: { id: string } } }).result ?? {};
            if (!todo) throw new Error(JSON.stringify({ made, kvRequests }));
            const taskShare = { scope, taskId: todo.id, accessLevel: "view" };
            const recordWrites = () => db.userKVStore.findFirst({ where: { accountId: ownerId, key: buildItemSharesKvKeyV1("task") }, select: { version: true } });
            const chosenPrincipal = { kind: "account", accountId: chosen.accountId };
            const toChosen = await task("tasks.internal.share", { ...taskShare, principal: chosenPrincipal });
            const shareAgain = await task("tasks.internal.share", { ...taskShare, principal: chosenPrincipal });
            expect(toChosen, JSON.stringify({ toChosen, kvRequests })).toMatchObject({ ok: true, result: { status: "applied", changed: true } });
            expect(shareAgain).toMatchObject({ ok: true, result: { status: "applied", changed: false } });
            const taskRow = await db.userKVStore.findFirstOrThrow({ where: { accountId: ownerId, key: `todo.${todo.id}` } });
            await db.taskGrant.create({ data: { taskId: taskRow.id, principalKind: "account", accountId: unchosen.accountId, accessLevel: "view", createdByAccountId: ownerId } });
            const taskReaders = async () => (await db.taskKeyEnvelope.findMany({ where: { taskId: taskRow.id } })).map(key => key.recipientAccountId).sort();
            const written = await recordWrites();
            expect(written).not.toBeNull();
            expect(await task("tasks.internal.prepare", { scope, taskId: todo.id })).toMatchObject({ ok: true, result: { status: "prepared", appliedRecipientAccountIds: [] } });
            expect(await taskReaders()).toEqual([ownerId, chosen.accountId].sort());
            expect(await recordWrites()).toEqual(written);
            const unshare = { scope, taskId: todo.id, principal: chosenPrincipal };
            const revoked = await task("tasks.internal.unshare", unshare);
            const revokeAgain = await task("tasks.internal.unshare", unshare);
            expect(revoked).toMatchObject({ ok: true, result: { status: "access", changed: true } });
            expect(revokeAgain).toMatchObject({ ok: true, result: { status: "access", changed: false } });
            expect(await task("tasks.internal.share", { ...taskShare, principal: { kind: "account", accountId: unchosen.accountId } })).toMatchObject({ ok: true, result: { status: "applied" } });
            expect(await taskReaders()).toEqual([ownerId, chosen.accountId, unchosen.accountId].sort());

            // And for a Discussion, whose id the device derives before the Home makes it.
            const talk = await press("discussion.create", { creationLocalId: "talk", title: "Release", participants: [{ kind: "account", accountId: chosen.accountId }],
                firstMessage: { localId: "first", content: { v: 1, parts: [{ t: "text", text: "Ready?" }] } } }, "cli");
            const discussionId = deriveDiscussionIdV1({ createdByAccountId: ownerId, creationLocalId: "talk" })!;
            expect(talk, JSON.stringify({ talk, kvRequests })).toMatchObject({ ok: true, result: { discussion: { id: discussionId, title: "Release" } } });
            const discussionReaders = async () => (await db.discussionKeyEnvelope.findMany({ where: { discussionId } })).map(key => key.recipientAccountId).sort();
            expect(await discussionReaders()).toEqual([chosen.accountId]);
            await db.discussionGrant.create({ data: { discussionId, principalKind: "account", accountId: unchosen.accountId, accessLevel: "view", createdByAccountId: ownerId } });
            expect(await press("discussion.get", { discussionId })).toMatchObject({ ok: true, result: { discussion: { title: "Release", recipientKeyPreparationRequired: true } } });
            const alsoInvited = await press("discussion.invite", { discussionId, participant: { kind: "account", accountId: inFolder.accountId } });
            expect(alsoInvited, JSON.stringify({ alsoInvited, kvRequests })).toMatchObject({ ok: true });
            expect(await discussionReaders()).toEqual([chosen.accountId, inFolder.accountId].sort());
            expect(await press("discussion.access.grants.set", { discussionId, principal: { kind: "account", accountId: unchosen.accountId }, accessLevel: "view" })).toMatchObject({ ok: true });
            expect(await discussionReaders()).toEqual([chosen.accountId, inFolder.accountId, unchosen.accountId].sort());

            const row = await db.userKVStore.findFirstOrThrow({ where: { accountId: ownerId, key: buildItemSharesKvKeyV1("artifact") } });
            for (const id of [chosen.accountId, inFolder.accountId, folder.id]) expect(Buffer.from(row.value!).toString("utf8")).not.toContain(id);
            const keys = await db.artifactKeyEnvelope.findMany({ where: { artifactId } });
            expect(keys.map(key => key.recipientAccountId).sort()).toEqual([chosen.accountId, ...gained].sort());
            for (const person of [chosen, inFolder, throughAbove]) {
                const envelope = keys.find(key => key.recipientAccountId === person.accountId)!.encryptedDataKey;
                expect(openEncryptedDataKeyEnvelopeV1({ envelope: new Uint8Array(envelope), recipient: person.currentRecipient, purpose: "artifact", kem: await loadXWingDraft11() })).toHaveLength(32);
            }
        } finally {
            await app.close();
        }
    }, 120_000);

    it("lets whoever can open a Document read its comments, also those from before they joined, and nobody else", async () => {
        const app = createAuthenticatedTestApp({ authentication: "real" });
        registerAccountEncryptionRoutes(app);
        artifactsRoutes(app);
        kvRoutes(app);
        registerDiscussionRoutes(app);
        featuresRoutes(app);
        const serverHttpBaseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
        try {
            const cli = await loadCli();
            const serverIdentityId = await getOrCreateServerIdentityId(process.env);
            const person = async () => {
                const secret = tweetnacl.randomBytes(32);
                const { secretKey: machineKey, publicKey } = tweetnacl.box.keyPair();
                const { id } = await db.account.create({ data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding(publicKey, tweetnacl.sign.keyPair.fromSeed(secret)) } });
                await enrollE2eeFixtureAccount(id, secret);
                const token = await auth.createToken(id, undefined, { kind: "account", authority: "present_user", signIn: { none: "readiness" } });
                const credentials: Credentials = { token, encryption: { type: "dataKey", machineKey, publicKey, contentRoot: deriveAccountContentRootV2(secret) } };
                const home = { token, credentials, serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl };
                const deps = { ...cli.createUnavailableActionTransportDeps(), ...cli.createAccountServerActionDeps(home),
                    ...cli.createCliActionDeps({ ...home, sessionId: "cli-global", mode: "e2ee", ctx: null }) };
                const attempt = (actionId: ActionId, input: object) =>
                    createActionExecutor(deps).execute(actionId, input, { surface: "cli", bypassApprovals: true, serverId: serverIdentityId, serverIdentityId });
                const run = async (actionId: ActionId, input: object) => {
                    const result = await attempt(actionId, input);
                    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
                    return (result as { result: unknown }).result;
                };
                const write = async (title: string) => (await cli.runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
                    cli.createCredentialedAccountArtifactStore(credentials, { serverIdentityId }).create({ header: { kind: "markdown", title }, body: title }))).artifactId;
                return { id, attempt, run, write };
            };
            const [owner, commenter, late, added] = [await person(), await person(), await person(), await person()];
            const [reader, named] = [await createRotatedE2eeAccount(), await createRotatedE2eeAccount()];
            for (const [fromUserId, toUserId] of [[owner.id, commenter.id], [owner.id, reader.accountId], [owner.id, late.id], [commenter.id, named.accountId], [commenter.id, reader.accountId], [commenter.id, owner.id]] as const)
                await db.userRelationship.create({ data: { fromUserId, toUserId, status: "friend" } });
            const grant = (artifactId: string, accountId: string, createdByAccountId: string) =>
                db.artifactGrant.create({ data: { artifactId, principalKind: "account", accountId, accessLevel: "view", createdByAccountId } });
            const said = (text: string) => ({ incomplete: false, messages: [{ content: { content: { parts: [{ t: "text", text }] } } }] });
            const unreadable = { ok: false, errorCode: "encryption_material_unavailable" };
            const readers = async (discussionId: string) => (await db.discussionKeyEnvelope.findMany({ where: { discussionId } })).map(key => key.recipientAccountId).sort();
            const comment = async (by: typeof owner, artifactId: string, localId: string, participants?: readonly object[]) => {
                const result = await by.run("doc.comment.reply", { localId, content: { v: 1, parts: [{ t: "text", text: "Clearer?" }] }, ...(participants ? { participants } : {}),
                    target: { ref: { kind: "doc", artifactId }, revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 4 }, quote: "Plan" } });
                return (result as { message: { discussionId: string } }).message.discussionId;
            };

            const plan = await owner.write("Plan");
            const share = (accountId: string) => owner.run("artifact.access.grants.set", { artifactId: plan, principal: { kind: "account", accountId }, accessLevel: "view" });
            await share(commenter.id);
            await share(reader.accountId);
            await grant(plan, added.id, owner.id);
            // Only the commenter and the Document's owner get an envelope. Every other reader has the Document's key.
            const thread = await comment(commenter, plan, "first");
            expect(await readers(thread)).toEqual([owner.id]);
            const own = await comment(owner, plan, "own");
            // A Discussion about a passage is a comment on that Document, also when its request names no anchor.
            const plainDoc = { ref: { kind: "doc", artifactId: plan, serverId: serverIdentityId }, revision: { headerVersion: 1, bodyVersion: 1 } };
            const { discussion: { id: quoting } } = await commenter.run("discussion.create", { creationLocalId: "quoting", title: "A passage", firstMessage: { localId: "passage",
                content: { kind: "doc_passage_comment", passage: { ...plainDoc, range: { start: 0, end: 4 }, quote: "Plan" }, content: { v: 1, parts: [{ t: "text", text: "Clearer?" }] } },
                replyTarget: { kind: "doc_passage", doc: plainDoc } } }) as { discussion: { id: string } };
            expect(await readers(quoting)).toEqual([owner.id]);
            expect(await readers(own)).toEqual([]);
            // Somebody who joins later reads both threads, and nobody had to open anything in between.
            await share(late.id);
            for (const by of [commenter, late]) expect(await by.run("discussion.read", { discussionId: own })).toMatchObject(said("Clearer?"));
            for (const discussionId of [thread, quoting]) expect(await late.run("discussion.read", { discussionId })).toMatchObject(said("Clearer?"));
            expect(await late.run("discussion.get", { discussionId: thread })).toMatchObject({ discussion: { title: "Document comments" } });
            expect(await late.run("discussion.list", { anchorDocArtifactId: plan })).toMatchObject({ incomplete: false });
            await late.run("discussion.post", { discussionId: thread, localId: "answer", content: { v: 1, parts: [{ t: "text", text: "Yes" }] } });
            expect(await owner.run("discussion.read", { discussionId: thread })).toMatchObject({ incomplete: false });
            expect([await readers(thread), await readers(own)]).toEqual([[owner.id], []]);
            // A reader whom the Home alone added can't open the Document, and so not its comments.
            expect(await added.attempt("discussion.read", { discussionId: own })).toMatchObject(unreadable);
            // Somebody who can't read the Document comes in by the thread's own press step, and stays in the commenter's record.
            await commenter.run("discussion.invite", { discussionId: thread, participant: { kind: "account", accountId: named.accountId } });
            expect(await readers(thread)).toEqual([owner.id, named.accountId].sort());
            await db.discussionKeyEnvelope.deleteMany({ where: { discussionId: thread, recipientAccountId: named.accountId } });
            await commenter.run("discussion.get", { discussionId: thread });
            expect(await readers(thread)).toEqual([owner.id, named.accountId].sort());

            // A private thread that the Home alone attaches to the Document stays with its people.
            const talk = await commenter.run("discussion.create", { creationLocalId: "talk", title: "Between us", participants: [{ kind: "account", accountId: owner.id }],
                firstMessage: { localId: "hello", content: { v: 1, parts: [{ t: "text", text: "Only you" }] } } });
            const { id: talkId } = (talk as { discussion: { id: string } }).discussion;
            const attached = await db.discussionMessage.findFirstOrThrow({ where: { discussionId: thread, seq: 1 } });
            const { anchorV1 } = await db.discussion.findUniqueOrThrow({ where: { id: thread } });
            await db.discussion.update({ where: { id: talkId }, data: { anchorV1: anchorV1!, anchorArtifactId: plan } });
            await db.discussionMessage.updateMany({ where: { discussionId: talkId }, data: { replyTargetV1: attached.replyTargetV1! } });
            const { artifactWrappedKey } = await db.discussion.findUniqueOrThrow({ where: { id: thread } });
            for (const key of [null, artifactWrappedKey!]) {
                await db.discussion.update({ where: { id: talkId }, data: { artifactWrappedKey: key } });
                expect(await late.attempt("discussion.read", { discussionId: talkId })).toMatchObject(unreadable);
            }
            expect(await readers(talkId)).toEqual([owner.id]);

            // Whoever loses the Document loses its comments, also while a copy of its key is still stored for them.
            await db.artifactGrant.deleteMany({ where: { artifactId: plan, accountId: late.id } });
            expect(await db.artifactKeyEnvelope.count({ where: { artifactId: plan, recipientAccountId: late.id } })).toBe(1);
            expect(await late.attempt("discussion.read", { discussionId: thread })).toMatchObject({ ok: false, errorCode: "discussion_not_found" });

            // Comments on a Plain Document are stored as it is, so everybody who can open it reads them without a key.
            const { id: plainOwner } = await db.account.create({ data: { encryptionMode: "plain" } });
            const plain = (value: object) => new Uint8Array(Buffer.from(encodePlainArtifactStoredContent(value), "base64"));
            const { id: open } = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: plainOwner, kind: deriveArtifactStoredKindV1({ kind: "markdown" }), headerVersion: 1, bodyVersion: 1,
                header: plain({ kind: "markdown", title: "Plan" }), body: plain({ body: "Plan" }), dataEncryptionKey: new Uint8Array(Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64")) } });
            for (const accountId of [commenter.id, reader.accountId, added.id]) await grant(open, accountId, plainOwner);
            const openThread = await comment(commenter, open, "plain", [{ kind: "account", accountId: reader.accountId }]);
            expect(await readers(openThread)).toEqual([]);
            expect(await added.run("discussion.read", { discussionId: openThread })).toMatchObject(said("Clearer?"));
        } finally {
            await app.close();
        }
    }, 120_000);

    it("gives the owner of a Plain Account what they share, for the record that starts when they turn encryption on", async () => {
        const [owner, reader, stranger] = [await db.account.create({ data: { encryptionMode: "plain" } }), await db.account.create({ data: {} }), await db.account.create({ data: {} })];
        const team = await db.team.create({ data: { name: "Team" } });
        const plain = (value: object) => new Uint8Array(Buffer.from(encodePlainArtifactStoredContent(value), "base64"));
        const item = async (accountId: string, sharedFolderId?: string) => (await db.artifact.create({ data: { id: crypto.randomUUID(), accountId, sharedFolderId,
            header: plain({ title: "Plan" }), body: plain({ body: "Plan" }), dataEncryptionKey: new Uint8Array(Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64")) } })).id;
        const folder = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: "Plans" } });
        const child = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: "Drafts", parentId: folder.id } });
        const [placed, granted] = [await item(owner.id, child.id), await item(owner.id)];
        await item(owner.id);
        await item(stranger.id, folder.id);
        await db.artifactSharedFolderGrant.create({ data: { folderId: folder.id, principalKind: "account", accountId: reader.id, accessLevel: "view", createdByAccountId: owner.id } });
        await db.artifactGrant.create({ data: { artifactId: granted, principalKind: "team", teamId: team.id, accessLevel: "view", createdByAccountId: owner.id } });
        // Projects count too, but only the person's own.
        const project = async (ownerId: string) => (await db.projectSource.create({ data: { name: "App", owner: { kind: "account", accountId: ownerId }, attachments: [],
            audience: [{ principal: { kind: "account", accountId: reader.id }, level: "view" }] } })).id;
        const own = await project(owner.id);
        await project(stranger.id);
        const read = (afterId?: string) => inTx(tx => readArtifactAccountEncryptionMigrationInventoryInTx({ tx, accountId: owner.id, limit: 10, afterId }));

        const none = { accountIds: [], teamIds: [], groupIds: [] };
        const shares = (await read())?.shares;
        expect(shares?.items.toSorted((left, right) => left.id < right.id ? -1 : 1)).toEqual([
            { id: placed, folderId: child.id, audience: none }, { id: granted, audience: { ...none, teamIds: [team.id] } },
            { id: projectSourceShareIdV1(own), audience: { ...none, accountIds: [reader.id] } }].sort((left, right) => left.id < right.id ? -1 : 1));
        expect(shares?.folders?.toSorted((left, right) => left.id < right.id ? -1 : 1)).toEqual([
            { id: folder.id, audience: { ...none, accountIds: [reader.id] } }, { id: child.id, parentId: folder.id, audience: none }].sort((left, right) => left.id < right.id ? -1 : 1));
        // Only the first page carries it, and an encrypted Account has a record of its own.
        expect(await read("0")).not.toHaveProperty("shares");
        await db.artifactSharedFolder.deleteMany({ where: { accountId: owner.id } });
        await db.artifactGrant.deleteMany({ where: { artifactId: granted } });
        await db.projectSource.deleteMany({ where: { id: own } });
        expect(await read()).not.toHaveProperty("shares");
    });
});

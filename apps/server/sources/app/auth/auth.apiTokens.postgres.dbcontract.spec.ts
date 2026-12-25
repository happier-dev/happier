import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, buildApprovalProfileArtifactHeaderV1, type ApprovalProfileArtifactV1 } from "@happier-dev/protocol/actions/approvalProfileArtifactV1";
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { API_TOKEN_FULL_GRANT_V1, materializeApiTokenApprovalProfileGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";

import { createArtifact, updateArtifact } from "@/app/artifacts/artifactWriteService";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { setAccountStatusInTx } from "@/app/home/governance/accountLifecycle";
import { db, getDbProviderFromEnv, initDbPostgres } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";

import { auth } from "./auth";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

const PUBLIC_KEY_PREFIX = "api-token-mint-contention-";

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")(
    "API-token minting under PostgreSQL Account contention",
    () => {
        let connected = false;

        beforeAll(async () => {
            if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error("Run with the disposable PostgreSQL DB-contract harness");
            }
            vi.stubEnv("AUTH_REQUIRED_LOGIN_PROVIDERS", "");
            vi.stubEnv("HANDY_MASTER_SECRET", "api-token-mint-postgres-secret");
            vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "0");
            vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST", "none");
            initDbPostgres();
            await db.$connect();
            await auth.init();
            connected = true;
        });

        afterEach(async () => {
            const fixtureAccounts = { publicKey: { startsWith: PUBLIC_KEY_PREFIX } };
            await db.artifact.deleteMany({ where: { account: fixtureAccounts } });
            await db.account.deleteMany({ where: fixtureAccounts });
        });

        afterAll(async () => {
            if (connected) await db.$disconnect();
            vi.unstubAllEnvs();
        });

        it("keeps child inventory and exact update readback within the authenticated Account", async () => {
            const recoverySecret = tweetnacl.randomBytes(32);
            const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
            const account = await db.account.create({
                data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding(undefined, signing) },
            });
            await enrollE2eeFixtureAccount(account.id, recoverySecret);
            const foreign = await db.account.create({
                data: { publicKey: `${PUBLIC_KEY_PREFIX}${randomUUID()}`, encryptionMode: "plain" },
            });
            const keyChallengeEnabled = process.env.HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED;
            vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "1");
            try {
                const rootId = randomUUID();
                const root = await auth.createApiToken({ accountId: account.id, tokenId: rootId,
                    label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, rootId, "CI root") });
                await auth.createApiToken({ accountId: foreign.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(foreign.id, "Foreign CI") });
                const principal = await auth.verifyPat(root.token);
                if (!principal.ok) throw new Error("Expected verified parent API token");
                const childId = randomUUID();
                const child = await auth.createChildApiToken({ principal, tokenId: childId,
                    label: await prepareCurrentE2eeAccountApiTokenLabel(principal.accountId, childId, "CI child"),
                    expiresAt: new Date(Date.now() + 3_600_000), grant: API_TOKEN_FULL_GRANT_V1 });

                expect((await auth.listApiTokens(account.id)).map(token => token.tokenId)).toEqual([root.tokenId]);
                expect((await auth.listApiTokens(account.id, { includeChildren: true })).map(token => token.tokenId).sort())
                    .toEqual([root.tokenId, child.tokenId].sort());
                const updated = await auth.updateApiToken({ accountId: account.id, tokenId: child.tokenId,
                    authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }] });
                expect(updated.apiToken).toMatchObject({ tokenId: child.tokenId, parentTokenId: root.tokenId,
                    grant: child.grant, hasUnattendedTeamAccess: true });
                expect((await auth.listApiTokens(account.id, { includeChildren: true, tokenId: child.tokenId }))
                    .map(token => token.tokenId)).toEqual([child.tokenId]);
                expect(await auth.listApiTokens(foreign.id, { includeChildren: true, tokenId: child.tokenId })).toEqual([]);
                expect((await auth.verifyPat(child.token)).ok).toBe(true);
            } finally {
                vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", keyChallengeEnabled);
                // Generated real keys have no prefix; clean only this test's exact Accounts.
                await db.account.deleteMany({ where: { id: { in: [account.id, foreign.id] } } });
            }
        });

        it("commits a root token while another writer advances the Account before its fence", async () => {
            const account = await db.account.create({
                data: { publicKey: `${PUBLIC_KEY_PREFIX}${randomUUID()}`, encryptionMode: "plain" },
            });
            let releaseWriter!: () => void;
            let signalWriter!: () => void;
            const writerHeld = new Promise<void>((resolve) => { signalWriter = resolve; });
            const writerRelease = new Promise<void>((resolve) => { releaseWriter = resolve; });
            const writing = inTx(async peerTx => {
                await peerTx.account.update({
                    where: { id: account.id },
                    data: { seq: { increment: 1 } },
                });
                signalWriter();
                await writerRelease;
            }, {
                isolationLevel: "ReadCommitted",
                transactionClass: "api-token-mint-contention-peer",
            });
            await writerHeld;

            const transaction = db.$transaction;
            let signalFence!: () => void;
            const fenceReached = new Promise<void>((resolve) => { signalFence = resolve; });
            db.$transaction = new Proxy(transaction, {
                apply(target, receiver, args: unknown[]) {
                    const callback = args[0];
                    if (typeof callback !== "function") return Reflect.apply(target, receiver, args);
                    return Reflect.apply(target, receiver, [async (tx: Tx) => {
                        // Materialize the transaction snapshot while the peer's new
                        // Account version is uncommitted. This recreates the observed
                        // PostgreSQL attempt in which the later fence saw that version
                        // commit: Serializable aborts, while the fenced ReadCommitted
                        // owner waits and then consumes the committed row.
                        await tx.$queryRawUnsafe(
                            'SELECT "id" FROM "Account" WHERE "id" = $1',
                            account.id,
                        );
                        return callback(new Proxy(tx, {
                            get(inner, property, innerReceiver) {
                                if (property !== "$queryRawUnsafe") {
                                    return Reflect.get(inner, property, innerReceiver);
                                }
                                return async (query: string, ...values: unknown[]) => {
                                    if (query.includes('FROM "Account"') && query.includes("FOR UPDATE")) {
                                        signalFence();
                                    }
                                    return inner.$queryRawUnsafe(query, ...values);
                                };
                            },
                        }));
                    }, ...args.slice(1)]);
                },
            });

            const tokenId = randomUUID();
            const minting = auth.createApiToken({
                accountId: account.id,
                tokenId,
                label: await preparePlainAccountApiTokenLabel(account.id, "Concurrent root mint"),
            });
            const mintAssertion = expect(minting).resolves.toMatchObject({ tokenId });
            try {
                await fenceReached;
                releaseWriter();
                await writing;
                await mintAssertion;
            } finally {
                releaseWriter();
                await writing.catch(() => undefined);
                db.$transaction = transaction;
            }

            expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(1);
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } }))
                // The writer's change and the new key's own, which other devices show.
                .toEqual({ seq: 2 });
        });

        it("mints a child without conflicting with a concurrent Account cursor writer", async () => {
            const account = await db.account.create({
                data: { publicKey: `${PUBLIC_KEY_PREFIX}${randomUUID()}`, encryptionMode: "plain" },
            });
            const parent = await auth.createApiToken({
                accountId: account.id,
                tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, "Embed parent"),
            });
            const principal = await auth.verifyPat(parent.token);
            if (!principal.ok) throw new Error("Expected the parent API token to verify");

            let releaseWriter!: () => void;
            let signalWriter!: () => void;
            const writerHeld = new Promise<void>((resolve) => { signalWriter = resolve; });
            const writerRelease = new Promise<void>((resolve) => { releaseWriter = resolve; });
            const writing = inTx(async peerTx => {
                await acquireAccountSessionOwnerMetadataFenceInTx(peerTx, account.id, "content");
                await peerTx.account.update({
                    where: { id: account.id },
                    data: { seq: { increment: 1 } },
                });
                signalWriter();
                await writerRelease;
            }, {
                isolationLevel: "ReadCommitted",
                transactionClass: "api-token-child-cursor-writer",
            });
            await writerHeld;

            const childTokenId = randomUUID();
            const transaction = db.$transaction;
            db.$transaction = new Proxy(transaction, {
                apply(target, receiver, args: unknown[]) {
                    const callback = args[0];
                    if (typeof callback !== "function") return Reflect.apply(target, receiver, args);
                    return Reflect.apply(target, receiver, [async (tx: Tx) => {
                        // Bound only this disposable DB-contract interleaving. A
                        // compatible child lock never waits; an exclusive lock
                        // exposes the regression immediately.
                        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '50ms'");
                        return callback(tx);
                    }, ...args.slice(1)]);
                },
            });
            try {
                await expect(auth.createChildApiToken({
                    principal,
                    tokenId: childTokenId,
                    label: await preparePlainAccountApiTokenLabel(principal.accountId, "Embed child"),
                    expiresAt: new Date(Date.now() + 60_000),
                    grant: API_TOKEN_FULL_GRANT_V1,
                })).resolves.toMatchObject({ tokenId: childTokenId });
            } finally {
                releaseWriter();
                await writing;
                db.$transaction = transaction;
            }

            expect(await db.accountApiToken.findUnique({ where: { id: childTokenId } }))
                .toMatchObject({ accountId: account.id, parentTokenId: parent.tokenId });
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } }))
                // The parent key's change and the writer's. A child key isn't listed, so it publishes none.
                .toEqual({ seq: 2 });
        });

        it("leaves no child with the old rules when a profile change overlaps its mint", async () => {
            const account = await db.account.create({
                data: { publicKey: `${PUBLIC_KEY_PREFIX}${randomUUID()}`, encryptionMode: "plain" },
            });
            const profileId = randomUUID();
            const plain = (value: unknown) => Buffer.from(encodePlainArtifactStoredContent(value), "base64");
            const content = (actions: ApprovalProfileArtifactV1["profile"]["actions"]): ApprovalProfileArtifactV1 => ({
                kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: "Assistant", unlistedDefault: "off", actions } });
            const opened = content({ [SESSION_MESSAGE_SEND_ACTION_ID_V1]: { enabled: true } });
            const created = await createArtifact({ actorUserId: account.id, artifactId: profileId, header: plain(buildApprovalProfileArtifactHeaderV1(opened)),
                body: plain({ body: JSON.stringify(opened) }), dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64") });
            if (!created.ok) throw new Error(`Could not create the profile: ${created.error}`);
            const revision = { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion };
            const parent = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, "Assistant"),
                grant: materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1,
                    { id: profileId, revision, profile: { ...opened.profile, id: profileId } }) });
            const principal = await auth.verifyPat(parent.token);
            if (!principal.ok) throw new Error("Expected the parent API token to verify");

            let releaseMint!: () => void;
            let signalParentRead!: () => void;
            const parentRead = new Promise<void>((resolve) => { signalParentRead = resolve; });
            const mintRelease = new Promise<void>((resolve) => { releaseMint = resolve; });
            const transaction = db.$transaction;
            db.$transaction = new Proxy(transaction, {
                apply(target, receiver, args: unknown[]) {
                    const callback = args[0];
                    if (typeof callback !== "function") return Reflect.apply(target, receiver, args);
                    return Reflect.apply(target, receiver, [(tx: Tx) => callback(new Proxy(tx, {
                        get(inner, property, innerReceiver) {
                            if (property !== "accountApiToken") return Reflect.get(inner, property, innerReceiver);
                            return new Proxy(inner.accountApiToken, { get(tokens, method) {
                                const run = Reflect.get(tokens, method);
                                if (method !== "findFirst") return typeof run === "function" ? run.bind(tokens) : run;
                                return async (...query: unknown[]) => {
                                    const row = await Reflect.apply(run, tokens, query);
                                    signalParentRead();
                                    await mintRelease;
                                    return row;
                                };
                            } });
                        },
                    })), ...args.slice(1)]);
                },
            });
            const childId = randomUUID();
            const minting = auth.createChildApiToken({ principal, tokenId: childId,
                label: await preparePlainAccountApiTokenLabel(account.id, "Embed child"),
                expiresAt: new Date(Date.now() + 60_000), grant: principal.grant });
            await parentRead;
            db.$transaction = transaction;

            let saved = false;
            const saving = updateArtifact({ actorUserId: account.id, artifactId: profileId,
                body: { expectedVersion: revision.bodyVersion, bytes: plain({ body: JSON.stringify(content({})) }) } })
                .then(result => { saved = true; return result; });
            const waiting = async () => (await db.$queryRawUnsafe<unknown[]>("SELECT 1 FROM pg_locks WHERE NOT granted")).length > 0;
            while (!saved && !await waiting()) await new Promise(resolve => setTimeout(resolve, 10));
            releaseMint();
            const [, narrowed] = await Promise.all([minting, saving]);
            expect(narrowed).toMatchObject({ ok: true });

            expect(await db.accountApiToken.findUnique({ where: { id: childId } })).toBeNull();
            expect((await db.accountApiToken.findUniqueOrThrow({ where: { id: parent.tokenId } })).accessGrant)
                .toMatchObject({ approvalProfileUpdating: true });
        });

        it("does not mint a live credential after a waiting Account disable commits", async () => {
            const account = await db.account.create({
                data: { publicKey: `${PUBLIC_KEY_PREFIX}${randomUUID()}`, encryptionMode: "plain" },
            });
            let releaseFence!: () => void;
            let signalFence!: () => void;
            const held = new Promise<void>((resolve) => { signalFence = resolve; });
            const release = new Promise<void>((resolve) => { releaseFence = resolve; });
            const disabling = inTx(async tx => {
                await acquireAccountSessionOwnerMetadataFenceInTx(tx, account.id, "exclusive");
                await setAccountStatusInTx(tx, {
                    actorAccountId: account.id,
                    targetAccountId: account.id,
                    status: "disabled",
                    authority: "account_erasure",
                });
                signalFence();
                await release;
            });
            await held;

            const minting = auth.createApiToken({
                accountId: account.id,
                tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, "Waiting root mint"),
            });
            releaseFence();
            await disabling;

            await expect(minting).rejects.toMatchObject({ code: "account-disabled" });
            expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(0);
        });
    },
);

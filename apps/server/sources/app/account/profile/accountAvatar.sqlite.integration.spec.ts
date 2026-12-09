import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    ACCOUNT_AVATAR_MAX_SOURCE_BYTES_V1,
    AccountAvatarUpdateResponseV1Schema,
} from "@happier-dev/protocol/account/profile";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { readPublicFile } from "@/storage/blob/files";
import { prepareUploadedImage } from "@/storage/blob/uploadImage";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { accountRoutes } from "@/app/api/routes/account/accountRoutes";
import { deleteAccountForErasure } from "@/app/plugins/data/accountDataErase";
import { ACCOUNT_DISPLAY_PROFILE_SELECT, projectAccountDisplayProfileV1 } from "./accountDisplayProfile";
import { readPublicProfileContextInTx } from "./publicProfileContext";

async function pngBase64(width: number, height: number): Promise<string> {
    const bytes = await sharp({
        create: { width, height, channels: 4, background: { r: 24, g: 112, b: 224, alpha: 0.9 } },
    }).png().toBuffer();
    return bytes.toString("base64");
}

async function jpegBase64(width: number, height: number): Promise<string> {
    const bytes = await sharp({
        create: { width, height, channels: 3, background: { r: 200, g: 90, b: 40 } },
    }).jpeg().toBuffer();
    return bytes.toString("base64");
}

async function webpBase64(width: number, height: number): Promise<string> {
    const bytes = await sharp({
        create: { width, height, channels: 3, background: { r: 40, g: 160, b: 90 } },
    }).webp().toBuffer();
    return bytes.toString("base64");
}

async function objectExists(path: string): Promise<boolean> {
    try {
        await readPublicFile(path);
        return true;
    } catch {
        return false;
    }
}

describe("Account avatar upload and removal (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-avatar-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.uploadedFile.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("uploads PNG, JPEG, and WebP avatars, replaces displaced blobs, propagates to profile/display/public-profile reads, and removes cleanly", async () => {
        await withAuthenticatedTestApp((app) => accountRoutes(app as any), async (app) => {
            const account = await db.account.create({
                data: { publicKey: "pk-avatar-lifecycle", username: "avatar_person", name: "Avatar Person" },
            });

            // 1. Upload PNG (with alpha)
            const pngRes = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
                payload: { image: { mimeType: "image/png", dataBase64: await pngBase64(640, 320) } },
            });
            expect(pngRes.statusCode).toBe(200);
            const first = AccountAvatarUpdateResponseV1Schema.parse(pngRes.json());
            expect(first.avatar).not.toBeNull();
            expect(first.avatar?.width).toBe(320);
            expect(first.avatar?.height).toBe(320);
            expect(first.avatar?.path.startsWith(`public/users/${account.id}/avatars/`)).toBe(true);
            expect(first.avatar?.url).toContain(first.avatar?.path ?? "");
            expect(first.avatar?.thumbhash?.length).toBeGreaterThan(0);
            expect(await objectExists(first.avatar!.path)).toBe(true);
            expect(await db.uploadedFile.count({ where: { accountId: account.id, path: first.avatar!.path } })).toBe(1);

            // Immediate propagation to GET /v1/account/profile
            const profileRes = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: { "x-test-user-id": account.id },
            });
            expect(profileRes.statusCode).toBe(200);
            expect(profileRes.json().avatar).toEqual(first.avatar);

            // Immediate propagation to neutral display profile (Teams, Discussions, Store byline)
            const displayRow = await db.account.findUniqueOrThrow({
                where: { id: account.id },
                select: ACCOUNT_DISPLAY_PROFILE_SELECT,
            });
            expect(projectAccountDisplayProfileV1(displayRow).avatarUrl).toBe(first.avatar?.url);

            // Public profile projects controlled avatar URL when public HTTPS base is configured
            const publicEnv = {
                HAPPIER_PUBLIC_SERVER_URL: "https://profiles.example.test",
                HAPPIER_PUBLIC_PROFILE_REPORT_URL: "mailto:operator@example.test",
            };
            const publicContext = await inTx((tx) => readPublicProfileContextInTx(tx, account.id, publicEnv));
            if (first.avatar!.url.startsWith("https://")) {
                expect(publicContext.identity.avatarUrl).toBe(first.avatar!.url);
                expect(publicContext.identity.avatar).toBeUndefined();
            }

            // 2. Replace with WebP -> displaces previous PNG blob and UploadedFile row
            const webpRes = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
                payload: { image: { mimeType: "image/webp", dataBase64: await webpBase64(800, 800) } },
            });
            expect(webpRes.statusCode).toBe(200);
            const second = AccountAvatarUpdateResponseV1Schema.parse(webpRes.json());
            expect(second.avatar?.width).toBe(512);
            expect(second.avatar?.height).toBe(512);
            expect(second.avatar?.path).not.toBe(first.avatar!.path);
            expect(await objectExists(second.avatar!.path)).toBe(true);
            expect(await objectExists(first.avatar!.path)).toBe(false);
            expect(await db.uploadedFile.count({ where: { accountId: account.id } })).toBe(1);

            // 3. Replace with JPEG
            const jpegRes = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
                payload: { image: { mimeType: "image/jpeg", dataBase64: await jpegBase64(256, 256) } },
            });
            expect(jpegRes.statusCode).toBe(200);
            const third = AccountAvatarUpdateResponseV1Schema.parse(jpegRes.json());
            expect(await objectExists(third.avatar!.path)).toBe(true);
            expect(await objectExists(second.avatar!.path)).toBe(false);

            // 4. Remove avatar -> clears column, deletes blob & UploadedFile row, falls back cleanly
            const removeRes = await app.inject({
                method: "DELETE",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
            });
            expect(removeRes.statusCode).toBe(200);
            expect(AccountAvatarUpdateResponseV1Schema.parse(removeRes.json()).avatar).toBeNull();
            expect(await objectExists(third.avatar!.path)).toBe(false);
            expect(await db.uploadedFile.count({ where: { accountId: account.id } })).toBe(0);

            const afterRemoveProfile = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: { "x-test-user-id": account.id },
            });
            expect(afterRemoveProfile.json().avatar).toBeNull();

            const afterRemovePublic = await inTx((tx) => readPublicProfileContextInTx(tx, account.id, publicEnv));
            expect(afterRemovePublic.identity.avatarUrl).toBeUndefined();
            expect(afterRemovePublic.identity.avatar).toEqual({
                kind: "planet",
                reason: "account_image_unavailable",
            });

            // 5. Repeat remove is idempotent
            const repeatRemove = await app.inject({
                method: "DELETE",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
            });
            expect(repeatRemove.statusCode).toBe(200);
            expect(repeatRemove.json().avatar).toBeNull();
        });
    });

    it("refuses invalid MIME types, MIME mismatches, corrupt bytes, and oversized payloads without mutating existing avatar", async () => {
        await withAuthenticatedTestApp((app) => accountRoutes(app as any), async (app) => {
            const account = await db.account.create({
                data: { publicKey: "pk-avatar-validation" },
            });

            // Seed valid avatar first
            const seed = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
                payload: { image: { mimeType: "image/png", dataBase64: await pngBase64(64, 64) } },
            });
            expect(seed.statusCode).toBe(200);
            const seededAvatar = seed.json().avatar;

            // Unsupported MIME (SVG)
            const svgRes = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
                payload: { image: { mimeType: "image/svg+xml", dataBase64: Buffer.from("<svg/>").toString("base64") } },
            });
            expect(svgRes.statusCode).toBe(415);
            expect(svgRes.json()).toEqual({ error: "unsupported-avatar-format" });

            // Declared PNG but actual JPEG bytes
            const mismatchRes = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
                payload: { image: { mimeType: "image/png", dataBase64: await jpegBase64(64, 64) } },
            });
            expect(mismatchRes.statusCode).toBe(415);
            expect(mismatchRes.json()).toEqual({ error: "unsupported-avatar-format" });

            // Corrupt non-image bytes
            const corruptRes = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
                payload: { image: { mimeType: "image/png", dataBase64: Buffer.from("not-an-image").toString("base64") } },
            });
            expect(corruptRes.statusCode).toBe(400);
            expect(corruptRes.json()).toEqual({ error: "invalid-avatar" });

            // Oversized payload (> 8 MiB)
            const oversizedRes = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
                payload: {
                    image: {
                        mimeType: "image/png",
                        dataBase64: Buffer.alloc(ACCOUNT_AVATAR_MAX_SOURCE_BYTES_V1 + 64).toString("base64"),
                    },
                },
            });
            expect(oversizedRes.statusCode).toBe(413);

            // Seeded avatar and blob are untouched
            const afterProfile = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: { "x-test-user-id": account.id },
            });
            expect(afterProfile.json().avatar).toEqual(seededAvatar);
            expect(await objectExists(seededAvatar.path)).toBe(true);
            expect(await db.uploadedFile.count({ where: { accountId: account.id } })).toBe(1);
        });
    });

    it("enforces authenticated Account-only ownership and refuses cross-Account targeting", async () => {
        await withAuthenticatedTestApp((app) => accountRoutes(app as any), async (app) => {
            const ownerA = await db.account.create({ data: { publicKey: "pk-avatar-owner-a" } });
            const ownerB = await db.account.create({ data: { publicKey: "pk-avatar-owner-b" } });

            // Unauthenticated rejected
            const unauthSet = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                payload: { image: { mimeType: "image/png", dataBase64: await pngBase64(32, 32) } },
            });
            expect(unauthSet.statusCode).toBe(401);

            const unauthDelete = await app.inject({
                method: "DELETE",
                url: "/v1/account/avatar",
            });
            expect(unauthDelete.statusCode).toBe(401);

            // Owner A sets avatar
            const setA = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": ownerA.id },
                payload: { image: { mimeType: "image/png", dataBase64: await pngBase64(32, 32) } },
            });
            expect(setA.statusCode).toBe(200);
            const avatarA = setA.json().avatar;

            // Owner B cannot target Owner A via extra accountId field
            const crossTarget = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": ownerB.id },
                payload: {
                    accountId: ownerA.id,
                    image: { mimeType: "image/png", dataBase64: await pngBase64(32, 32) },
                },
            });
            expect(crossTarget.statusCode).toBe(400);

            // Owner B deleting avatar only affects Owner B, never Owner A
            const delB = await app.inject({
                method: "DELETE",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": ownerB.id },
            });
            expect(delB.statusCode).toBe(200);

            const checkA = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: { "x-test-user-id": ownerA.id },
            });
            expect(checkA.json().avatar).toEqual(avatarA);
            expect(await objectExists(avatarA.path)).toBe(true);
        });
    });

    it("deletes the uploaded avatar blob and UploadedFile row on Account erasure", async () => {
        await withAuthenticatedTestApp((app) => accountRoutes(app as any), async (app) => {
            const account = await db.account.create({
                data: { publicKey: "pk-avatar-erasure", encryptionMode: "plain" },
            });
            const setRes = await app.inject({
                method: "POST",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": account.id },
                payload: { image: { mimeType: "image/png", dataBase64: await pngBase64(48, 48) } },
            });
            expect(setRes.statusCode).toBe(200);
            const avatarPath = setRes.json().avatar.path as string;
            expect(await objectExists(avatarPath)).toBe(true);

            const erased = await deleteAccountForErasure({ accountId: account.id });
            expect(erased).toEqual({ status: "deleted" });
            expect(await objectExists(avatarPath)).toBe(false);
            expect(await db.uploadedFile.count({ where: { accountId: account.id } })).toBe(0);
        });
    });

    it("imports GitHub avatar URL into an Account-qualified owned blob instead of reusing another Account's blob", async () => {
        await withAuthenticatedTestApp((app) => accountRoutes(app as any), async (app) => {
            const ownerA = await db.account.create({ data: { publicKey: "pk-gh-import-a", username: "gh_a", name: "GH A" } });
            const ownerB = await db.account.create({ data: { publicKey: "pk-gh-import-b", username: "gh_b", name: "GH B" } });
            const sourceUrl = "https://avatars.githubusercontent.com/u/99999?v=4";
            const imageBytes = Buffer.from(await pngBase64(128, 128), "base64");

            const preparedA = await prepareUploadedImage(ownerA.id, "avatars", "github", sourceUrl, imageBytes);
            await inTx(async (tx) => {
                await preparedA.persist(tx);
                await tx.account.update({ where: { id: ownerA.id }, data: { avatar: preparedA.image } });
            });

            const preparedB = await prepareUploadedImage(ownerB.id, "avatars", "github", sourceUrl, imageBytes);
            await inTx(async (tx) => {
                await preparedB.persist(tx);
                await tx.account.update({ where: { id: ownerB.id }, data: { avatar: preparedB.image } });
            });

            expect(preparedB.image.path.startsWith(`public/users/${ownerB.id}/avatars/`)).toBe(true);
            expect(preparedB.image.path).not.toBe(preparedA.image.path);
            expect(await db.uploadedFile.count({ where: { accountId: ownerB.id, path: preparedB.image.path } })).toBe(1);

            const publicEnv = {
                HAPPIER_PUBLIC_SERVER_URL: "https://profiles.example.test",
                HAPPIER_PUBLIC_PROFILE_REPORT_URL: "mailto:operator@example.test",
            };
            const displayB = projectAccountDisplayProfileV1(await db.account.findUniqueOrThrow({
                where: { id: ownerB.id },
                select: ACCOUNT_DISPLAY_PROFILE_SELECT,
            }));
            const publicB = await inTx((tx) => readPublicProfileContextInTx(tx, ownerB.id, publicEnv));
            expect(displayB.avatarUrl).toContain(preparedB.image.path);
            if (displayB.avatarUrl?.startsWith("https://")) {
                expect(publicB.identity.avatarUrl).toBe(displayB.avatarUrl);
            }

            // Removing Account A's avatar must not remove Account B's imported avatar blob
            const delA = await app.inject({
                method: "DELETE",
                url: "/v1/account/avatar",
                headers: { "x-test-user-id": ownerA.id },
            });
            expect(delA.statusCode).toBe(200);
            expect(await objectExists(preparedA.image.path)).toBe(false);
            expect(await objectExists(preparedB.image.path)).toBe(true);
        });
    });
});

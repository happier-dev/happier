import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { afterEach, describe, expect, it, vi } from "vitest";

const {
    findManySessionMessageMock,
    findManyDiscussionAttachmentMock,
    findManyUploadedFileMock,
    readPrivateFileMock,
    statSyncMock,
    statAsyncMock,
} = vi.hoisted(() => ({
    findManySessionMessageMock: vi.fn(),
    findManyDiscussionAttachmentMock: vi.fn(),
    findManyUploadedFileMock: vi.fn(),
    readPrivateFileMock: vi.fn(),
    statSyncMock: vi.fn(),
    statAsyncMock: vi.fn(),
}));

vi.mock("@/storage/db", () => ({
    db: {
        sessionMessage: { findMany: findManySessionMessageMock },
        discussionAttachment: { findMany: findManyDiscussionAttachmentMock },
        uploadedFile: { findMany: findManyUploadedFileMock },
    },
}));

vi.mock("@/storage/blob/files", () => ({
    readPrivateFile: readPrivateFileMock,
}));

vi.mock("node:fs", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs")>();
    statSyncMock.mockImplementation((...args: Parameters<typeof actual.statSync>) => actual.statSync(...args));
    return { ...actual, statSync: statSyncMock };
});

vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    statAsyncMock.mockImplementation((...args: Parameters<typeof actual.stat>) => actual.stat(...args));
    return { ...actual, stat: statAsyncMock };
});

import { readCanonicalSessionMessagesPage } from "./search/homeSearchCanonicalSessionMessages";
import { prepareDiscussionAttachmentAccountEncryptionConversions } from "./discussions/attachmentEncryptionConversion";
import { registerServerGuestCliPayloadRoutes } from "./runtime/serverGuestCliPayload";

function yieldAsync(ms = 15): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("w83 serial->parallel & async-io server cost contracts", () => {
    afterEach(() => {
        findManySessionMessageMock.mockReset();
        findManyDiscussionAttachmentMock.mockReset();
        findManyUploadedFileMock.mockReset();
        readPrivateFileMock.mockReset();
    });

    it("T1: readCanonicalSessionMessagesPage overlaps multi-chunk root pooled db.sessionMessage.findMany reads", async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        let callIndex = 0;
        findManySessionMessageMock.mockImplementation(async (args: { where: { sessionId: { in: string[] } } }) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            const idx = ++callIndex;
            const firstSid = args.where.sessionId.in[0]!;
            await yieldAsync(15);
            inFlight -= 1;
            return [{
                id: `msg-${String(10 - idx).padStart(4, "0")}`,
                sessionId: firstSid,
                seq: idx,
                messageRole: "user",
                content: { t: "plain", v: { text: `chunk-${idx}` } },
                contentBytes: null,
                createdAt: new Date(1_700_000_000_000 + idx),
                updatedAt: new Date(1_700_000_000_000 + idx),
                session: { encryptionMode: "plain" },
            }];
        });

        const sessionIds = Array.from({ length: 3000 }, (_, i) => `sess-${i}`);
        const page = await readCanonicalSessionMessagesPage({ sessionIds, limit: 10 });

        expect(findManySessionMessageMock).toHaveBeenCalledTimes(4);
        expect(maxInFlight).toBeGreaterThanOrEqual(4);
        expect(page.messages.map((m) => m.id)).toEqual(["msg-0006", "msg-0007", "msg-0008", "msg-0009"]);
    });

    it("T2: prepareDiscussionAttachmentAccountEncryptionConversions overlaps chunked db queries and blob opens", async () => {
        const payload = Buffer.from("w83-attachment-payload");
        const sha = createHash("sha256").update(payload).digest("hex");

        let dbInFlight = 0;
        let maxDbInFlight = 0;
        findManyDiscussionAttachmentMock.mockImplementation(async (args: { where: { blobId: { in: string[] } } }) => {
            dbInFlight += 1;
            maxDbInFlight = Math.max(maxDbInFlight, dbInFlight);
            await yieldAsync(15);
            dbInFlight -= 1;
            return args.where.blobId.in.map((blobId) => ({
                blobId,
                messageId: `m-${blobId}`,
                storageKey: `discussions/${blobId}/u1`,
                encryptionMode: "e2ee",
                storedSizeBytes: BigInt(payload.byteLength),
                message: { discussionId: "disc-1" },
            }));
        });
        findManyUploadedFileMock.mockResolvedValue([]);

        let openInFlight = 0;
        let maxOpenInFlight = 0;
        readPrivateFileMock.mockImplementation(async () => {
            openInFlight += 1;
            maxOpenInFlight = Math.max(maxOpenInFlight, openInFlight);
            await yieldAsync(2);
            openInFlight -= 1;
            return new Uint8Array(payload);
        });

        const blobCount = 960;
        const messages = Array.from({ length: blobCount }, (_, i) => ({
            id: `m-b${i}`,
            attachments: [{
                blobId: `b${i}`,
                expectedContentSha256: sha,
                content: { t: "encrypted" as const, uploadId: "u1", contentSha256: sha },
            }],
        }));

        const prepared = await prepareDiscussionAttachmentAccountEncryptionConversions({
            accountId: "acc-1",
            directive: { items: [{ discussionId: "disc-1", messages }] } as never,
        });

        expect(prepared.size).toBe(blobCount);
        expect(findManyDiscussionAttachmentMock).toHaveBeenCalledTimes(2);
        expect(maxDbInFlight).toBeGreaterThanOrEqual(2);
        expect(maxOpenInFlight).toBeGreaterThanOrEqual(8);
    });

    it("T3: GET /v1/runtime/guest-cli/payloads/:os/:arch uses zero blocking statSync calls and probes archives asynchronously in parallel", async () => {
        const root = await mkdtemp(join(tmpdir(), "happier-w83-guest-cli-"));
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        const priorFlag = process.env.HAPPIER_DEV_GUEST_CLI_EXPORT;
        const priorMeta = process.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA;
        const actualFsPromises = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

        let asyncStatInFlight = 0;
        let maxAsyncStatInFlight = 0;
        statAsyncMock.mockImplementation(async (...args: Parameters<typeof actualFsPromises.stat>) => {
            const pathStr = String(args[0]);
            const tracked = pathStr.startsWith(root);
            if (tracked) {
                asyncStatInFlight += 1;
                maxAsyncStatInFlight = Math.max(maxAsyncStatInFlight, asyncStatInFlight);
                await yieldAsync(15);
            }
            try {
                return await actualFsPromises.stat(...args);
            } finally {
                if (tracked) asyncStatInFlight -= 1;
            }
        });

        try {
            const targets = [
                { os: "linux", arch: "x64" },
                { os: "linux", arch: "arm64" },
                { os: "darwin", arch: "arm64" },
                { os: "darwin", arch: "x64" },
            ];
            const archives = await Promise.all(targets.map(async (target) => {
                const archivePath = join(root, `${target.os}-${target.arch}.tar.gz`);
                const bytes = Buffer.from(`archive-${target.os}-${target.arch}`);
                await writeFile(archivePath, bytes);
                return { target, sha256: createHash("sha256").update(bytes).digest("hex"), archivePath };
            }));
            process.env.HAPPIER_DEV_GUEST_CLI_EXPORT = "1";
            process.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA = JSON.stringify({
                root,
                identity: "producer",
                archives,
            });
            registerServerGuestCliPayloadRoutes(app);

            statSyncMock.mockClear();
            const res = await app.inject({ method: "GET", url: "/v1/runtime/guest-cli/payloads/linux/x64" });
            expect(res.statusCode).toBe(200);
            expect(res.body).toBe("archive-linux-x64");
            const archiveStatSyncCalls = statSyncMock.mock.calls.filter(([p]) => String(p).startsWith(root));
            expect(archiveStatSyncCalls).toHaveLength(0);
            expect(maxAsyncStatInFlight).toBeGreaterThanOrEqual(4);
        } finally {
            statAsyncMock.mockImplementation((...args: Parameters<typeof actualFsPromises.stat>) => actualFsPromises.stat(...args));
            if (priorFlag === undefined) delete process.env.HAPPIER_DEV_GUEST_CLI_EXPORT;
            else process.env.HAPPIER_DEV_GUEST_CLI_EXPORT = priorFlag;
            if (priorMeta === undefined) delete process.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA;
            else process.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA = priorMeta;
            await app.close();
            await rm(root, { recursive: true, force: true });
        }
    });
});

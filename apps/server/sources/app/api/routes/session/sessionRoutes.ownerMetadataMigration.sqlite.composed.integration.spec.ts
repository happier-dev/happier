import { randomBytes } from 'node:crypto';
import {
    openSessionOwnerMetadataEnvelopeV1,
    sealSessionOwnerMetadataEnvelopeV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";
import type { FastifyInstance } from "fastify";
import { eventRouter } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import {
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { sessionRoutes } from "./sessionRoutes";
import { createAuthenticatedFakeSocket } from "../../testkit/socketHarness";
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { createSessionInputAttentionObserver, type SessionInputAttention } from '../../../../../../cli/src/session/services/sessionInputAttention';
import { deriveActivitySummaryFromAgentState } from '../../../../../../cli/src/api/session/deriveActivitySummaryFromAgentState';

const PLAIN_OWNER_METADATA = { t: "plain", v: { v: 1 } } as const;
const ENCRYPTED_OWNER_METADATA = {
    t: "encrypted",
    c: "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==",
} as const;
const LEGACY_METADATA = JSON.stringify({});
const LEGACY_AGENT_STATE = JSON.stringify({});
const SHARED_METADATA = JSON.stringify({ v: 1 });

describe("session owner metadata migration route (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-owner-migration-",
            initAuth: false,
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    beforeEach(() => {
        vi.resetModules();
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        });
    });

    afterEach(async () => {
        eventRouter.clearIo();
        vi.restoreAllMocks();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.sessionGrant.deleteMany({ where: { principalKind: 'account' } }),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('pushes native approval and decision counts from the HTTP tuple to the Session input observer', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadata: SHARED_METADATA,
            ownerMetadata: JSON.stringify(PLAIN_OWNER_METADATA),
        } });
        const attention: SessionInputAttention[] = [];
        const observer = createSessionInputAttentionObserver({ token: 'unused', sessionId: session.id,
            onAttentionRequired: async required => { attention.push(required); } });
        const updates: unknown[] = [];
        const socket = createAuthenticatedFakeSocket({ id: 'workflow-input-observer', data: {
            userId: owner.id, clientType: 'session-scoped', sessionId: session.id,
            authAuthority: 'present_user',
        } });
        // Only Socket.IO delivery is replaced; HTTP admission, tuple CAS,
        // recipient projection and credential-qualified delivery remain real.
        eventRouter.setIo({
            in: () => ({ fetchSockets: async () => [socket] }),
            to: () => ({ emit: (event, value) => {
                if (event !== 'update') return;
                const update = UpdateContainerSchema.parse(value);
                if (update.body.t !== 'update-session') return;
                updates.push(update.body);
                observer.onSessionUpdate(update.body);
            }, disconnectSockets: () => {} }),
        });
        await withAuthenticatedTestApp(app => sessionRoutes(app), async (app: FastifyInstance) => {
            const approval = { tool: 'Bash', kind: 'permission' as const, arguments: { command: 'pwd' }, createdAt: 2 };
            for (const [version, pending] of [true, false].entries()) {
                const state = { requests: { 'exec-native': approval }, ...(pending ? {} : {
                    completedRequests: { 'exec-native': { ...approval, status: 'approved' as const, completedAt: 3 } },
                }) };
                const payload = { mode: 'owner', metadataLayoutVersion: 1,
                    expectedOwnerMetadata: PLAIN_OWNER_METADATA, ownerMetadata: PLAIN_OWNER_METADATA,
                    sharedMetadata: { ciphertext: SHARED_METADATA, expectedVersion: version },
                    agentState: { ciphertext: JSON.stringify(state), expectedVersion: version },
                    activitySummaryV1: deriveActivitySummaryFromAgentState(state) };
                const patch = () => app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`,
                    headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '2' }, payload });
                const response = await patch();
                expect(response.statusCode, response.body).toBe(200);
                await expect(db.session.findUniqueOrThrow({ where: { id: session.id } })).resolves.toMatchObject({
                    pendingPermissionRequestCount: pending ? 1 : 0, pendingUserActionRequestCount: 0,
                });
                await vi.waitFor(() => expect(updates).toHaveLength(version + 1));
                expect(updates.at(-1)).toMatchObject({ pendingPermissionRequestCount: pending ? 1 : 0,
                    pendingUserActionRequestCount: 0, pendingRequestObservedAt: pending ? 2 : null });
                await observer.publish();
                expect(attention).toEqual(pending ? ['permission'] : ['permission', null]);
                expect((await patch()).statusCode).toBe(200);
                expect(updates).toHaveLength(version + 1);
            }
        });
    });

    it('rejects new predecessor owner metadata while preserving the historical tuple for reads and CAS', async () => {
        const stamp = new Date();
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee', accountScopedWriteV2At: stamp } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(),
            encryptionMode: 'e2ee', metadataLayoutVersion: 1, metadata: 'shared-ciphertext',
            ownerMetadata: JSON.stringify(ENCRYPTED_OWNER_METADATA), metadataVersion: 0, agentStateVersion: 0 } });
        const predecessor = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ kind: 'session_owner_metadata',
            material: { type: 'dataKey', machineKey: randomBytes(32) }, payload: { v: 1 }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) };
        const successor = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ kind: 'session_owner_metadata',
            material: { type: 'contentRoot', contentRoot: randomBytes(32) }, payload: { v: 1 }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: stamp.getTime() }) }) };

        await withAuthenticatedTestApp(app => sessionRoutes(app), async (app: FastifyInstance) => {
            const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '2' };
            const url = `/v2/sessions/${session.id}`;
            const patch = (ownerMetadata: typeof predecessor, expectedVersion: number) => app.inject({ method: 'PATCH', url, headers,
                payload: { mode: 'owner', metadataLayoutVersion: 1, expectedOwnerMetadata: ENCRYPTED_OWNER_METADATA, ownerMetadata,
                    sharedMetadata: { ciphertext: 'next-shared-ciphertext', expectedVersion },
                    agentState: { ciphertext: null, expectedVersion: 0 } } });
            const denied = await patch(predecessor, 0);
            expect(denied.statusCode, denied.body).toBe(400);
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({
                ownerMetadata: JSON.stringify(ENCRYPTED_OWNER_METADATA), metadataVersion: 0,
            });
            const unaffected = await patch(ENCRYPTED_OWNER_METADATA, 0);
            expect(unaffected.statusCode, unaffected.body).toBe(200);
            const updated = await patch(successor, 1);
            expect(updated.statusCode, updated.body).toBe(200);
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({
                ownerMetadata: JSON.stringify(successor), metadataVersion: 2,
            });
        });
    });

    it.each(['plain', 'e2ee'] as const)('persists the prior Agent cutoff in a %s owner tuple', async encryptionMode => {
        const stamp = new Date();
        const material = { type: 'contentRoot', contentRoot: randomBytes(32) } as const;
        const account = await db.account.create({ data: {
            encryptionMode,
            ...(encryptionMode === 'e2ee' ? {
                ...createSignedAccountContentBinding(), accountScopedWriteV2At: stamp,
            } : {}),
        } });
        const expectedOwnerMetadata = encryptionMode === 'plain' ? PLAIN_OWNER_METADATA : ENCRYPTED_OWNER_METADATA;
        const sharedMetadata = encryptionMode === 'plain' ? SHARED_METADATA : 'shared-ciphertext';
        const session = await db.session.create({ data: {
            accountId: account.id, tag: crypto.randomUUID(), encryptionMode, metadataLayoutVersion: 1,
            metadata: sharedMetadata, ownerMetadata: JSON.stringify(expectedOwnerMetadata),
            metadataVersion: 0, agentStateVersion: 0,
        } });
        const previousOwnWorkEndedAtMs = stamp.getTime() - 10_000;
        const owner = { v: 1, runtime: {
            lifecycleState: 'running', lifecycleStateSince: stamp.getTime(), previousOwnWorkEndedAtMs,
        } } as const;
        const ownerMetadata = encryptionMode === 'plain' ? { t: 'plain', v: owner } : sealSessionOwnerMetadataEnvelopeV1({
            ownerMetadata: owner, material, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: stamp.getTime() }),
        });

        await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
            const response = await app.inject({
                method: 'PATCH', url: `/v2/sessions/${session.id}`,
                headers: { 'x-test-user-id': account.id, 'x-happier-account-stored-content-protocol': '2' },
                payload: {
                    mode: 'owner', metadataLayoutVersion: 1, expectedOwnerMetadata, ownerMetadata,
                    sharedMetadata: { ciphertext: sharedMetadata, expectedVersion: 0 },
                    agentState: { ciphertext: null, expectedVersion: 0 },
                },
            });
            expect(response.statusCode, response.body).toBe(200);
            const stored = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(stored).toMatchObject({ ownerMetadata: JSON.stringify(ownerMetadata), metadataVersion: 1 });
            expect(openSessionOwnerMetadataEnvelopeV1({
                accountMode: encryptionMode, envelope: JSON.parse(stored.ownerMetadata ?? 'null'), material,
            })).toEqual({ ok: true, ownerMetadata: owner });
        });
    });

    it('admits an HTTP owner patch once before its tuple receipt', async () => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(),
            encryptionMode: 'e2ee', metadataLayoutVersion: 1, metadata: 'shared-ciphertext',
            ownerMetadata: JSON.stringify(ENCRYPTED_OWNER_METADATA), metadataVersion: 0, agentStateVersion: 0 } });
        const target = { t: 'encrypted', c: 'oRoBAGMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' } as const;
        const scan = vi.spyOn(RegExp.prototype, 'exec');
        let scansAtReceipt: number | undefined;
        await withAuthenticatedTestApp(app => {
            app.addHook('onSend', async () => {
                scansAtReceipt = scan.mock.calls.filter(([value]) => value === target.c).length;
            });
            sessionRoutes(app);
        }, async (app: FastifyInstance) => {
            const response = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`,
                headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '2' },
                payload: { mode: 'owner', metadataLayoutVersion: 1,
                    expectedOwnerMetadata: ENCRYPTED_OWNER_METADATA, ownerMetadata: target,
                    sharedMetadata: { ciphertext: 'shared-ciphertext', expectedVersion: 0 },
                    agentState: { ciphertext: null, expectedVersion: 0 } } });
            expect(response.statusCode, response.body).toBe(200);
            expect(scansAtReceipt).toBe(1);
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ ownerMetadata: JSON.stringify(target) });
        });
    });

    it.each([0, 1] as const)("sends the layout-%s tuple receipt before entering the realtime network boundary", async layout => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain",
            metadataLayoutVersion: layout, metadata: layout === 0 ? LEGACY_METADATA : SHARED_METADATA,
            ownerMetadata: layout === 0 ? null : JSON.stringify(PLAIN_OWNER_METADATA),
        } });
        let receiptSent = false;
        let receiptSentAtPublication: boolean | undefined;
        // Only Socket.IO's network adapter is substituted. The real publisher
        // and credential-qualified event router still select the destination.
        eventRouter.setIo({
            to: () => ({ emit: () => {}, disconnectSockets: () => {} }),
            in: rooms => ({ fetchSockets: async () => {
                if (rooms.includes(`session:${session.id}:${owner.id}`)) {
                    receiptSentAtPublication = receiptSent;
                }
                return [];
            } }),
        });
        await withAuthenticatedTestApp(app => {
            app.addHook("onSend", async () => { receiptSent = true; });
            sessionRoutes(app);
        }, async (app: FastifyInstance) => {
            const response = await app.inject({ method: "PATCH", url: `/v2/sessions/${session.id}`,
                headers: { "x-test-user-id": owner.id, "x-happier-account-stored-content-protocol": "2" },
                payload: layout === 0 ? { metadata: { ciphertext: SHARED_METADATA, expectedVersion: 0 } } : {
                    mode: "owner", metadataLayoutVersion: 1,
                    expectedOwnerMetadata: PLAIN_OWNER_METADATA, ownerMetadata: PLAIN_OWNER_METADATA,
                    sharedMetadata: { ciphertext: SHARED_METADATA, expectedVersion: 0 },
                    agentState: { ciphertext: null, expectedVersion: 0 } },
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual(layout === 0 ? { success: true, metadata: { version: 1 } } : {
                success: true, metadataLayoutVersion: 1,
                sharedMetadata: { version: 1 }, agentState: { version: 0 } });
            expect(receiptSentAtPublication).toBe(true);
            await expect(db.session.findUniqueOrThrow({ where: { id: session.id } })).resolves.toMatchObject({
                metadata: SHARED_METADATA, metadataVersion: 1, agentStateVersion: 0,
            });
        });
    });

    it.each([0, 1] as const)("does not acknowledge a layout-%s metadata write that rolls back", async layout => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain",
            metadataLayoutVersion: layout, metadata: layout === 0 ? LEGACY_METADATA : SHARED_METADATA,
            ownerMetadata: layout === 0 ? null : JSON.stringify(PLAIN_OWNER_METADATA),
        } });
        const before = await db.session.findUniqueOrThrow({ where: { id: session.id } });
        const changesBefore = await db.accountChange.count({ where: { accountId: owner.id } });
        await db.$executeRawUnsafe(`CREATE TRIGGER reject_metadata_patch BEFORE UPDATE OF metadata, metadataBytes, metadataVersion ON Session
            BEGIN SELECT RAISE(ABORT, 'test metadata write failure'); END`);
        try {
            await withAuthenticatedTestApp(app => sessionRoutes(app), async (app: FastifyInstance) => {
                const response = await app.inject({ method: "PATCH", url: `/v2/sessions/${session.id}`,
                    headers: { "x-test-user-id": owner.id, "x-happier-account-stored-content-protocol": "2" },
                    payload: layout === 0
                        ? { metadata: { ciphertext: JSON.stringify({ name: "must roll back" }), expectedVersion: 0 } }
                        : { mode: "owner", metadataLayoutVersion: 1,
                            expectedOwnerMetadata: PLAIN_OWNER_METADATA, ownerMetadata: PLAIN_OWNER_METADATA,
                            sharedMetadata: { ciphertext: SHARED_METADATA, expectedVersion: 0 },
                            agentState: { ciphertext: null, expectedVersion: 0 } },
                });
                expect(response.statusCode, response.body).toBe(500);
            });
        } finally {
            await db.$executeRawUnsafe("DROP TRIGGER reject_metadata_patch");
        }
        await expect(db.session.findUniqueOrThrow({ where: { id: session.id } })).resolves.toEqual(before);
        await expect(db.accountChange.count({ where: { accountId: owner.id } })).resolves.toBe(changesBefore);
    });

    it.each([
        { label: 'empty', legacyMetadata: LEGACY_METADATA },
        { label: 'cleared Voice run', legacyMetadata: JSON.stringify({ voiceAgentRunV1: null }) },
    ])("atomically migrates the exact plain layout-zero tuple with $label metadata", async ({ legacyMetadata }) => {
        const owner = await db.account.create({
            data: {
                publicKey: null,
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `legacy-frozen-${Math.random()}`,
                encryptionMode: "plain",
                metadataLayoutVersion: 0,
                metadata: legacyMetadata,
                metadataVersion: 4,
                ownerMetadata: null,
                agentState: LEGACY_AGENT_STATE,
                agentStateVersion: 7,
            },
            select: { id: true },
        });
        const changesBefore = await db.accountChange.count({
            where: { accountId: owner.id },
        });

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app: FastifyInstance) => {
                const payload = {
                    mode: "owner_migration",
                    expectedAccountEncryptionMode: "plain",
                    expectedAccountContentPublicKeyFingerprint: null,
                    source: {
                        metadataLayoutVersion: 0,
                        metadata: {
                            version: 4,
                            ciphertext: legacyMetadata,
                        },
                        ownerMetadata: null,
                        agentState: {
                            version: 7,
                            ciphertext: LEGACY_AGENT_STATE,
                        },
                    },
                    target: {
                        metadataLayoutVersion: 1,
                        sharedMetadata: {
                            ciphertext: SHARED_METADATA,
                        },
                        ownerMetadata: PLAIN_OWNER_METADATA,
                        agentState: {
                            ciphertext: LEGACY_AGENT_STATE,
                        },
                    },
                } as const;
                const inject = (requestPayload: object) => app.inject({
                    method: "PATCH",
                    url: `/v2/sessions/${session.id}`,
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": owner.id,
                        "x-happier-account-stored-content-protocol": "2",
                    },
                    payload: requestPayload,
                });

                const response = await inject(payload);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toEqual({
                    success: true,
                    metadataLayoutVersion: 1,
                    sharedMetadata: { version: 5 },
                    agentState: { version: 8 },
                });

                const afterFirstWrite =
                    await db.session.findUniqueOrThrow({
                        where: { id: session.id },
                    });
                const changesAfterFirst =
                    await db.accountChange.count({
                        where: { accountId: owner.id },
                    });
                expect(changesAfterFirst).toBeGreaterThan(
                    changesBefore,
                );

                const emitUpdate = vi.spyOn(
                    eventRouter,
                    "emitUpdate",
                );
                const replay = await inject(payload);
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toEqual(response.json());
                await expect(db.session.findUniqueOrThrow({
                    where: { id: session.id },
                })).resolves.toEqual(afterFirstWrite);
                await expect(db.accountChange.count({
                    where: { accountId: owner.id },
                })).resolves.toBe(changesAfterFirst);
                expect(emitUpdate).not.toHaveBeenCalled();

                const conflict = await inject({
                    ...payload,
                    source: {
                        ...payload.source,
                        metadata: {
                            ...payload.source.metadata,
                            version:
                                payload.source.metadata.version + 1,
                        },
                    },
                });
                expect(conflict.statusCode, conflict.body).toBe(409);
                expect(conflict.json()).toMatchObject({
                    code: "session_metadata_version_conflict",
                });
                await expect(db.session.findUniqueOrThrow({
                    where: { id: session.id },
                })).resolves.toEqual(afterFirstWrite);
                await expect(db.accountChange.count({
                    where: { accountId: owner.id },
                })).resolves.toBe(changesAfterFirst);
                expect(emitUpdate).not.toHaveBeenCalled();
            },
        );

        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: {
                metadataLayoutVersion: true,
                metadata: true,
                metadataVersion: true,
                ownerMetadata: true,
                agentState: true,
                agentStateVersion: true,
            },
        })).resolves.toEqual({
            metadataLayoutVersion: 1,
            metadata: SHARED_METADATA,
            metadataVersion: 5,
            ownerMetadata: JSON.stringify(PLAIN_OWNER_METADATA),
            agentState: LEGACY_AGENT_STATE,
            agentStateVersion: 8,
        });
    });

    it("refuses a bare layout-one owner ciphertext without rewriting the tuple", async () => {
        const owner = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `legacy-layout-one-owner-${Math.random()}`,
                encryptionMode: "plain",
                metadataLayoutVersion: 1,
                metadata: SHARED_METADATA,
                metadataVersion: 4,
                ownerMetadata: ENCRYPTED_OWNER_METADATA.c,
                agentState: LEGACY_AGENT_STATE,
                agentStateVersion: 7,
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app: FastifyInstance) => {
                const headers = {
                    "x-test-user-id": owner.id,
                    "x-happier-account-stored-content-protocol": "2",
                } as const;
                const listed = await app.inject({
                    method: "GET",
                    url: "/v2/sessions?limit=10",
                    headers,
                });
                expect(listed.statusCode, listed.body).toBe(200);
                const row = listed.json().sessions.find((candidate: { id: string }) => candidate.id === session.id);
                expect(row).toMatchObject({ metadataLayoutVersion: 1 });
                expect(row).not.toHaveProperty("ownerMetadata");
                expect(row).not.toHaveProperty("metadata");
                expect(row).not.toHaveProperty("agentState");

                const detail = await app.inject({
                    method: "GET",
                    url: `/v2/sessions/${session.id}`,
                    headers,
                });
                expect(detail.statusCode, detail.body).toBe(409);
                expect(detail.json()).toMatchObject({ code: "metadata_privacy_upgrade_required" });

                const updated = await app.inject({
                    method: "PATCH",
                    url: `/v2/sessions/${session.id}`,
                    headers: {
                        ...headers,
                        "content-type": "application/json",
                    },
                    payload: {
                        mode: "owner",
                        metadataLayoutVersion: 1,
                        expectedOwnerMetadata:
                            ENCRYPTED_OWNER_METADATA,
                        sharedMetadata: {
                            ciphertext: SHARED_METADATA,
                            expectedVersion: 4,
                        },
                        ownerMetadata: ENCRYPTED_OWNER_METADATA,
                        agentState: {
                            ciphertext: LEGACY_AGENT_STATE,
                            expectedVersion: 7,
                        },
                    },
                });
                expect(updated.statusCode, updated.body).toBe(409);
                expect(updated.json()).toMatchObject({ code: "metadata_privacy_upgrade_required" });
            },
        );

        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: {
                metadataVersion: true,
                ownerMetadata: true,
                agentStateVersion: true,
            },
        })).resolves.toEqual({
            metadataVersion: 4,
            ownerMetadata: ENCRYPTED_OWNER_METADATA.c,
            agentStateVersion: 7,
        });
    });

    it("returns the typed privacy refusal when Account currentness no longer matches", async () => {
        const owner = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `legacy-account-race-${Math.random()}`,
                encryptionMode: "plain",
                metadataLayoutVersion: 0,
                metadata: LEGACY_METADATA,
                metadataVersion: 4,
                ownerMetadata: null,
                agentState: LEGACY_AGENT_STATE,
                agentStateVersion: 7,
            },
        });
        const before = await db.session.findUniqueOrThrow({
            where: { id: session.id },
        });
        const changesBefore = await db.accountChange.count({
            where: { accountId: owner.id },
        });
        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app: FastifyInstance) => {
                const response = await app.inject({
                    method: "PATCH",
                    url: `/v2/sessions/${session.id}`,
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": owner.id,
                        "x-happier-account-stored-content-protocol": "2",
                    },
                    payload: {
                        mode: "owner_migration",
                        expectedAccountEncryptionMode: "e2ee",
                        expectedAccountContentPublicKeyFingerprint:
                            `content-public-key-sha256:${"a".repeat(64)}`,
                        source: {
                            metadataLayoutVersion: 0,
                            metadata: {
                                version: 4,
                                ciphertext: LEGACY_METADATA,
                            },
                            ownerMetadata: null,
                            agentState: {
                                version: 7,
                                ciphertext: LEGACY_AGENT_STATE,
                            },
                        },
                        target: {
                            metadataLayoutVersion: 1,
                            sharedMetadata: {
                                ciphertext: "encrypted-shared",
                            },
                            ownerMetadata:
                                ENCRYPTED_OWNER_METADATA,
                            agentState: {
                                ciphertext: "encrypted-agent",
                            },
                        },
                    },
                });

                expect(response.statusCode, response.body).toBe(409);
                expect(response.json()).toEqual({
                    error:
                        "Session metadata privacy upgrade required",
                    code: "metadata_privacy_upgrade_required",
                });
            },
        );

        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
        })).resolves.toEqual(before);
        await expect(db.accountChange.count({
            where: { accountId: owner.id },
        })).resolves.toBe(changesBefore);
        expect(emitUpdate).not.toHaveBeenCalled();
    });
});

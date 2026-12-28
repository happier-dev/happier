import { randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { ArtifactHumanPresenceLocationV1 } from '@happier-dev/protocol/sessions';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    createSessionHumanPresenceService,
    notifySessionHumanPresenceAccessChanged,
} from './sessionHumanPresenceService';
import { discussionHumanPresenceRoom, sessionHumanPresenceLocationRoom } from './sessionHumanPresenceRooms';

describe('sessionHumanPresenceService O(1) access notification & batched room/edit projection (W14-F)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w14f-presence-cost-',
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.discussionGrant.deleteMany(),
            () => db.discussion.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('notifySessionHumanPresenceAccessChanged does NOT scan unrelated connected sockets on the server', async () => {
        const socketsMap = new Map<string, Socket>();
        let unrelatedRoomScans = 0;
        for (let i = 0; i < 500; i += 1) {
            const id = `unrelated-socket-${i}`;
            const fakeSocket = {
                id,
                connected: true,
                data: { clientType: 'user-scoped', userId: `user-${i}` },
                get rooms() {
                    unrelatedRoomScans += 1;
                    return new Set([id, `session-human-presence:other-session-${i}`]);
                },
            } as unknown as Socket;
            socketsMap.set(id, fakeSocket);
        }

        const io = {
            sockets: {
                sockets: socketsMap,
                adapter: {
                    rooms: new Map<string, Set<string>>(),
                    on: vi.fn(),
                    off: vi.fn(),
                },
            },
            in: vi.fn(() => ({ fetchSockets: async () => [] })),
            to: vi.fn(() => ({ emit: vi.fn() })),
            on: vi.fn(),
            off: vi.fn(),
        } as unknown as Server;

        const service = createSessionHumanPresenceService({ io });
        try {
            notifySessionHumanPresenceAccessChanged({ sessionId: 'target-session-1' });
            await new Promise((resolve) => setTimeout(resolve, 25));
            // Before optimization: iterated all 500 sockets and read .rooms 500 times.
            // After optimization: O(1) schedule([{ sessionId }]) -> 0 unrelated socket scans.
            expect(unrelatedRoomScans).toBe(0);
        } finally {
            service.close();
        }
    });

    it('deduplicates Discussion access checks across sockets sharing (accountId, credential) and batches replaceVisible pending edits', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), name: 'Owner', encryptionMode: 'plain' } });
        const discussion = await db.discussion.create({
            data: {
                ownerAccountId: owner.id,
                createdByAccountId: owner.id,
                encryptionMode: 'plain',
                dataEncryptionKey: new Uint8Array(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: {},
                titleContent: { t: 'plain', v: { v: 1, title: 'Busy room' } },
                lastMessageAt: new Date(),
            },
        });
        const room = discussionHumanPresenceRoom({ discussionId: discussion.id });

        // 16 sockets belonging to the same owner account with identical present_user credentials.
        const roomSockets = Array.from({ length: 16 }, (_, idx) => ({
            id: `sock-${idx}`,
            connected: true,
            data: {
                clientType: 'user-scoped' as const,
                userId: owner.id,
                authAuthority: 'present_user' as const,
                authTokenKind: 'account' as const,
                authenticationEvidence: [],
            },
            rooms: new Set([`sock-${idx}`, room]),
            leave: vi.fn(async () => undefined),
            join: vi.fn(async () => undefined),
        }));

        const emitted: unknown[] = [];
        const io = {
            sockets: {
                sockets: new Map(roomSockets.map((s) => [s.id, s])),
                adapter: {
                    rooms: new Map([[room, new Set(roomSockets.map((s) => s.id))]]),
                    on: vi.fn(),
                    off: vi.fn(),
                },
            },
            in: vi.fn(() => ({ fetchSockets: async () => roomSockets })),
            to: vi.fn(() => ({
                emit: (_event: string, payload: unknown) => {
                    emitted.push(payload);
                },
            })),
            on: vi.fn(),
            off: vi.fn(),
        } as unknown as Server;

        const service = createSessionHumanPresenceService({ io });
        try {
            const { summary: projectSummary } = await captureSqlTelemetry(async () => {
                service.schedule([{ discussionId: discussion.id }]);
                await vi.waitFor(() => expect(emitted.length).toBeGreaterThanOrEqual(1), { timeout: 5_000 });
            });

            // Before optimization: 16 sequential resolveDiscussionContextInTx calls (~50+ ORM queries).
            // After optimization: 1 access check for the deduplicated (accountId, credential) (<= 10 ORM queries).
            expect(projectSummary?.ormCount ?? Infinity).toBeLessThanOrEqual(10);

            // Now test replaceVisible with 15 pending edits across 15 distinct Sessions.
            const sessionIds: string[] = [];
            for (let i = 0; i < 15; i += 1) {
                const session = await db.session.create({
                    data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
                });
                sessionIds.push(session.id);
            }

            const editorSocket = {
                id: 'editor-sock',
                connected: true,
                data: {
                    clientType: 'user-scoped' as const,
                    userId: owner.id,
                    authAuthority: 'present_user' as const,
                    authTokenKind: 'account' as const,
                    authenticationEvidence: [],
                },
                rooms: new Set(['editor-sock']),
                leave: vi.fn(async () => undefined),
                join: vi.fn(async () => undefined),
            } as unknown as Socket;

            const edits = sessionIds.map((sessionId, idx) => ({ sessionId, holdId: `hold-${idx}` }));
            const { result: replaceResult, summary: replaceSummary } = await captureSqlTelemetry(() =>
                service.replaceVisible(editorSocket, owner.id, [], [], edits),
            );

            expect(replaceResult.admittedPendingMessageEdits).toHaveLength(15);
            // Before optimization: 15 sequential resolveSessionAccessForOperation calls (~30+ ORM queries).
            // After optimization: 1 batched resolveEffectiveSessionAccessForSessionsInTx call (<= 12 ORM queries).
            expect(replaceSummary?.ormCount ?? Infinity).toBeLessThanOrEqual(12);

            // A person who only keeps an Artifact open asks nothing about Sessions, so no Session access is read.
            const artifactLocation = { kind: 'artifact', artifactId: randomUUID() } satisfies ArtifactHumanPresenceLocationV1;
            const artifactSocket = { ...editorSocket, rooms: new Set(['editor-sock', sessionHumanPresenceLocationRoom(artifactLocation)]) } as unknown as Socket;
            const { result: artifactOnly, summary: artifactSummary } = await captureSqlTelemetry(() =>
                service.replaceVisible(artifactSocket, owner.id, [], [], [], [artifactLocation]),
            );
            expect(artifactOnly.admittedArtifactLocations).toEqual([artifactLocation]);
            expect(artifactSummary?.ormCount).toBe(0);
        } finally {
            service.close();
        }
    });
});

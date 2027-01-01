import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
    SESSION_OWNER_DISPLAY_PURPOSE_V1,
    SESSION_SHARED_DISPLAY_PURPOSE_V1,
    SessionDisplayProjectionV1Schema,
} from "@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1";

import { sessionUpdateHandler } from "@/app/api/socket/sessionUpdateHandler";
import { createFakeSocket, getSocketHandler } from "@/app/api/testkit/socketHarness";
import { eventRouter, type ClientConnection } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import { decodeSessionStoredContent, withSessionContentSelect } from "@/storage/sessionMachineStoredContent";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

// G owns the Session; M owns the Machine whose restricted Session process runs it.
// The process holds M's Machine bearer, a signed proof for G's one Session and
// the Session key. Its socket admission is injected exactly as the handshake
// stores it; the handler, the tuple writer and SQLite are real.

const ownerEnvelope = { t: "plain", v: { v: 1, workspace: { name: "G owner only" } } } as const;
const ownerDisplay = {
    t: "plain",
    v: { v: 1, audience: "owner", purpose: SESSION_OWNER_DISPLAY_PURPOSE_V1, display: { v: 1, name: "G owner only" } },
} as const;

function sharedMetadata(text: string): string {
    return JSON.stringify({ v: 1, summary: { text, updatedAt: 1 } });
}

function display(sourceMetadataVersion: number, owner: unknown = ownerDisplay) {
    return {
        v: 1,
        sourceMetadataVersion,
        metadataLayoutVersion: 1,
        shared: { t: "plain", v: { v: 1, audience: "shared", purpose: SESSION_SHARED_DISPLAY_PURPOSE_V1,
            display: { v: 1, summaryText: "shared" } } },
        owner,
    };
}

function agentStatePatch(overrides: Record<string, unknown> = {}) {
    return {
        mode: "owner",
        metadataLayoutVersion: 1,
        expectedOwnerMetadata: ownerEnvelope,
        ownerMetadata: ownerEnvelope,
        sharedMetadata: { ciphertext: sharedMetadata("after"), expectedVersion: 0 },
        displayProjectionV1: display(1),
        agentState: { ciphertext: JSON.stringify({ requests: {}, thinking: true }), expectedVersion: 1 },
        ...overrides,
    };
}

describe("restricted Session socket Agent-state tuple", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-restricted-session-agent-state-",
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" },
        });
    }, 120_000);
    afterAll(async () => await harness.close());

    async function seedSession(accountId: string) {
        expect(SessionDisplayProjectionV1Schema.safeParse(display(0)).success).toBe(true);
        return await db.session.create({ data: {
            accountId,
            tag: randomUUID(),
            encryptionMode: "plain",
            metadataLayoutVersion: 1,
            metadata: sharedMetadata("before"),
            metadataVersion: 0,
            ownerMetadata: JSON.stringify(ownerEnvelope),
            agentState: JSON.stringify({ requests: {} }),
            agentStateVersion: 1,
            displayProjectionV1: JSON.stringify(display(0)),
        } });
    }

    async function readTuple(sessionId: string) {
        const row = await db.session.findUnique({
            where: { id: sessionId },
            select: withSessionContentSelect({
                metadata: true, metadataVersion: true, ownerMetadata: true,
                agentState: true, agentStateVersion: true, displayProjectionV1: true,
            }),
        }).then(decodeSessionStoredContent);
        if (!row) throw new Error(`missing Session ${sessionId}`);
        return {
            metadata: row.metadata, metadataVersion: row.metadataVersion, ownerMetadata: row.ownerMetadata,
            agentState: row.agentState, agentStateVersion: row.agentStateVersion,
            displayProjectionV1: row.displayProjectionV1 === null ? null : JSON.parse(row.displayProjectionV1) as unknown,
        };
    }

    async function createFixture() {
        const sessionOwner = await db.account.create({ data: { publicKey: `g-${randomUUID()}`, encryptionMode: "plain" } });
        const machineOwner = await db.account.create({ data: { publicKey: `m-${randomUUID()}`, encryptionMode: "e2ee" } });
        const session = await seedSession(sessionOwner.id);
        const machineId = `machine-${randomUUID()}`;
        const socket = createFakeSocket({ data: {
            authAuthority: "session_runtime",
            userId: sessionOwner.id,
            signedCredential: { accountId: machineOwner.id },
            sessionScopedBinding: { accountId: sessionOwner.id, sessionId: session.id, machineId, proof: "machine-access-key" },
            ephemeralRunnerAdmission: {
                kind: "restricted-session",
                sessionId: session.id,
                scope: { kind: "runtime-socket", accountId: sessionOwner.id, homeId: "home", machineId,
                    installationId: `installation-${randomUUID()}`, tag: session.tag },
                binding: {},
            },
        } });
        const connection = { connectionType: "session-scoped", socket, userId: sessionOwner.id,
            sessionId: session.id } as unknown as ClientConnection;
        sessionUpdateHandler(sessionOwner.id, connection.socket, connection);
        const send = async (payload: unknown) => {
            const acks: unknown[] = [];
            await getSocketHandler(socket, "update-state")(payload, (ack: unknown) => acks.push(ack));
            return acks;
        };
        return { sessionOwner, machineOwner, session, connection, send };
    }

    it("writes G's Agent state as G for the bound Session and publishes it", async () => {
        const { sessionOwner, machineOwner, session, connection, send } = await createFixture();
        expect(machineOwner.id).not.toBe(sessionOwner.id);
        const emit = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => undefined);
        try {
            const patch = agentStatePatch();
            expect(await send({ sid: session.id, patch })).toEqual([{
                success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 1 }, agentState: { version: 2 },
            }]);
            expect(await readTuple(session.id)).toEqual({
                metadata: sharedMetadata("after"),
                metadataVersion: 1,
                ownerMetadata: JSON.stringify(ownerEnvelope),
                agentState: patch.agentState.ciphertext,
                agentStateVersion: 2,
                displayProjectionV1: display(1),
            });
            expect(emit.mock.calls.map(([publication]) => publication)
                .filter(publication => publication.payload.body.t === "update-session")).toEqual([
                expect.objectContaining({ userId: sessionOwner.id, skipSenderConnection: connection,
                    payload: expect.objectContaining({ body: expect.objectContaining({ id: session.id }) }) }),
            ]);
        } finally { emit.mockRestore(); }
    });

    it("refuses a proof for one Session writing G's other Session or another Account's Session", async () => {
        const { sessionOwner, send } = await createFixture();
        const ownOther = await seedSession(sessionOwner.id);
        const stranger = await db.account.create({ data: { publicKey: `x-${randomUUID()}`, encryptionMode: "plain" } });
        const strangers = await seedSession(stranger.id);
        const before = [await readTuple(ownOther.id), await readTuple(strangers.id)];
        const emit = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => undefined);
        try {
            expect(await send({ sid: ownOther.id, patch: agentStatePatch() })).toEqual([{ error: "forbidden" }]);
            expect(await send({ sid: strangers.id, patch: agentStatePatch() })).toEqual([{ error: "forbidden" }]);
            expect([await readTuple(ownOther.id), await readTuple(strangers.id)]).toEqual(before);
            expect(emit).not.toHaveBeenCalled();
        } finally { emit.mockRestore(); }
    });

    it("refuses a changed owner envelope, a dropped or changed owner display, and a present-user field", async () => {
        const { session, send } = await createFixture();
        const before = await readTuple(session.id);
        const refused = [
            agentStatePatch({ ownerMetadata: { t: "plain", v: { v: 1, workspace: { name: "rewritten on M" } } } }),
            agentStatePatch({ displayProjectionV1: undefined }),
            agentStatePatch({ displayProjectionV1: display(1, { ...ownerDisplay,
                v: { ...ownerDisplay.v, display: { v: 1, name: "renamed on M" } } }) }),
            agentStatePatch({ projectKey: "project-chosen-on-m" }),
            agentStatePatch({ usageLimitWaitV1: { status: "armed", dueAtMs: Date.now() + 60_000 } }),
            agentStatePatch({ usageLimitWaitV1: { status: "cleared", dueAtMs: null } }),
        ];
        for (const patch of refused) {
            expect(await send({ sid: session.id, patch })).toEqual([{ error: "forbidden" }]);
        }
        expect(await readTuple(session.id)).toEqual(before);
    });
});

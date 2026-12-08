import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { resolveSocketRpcSessionAuthorization } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';

const rpcAdmitSessionFindUniqueMock = vi.hoisted(() => vi.fn());
vi.mock('@/storage/db', async () => {
    const { inTxPostgresControlStatementMock } = await import('../../testkit/dbMocks');
    const boundary = {
        ...inTxPostgresControlStatementMock,
        session: { findUnique: rpcAdmitSessionFindUniqueMock },
        teamMembership: { findFirst: vi.fn(async () => null) },
    };
    return {
        db: {
            ...boundary,
            $transaction: async (fn: (tx: typeof boundary) => Promise<unknown>) => fn(boundary),
        },
    };
});
import { admitSessionRpc } from './admitSessionRpc';
import { describe, expect, it, vi } from "vitest";

import { selectRpcTarget } from "./rpcTargetSelection";
import type { Socket } from 'socket.io';
import { registerUiFocusSocketEvent } from '../registerUiFocusSocketEvent';

function createCandidate(id: string) {
    return {
        id,
        timeout: vi.fn(),
    };
}

describe("selectRpcTarget", () => {
    it('narrows candidate discovery and exact selection to clients holding the requested Session', () => {
        const holder = { ...createCandidate('holder'), data: { uiSessionIds: ['session-a'] } };
        const other = { ...createCandidate('other'), data: { uiSessionIds: ['session-b'] } };
        const answeringClient = { requireSingle: true as const, includeCandidates: true as const, sessionId: 'session-a' };
        expect(selectRpcTarget({ targets: [other, holder], answeringClient })).toMatchObject({
            type: 'target', target: holder, clientIds: ['holder'], clients: [{ id: 'holder' }],
        });
        expect(selectRpcTarget({ targets: [other, holder], answeringClient: { ...answeringClient, clientId: other.id } }))
            .toEqual({ type: 'not-available' });
        expect(selectRpcTarget({ targets: [other, holder], excludedSocketId: holder.id, answeringClient }))
            .toEqual({ type: 'not-available' });
    });
    it('projects candidates only for discovery or ambiguity, never ordinary successful calls', () => {
        let labelReads = 0;
        const target = { ...createCandidate('app'), data: { get rpcDeviceLabel() { labelReads += 1; return 'My phone'; } } };
        const targets = [target];
        expect(selectRpcTarget({ targets, answeringClient: { requireSingle: true } })).not.toHaveProperty('clients');
        expect(labelReads).toBe(0);
        expect(selectRpcTarget({ targets, answeringClient: { requireSingle: true, includeCandidates: true } }))
            .toMatchObject({ clients: [{ id: 'app', deviceLabel: 'My phone' }] });
        expect(labelReads).toBeGreaterThan(0);
    });

    it('uses the latest pushed focus fact, but never overrides an exact client or breaks ties', () => {
        const clock = vi.spyOn(Date, 'now');
        const candidate = (id: string) => {
            let receive!: (input: unknown) => void;
            const socket = { ...createCandidate(id), connected: true,
                data: { clientType: 'user-scoped', clientPurpose: 'sync' } as Record<string, unknown>,
                on: (_event: string, listener: typeof receive) => { receive = listener; } };
            registerUiFocusSocketEvent(socket as unknown as Socket);
            return { socket, focus: (focused: boolean) => receive({ computer: true, focused }) };
        };
        try {
            const older = candidate('client-a');
            const latest = candidate('client-b');
            clock.mockReturnValue(10);
            older.focus(true);
            older.focus(false);
            clock.mockReturnValue(20);
            latest.focus(true);
            const targets = [latest.socket, older.socket];
            expect(selectRpcTarget({ targets, answeringClient: { requireSingle: true } }))
                .toMatchObject({ type: 'target', target: latest.socket });
            expect(selectRpcTarget({ targets, answeringClient: { requireSingle: true, clientId: older.socket.id } }))
                .toMatchObject({ type: 'target', target: older.socket });
            older.focus(true);
            expect(selectRpcTarget({ targets, answeringClient: { requireSingle: true } })).toMatchObject({ type: 'ambiguous' });
        } finally { clock.mockRestore(); }
    });
    it('selects only the exact answering client and never substitutes a disconnected selection', () => {
        const first = createCandidate('client-a');
        const selected = createCandidate('client-b');
        expect(selectRpcTarget({ targets: [first, selected], answeringClient: { clientId: selected.id } }))
            .toMatchObject({ type: 'target', target: selected });
        expect(selectRpcTarget({ targets: [first], answeringClient: { clientId: selected.id } }))
            .toEqual({ type: 'not-available' });
    });

    it('refuses ambiguous mutations while preserving unselected reads and sole eligible clients', () => {
        const first = createCandidate('client-a');
        const second = createCandidate('client-b');
        expect(selectRpcTarget({ targets: [first, second], answeringClient: { requireSingle: true } }))
            .toEqual({ type: 'ambiguous', clientIds: ['client-a', 'client-b'],
                clients: [{ id: 'client-a', deviceLabel: null }, { id: 'client-b', deviceLabel: null }] });
        expect(selectRpcTarget({ targets: [first, second] })).toMatchObject({ type: 'target', target: first });
        expect(selectRpcTarget({ targets: [first, second], excludedSocketId: first.id, answeringClient: { requireSingle: true } }))
            .toMatchObject({ type: 'target', target: second });
    });
    it("rejects a self-call when the caller is the only available target", () => {
        expect(selectRpcTarget({
            targets: [createCandidate("caller-socket")],
            excludedSocketId: "caller-socket",
        })).toEqual({
            type: "self-call",
        });
    });

    it("chooses a non-caller target when both the caller and another socket are present", () => {
        const caller = createCandidate("caller-socket");
        const target = createCandidate("target-socket");

        expect(selectRpcTarget({
            targets: [caller, target],
            excludedSocketId: "caller-socket",
        })).toEqual({
            type: "target",
            target,
            hadMultipleTargets: true,
        });
    });

    it("chooses deterministically when more than one non-caller target is present", () => {
        const targetB = createCandidate("target-b");
        const targetA = createCandidate("target-a");

        expect(selectRpcTarget({
            targets: [targetB, targetA],
        })).toEqual({
            type: "target",
            target: targetA,
            hadMultipleTargets: true,
        });
    });
});

describe("admitSessionRpc cost contracts (W43-B)", () => {
    it("skips Socket.IO and presence machine lookup for unrestricted, session-scoped, and grant-denied API tokens", async () => {
        rpcAdmitSessionFindUniqueMock.mockReset();
        rpcAdmitSessionFindUniqueMock.mockResolvedValue({
            id: "sess_1",
            accountId: "user-1",
            primaryTeamId: null,
            account: { status: "active" },
            currentStorageState: "hosted",
            seq: 0,
            acceptedThroughServerSeq: null,
            materializationPublicationId: null,
            materializedThroughSourceAt: null,
            publishedThroughServerSeq: null,
            grants: [],
        });
        const fetchSockets = vi.fn(async () => [{
            data: {
                sessionPublisherAuthority: {
                    v: 1,
                    accountId: "user-1", sessionId: "sess_1", machineId: "machine-1",
                    committedFenceMs: 1000, publisherGeneration: "1",
                },
            },
        }]);
        const io = { in: vi.fn(() => ({ fetchSockets })) } as unknown as Parameters<typeof admitSessionRpc>[0]["io"];
        const resolveProjectedCurrentPublisher = vi.fn(async () => ({
            accountId: "user-1", sessionId: "sess_1", machineId: "machine-1",
            committedFence: new Date(1000), publisherGeneration: 1n,
        }));
        const presence = { resolveProjectedCurrentPublisher } as unknown as NonNullable<Parameters<typeof admitSessionRpc>[0]["presence"]>;
        const readRule = resolveSocketRpcSessionAuthorization(SESSION_RPC_METHODS.SESSION_WORK_STATE_GET)!;
        const startRule = resolveSocketRpcSessionAuthorization(SESSION_RPC_METHODS.SESSION_COMPACT)!;
        const auth = { env: process.env, authority: "account_automation" as const, authenticationEvidence: undefined };
        const makePrincipal = (grant: typeof API_TOKEN_FULL_GRANT_V1) => ({
            accountId: "user-1", principalId: "user-1", credentialId: "cred-1",
            authority: "account_automation" as const, expiresAt: null, parentTokenId: null, embedConfig: null, grant,
        });

        // 1. Unrestricted PAT (targets: null) -> 0 Socket.IO / 0 presence calls
        const fullRes = await admitSessionRpc({
            actorAccountId: "user-1", credentialAccountId: "user-1", sessionId: "sess_1",
            rule: readRule, authentication: auth, tokenAuthentication: auth,
            viewerPrincipal: makePrincipal(API_TOKEN_FULL_GRANT_V1), io, presence,
        });
        expect(fullRes.status).toBe("allowed");
        expect(fetchSockets).toHaveBeenCalledTimes(0);
        expect(resolveProjectedCurrentPublisher).toHaveBeenCalledTimes(0);

        // 2. Session-scoped matching PAT -> 0 Socket.IO / 0 presence calls
        const sessRes = await admitSessionRpc({
            actorAccountId: "user-1", credentialAccountId: "user-1", sessionId: "sess_1",
            rule: readRule, authentication: auth, tokenAuthentication: auth,
            viewerPrincipal: makePrincipal({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: ["sess_1"], machines: [] } }),
            io, presence,
        });
        expect(sessRes.status).toBe("allowed");
        expect(fetchSockets).toHaveBeenCalledTimes(0);
        expect(resolveProjectedCurrentPublisher).toHaveBeenCalledTimes(0);

        // 3. Action-denied & non-matching non-machine PAT -> 0 Socket.IO / 0 presence / 0 DB queries
        rpcAdmitSessionFindUniqueMock.mockClear();
        const deniedAction = await admitSessionRpc({
            actorAccountId: "user-1", credentialAccountId: "user-1", sessionId: "sess_1",
            rule: startRule, authentication: auth, tokenAuthentication: auth,
            viewerPrincipal: makePrincipal({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ["session.list"] } }),
            io, presence,
        });
        expect(deniedAction).toEqual({ status: "unavailable" });
        const deniedSession = await admitSessionRpc({
            actorAccountId: "user-1", credentialAccountId: "user-1", sessionId: "sess_1",
            rule: readRule, authentication: auth, tokenAuthentication: auth,
            viewerPrincipal: makePrincipal({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: ["sess_other"], machines: [] } }),
            io, presence,
        });
        expect(deniedSession).toEqual({ status: "unavailable" });
        expect(fetchSockets).toHaveBeenCalledTimes(0);
        expect(rpcAdmitSessionFindUniqueMock).toHaveBeenCalledTimes(0);

        // 4. Machine-scoped PAT STILL resolves session machine via Socket.IO + presence
        const machineAllowed = await admitSessionRpc({
            actorAccountId: "user-1", credentialAccountId: "user-1", sessionId: "sess_1",
            rule: readRule, authentication: auth, tokenAuthentication: auth,
            viewerPrincipal: makePrincipal({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: ["machine-1"] } }),
            io, presence,
        });
        expect(machineAllowed.status).toBe("allowed");
        expect(fetchSockets).toHaveBeenCalledTimes(1);
        expect(resolveProjectedCurrentPublisher).toHaveBeenCalledTimes(1);

        const machineDenied = await admitSessionRpc({
            actorAccountId: "user-1", credentialAccountId: "user-1", sessionId: "sess_1",
            rule: readRule, authentication: auth, tokenAuthentication: auth,
            viewerPrincipal: makePrincipal({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: ["machine-other"] } }),
            io, presence,
        });
        expect(machineDenied).toEqual({ status: "unavailable" });
        expect(fetchSockets).toHaveBeenCalledTimes(2);
    });
});

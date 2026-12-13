import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createAccountCursorRawQueryTransactionModel,
    createEmptySessionFollowEdgeTransactionModel,
    createPrismaTransactionBoundary,
} from '@/app/api/testkit/txHarness';
import { inTxPostgresControlStatementMock } from '@/app/api/testkit/dbMocks';

import { deleteOwnedSession } from './deleteOwnedSession';

// Keep SQL construction real while this test supplies the database boundary.
vi.mock('@/storage/prisma', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/prisma')>();
    return { ...actual, getActivePrismaRuntime: () => actual.prismaRuntime };
});

const emitUpdate = vi.hoisted(() => vi.fn());
// Socket emission is the transport boundary; deletion and change projection stay real.
vi.mock('@/app/events/eventRouter', async () => {
    const actual = await vi.importActual<typeof import('@/app/events/eventRouter')>('@/app/events/eventRouter');
    return { ...actual, eventRouter: { ...actual.eventRouter, emitUpdate } };
});

const randomKeyNaked = vi.hoisted(() => vi.fn()
    .mockReturnValueOnce('upd-owner')
    .mockReturnValueOnce('upd-u2'));
vi.mock('@/utils/keys/randomKeyNaked', () => ({ randomKeyNaked }));

const upsertAccountChange = vi.fn(async () => ({}));
const allocateAccountSeq = vi.fn(async (params: { where: { id: string } }) => ({
    seq: params.where.id === 'owner' ? 301 : 302,
}));
const findAudienceAccounts = vi.fn();
const findMachine = vi.fn(async () => ({ active: false, installationId: 'installation-1' }));
const findSession = vi.fn(async () => ({
    accountId: 'owner',
    account: { status: 'active' },
    seq: 0,
    currentStorageState: 'hosted',
    acceptedThroughServerSeq: null,
    materializationPublicationId: null,
    materializedThroughSourceAt: null,
    publishedThroughServerSeq: null,
    grants: [],
    
    teamCredentialBindings: [],
}));

vi.mock('@/utils/logging/log', () => ({ log: vi.fn() }));

const findFirst = vi.fn();
const claimSession = vi.fn(async () => ({ count: 1 }));
const deleteSession = vi.fn(async () => ({ count: 1 }));
const deleteMessages = vi.fn(async () => ({ count: 2 }));
const deleteReports = vi.fn(async () => ({ count: 1 }));
const deleteAccessKeys = vi.fn(async () => ({ count: 1 }));
const deleteLiveActivityTargets = vi.fn(async () => ({ count: 0 }));
const findRunnerActivation = vi.fn(async () => null);
const findSessionDraft = vi.fn(async () => null);
const findSessionDrafts = vi.fn(async () => []);

function createTx() {
    return {
            machine: { findUnique: findMachine },
            ...inTxPostgresControlStatementMock,
            $executeRaw: async () => 0,
            // Prisma's SQLite metadata fence is a no-op row write at the database boundary.
            $executeRawUnsafe: async (query: string, ...values: unknown[]) => {
                if (query === 'UPDATE "Account" SET "settingsVersion" = "settingsVersion" WHERE "id" = ?') return 1;
                return inTxPostgresControlStatementMock.$executeRawUnsafe(query, ...values);
            },
            simpleCache: { findUnique: async () => null },
            session: {
                findFirst,
                findUnique: findSession,
                findMany: async () => [{ ...await findSession(), id: 's1' }],
                updateMany: claimSession,
                deleteMany: deleteSession,
            },
            account: { findMany: findAudienceAccounts, update: allocateAccountSeq },
            accountChange: { findUnique: async () => null, upsert: upsertAccountChange },
            $queryRawUnsafe: async (query: string, ...values: unknown[]) => {
                if (query === 'SELECT "id" FROM "Session" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR NO KEY UPDATE') {
                    const sessionIds = values[0];
                    if (!Array.isArray(sessionIds) || sessionIds.some(id => typeof id !== 'string')) {
                        throw new Error('Session lock query requires Session ids');
                    }
                    return sessionIds.filter(id => id === 's1').map(id => ({ id }));
                }
                if (query === 'SELECT "id" FROM "Session" WHERE "id" = $1 FOR UPDATE') {
                    return values[0] === 's1' ? [{ id: 's1' }] : [];
                }
                return createAccountCursorRawQueryTransactionModel({
                    account: { update: allocateAccountSeq },
                    accountChange: { upsert: upsertAccountChange },
                })(query, ...values);
            },
            sessionGrant: { findMany: async () => [] },
            sessionTeamCredentialBinding: { findMany: async () => [] },
            
            
            sessionMessage: { deleteMany: deleteMessages },
            usageReport: { deleteMany: deleteReports },
            usageEvent: { groupBy: async () => [] },
            accessKey: { deleteMany: deleteAccessKeys, findMany: async () => [] },
            accountLiveActivityTarget: { deleteMany: deleteLiveActivityTargets },
            artifact: { findMany: async () => [] },
            ephemeralRunnerActivation: { findFirst: findRunnerActivation },
            sessionFollowEdge: createEmptySessionFollowEdgeTransactionModel(),
            automation: { findMany: async () => [] },
            automationTrigger: { findMany: async () => [] },
            userKVStore: { findMany: findSessionDrafts, findUnique: findSessionDraft },
    };
}

// Substitute Prisma only, preserving real transaction context and after-commit publication.
vi.mock('@/storage/db', () => ({
    db: new Proxy({}, {
        get(_target, property) {
            if (property === '$transaction') return createPrismaTransactionBoundary(createTx);
            return Reflect.get(createTx(), property);
        },
    }),
}));

function seedDeleteTarget(metadataLayoutVersion: 0 | 1, recipientAccountIds: string[]): void {
    findFirst.mockResolvedValueOnce({
        id: 's1',
        accountId: 'owner',
        active: false,
        metadataLayoutVersion,
        updatedAt: new Date('2025-01-01T00:00:00.000Z'),
    });
    findAudienceAccounts.mockResolvedValue(recipientAccountIds.map(id => ({ id })));
}

describe('deleteOwnedSession', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        findMachine.mockReset().mockResolvedValue({ active: false, installationId: 'installation-1' });
    });

    it('deletes a session by id for system-initiated retention and emits owner + share updates', async () => {
        const { log } = await import('@/utils/logging/log');
        seedDeleteTarget(0, ['owner', 'u2']);

        const ok = await deleteOwnedSession({ sessionId: 's1', reason: 'retention_policy' });

        expect(ok).toEqual({ ok: true });
        expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 's1' },
        }));
        expect(upsertAccountChange).toHaveBeenCalledWith(expect.objectContaining({
            create: expect.objectContaining({
            accountId: 'owner',
            kind: 'session',
            entityId: 's1',
            hint: { lifecycle: 'deleted', v: 1 },
            }),
        }));
        expect(upsertAccountChange).toHaveBeenCalledWith(expect.objectContaining({
            create: expect.objectContaining({
            accountId: 'u2',
            kind: 'session',
            entityId: 's1',
            hint: { lifecycle: 'deleted', v: 1 },
            }),
        }));
        expect(claimSession.mock.invocationCallOrder[0]!).toBeLessThan(
            upsertAccountChange.mock.invocationCallOrder[0]!,
        );
        expect(deleteMessages.mock.invocationCallOrder[0]!).toBeLessThan(
            upsertAccountChange.mock.invocationCallOrder[0]!,
        );
        expect(deleteMessages).toHaveBeenCalledWith({ where: { sessionId: 's1' } });
        expect(deleteReports).toHaveBeenCalledWith({ where: { sessionId: 's1' } });
        expect(deleteAccessKeys).toHaveBeenCalledWith({ where: { sessionId: 's1' } });
        expect(deleteSession).toHaveBeenCalledWith({ where: { id: 's1' } });
        expect(log).toHaveBeenCalledWith(
            expect.objectContaining({
                module: 'session-delete',
                sessionId: 's1',
                deletedMessages: 2,
                deletedReports: 1,
                deletedAccessKeys: 1,
            }),
            'Session deleted successfully',
        );
        const deletionUpdates = emitUpdate.mock.calls.filter(([update]) => update.payload.body.t === 'delete-session');
        expect(deletionUpdates).toHaveLength(2);
        expect(deletionUpdates).toEqual(expect.arrayContaining([
            [expect.objectContaining({
                userId: 'owner',
                recipientFilter: { type: 'user-scoped-only' },
            })],
            [expect.objectContaining({
                userId: 'u2',
                recipientFilter: { type: 'user-scoped-only' },
            })],
        ]));
    });

    it('contains an after-commit deletion publication failure without an unhandled rejection', async () => {
        const publicationFailure = new Error('recipient transport unavailable');
        emitUpdate.mockImplementationOnce(() => {
            throw publicationFailure;
        });
        seedDeleteTarget(0, ['owner']);

        const result = await deleteOwnedSession({ sessionId: 's1', reason: 'retention_policy' });

        expect(result).toEqual({ ok: true });
        await vi.waitFor(async () => {
            const { log } = await import('@/utils/logging/log');
            expect(log).toHaveBeenCalledWith(
                expect.objectContaining({
                    module: 'session-publication',
                    sessionId: 's1',
                    level: 'warn',
                }),
                expect.any(String),
            );
        });
    });

    it('returns false when an explicit ownerAccountId does not match', async () => {
        findFirst.mockResolvedValueOnce(null);

        const ok = await deleteOwnedSession({
            sessionId: 's1',
            ownerAccountId: 'owner',
            reason: 'user_request',
        });

        expect(ok).toEqual({ ok: false, error: 'not-found' });
        expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 's1', accountId: 'owner' }),
        }));
        expect(deleteSession).not.toHaveBeenCalled();
    });

    it.each([false, true])('deletes an own active Session on a stopped shared Machine only; machine active=%s', async active => {
        const { SessionInputMachineTargetV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
        findMachine.mockResolvedValueOnce({ active, installationId: 'installation-1' });
        findFirst.mockResolvedValueOnce({ id: 's1', accountId: 'owner', active: true, archivedAt: null,
            runtimeMachineTarget: SessionInputMachineTargetV1Schema.parse({ homeId: 'home-1', accountId: 'owner',
                sessionId: 's1', machineId: 'shared-machine', installationId: 'installation-1' }),
            metadataLayoutVersion: 1, updatedAt: new Date('2025-01-01T00:00:00.000Z') });
        findAudienceAccounts.mockResolvedValue([{ id: 'owner' }]);
        expect(await deleteOwnedSession({ sessionId: 's1', ownerAccountId: 'owner', reason: 'user_request' }))
            .toEqual(active ? { ok: false, error: 'active' } : { ok: true });
        expect(deleteSession).toHaveBeenCalledTimes(active ? 0 : 1);
    });

    it('refuses a caller-initiated delete while the Session is active', async () => {
        findFirst.mockResolvedValueOnce({
            id: 's1',
            accountId: 'owner',
            active: true,
            metadataLayoutVersion: 1,
            updatedAt: new Date('2025-01-01T00:00:00.000Z'),
        });

        const result = await deleteOwnedSession({
            sessionId: 's1',
            ownerAccountId: 'owner',
            reason: 'user_request',
        });

        expect(result).toEqual({ ok: false, error: 'active' });
        expect(claimSession).not.toHaveBeenCalled();
        expect(deleteSession).not.toHaveBeenCalled();
        expect(emitUpdate).not.toHaveBeenCalled();
    });

    it('merges a sessionWhereGuard into the transactional lookup for retention safety', async () => {
        findFirst.mockResolvedValueOnce(null);

        const params: Parameters<typeof deleteOwnedSession>[0] & {
            sessionWhereGuard: {
                updatedAt: { lt: Date };
                lastActiveAt: { lt: Date };
            };
        } = {
            sessionId: 's1',
            reason: 'retention_policy',
            sessionWhereGuard: {
                updatedAt: { lt: new Date('2025-01-01T00:00:00.000Z') },
                lastActiveAt: { lt: new Date('2025-01-01T00:00:00.000Z') },
            },
        };

        const ok = await deleteOwnedSession(params);

        expect(ok).toEqual({ ok: false, error: 'not-found' });
        expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 's1',
                updatedAt: { lt: new Date('2025-01-01T00:00:00.000Z') },
                lastActiveAt: { lt: new Date('2025-01-01T00:00:00.000Z') },
            },
        }));
    });

    it('does not let an additional guard replace the exact session or Account owner', async () => {
        findFirst.mockResolvedValueOnce(null);

        const result = await deleteOwnedSession({
            sessionId: 's1',
            ownerAccountId: 'owner',
            reason: 'user_request',
            sessionWhereGuard: {
                id: 'different-session',
                accountId: 'different-owner',
                updatedAt: { lt: new Date('2025-01-01T00:00:00.000Z') },
            },
        });

        expect(result).toEqual({ ok: false, error: 'not-found' });
        expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 's1',
                accountId: 'owner',
                updatedAt: { lt: new Date('2025-01-01T00:00:00.000Z') },
            },
        }));
    });

    it('reports a lost delete condition as a conflict, not as an absent session, and emits nothing', async () => {
        const { log } = await import('@/utils/logging/log');
        seedDeleteTarget(0, ['owner', 'u2']);
        deleteSession.mockResolvedValueOnce({ count: 0 });

        const ok = await deleteOwnedSession({
            sessionId: 's1',
            reason: 'retention_policy',
            sessionWhereGuard: {
                updatedAt: { lt: new Date('2025-01-01T00:00:00.000Z') },
                lastActiveAt: { lt: new Date('2025-01-01T00:00:00.000Z') },
            },
        });

        expect(ok).toEqual({ ok: false, error: 'conflict' });
        expect(deleteSession).toHaveBeenCalledWith({
            where: {
                AND: [
                    { id: 's1' },
                    {
                        updatedAt: { lt: new Date('2025-01-01T00:00:00.000Z') },
                        lastActiveAt: { lt: new Date('2025-01-01T00:00:00.000Z') },
                    },
                ],
            },
        });
        expect(log).not.toHaveBeenCalledWith(
            expect.objectContaining({ module: 'session-delete', sessionId: 's1' }),
            'Session deleted successfully',
        );
        expect(emitUpdate).not.toHaveBeenCalled();
    });

    it('separates a session that is absent or not owned from one whose delete condition was lost', async () => {
        findFirst.mockResolvedValueOnce(null);
        const absent = await deleteOwnedSession({
            sessionId: 's1',
            ownerAccountId: 'owner',
            reason: 'user_request',
        });

        seedDeleteTarget(1, ['owner']);
        claimSession.mockResolvedValueOnce({ count: 0 });
        const conflicted = await deleteOwnedSession({
            sessionId: 's1',
            ownerAccountId: 'owner',
            reason: 'user_request',
        });

        expect(absent).toEqual({ ok: false, error: 'not-found' });
        expect(conflicted).toEqual({ ok: false, error: 'conflict' });
        expect(deleteSession).not.toHaveBeenCalled();
        expect(emitUpdate).not.toHaveBeenCalled();
    });

    it('allows deletion of a layout-1 session without interpreting its stored content', async () => {
        seedDeleteTarget(1, ['owner', 'u2']);

        const result = await deleteOwnedSession({
            sessionId: 's1',
            ownerAccountId: 'owner',
            reason: 'user_request',
        });

        expect(result).toEqual({ ok: true });
        expect(upsertAccountChange).toHaveBeenCalledTimes(2);
        expect(deleteMessages).toHaveBeenCalledOnce();
        expect(deleteSession).toHaveBeenCalledOnce();
    });

    it('keeps legacy layout-0 deletion valid and carries the layout fence into the final delete', async () => {
        seedDeleteTarget(0, ['owner']);

        const result = await deleteOwnedSession({
            sessionId: 's1',
            ownerAccountId: 'owner',
            reason: 'user_request',
        });

        expect(result).toEqual({ ok: true });
        expect(deleteSession).toHaveBeenCalledWith({
            where: {
                AND: [
                    { id: 's1' },
                    {
                        accountId: 'owner',
                        active: false,
                        metadataLayoutVersion: 0,
                    },
                ],
            },
        });
    });

    it('deletes layout 1 with the observed layout guarded atomically', async () => {
        seedDeleteTarget(1, ['owner']);

        const result = await deleteOwnedSession({
            sessionId: 's1',
            ownerAccountId: 'owner',
            reason: 'user_request',
        });

        expect(result).toEqual({ ok: true });
        expect(deleteSession).toHaveBeenCalledWith({
            where: {
                AND: [
                    { id: 's1' },
                    {
                        accountId: 'owner',
                        active: false,
                        metadataLayoutVersion: 1,
                    },
                ],
            },
        });
    });
});

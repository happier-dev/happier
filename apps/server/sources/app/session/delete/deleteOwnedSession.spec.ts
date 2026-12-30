import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createPrismaTransactionBoundary } from '@/app/api/testkit/txHarness';
import { createPortableTransactionFixture, posePortableDbProvider } from '@/app/api/testkit/dbMocks';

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
const findMachine = vi.fn(async () => ({ active: false, accountId: 'machine-owner', installationId: 'installation-1' }));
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

posePortableDbProvider();
function createTx() {
    return createPortableTransactionFixture({
        machine: { findUnique: findMachine },
        session: {
            findFirst,
            findUnique: findSession,
            findMany: async () => [{ ...await findSession(), id: 's1' }],
            updateMany: claimSession,
            deleteMany: deleteSession,
        },
        account: { findMany: findAudienceAccounts, update: allocateAccountSeq },
        accountChange: { upsert: upsertAccountChange },
        sessionMessage: { deleteMany: deleteMessages },
        usageReport: { deleteMany: deleteReports },
        accessKey: { deleteMany: deleteAccessKeys },
        accountLiveActivityTarget: { deleteMany: deleteLiveActivityTargets },
        ephemeralRunnerActivation: { findFirst: findRunnerActivation },
        userKVStore: { findMany: findSessionDrafts, findUnique: findSessionDraft },
    });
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
    findFirst.mockResolvedValue({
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
        findFirst.mockReset().mockResolvedValue(null);
        claimSession.mockReset().mockResolvedValue({ count: 1 });
        deleteSession.mockReset().mockResolvedValue({ count: 1 });
        findMachine.mockReset().mockResolvedValue({ active: false, accountId: 'machine-owner', installationId: 'installation-1' });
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
        findFirst.mockResolvedValue(null);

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
        findMachine.mockResolvedValue({ active, accountId: 'machine-owner', installationId: 'installation-1' });
        findFirst.mockResolvedValue({ id: 's1', accountId: 'owner', active: true, archivedAt: null,
            runtimeMachineTarget: SessionInputMachineTargetV1Schema.parse({ homeId: 'home-1', accountId: 'owner',
                sessionId: 's1', machineId: 'shared-machine', installationId: 'installation-1' }),
            metadataLayoutVersion: 1, updatedAt: new Date('2025-01-01T00:00:00.000Z') });
        findAudienceAccounts.mockResolvedValue([{ id: 'owner' }]);
        expect(await deleteOwnedSession({ sessionId: 's1', ownerAccountId: 'owner', reason: 'user_request' }))
            .toEqual(active ? { ok: false, error: 'active' } : { ok: true });
        expect(deleteSession).toHaveBeenCalledTimes(active ? 0 : 1);
    });

    it('refuses a caller-initiated delete while the Session is active', async () => {
        findFirst.mockResolvedValue({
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
        findFirst.mockResolvedValue(null);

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
        findFirst.mockResolvedValue(null);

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

    it('separates a session that is absent or not owned from one whose delete condition was lost', async () => {
        findFirst.mockResolvedValue(null);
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

import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '@/storage/inTx';
import { inTxPostgresControlStatementMock, installDbModuleMock } from '@/app/api/testkit/dbMocks';

const transaction = vi.fn();
installDbModuleMock(() => ({
    db: {
        $transaction: transaction,
    },
}));

const { inTx } = await import('@/storage/inTx');
const { writeParsedSessionTeamCredentialBindingsInTx } = await import('./sessionBinding');
const { upsertTeamCredentialUsageLimitInTx } = await import('./resourceLimits');
const { readGuestReviewCommentsInTx } = await import('@/app/share/publicArtifactReview');

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('Flow #35 Teams, Credentials & Public Artifact Review W79 performance cost contracts', () => {
    it('#35A: writeParsedSessionTeamCredentialBindingsInTx batch-loads multi-intent resources via findMany instead of N findUnique calls', async () => {
        const findUnique = vi.fn(async () => null);
        const findMany = vi.fn(async () => []);
        const tx = {
            $queryRawUnsafe: vi.fn(async () => [{ revision: null, values: null, policyRevision: null }]),
            session: {
                findUnique: vi.fn(async () => ({
                    id: 'sess-1',
                    accountId: 'acc-1',
                    primaryTeamId: null,
                    active: true,
                    archivedAt: null,
                })),
            },
            sessionTeamCredentialBinding: {
                findFirst: vi.fn(async () => null),
                findUnique: vi.fn(async () => null),
            },
            teamCredentialResource: {
                findUnique,
                findMany,
            },
        } as unknown as Tx;

        const prevFlag = process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED;
        process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED = '1';
        try {
            const result = await writeParsedSessionTeamCredentialBindingsInTx(tx, {
                sessionId: 'sess-1',
                accountId: 'acc-1',
                authentication: { kind: 'bearer', authMethod: 'key', issuedAtMs: Date.now() } as never,
                intents: [
                    {
                        slot: { kind: 'mcp_server', serverId: 'srv-1' },
                        resourceId: 'res-1',
                        expectedResourceRevision: 1,
                        deliveryMode: 'brokered',
                    },
                    {
                        slot: { kind: 'mcp_server', serverId: 'srv-2' },
                        resourceId: 'res-2',
                        expectedResourceRevision: 1,
                        deliveryMode: 'brokered',
                    },
                    {
                        slot: { kind: 'mcp_server', serverId: 'srv-3' },
                        resourceId: 'res-3',
                        expectedResourceRevision: 1,
                        deliveryMode: 'brokered',
                    },
                    {
                        slot: { kind: 'mcp_server', serverId: 'srv-4' },
                        resourceId: 'res-4',
                        expectedResourceRevision: 1,
                        deliveryMode: 'brokered',
                    },
                ] as never,
            });

            // Missing resources still fail closed with access_removed
            expect(result).toEqual({ ok: false, reason: 'access_removed' });
            // BEFORE: looped and called teamCredentialResource.findUnique (0 findMany calls).
            // AFTER: batch-loads all 4 distinct resourceIds in 1 findMany call (0 findUnique calls).
            expect(findMany).toHaveBeenCalledTimes(1);
            expect(findUnique).not.toHaveBeenCalled();
        } finally {
            if (prevFlag === undefined) delete process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED;
            else process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED = prevFlag;
        }
    });

    it('#35B: upsertTeamCredentialUsageLimitInTx fetches groupGrants and memberGrants concurrently via Promise.all', async () => {
        const groupGate = createDeferred<Array<{ deliveryMode: string }>>();
        const groupStartedSignal = createDeferred<void>();
        let groupStarted = false;
        let memberStarted = false;

        const mockTx = {
            ...inTxPostgresControlStatementMock,
            $executeRawUnsafe: vi.fn(async () => 0),
            $queryRawUnsafe: vi.fn(async () => [{ revision: null, values: null, policyRevision: null }]),
            teamCredentialResource: {
                findMany: vi.fn(async () => []),
                findUnique: vi.fn(async (args: { select?: Record<string, unknown> }) => {
                    if (args.select && 'teamId' in args.select && Object.keys(args.select).length === 2) {
                        return { teamId: 'team-1', custodianAccountId: 'acc-1' };
                    }
                    return {
                        id: 'res-1',
                        teamId: 'team-1',
                        custodianAccountId: 'acc-1',
                        displayName: 'API Key',
                        revision: 2,
                        allMembersDeliveryMode: 'brokered',
                        sessionUsePolicy: 'any_session',
                    };
                }),
            },
            team: {
                findUnique: vi.fn(async () => ({
                    id: 'team-1',
                    archivedAt: null,
                    authenticationPolicy: null,
                    planEndsAt: null,
                    paidSeats: 5,
                })),
            },
            account: {
                findUnique: vi.fn(async () => ({ id: 'acc-1', status: 'active' })),
                findMany: vi.fn(async () => [{ id: 'acc-1', encryptionMode: 'plain' }]),
            },
            teamMembership: {
                findUnique: vi.fn(async () => ({
                    id: 'mem-1',
                    role: 'owner',
                    status: 'active',
                    createdAt: new Date('2026-01-01T00:00:00Z'),
                    account: { status: 'active' },
                    provisionedIdentity: null,
                    identityConnectionManagement: null,
                })),
                findMany: vi.fn(async () => [{ accountId: 'acc-1' }]),
                count: vi.fn(async () => 1),
            },
            homeGovernanceAccount: {
                findUnique: vi.fn(async () => null),
            },
            teamCredentialGroupGrant: {
                findMany: vi.fn(async () => {
                    groupStarted = true;
                    groupStartedSignal.resolve();
                    return await groupGate.promise;
                }),
            },
            teamCredentialMemberGrant: {
                findMany: vi.fn(async () => {
                    memberStarted = true;
                    return [];
                }),
            },
            teamCredentialUsageLimit: {
                findUnique: vi.fn(async () => null),
            },
            teamGroup: {
                findUnique: vi.fn(async () => null),
            },
        };

        transaction.mockImplementationOnce(async (fn: (tx: Tx) => Promise<unknown>) => await fn(mockTx as unknown as Tx));

        const prevFlag = process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED;
        const prevDb = process.env.HAPPIER_DB_PROVIDER;
        process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED = '1';
        process.env.HAPPIER_DB_PROVIDER = 'sqlite';
        try {
            const pending = inTx(async (tx) => upsertTeamCredentialUsageLimitInTx(tx, {
                actorAccountId: 'acc-1',
                authentication: { authenticationAuthority: 'present_user' } as never,
                body: {
                    resourceId: 'res-1',
                    expectedRevision: 2,
                    limit: {
                        subjectKind: 'resource',
                        subjectId: '',
                        period: 'day',
                        metric: 'inference_requests',
                        maximum: '100',
                        enabled: true,
                    },
                },
            }));

            await Promise.race([
                groupStartedSignal.promise,
                pending.then((res) => {
                    throw new Error(`upsertTeamCredentialUsageLimitInTx returned before groupGrants.findMany: ${JSON.stringify(res)}`);
                }),
            ]);
            for (let i = 0; i < 6; i += 1) await Promise.resolve();
            expect(groupStarted).toBe(true);
            // BEFORE: memberGrants waited for groupGrants -> memberStarted === false.
            // AFTER: Promise.all starts both concurrently -> memberStarted === true.
            expect(memberStarted).toBe(true);

            groupGate.resolve([]);
            await pending.catch(() => undefined);
        } finally {
            if (prevFlag === undefined) delete process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED;
            else process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED = prevFlag;
            if (prevDb === undefined) delete process.env.HAPPIER_DB_PROVIDER;
            else process.env.HAPPIER_DB_PROVIDER = prevDb;
        }
    });

    it('#35C: readGuestReviewCommentsInTx loads account reactions and guest reactions concurrently via Promise.all', async () => {
        const accountReactionGate = createDeferred<unknown[]>();
        let accountStarted = false;
        let guestStarted = false;

        const tx = {
            discussionMessage: {
                findMany: vi.fn(async () => [{
                    id: 'msg-1',
                    seq: 1,
                    createdAt: new Date('2026-12-01T00:00:00Z'),
                    updatedAt: new Date('2026-12-01T00:00:00Z'),
                    authorAccountId: null,
                    publicShareGuestHash: 'guest-hash-1',
                    publicShareGuestDisplayName: 'Reviewer',
                    publicShareVisibility: 'public',
                    content: { t: 'plain', v: { type: 'text', text: 'Looks good' } },
                }]),
            },
            messageReaction: {
                findMany: vi.fn(async () => {
                    accountStarted = true;
                    return await accountReactionGate.promise;
                }),
            },
            publicShareGuestReaction: {
                findMany: vi.fn(async () => {
                    guestStarted = true;
                    return [];
                }),
            },
        } as unknown as Tx;

        const pending = readGuestReviewCommentsInTx(
            tx,
            {
                share: { reviewDiscussionId: 'disc-1' },
                mode: 'plain',
                guestHash: 'guest-hash-1',
                guestGrantId: 'grant-1',
                review: { commentsEnabled: true },
            } as never,
            { limit: 20 },
        );

        for (let i = 0; i < 8; i += 1) await Promise.resolve();
        expect(accountStarted).toBe(true);
        // BEFORE: serial await blocked guest reactions until account reactions finished -> guestStarted === false.
        // AFTER: Promise.all starts both concurrently -> guestStarted === true.
        expect(guestStarted).toBe(true);

        accountReactionGate.resolve([]);
        const result = await pending;
        expect(result.comments).toHaveLength(1);
    });
});

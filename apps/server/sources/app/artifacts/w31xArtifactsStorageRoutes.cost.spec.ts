import { afterEach, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol';
import type { Tx } from '@/storage/inTx';

const decideArtifactEditProposalMock = vi.hoisted(() => vi.fn());
const emitUpdateMock = vi.hoisted(() => vi.fn());
const readProjectSourcesCustodyInTxMock = vi.hoisted(() => vi.fn());

vi.mock('@/app/artifacts/artifactEditProposalService', () => ({
    decideArtifactEditProposal: decideArtifactEditProposalMock,
}));

vi.mock('@/app/events/eventRouter', () => ({
    eventRouter: { emitUpdate: emitUpdateMock },
    buildUpdateArtifactUpdate: (
        artifactId: string,
        cursor: number,
        updateId: string,
        header: unknown,
        body: { value: string; version: number } | undefined,
    ) => ({ artifactId, cursor, updateId, header, body }),
}));

vi.mock('@/app/projects/sources/projectSourceService', () => ({
    readProjectSourcesCustodyInTx: readProjectSourcesCustodyInTxMock,
}));

vi.mock('@/storage/prisma', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/prisma')>();
    return {
        ...actual,
        getActivePrismaRuntime: () => actual.prismaRuntime,
    };
});

import { decideArtifactEditProposalHttp } from '@/app/api/routes/artifacts/artifactEditProposalRoutes';
import { readReceiptLinkGranteesInTx } from './artifactSourceReaders';
import { readArtifactBytesByAccountInTx, readArtifactStoredSizesInTx } from './artifactStorageService';

afterEach(() => {
    vi.restoreAllMocks();
    decideArtifactEditProposalMock.mockReset();
    emitUpdateMock.mockReset();
    readProjectSourcesCustodyInTxMock.mockReset();
});

describe('W31-X Server Artifacts, Sources & Storage cost contracts', () => {
    it('encodes accepted artifact body base64 once across N recipients instead of N times', async () => {
        const bodyBytes = new Uint8Array(32 * 1024);
        bodyBytes.fill(0x61);
        const recipients = Array.from({ length: 25 }, (_, index) => ({
            accountId: `acct-${index}`,
            cursor: { resolveCursor: () => index + 1 },
        }));
        decideArtifactEditProposalMock.mockResolvedValue({
            ok: true,
            artifactId: 'art-doc-1',
            disposition: { state: 'accepted', decidedAt: 1000, decidedByAccountId: 'acct-0' },
            artifactUpdate: {
                legacySocketPublication: true,
                body: { bytes: bodyBytes, version: 7 },
                recipientUpdates: recipients,
            },
        });

        const encodeSpy = vi.spyOn(privacyKit, 'encodeBase64');
        const response = await decideArtifactEditProposalHttp({
            actorAccountId: 'acct-0',
            decision: 'accept',
            proposalRef: { discussionId: 'disc-1', messageId: 'msg-1' },
        } as never);

        expect(response.statusCode).toBe(200);
        expect(emitUpdateMock).toHaveBeenCalledTimes(25);
        expect(encodeSpy).toHaveBeenCalledTimes(1);
        const expectedValue = encodeSpy.mock.results[0]?.value;
        for (const call of emitUpdateMock.mock.calls) {
            expect(call[0].payload.body).toEqual({ value: expectedValue, version: 7 });
        }

        // Zero recipients should encode zero times.
        encodeSpy.mockClear();
        emitUpdateMock.mockClear();
        decideArtifactEditProposalMock.mockResolvedValue({
            ok: true,
            artifactId: 'art-doc-1',
            disposition: { state: 'accepted', decidedAt: 1001, decidedByAccountId: 'acct-0' },
            artifactUpdate: {
                legacySocketPublication: true,
                body: { bytes: bodyBytes, version: 8 },
                recipientUpdates: [],
            },
        });
        await decideArtifactEditProposalHttp({
            actorAccountId: 'acct-0',
            decision: 'accept',
            proposalRef: { discussionId: 'disc-1', messageId: 'msg-2' },
        } as never);
        expect(encodeSpy).toHaveBeenCalledTimes(0);
        expect(emitUpdateMock).toHaveBeenCalledTimes(0);
    });

    it('reuses a single connected-component lineage and audience set across L chained target links', async () => {
        const chainLength = 30;
        const links = Array.from({ length: chainLength }, (_, index) => ({
            id: `link-${index}`,
            environmentId: 'env-1',
            predecessorTargetLinkId: index === 0 ? null : `link-${index - 1}`,
            environment: { projectSourceId: 'src-1' },
        }));

        readProjectSourcesCustodyInTxMock.mockResolvedValue(new Map([
            ['src-1', {
                source: { id: 'src-1' },
                owner: { kind: 'account', accountId: 'acct-owner' },
            }],
        ]));

        let envLinkQueryCount = 0;
        const tx = {
            deploymentTargetLink: {
                findMany: vi.fn(async (args: { where: { environmentId?: unknown; id?: { in: string[] } } }) => {
                    if (args.where.environmentId) {
                        envLinkQueryCount += 1;
                        return links;
                    }
                    const requested = new Set(args.where.id?.in ?? []);
                    return links
                        .filter((link) => requested.has(link.id))
                        .map((link) => ({
                            id: link.id,
                            environmentId: link.environmentId,
                            environment: link.environment,
                            contentArtifact: {
                                id: `art-${link.id}`,
                                kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
                                accountId: 'acct-owner',
                                _count: { deploymentTargetLinks: 1 },
                                grants: link.id === `link-${chainLength - 1}`
                                    ? [{
                                        id: 'grant-1',
                                        artifactId: `art-${link.id}`,
                                        principalKind: 'account',
                                        accountId: 'acct-viewer',
                                        teamId: null,
                                        teamGroupId: null,
                                        accessLevel: 'view',
                                        requiredByTeamPolicy: false,
                                        account: { status: 'active' },
                                        team: null,
                                        teamGroup: null,
                                    }]
                                    : [],
                            },
                        }));
                }),
            },
        } as unknown as Tx;

        const byLink = await readReceiptLinkGranteesInTx(tx, { environmentId: 'env-1' });
        expect(envLinkQueryCount).toBe(1);
        expect(byLink.size).toBe(chainLength);
        for (const link of links) {
            expect(byLink.get(link.id)?.has('acct-viewer')).toBe(true);
        }
        // Every link in the same connected lineage shares one computed ReadonlySet instead of O(L^2) rebuilds.
        const distinctAudienceSets = new Set(byLink.values());
        expect(distinctAudienceSets.size).toBe(1);
    });

    it('chunks readArtifactStoredSizesInTx and readArtifactBytesByAccountInTx within SQLite bind limits', async () => {
        const previousProvider = process.env.HAPPIER_DB_PROVIDER;
        process.env.HAPPIER_DB_PROVIDER = 'sqlite';
        try {
            const observedSizeBinds: number[] = [];
            const txSizes = {
                $queryRaw: vi.fn(async (query: { values?: unknown[] }) => {
                    const values = query.values ?? [];
                    observedSizeBinds.push(values.length);
                    const unique = [...new Set(values.filter((v): v is string => typeof v === 'string'))];
                    return unique.map((artifactId) => ({ artifactId, storedSizeBytes: 128n }));
                }),
            } as unknown as Tx;

            // 400 unique IDs x 3 UNION ALL arms = 1200 binds without chunking (> SQLite's 999 limit).
            const ids = Array.from({ length: 400 }, (_, i) => `art-${i}`);
            const duplicatedIds = [...ids, ...ids.slice(0, 100)];
            const sizes = await readArtifactStoredSizesInTx(txSizes, duplicatedIds);

            expect(sizes.size).toBe(400);
            expect(sizes.get('art-0')).toBe(128);
            expect(sizes.get('art-399')).toBe(128);
            expect(observedSizeBinds.length).toBeGreaterThan(1);
            for (const bindCount of observedSizeBinds) {
                expect(bindCount).toBeLessThanOrEqual(999);
            }

            const observedAccountBinds: number[] = [];
            const txAccounts = {
                $queryRaw: vi.fn(async (query: { values?: unknown[] }) => {
                    const values = query.values ?? [];
                    observedAccountBinds.push(values.length);
                    const unique = [...new Set(values.filter((v): v is string => typeof v === 'string' && v.startsWith('acct-')))];
                    return unique.map((accountId) => ({ accountId, usedBytes: 256n }));
                }),
            } as unknown as Tx;

            // 300 unique accounts x 4 IN-clauses = 1200+ binds without chunking (> SQLite's 999 limit).
            const accountIds = Array.from({ length: 300 }, (_, i) => `acct-${i}`);
            const bytesByAccount = await readArtifactBytesByAccountInTx(txAccounts, [...accountIds, ...accountIds.slice(0, 50)]);

            expect(bytesByAccount.size).toBe(300);
            expect(bytesByAccount.get('acct-0')).toBe(256);
            expect(bytesByAccount.get('acct-299')).toBe(256);
            expect(observedAccountBinds.length).toBeGreaterThan(1);
            for (const bindCount of observedAccountBinds) {
                expect(bindCount).toBeLessThanOrEqual(999);
            }
        } finally {
            if (previousProvider === undefined) delete process.env.HAPPIER_DB_PROVIDER;
            else process.env.HAPPIER_DB_PROVIDER = previousProvider;
        }
    });
});

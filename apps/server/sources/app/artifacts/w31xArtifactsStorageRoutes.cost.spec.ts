import { afterEach, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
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

            // A normal page binds each admitted ID once across all storage branches.
            const ids = Array.from({ length: 400 }, (_, i) => `art-${i}`);
            const duplicatedIds = [...ids, ...ids.slice(0, 100)];
            const sizes = await readArtifactStoredSizesInTx(txSizes, duplicatedIds);

            expect(sizes.size).toBe(400);
            expect(sizes.get('art-0')).toBe(128);
            expect(sizes.get('art-399')).toBe(128);
            expect(observedSizeBinds).toEqual([400]);

            // A set larger than SQLite's legacy parameter limit still chunks without losing rows.
            observedSizeBinds.length = 0;
            const oversizedIds = Array.from({ length: 1_000 }, (_, i) => `art-${i}`);
            const oversizedSizes = await readArtifactStoredSizesInTx(txSizes, oversizedIds);
            expect(oversizedSizes.size).toBe(1_000);
            expect(oversizedSizes.get('art-0')).toBe(128);
            expect(oversizedSizes.get('art-999')).toBe(128);
            expect(observedSizeBinds).toHaveLength(2);
            expect(observedSizeBinds.reduce((total, count) => total + count, 0)).toBe(1_000);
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

            // 300 unique accounts span more than one query across the Account accounting branches.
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

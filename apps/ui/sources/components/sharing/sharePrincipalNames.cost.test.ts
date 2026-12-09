import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { sharePrincipalKey } from './sharePrincipalPresentation';

const resolveSessionAccessPrincipalsMock = vi.fn();
const createPrivateLabelClientMock = vi.fn();
const openTeamGroupNameProjectionMock = vi.fn();

vi.mock('@/sync/api/session/sessionAccessApi', () => ({
    resolveSessionAccessPrincipals: (...args: unknown[]) => resolveSessionAccessPrincipalsMock(...args),
}));

vi.mock('@/sync/ops/privateLabels/privateLabelClient', () => ({
    createPrivateLabelClient: (...args: unknown[]) => createPrivateLabelClientMock(...args),
}));

vi.mock('@/sync/ops/teams/teamGroupLabels', () => ({
    openTeamGroupNameProjection: (...args: unknown[]) => openTeamGroupNameProjectionMock(...args),
}));

const { readSharePrincipalNames } = await import('./sharePrincipalNames');

describe('sharePrincipalNames cost contract', () => {
    beforeEach(() => {
        resolveSessionAccessPrincipalsMock.mockReset();
        createPrivateLabelClientMock.mockReset();
        openTeamGroupNameProjectionMock.mockReset();
        createPrivateLabelClientMock.mockReturnValue({ open: vi.fn() });
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('opens all group private labels concurrently with one shared PrivateLabelClient and deduplicates subjects', async () => {
        const GROUP_COUNT = 8;
        const subjects: PrincipalRefV1[] = Array.from({ length: GROUP_COUNT }, (_, i) => ({
            kind: 'group',
            teamId: 'team-1',
            groupId: `group-${i}`,
        }));
        // Include duplicate subject to verify deduplication before network call
        const subjectsWithDupes: PrincipalRefV1[] = [...subjects, subjects[0]!, subjects[1]!];

        resolveSessionAccessPrincipalsMock.mockResolvedValue(
            subjects.map((subject, i) => ({
                ...subject,
                name: { kind: 'available', label: { content: { t: 'plain', v: `Group ${i}` }, recipientEnvelope: null } },
                teamName: 'Acme',
            })),
        );

        let inFlight = 0;
        let maxConcurrency = 0;
        const resolvers: Array<() => void> = [];

        openTeamGroupNameProjectionMock.mockImplementation(async (input: { groupId: string }) => {
            inFlight += 1;
            maxConcurrency = Math.max(maxConcurrency, inFlight);
            await new Promise<void>((resolve) => {
                resolvers.push(() => {
                    inFlight -= 1;
                    resolve();
                });
                if (resolvers.length === GROUP_COUNT) {
                    for (const release of resolvers) release();
                }
            });
            return `Opened ${input.groupId}`;
        });

        // If opening is serial, this will hang because the barrier waits for all GROUP_COUNT calls to start concurrently;
        // add a short timeout so RED fails quickly rather than timing out the test runner.
        const namesPromise = readSharePrincipalNames(subjectsWithDupes, { serverId: 'srv-1', accountId: 'acc-1' });
        const settled = await Promise.race([
            namesPromise.then((names) => ({ timedOut: false as const, names })),
            new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 250)),
        ]);

        // Release any pending resolvers to avoid dangling promises on failure
        for (const release of resolvers) release();

        expect(settled.timedOut).toBe(false);
        if (settled.timedOut) return;

        // Deduplicated subjects passed to resolver
        expect(resolveSessionAccessPrincipalsMock).toHaveBeenCalledTimes(1);
        expect(resolveSessionAccessPrincipalsMock.mock.calls[0]?.[0]?.subjects).toHaveLength(GROUP_COUNT);

        // Single PrivateLabelClient shared across all 8 groups (was 8 allocations)
        expect(createPrivateLabelClientMock).toHaveBeenCalledTimes(1);

        // True concurrency across all 8 groups (was serial maxConcurrency === 1)
        expect(maxConcurrency).toBe(GROUP_COUNT);

        expect(settled.names.size).toBe(GROUP_COUNT);
        expect(settled.names.get(sharePrincipalKey(subjects[0]!))).toBe('Opened group-0, Acme');
        expect(settled.names.get(sharePrincipalKey(subjects[7]!))).toBe('Opened group-7, Acme');
    });
});

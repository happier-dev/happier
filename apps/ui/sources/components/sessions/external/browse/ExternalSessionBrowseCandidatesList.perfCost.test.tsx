import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

const capturedRootSteps: unknown[] = [];

vi.mock('@/components/ui/selectionList', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/ui/selectionList')>();
    return {
        ...actual,
        SelectionList: (props: Readonly<{ rootStep: unknown }>) => {
            capturedRootSteps.push(props.rootStep);
            return null;
        },
    };
});

vi.mock('@/components/ui/lists/useResolvedItemDensity', () => ({
    useResolvedItemDensity: () => 'comfortable',
}));

vi.mock('@/components/ui/accessibility/announceAccessibilityMessage', () => ({
    announceAccessibilityMessage: () => {},
}));

import { renderScreen } from '@/dev/testkit';
import { ExternalSessionBrowseCandidatesList } from './ExternalSessionBrowseCandidatesList';
import type { ExternalSessionBrowseCandidate } from './useExternalSessionBrowseCandidates';

function makeCandidates(count: number): ExternalSessionBrowseCandidate[] {
    return Array.from({ length: count }, (_, index) => ({
        remoteSessionId: `remote-${index}`,
        candidateKey: `key-${index}`,
        title: `Session ${index}`,
        cwd: `/workspace/project-${index % 5}`,
        updatedAtMs: 1_700_000_000_000 + index,
    }));
}

describe('ExternalSessionBrowseCandidatesList cost contracts', () => {
    it('keeps rootStep identity stable across typing keystrokes once query is non-empty and looks up option ids in O(1)', async () => {
        capturedRootSteps.length = 0;
        const candidates = makeCandidates(200);
        const onSearchQueryChange = vi.fn();
        const onSelectCandidate = vi.fn();
        const onLoadMore = vi.fn();

        const makeElement = (searchQuery: string) => React.createElement(ExternalSessionBrowseCandidatesList, {
            interaction: 'pickRemoteSessionId',
            candidates,
            loading: false,
            error: null,
            nextCursor: 'cursor-2',
            paginationRequestKey: 'req-1',
            loadingMore: false,
            searchAugmenting: false,
            searchIncomplete: false,
            annotationsIncomplete: false,
            linkingSessionId: null,
            searchQuery,
            onSearchQueryChange,
            selectionAuthorityGeneration: 1,
            onSelectCandidate,
            onLoadMore,
        });

        const screen = await renderScreen(makeElement('a'));
        await screen.update(makeElement('ab'));
        await screen.update(makeElement('abc'));
        await screen.update(makeElement('abcd'));
        await screen.update(makeElement('abcde'));

        expect(capturedRootSteps).toHaveLength(5);
        // Cost contract: rootStep must keep exact reference identity across 'a' -> 'ab' -> 'abc' -> 'abcd' -> 'abcde'
        // because hasSearchQuery (boolean) did not flip.
        const firstStep = capturedRootSteps[0];
        for (const step of capturedRootSteps) {
            expect(step).toBe(firstStep);
        }

        // Verify findOptionIndexById does not scan all 200 candidates per lookup.
        const source = (firstStep as Readonly<{
            virtualizedOptionSource?: Readonly<{
                findOptionIndexById(id: string): number;
                getNextFocusableOptionIndex(current: number, direction: -1 | 1): number;
            }>;
        }>).virtualizedOptionSource;
        expect(source).toBeDefined();

        let keyReads = 0;
        const instrumentedCandidates = makeCandidates(200).map((candidate) => {
            const copy = { ...candidate };
            const key = candidate.candidateKey!;
            Object.defineProperty(copy, 'candidateKey', {
                enumerable: true,
                get() {
                    keyReads += 1;
                    return key;
                },
            });
            return copy;
        });

        capturedRootSteps.length = 0;
        await screen.update(React.createElement(ExternalSessionBrowseCandidatesList, {
            interaction: 'pickRemoteSessionId',
            candidates: instrumentedCandidates,
            loading: false,
            error: null,
            nextCursor: 'cursor-2',
            paginationRequestKey: 'req-1',
            loadingMore: false,
            searchAugmenting: false,
            searchIncomplete: false,
            annotationsIncomplete: false,
            linkingSessionId: null,
            searchQuery: 'abcde',
            onSearchQueryChange,
            selectionAuthorityGeneration: 1,
            onSelectCandidate,
            onLoadMore,
        }));
        const instrumentedSource = (capturedRootSteps[0] as Readonly<{
            virtualizedOptionSource: Readonly<{
                findOptionIndexById(id: string): number;
            }>;
        }>).virtualizedOptionSource;

        // Lazy virtualization contract: building the virtualized source must not eagerly read candidate keys.
        expect(keyReads).toBe(0);

        for (let i = 0; i < 200; i += 1) {
            expect(instrumentedSource.findOptionIndexById(`key-${i}`)).toBe(i);
        }
        // Cost contract: lazy O(1) index builds once (200 reads) instead of O(N^2) linear scan (~20,100 reads).
        expect(keyReads).toBe(200);

        for (let i = 0; i < 200; i += 1) {
            expect(instrumentedSource.findOptionIndexById(`key-${i}`)).toBe(i);
        }
        // Subsequent lookups hit the O(1) map with zero additional candidateKey getter reads.
        expect(keyReads).toBe(200);
    });
});

import * as React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as storedReadSchemaMod from '@happier-dev/protocol/json/storedReadSchema';
import * as hunksMod from '@happier-dev/protocol/diff/hunks';
import type { ScmComparison, ScmComparisonFile } from '@happier-dev/protocol/scm/comparison';
import type { ScmDiffSummaryCommitPlan } from '@happier-dev/protocol/scm/diffSummary';
import type { ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { readReviewPayload } from '@/components/sessions/reviews/findings/readReviewPayload';
import { buildCommitProposal } from '@/components/sessions/files/commits/commitProposal';
import { buildCapturedComparisonFiles } from '@/components/sessions/files/comparison/capturedComparisonFiles';
import { ReviewsListHost } from './ReviewsListHost';

const hostCollectionState = vi.hoisted(() => ({
    rowActionHookCalls: 0,
    anatomies: [] as unknown[],
    mockView: null as unknown,
}));

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
    useIsFocused: () => true,
    usePathname: () => '/reviews',
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/presentation/PluginSurfaceFocusEligibility')>(),
    useLayoutPresentationActive: () => true,
}));
vi.mock('@/components/navigation/shell/appRail/appShellColumnContext', () => ({
    useAppShellColumn: () => ({ columnVisible: false }),
}));
vi.mock('@/components/navigation/mobile/chrome/pageCreateAction', () => ({
    usePublishPageCreateAction: () => {},
}));
vi.mock('@/components/sessions/runs/launcher/useOpenExecutionRunLauncherDraft', () => ({
    useOpenExecutionRunLauncherDraft: () => vi.fn(),
}));
vi.mock('@/utils/platform/useViewportClass', () => ({
    useViewportClass: () => 'wide',
}));
const MOCK_SCOPE = Object.freeze({ serverId: 'srv-1', accountId: 'acc-1' });
const MOCK_LIFETIME = Object.freeze({ scope: MOCK_SCOPE, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) });
// No row was asked for by a Session; the store's own hook keeps an unchanged list of names too.
const NO_SESSION_NAMES = Object.freeze([]);
vi.mock('@/sync/store/hooks', () => ({
    useSessionDisplayNameProjections: () => NO_SESSION_NAMES,
    useActiveServerAccountScope: () => MOCK_SCOPE,
    useActiveServerAccountScopeLifetime: () => MOCK_LIFETIME,
    useArtifact: () => null,
}));
vi.mock('@/components/projects/sources/useProjectSources', () => ({
    useProjectSourceNames: () => [],
}));
vi.mock('@/components/reviews/detail/ReviewDetailHost', () => ({
    ReviewDetailHost: () => null,
}));
vi.mock('@/components/appShell/workspace/WorkspaceDestinationRow', () => ({
    WorkspaceDestinationRow: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/sessions/runs/launcher/prepareExecutionRunLauncherDraft', () => ({
    detachedReviewStartSeed: () => ({}),
}));
vi.mock('@/components/ui/surfaces/SurfaceStateCard', () => ({
    SurfaceStateCard: () => null,
}));
vi.mock('@/components/ui/empty/EmptyState', () => ({
    EmptyState: () => null,
}));
vi.mock('@/components/ui/buttons/IconButton', () => ({
    IconButton: () => null,
}));
vi.mock('@/components/ui/forms/CompactSearchField', () => ({
    CompactSearchField: () => null,
}));
vi.mock('./habit/ReviewsEmptyInvitation', () => ({
    ReviewsEmptyInvitation: () => null,
}));
vi.mock('./list/reviewRowFact', () => ({
    reviewRowFact: () => null,
    ReviewRowFactText: () => null,
}));
vi.mock('./list/reviewStateLabel', () => ({
    reviewStateLabel: () => 'Completed',
}));
vi.mock('@/sync/ops/actions/resolveActionExecutionFailureMessage', () => ({
    presentActionExecutionFailure: () => ({ reason: 'err' }),
}));
vi.mock('@/utils/errors/alertActionFailure', () => ({
    alertActionFailure: vi.fn(),
    readSafeFailureDetails: () => undefined,
}));
vi.mock('@/components/ui/text/Text', () => ({
    Text: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
    });
});
vi.mock('@/utils/time/formatShortRelativeTime', () => ({
    formatShortRelativeTimeAt: () => '1m',
}));
vi.mock('@happier-dev/plugin-ui/presentation', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@happier-dev/plugin-ui/presentation')>()),
    HAPPIER_PAGE_METRICS: { sheetInsetPx: 16, controlHeightPx: 36 },
}));
vi.mock('@/components/navigation/connectionStatus/HomeReachabilityGate', () => ({
    HomeReachabilityGate: () => null,
}));
vi.mock('@/components/ui/lists/collection/CoreCollectionScope', () => ({
    CoreCollectionScope: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/ui/lists/ItemList', () => ({
    ItemList: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/ui/lists/PageContentColumn', () => ({
    PageContentColumn: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/ui/layout/PageHeader', () => ({
    PageHeader: () => null,
}));
vi.mock('@/components/ui/lists/collection/CollectionList', () => ({
    CollectionSearchToggle: () => null,
}));
vi.mock('./list/useReviewsCollectionView', async (importOriginal) => ({
    ...await importOriginal<typeof import('./list/useReviewsCollectionView')>(),
    useReviewsCollectionView: () => hostCollectionState.mockView,
    useReviewsSpaceHeader: () => ({ titleControl: null, strip: null, filterButton: null, conditionRow: null, overlays: null }),
    useReviewSpaceMembership: () => vi.fn(async () => ({ ok: true })),
    reviewSubjectLabel: () => 'Repo',
}));
vi.mock('@happier-dev/plugin-ui', () => {
    const RowActionsConsumer = React.memo(function RowActionsConsumer(props: {
        item: ReviewListResponseV1['items'][number];
        useRowActions: (item: ReviewListResponseV1['items'][number]) => { secondaryActions?: readonly { id: string; label: string }[] };
    }) {
        hostCollectionState.rowActionHookCalls += 1;
        const actions = props.useRowActions(props.item);
        return React.createElement('View', { testID: `row-actions:${props.item.reviewId}`, 'data-count': actions.secondaryActions?.length ?? 0 });
    });
    const HostCollection = React.memo(function HostCollection(props: {
        model: { items: readonly ReviewListResponseV1['items'][number][] };
        anatomy: unknown;
        useRowActions: (item: ReviewListResponseV1['items'][number]) => { secondaryActions?: readonly { id: string; label: string }[] };
    }) {
        hostCollectionState.anatomies.push(props.anatomy);
        return React.createElement(
            React.Fragment,
            null,
            props.model.items.map((item) => React.createElement(RowActionsConsumer, { key: item.reviewId, item, useRowActions: props.useRowActions })),
        );
    });
    return {
        HostCollection,
        useHappierCollection: ({ items }: { items: readonly ReviewListResponseV1['items'][number][] }) => ({ items }),
    };
});

function makeFileDiff(path: string, hunkCount: number): string {
    const out = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];
    for (let h = 0; h < hunkCount; h += 1) {
        const start = h * 15 + 1;
        out.push(
            `@@ -${start},3 +${start},4 @@ section_${h}`,
            ` keep_${h}`,
            `-old_${h}`,
            `+new_a_${h}`,
            `+new_b_${h}`,
            ` tail_${h}`,
        );
    }
    return out.join('\n');
}

describe('W34-F UI Reviews, Findings & SCM Diff Projections Pass 4 Cost Contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('hoists createStoredReadSchema in readReviewPayload (50 calls -> 0 schema compilations)', () => {
        const payloadV2 = {
            runRef: { runId: 'run-1', callId: 'call-1', backendId: 'codex' },
            findings: [{
                id: 'f-1',
                title: 'Null dereference',
                severity: 'high',
                category: 'correctness',
                summary: 'May dereference null pointer.',
            }],
            summary: 'One finding.',
            overviewMarkdown: 'Overview markdown.',
            generatedAtMs: 1_700_000_000_000,
        };
        const spy = vi.spyOn(storedReadSchemaMod, 'createStoredReadSchema');
        for (let i = 0; i < 50; i += 1) {
            const fromMeta = readReviewPayload({ kind: 'review_findings.v2', payload: payloadV2 });
            expect(fromMeta?.findings).toHaveLength(1);
            const fromRetained = readReviewPayload(null, payloadV2);
            expect(fromRetained?.findings).toHaveLength(1);
        }
        // Cost contract: 0 per-call createStoredReadSchema compilations (was 100)
        expect(spy).toHaveBeenCalledTimes(0);
    });

    it('counts hunk deltas in buildCommitProposal without calling parseUnifiedDiffHunks per hunk occurrence', () => {
        const FILE_COUNT = 4;
        const HUNKS_PER_FILE = 25;
        const files = Array.from({ length: FILE_COUNT }, (_, f): ScmComparisonFile => ({
            path: `src/comp-${f}.ts`,
            changeKind: 'modified',
            binary: false,
            lockfile: false,
            generated: false,
            occurrences: Array.from({ length: HUNKS_PER_FILE }, (_, h): ScmComparisonFile['occurrences'][number] => ({
                id: `occ-${f}-${h}`,
                alias: `H${h + 1}`,
                path: `src/comp-${f}.ts`,
                position: h,
                layer: 'unstaged',
                before: { startLine: h * 15 + 1, lineCount: 3 },
                after: { startLine: h * 15 + 1, lineCount: 4 },
            })),
            evidence: { state: 'available', unifiedDiff: makeFileDiff(`src/comp-${f}.ts`, HUNKS_PER_FILE) },
        }));
        const comparison = {
            id: 'cmp-commit-plan',
            repository: { rootPath: '/repo' },
            endpoints: { before: 'a'.repeat(40), after: 'b'.repeat(40) },
            source: { kind: 'workingTree' },
            freshness: 'current',
            inventory: { state: 'complete', files },
        } as unknown as ScmComparison;
        const allRefs = files.flatMap((f) => f.occurrences.map((o) => o.id));
        const plan: ScmDiffSummaryCommitPlan = {
            groups: Array.from({ length: 5 }, (_, g) => ({
                id: `group-${g}`,
                message: `Commit ${g}`,
                rationale: `Why ${g}`,
                changeRefs: allRefs.slice(g * 18, (g + 1) * 18),
            })),
            leftOutChangeRefs: allRefs.slice(90),
        };

        const spy = vi.spyOn(hunksMod, 'parseUnifiedDiffHunks');
        const proposal = buildCommitProposal({ comparison, plan, application: null });
        expect(proposal.groups).toHaveLength(5);
        expect(proposal.groups.reduce((sum, g) => sum + g.added, 0) + proposal.leftOut.reduce((sum, c) => sum + c.added, 0))
            .toBe(FILE_COUNT * HUNKS_PER_FILE * 2);
        expect(proposal.groups.reduce((sum, g) => sum + g.removed, 0) + proposal.leftOut.reduce((sum, c) => sum + c.removed, 0))
            .toBe(FILE_COUNT * HUNKS_PER_FILE * 1);

        // Cost contract: locateComparisonOccurrences parses each file once (4 calls);
        // changesFor must make 0 additional parseUnifiedDiffHunks calls (was 4 + 100 = 104)!
        expect(spy.mock.calls.length).toBeLessThanOrEqual(FILE_COUNT);
    });

    it('projects 60 captured comparison files in buildCapturedComparisonFiles with 0 parseUnifiedDiffHunks calls', () => {
        const FILE_COUNT = 60;
        const files: ScmComparisonFile[] = Array.from({ length: FILE_COUNT }, (_, i) => ({
            path: `src/view-${i}.ts`,
            changeKind: 'modified',
            binary: false,
            lockfile: false,
            generated: false,
            occurrences: [],
            evidence: { state: 'available', unifiedDiff: makeFileDiff(`src/view-${i}.ts`, 3) },
        }));
        const comparison = {
            id: 'cmp-view',
            repository: { rootPath: '/repo' },
            endpoints: { before: 'a'.repeat(40), after: 'b'.repeat(40) },
            source: { kind: 'workingTree' },
            freshness: 'current',
            inventory: { state: 'complete', files },
        } as unknown as ScmComparison;

        const spy = vi.spyOn(hunksMod, 'parseUnifiedDiffHunks');
        const projected = buildCapturedComparisonFiles(comparison);
        expect(projected.files).toHaveLength(FILE_COUNT);
        for (const f of projected.files) {
            expect(f.linesAdded).toBe(6);
            expect(f.linesRemoved).toBe(3);
        }
        // Cost contract: 0 parseUnifiedDiffHunks calls (was 60)
        expect(spy).toHaveBeenCalledTimes(0);
    });

    it('keeps mounted row-actions consumers and CollectionAnatomy stable across search keystrokes in ReviewsListHost', async () => {
        const ROW_COUNT = 10;
        const rows = Array.from({ length: ROW_COUNT }, (_, i) => ({
            reviewId: `rev-${i}`,
            projectSourceId: null,
            workflowId: null,
            subjectKind: 'repository',
            sourceKind: 'direct',
            state: 'completed',
            currentRoundOrdinal: 1,
            startedAt: 1_000,
            finishedAt: 2_000,
            createdAt: 1_000,
            updatedAt: 2_000,
            counts: { total: 1, needsDecision: 0 },
            needsYou: {
                reviewId: `rev-${i}`,
                roundOrdinal: 1,
                reason: 'review_needs_you',
                needsYou: false,
                requestedVerdict: false,
                pendingDecisions: false,
                canSubmitVerdict: false,
            },
        })) as ReviewListResponseV1['items'];
        const spaces = [
            { id: 'all', name: 'All', kind: 'builtin' },
            { id: 'space-1', name: 'Frontend', kind: 'custom', membership: { mode: 'manual_only' } },
            { id: 'space-2', name: 'Backend', kind: 'custom', membership: { mode: 'manual_only' } },
        ];
        const titles = new Map(rows.map((r) => [r.reviewId, `Title ${r.reviewId}`]));
        const list = { items: rows, status: 'ready', cursor: null, error: null, loadMore: vi.fn(), refresh: vi.fn() };
        const setSearchQuery = vi.fn();

        hostCollectionState.rowActionHookCalls = 0;
        hostCollectionState.anatomies = [];
        hostCollectionState.mockView = {
            list,
            items: rows,
            titles,
            spaces,
            activeSpace: spaces[0],
            searchQuery: '',
            setSearchQuery,
        };

        let renderer!: ReturnType<typeof create>;
        await act(async () => {
            renderer = create(<ReviewsListHost surface="home" />);
        });
        expect(hostCollectionState.rowActionHookCalls).toBe(ROW_COUNT);
        const initialAnatomy = hostCollectionState.anatomies.at(-1);

        // Simulate 6 search keystrokes that return a fresh `view` object with unchanged `spaces`, `activeSpace`, `titles`, and `items`
        hostCollectionState.rowActionHookCalls = 0;
        hostCollectionState.anatomies = [];
        for (const query of ['a', 'au', 'aut', 'auth', 'auth ', 'auth f']) {
            hostCollectionState.mockView = {
                list,
                items: rows,
                titles,
                spaces,
                activeSpace: spaces[0],
                searchQuery: query,
                setSearchQuery,
            };
            await act(async () => {
                renderer.update(<ReviewsListHost surface="home" />);
            });
        }

        // Cost contract 1: 0 row-actions context rerenders across 6 search keystrokes (was 6 * 10 = 60!)
        expect(hostCollectionState.rowActionHookCalls).toBe(0);
        // Cost contract 2: CollectionAnatomy identity stays strictly stable when `view.titles` didn't change (was 6 rebuilds!)
        for (const anatomy of hostCollectionState.anatomies) {
            expect(anatomy).toBe(initialAnatomy);
        }

        // Functional contract: changing activeSpace DOES update row actions immediately
        hostCollectionState.mockView = {
            list,
            items: rows,
            titles,
            spaces,
            activeSpace: spaces[1],
            searchQuery: 'auth f',
            setSearchQuery,
        };
        await act(async () => {
            renderer.update(<ReviewsListHost surface="home" />);
        });
        expect(hostCollectionState.rowActionHookCalls).toBe(ROW_COUNT);

        await act(async () => {
            renderer.unmount();
        });
    });
});

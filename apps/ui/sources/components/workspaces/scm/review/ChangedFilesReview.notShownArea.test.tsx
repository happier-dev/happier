import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScmDiffArea, ScmWorkingEntry } from '@happier-dev/protocol/scm/workingSnapshot';

import { createThemeFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    createSessionFilesViewFixture,
    fileViewSnapshot,
    installSessionFilesViewBoundaries,
    prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { Settings } from '@/sync/domains/settings/settings';
import { scmFileStatusFromChange } from '@/scm/scmStatusFiles';
import type { ChangedFilesReviewCoverage, ChangedFilesReviewHeaderFacts } from './ChangedFilesReview';

installSessionFilesViewBoundaries({ renderItemLimit: 25, emitViewability: false });
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
await prepareSessionFilesViewTestkit();
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

const LINE = 'scm-comparison-not-shown';
const SHOW_ALL = 'scm-comparison-show-all';

const entry = (path: string, staged: boolean): ScmWorkingEntry => ({
    path, previousPath: null, kind: 'modified', includeStatus: staged ? 'M' : ' ', pendingStatus: staged ? ' ' : 'M',
    hasIncludedDelta: staged, hasPendingDelta: !staged,
    stats: { includedAdded: staged ? 1 : 0, includedRemoved: 0, pendingAdded: staged ? 0 : 1, pendingRemoved: 0, isBinary: false },
});

function changes(input: Readonly<{ unstaged: readonly string[]; staged: readonly string[]; areas?: ScmDiffArea[] }>) {
    const base = fileViewSnapshot();
    const entries = [...input.unstaged.map(path => entry(path, false)), ...input.staged.map(path => entry(path, true))];
    return {
        snapshot: { ...base, entries, capabilities: { ...base.capabilities, supportedDiffAreas: input.areas ?? ['included', 'pending', 'both'] },
            totals: { ...base.totals, includedFiles: input.staged.length, pendingFiles: input.unstaged.length,
                includedAdded: input.staged.length, pendingAdded: input.unstaged.length } } as typeof base,
        allRepositoryChangedFiles: entries.map(row => ({
            ...scmFileStatusFromChange({ path: row.path, changeKind: 'modified', added: 1, removed: 0 }), isIncluded: row.hasIncludedDelta })),
    };
}
const MIXED = { unstaged: ['a.txt', 'b.txt'], staged: ['c.txt', 'd.txt', 'e.txt'] };

async function render(overrides: Record<string, unknown>, indexPlacement: 'rail' | 'stream' | 'phone' = 'rail',
    settings: Partial<Settings> = { scmCommitStrategy: 'git_staging' }) {
    fixture = await createSessionFilesViewFixture({ settings });
    const { ChangedFilesReview } = await import('./ChangedFilesReview');
    const { ScmComparisonHeader } = await import('@/components/sessions/files/comparison/ScmComparisonHeader');
    const counts: number[] = [];
    const comparisonChrome = { indexPlacement, renderBarLeading: () => null,
        renderHeader: (coverage: ChangedFilesReviewCoverage, facts?: ChangedFilesReviewHeaderFacts) => {
            counts.push(coverage.fileCount);
            return coverage.fileCount === 0 ? null : <ScmComparisonHeader viewLabel="Files" scopeLabel="Pending changes" coverage={coverage}
                stacked={indexPlacement === 'phone'} notShown={facts?.notShown} />;
        } };
    const screen = await renderScreen(<ChangedFilesReview sessionId={fixture.session.id} workspaceScope={fixture.scope} theme={createThemeFixture()}
        changedFilesViewMode="repository" sessionAttributedFiles={[]} repositoryOnlyFiles={[]} maxFiles={100} maxChangedLines={100_000}
        onFilePress={() => {}} comparisonChrome={comparisonChrome} {...changes(MIXED)} {...overrides} />);
    await flushHookEffects({ cycles: 3 });
    return { screen, fileCount: () => counts.at(-1) };
}
const press = async (screen: Awaited<ReturnType<typeof render>>['screen'], testID: string) => {
    await act(async () => { screen.pressByTestId(testID); });
    await flushHookEffects({ cycles: 3 });
};

describe('what the shown diff area leaves out', () => {
    it.each(['rail', 'stream', 'phone'] as const)('is said once beside the count and shown on one press (%s)', async (placement) => {
        const { screen, fileCount } = await render({}, placement);
        expect(fileCount()).toBe(2);
        expect(screen.getTextContent()).toContain('Staged changes in 3 files not shown');

        await press(screen, SHOW_ALL);
        expect(fileCount()).toBe(5);
        expect(screen.findAllByTestId(LINE)).toHaveLength(0);
    });

    it('calls the index staged beside a "+" that adds to the commit selection', async () => {
        const { screen } = await render({}, 'rail', { scmCommitStrategy: 'atomic' });
        expect(screen.getTextContent()).toContain('Staged changes in 3 files not shown');
    });

    it('names the unstaged part when the staged part is shown', async () => {
        const { screen, fileCount } = await render(changes({ unstaged: ['a.txt'], staged: ['c.txt', 'd.txt'] }), 'rail',
            { scmCommitStrategy: 'atomic', scmDefaultDiffModeByBackend: { git: 'included' } });
        expect(fileCount()).toBe(2);
        expect(screen.getTextContent()).toContain('Unstaged changes in 1 file not shown');
    });

    it('is said over the empty list when a person picks the part with nothing in it', async () => {
        const { screen } = await render({ ...changes({ unstaged: ['a.txt'], staged: [] }), comparisonChrome: undefined });
        expect(screen.findAllByTestId(LINE)).toHaveLength(0);
        const { ChangedFilesReviewDiffAreaSelector } = await import('./ChangedFilesReviewDiffAreaSelector');
        await act(async () => { screen.findByType(ChangedFilesReviewDiffAreaSelector).props.onChange('included'); });
        expect(screen.getTextContent()).toContain('Unstaged changes in 1 file not shown');
        await press(screen, SHOW_ALL);
        expect(screen.findAllByTestId(LINE)).toHaveLength(0);
    });

    it('is said without the press where the backend cannot show both', async () => {
        const { screen } = await render(changes({ ...MIXED, areas: ['included', 'pending'] }));
        expect(screen.findAllByTestId(LINE).length).toBeGreaterThan(0);
        expect(screen.findAllByTestId(SHOW_ALL)).toHaveLength(0);
    });

    it.each([
        ['nothing is staged', () => changes({ unstaged: ['a.txt'], staged: [] })],
        ['the comparison is captured', () => ({ evidenceOnly: true })],
        ['the list is a turn, not the repository', () => ({ changedFilesViewMode: 'turn' })],
    ])('is not said when %s', async (_case, overrides) => {
        const { screen } = await render(overrides());
        expect(screen.findAllByTestId(LINE)).toHaveLength(0);
    });
});

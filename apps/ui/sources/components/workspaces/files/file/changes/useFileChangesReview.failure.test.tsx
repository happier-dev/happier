import * as React from 'react';
import { act } from 'react-test-renderer';
import { Dimensions } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm';
import { buildReviewUnits, buildScmReviewScopeId } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { buildScmReviewedMarksKey } from '@happier-dev/protocol/scm/reviewedMarks';

import { createDeferred, standardCleanup } from '@/dev/testkit';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { HappyError } from '@/utils/errors/errors';
import type { FileChangesReview } from './useFileChangesReview';

installSessionFilesViewBoundaries();
await prepareSessionFilesViewTestkit();
const { useFileChangesReview } = await import('./useFileChangesReview');
const { t } = await import('@/text');
const { FileChangesBody, FileChangesStrip } = await import('./FileChangesRegions');
const { useCapturedScmComparison } = await import('@/components/sessions/files/comparison/useCapturedScmComparison');
const { CapturedComparisonFilesView } = await import('@/components/sessions/files/comparison/CapturedComparisonFilesView');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { await standardCleanup(); await fixture?.dispose(); });

const comparison = ScmComparisonSchema.parse({ id: 'c'.repeat(64), source: { kind: 'session', sessionId: 's1' },
    repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [
        { path: 'a.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
            occurrences: [{ id: 'a-hunk', alias: 'a-hunk', path: 'a.ts', position: 0, layer: 'combined',
                before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 } }],
            evidence: { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-old\n+new\n' } },
    ] } });

function fileAtPath(path: string) {
    const file = comparison.inventory.files[0]!;
    return path === file.path ? file : { ...file, path, occurrences: file.occurrences.map(occurrence => ({
        ...occurrence, path, id: `${path}:${occurrence.id}`, alias: `${path}:${occurrence.alias}`,
    })) };
}

describe('Implicit File changes scope', () => {
    const liveDiff = '@@ -1 +1 @@\n-old\n+uncommitted\n';
    const liveEntry = { path: 'a.ts', kind: 'modified', hasIncludedDelta: false } as const;

    it.each([390, 1024])('resets the completed checkout review from the strip at width %i', async width => {
        const getDimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, fontScale: 1, scale: 1 });
        const source = { kind: 'workingTree' } as const;
        const scopeId = buildScmReviewScopeId({ repositoryRootPath: '/repo', source });
        const key = buildScmReviewedMarksKey(scopeId);
        const record = { v: 1 as const, scopeId,
            reviewedChangeKeys: ['a.ts', 'b.ts'].flatMap(path => buildReviewUnits(path, undefined, liveDiff).map(unit => unit.key)) };
        const emptyRecord = { ...record, reviewedChangeKeys: [] };
        const row = (value: typeof record, version: number) => ({
            key, value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: value }), version,
        });
        const rows = new Map([[key, row(record, 1)]]);
        const kv = createAccountKvHttpFixture({ rows });
        try {
            fixture = await createSessionFilesViewFixture({ rootPath: '/repo', request: kv.handleFetch, rpc: request => {
                if (request.method !== RPC_METHODS.SCM_STATUS_SNAPSHOT) return undefined;
                return { success: true, snapshot: fileViewSnapshot({ rootPath: '/repo' }) };
            } });
            const currentFixture = fixture;
            let review!: FileChangesReview;
            function Probe() {
                review = useFileChangesReview({ scope: currentFixture.scope, sessionId: null, filePath: 'a.ts',
                    liveEntry, liveDiff, liveDiffLoading: false, refreshLiveDiff: () => {},
                    onChangesScopeChange: () => {}, active: true });
                return <FileChangesStrip review={review} />;
            }
            const screen = await fixture.render(<Probe />);
            await vi.waitFor(() => expect(review.controller.strip.fileComplete).toBe(true));

            await screen.pressByTestIdAsync('review-strip-more');
            await vi.waitFor(() => expect(screen.findAllHostsByTestId('review-strip-reset-review')).not.toHaveLength(0));
            await screen.pressByTestIdAsync('review-strip-reset-review');

            await vi.waitFor(() => {
                expect(kv.read(key)).toEqual(row(emptyRecord, 2));
                expect(review.controller.strip.fileComplete).toBe(false);
                expect(review.controller.strip.canKeepAll).toBe(true);
            });
        } finally {
            getDimensions.mockRestore();
        }
    });

    it('opens the checkout diff when the session missed this file and stays there when it is committed', async () => {
        const pending = createDeferred<void>();
        const missing = ScmComparisonSchema.parse({ ...comparison, inventory: { ...comparison.inventory, files: [] } });
        let reads = 0;
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: async request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            reads += 1;
            await pending.promise;
            return { success: true, comparison: missing, metadata: { sourceKey: missing.id, source: missing.source },
                page: { totalFiles: 0, nextCursor: null } };
        } });
        const currentFixture = fixture;
        const onChangesScopeChange = vi.fn();
        let review!: FileChangesReview;
        let commit!: () => void;
        function Probe() {
            const [changed, setChanged] = React.useState(true);
            commit = () => setChanged(false);
            review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                liveEntry: changed ? liveEntry : null, liveDiff: changed ? liveDiff : null, liveDiffLoading: false,
                refreshLiveDiff: () => {}, onChangesScopeChange, active: true });
            return <FileChangesBody review={review} keyboardActive={false}>{surface => <>{surface.unifiedDiff}</>}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        expect(review.scopeKind).toBe('session');
        await act(async () => pending.resolve());
        expect(review.scopeKind).toBe('workingTree');
        expect(screen.getTextContent()).toContain('+uncommitted');
        expect(review.menuChanges.discardAll).toBeTypeOf('function');

        await act(async () => commit());
        expect(review.scopeKind).toBe('workingTree');
        expect(screen.findByTestId('file-changes-empty')).not.toBeNull();
        expect(review.menuChanges.discardAll).toBeUndefined();
        expect(onChangesScopeChange).not.toHaveBeenCalled();
        expect(reads).toBe(1);
    });

    it.each(['session-file', 'other-file-diff', 'stored-session', 'linked-session', 'read-only', 'unavailable', 'failed'] as const)(
        'keeps This session for %s despite a checkout change', async scenario => {
            const reason = 'Session comparison unavailable';
            const selected = ScmComparisonSchema.parse({ ...comparison, inventory: {
                state: scenario === 'unavailable' ? 'unavailable' : 'complete',
                reasons: scenario === 'unavailable' ? [reason] : [],
                files: scenario === 'session-file' ? comparison.inventory.files : [],
            } });
            fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
                if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
                if (scenario === 'failed') throw new RpcError(reason, 'FORBIDDEN');
                return { success: true, comparison: selected, metadata: { sourceKey: selected.id, source: selected.source } };
            } });
            const currentFixture = fixture;
            let review!: FileChangesReview;
            function Probe() {
                review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                    ...(scenario === 'stored-session' ? { view: { changesScope: { kind: 'session' } } } : {}),
                    ...(scenario === 'linked-session' ? { initialChanges: { kind: 'session' } } : {}),
                    readOnly: scenario === 'read-only', liveEntry: scenario === 'other-file-diff' ? null : liveEntry, liveDiff,
                    refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
                return <FileChangesBody review={review} keyboardActive={false}>{surface => <>{surface.unifiedDiff}</>}</FileChangesBody>;
            }
            const screen = await fixture.render(<Probe />);
            const failed = scenario === 'unavailable' || scenario === 'failed';
            await vi.waitFor(() => expect(review.status).toBe(failed ? 'error' : scenario === 'session-file' ? 'ready' : 'empty'));
            expect(review.scopeKind).toBe('session');
            expect(screen.getTextContent()).not.toContain('+uncommitted');
            if (scenario === 'unavailable') expect(screen.getTextContent()).toContain(reason);
            if (scenario === 'failed') expect(screen.findByTestId('file-changes-error-action')).not.toBeNull();
            if (scenario === 'session-file') expect(screen.getTextContent()).toContain('+new');
        },
    );
});

describe('File changes dependency settlement', () => {
    it.each(['turn', 'session'] as const)('shows the non-Git unavailable reason in %s scope instead of claiming no changes', async kind => {
        const reason = 'Git comparison evidence is unavailable outside a Git repository';
        const unavailable = ScmComparisonSchema.parse({ ...comparison,
            source: kind === 'turn' ? { kind: 'turnCheckpoint', sessionId: 's1', turnId: 't1' } : comparison.source,
            inventory: { state: 'unavailable', reasons: [reason], files: [] } });
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            return { success: true, comparison: unavailable, metadata: { sourceKey: unavailable.id, source: unavailable.source } };
        } });
        const currentFixture = fixture;
        function Probe() {
            const review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                view: { changesScope: kind === 'turn' ? { kind, turnId: 't1' } : { kind } },
                liveDiff: null, refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            return <FileChangesBody review={review} keyboardActive={false}>{() => <>unexpected-diff</>}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(screen.findByTestId('file-changes-loading')).toBeNull());
        expect(screen.findByTestId('file-changes-error')).not.toBeNull();
        expect(screen.getTextContent()).toContain(reason);
        expect(screen.findByTestId('file-changes-empty')).toBeNull();
        expect(screen.getTextContent()).not.toContain('unexpected-diff');
    });

    it('waits for the selected running turn, then shows the settled empty comparison', async () => {
        const turnId = 'running-turn';
        const source = { kind: 'turnCheckpoint', sessionId: 's1', turnId } as const;
        const reason = 'Canonical turn evidence is unavailable';
        let running = true;
        const captures: string[] = [];
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            captures.push(running ? 'running' : 'completed');
            const captured = ScmComparisonSchema.parse({ ...comparison, source,
                inventory: { state: running ? 'unavailable' : 'complete', reasons: running ? [reason] : [], files: [] } });
            return { success: true, comparison: captured, metadata: { sourceKey: captured.id, source } };
        } });
        const currentFixture = fixture;
        const setTurnStatus = (latestTurnStatus: 'in_progress' | 'completed') => {
            currentFixture.storage.getState().applySessions([{ ...currentFixture.session, latestTurnId: turnId, latestTurnStatus }]);
        };
        setTurnStatus('in_progress');
        function Probe() {
            const review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                view: { changesScope: { kind: 'turn', turnId } }, liveDiff: null,
                refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            return <FileChangesBody review={review} keyboardActive={false}>{() => null}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        expect(screen.findByTestId('file-changes-loading')).not.toBeNull();
        expect(screen.findByTestId('file-changes-error')).toBeNull();

        await act(async () => {
            running = false;
            setTurnStatus('completed');
        });
        await vi.waitFor(() => expect(screen.findByTestId('file-changes-empty')).not.toBeNull());
        expect(captures).toEqual(['completed']);
    });

    it('uses the existing checkpoint-unavailable copy in the file and review list', async () => {
        const reason = 'Internal diagnostic for missing turn evidence';
        const source = { kind: 'turnCheckpoint', sessionId: 's1', turnId: 'lost-turn' } as const;
        const unavailable = ScmComparisonSchema.parse({ ...comparison, source,
            inventory: { state: 'unavailable', unavailableCode: 'turn_checkpoint_unavailable', reasons: [reason], files: [] } });
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            return { success: true, comparison: unavailable, metadata: { sourceKey: unavailable.id, source } };
        } });
        const currentFixture = fixture;
        function Probe() {
            const review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                view: { changesScope: { kind: 'turn', turnId: source.turnId } }, liveDiff: null,
                refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            return <>
                <FileChangesBody review={review} keyboardActive={false}>{() => null}</FileChangesBody>
                <CapturedComparisonFilesView comparison={unavailable} sessionId="s1" serverId={currentFixture.scope.serverId}
                    maxFiles={25} maxChangedLines={2000} onRefresh={() => {}} />
            </>;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(screen.findByTestId('file-changes-error-action')).not.toBeNull());
        expect(screen.findByTestId('captured-comparison-unavailable-action')).not.toBeNull();
        expect(screen.getTextContent().split(t('files.checkpointUnavailable')).length - 1).toBe(2);
        expect(screen.getTextContent()).not.toContain(reason);
    });

    it.each([
        { filePath: 'a.ts', readOnly: false },
        { filePath: 'logo.svg', readOnly: false },
        { filePath: 'a.ts', readOnly: true },
    ])('says that no Session start was saved for $filePath (read-only: $readOnly) without an error or Retry', async ({ filePath, readOnly }) => {
        const reason = 'Internal diagnostic for a missing start';
        const unavailable = ScmComparisonSchema.parse({ ...comparison,
            inventory: { state: 'unavailable', unavailableCode: 'session_start_not_saved', reasons: [reason], files: [] } });
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            return { success: true, comparison: unavailable, metadata: { sourceKey: unavailable.id, source: unavailable.source } };
        } });
        const currentFixture = fixture;
        function Probe() {
            const review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath, readOnly,
                ...(readOnly ? { initialChanges: { kind: 'session' as const } } : { view: { changesScope: { kind: 'session' as const } } }),
                liveDiff: null, refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            return <FileChangesBody review={review} keyboardActive={false} image={{ scope: currentFixture.scope, filePath }}>{() => null}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(screen.findByTestId('file-changes-no-session-start')).not.toBeNull());
        expect(screen.findByTestId('file-changes-error')).toBeNull();
        expect(screen.findByTestId('file-changes-no-session-start-action')).toBeNull();
        expect(screen.getTextContent()).not.toContain(reason);
        // Another scope is offered only where the page has one to choose.
        expect(screen.getTextContent().includes(t('hunkReview.scopeUncommitted'))).toBe(!readOnly);
    });

    it('shows an unavailable pull-request file patch as an error', async () => {
        const reason = 'The provider could not supply a patch for this file';
        const unavailable = ScmComparisonSchema.parse({ ...comparison,
            inventory: { ...comparison.inventory, files: [{ ...fileAtPath('a.ts'),
                occurrences: [], evidence: { state: 'unavailable', reason } }] } });
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            return { success: true, comparison: unavailable, metadata: { sourceKey: unavailable.id, source: unavailable.source } };
        } });
        const currentFixture = fixture;
        function Probe() {
            const review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                view: { changesScope: { kind: 'session' } }, liveDiff: null, refreshLiveDiff: () => {},
                onChangesScopeChange: () => {}, active: true });
            return <FileChangesBody review={review} keyboardActive={false}>{() => null}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(screen.findByTestId('file-changes-loading')).toBeNull());
        expect(screen.findByTestId('file-changes-error')).not.toBeNull();
        expect(screen.getTextContent()).toContain(reason);
        expect(screen.findByTestId('file-changes-empty')).toBeNull();
    });

    it('keeps the capture refusal request id reachable through Technical details', async () => {
        const { readActionFailureDetails } = await import('@/dev/testkit/fixtures/actionFailureDetails');
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            return { ok: false, error: 'invalid_parameters', errorCode: 'invalid_parameters' };
        } });
        const currentFixture = fixture;
        function Probe() {
            const review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                liveDiff: null, refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            return <FileChangesBody review={review} keyboardActive={false}>{() => null}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(screen.findByTestId('file-changes-error')).not.toBeNull());
        await screen.pressByTestIdAsync('file-changes-error-details-toggle');
        const details = readActionFailureDetails(screen.getTextContent());
        expect(details.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i);
    });

    it('renders a Git-backed captured comparison through the file review consumer', async () => {
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            return { success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source } };
        } });
        const currentFixture = fixture;
        function Probe() {
            const review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                liveDiff: null, refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            return <FileChangesBody review={review} keyboardActive={false}>{surface => <>{surface.unifiedDiff}</>}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('+new'));
        expect(screen.findByTestId('file-changes-error')).toBeNull();
        expect(screen.findByTestId('file-changes-empty')).toBeNull();
    });

    it('retains Review content with an explicit Retry after an index refresh fails', async () => {
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo' });
        let retries = 0;
        function Probe() {
            const [error, setError] = React.useState<string | null>('RPC target disconnected after request submission');
            return <CapturedComparisonFilesView comparison={comparison} maxFiles={25} maxChangedLines={2000}
                error={error} onRefresh={() => { retries++; setError(null); }} />;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('new'));
        expect(screen.findByTestId('captured-comparison-refresh-error')).not.toBeNull();
        await screen.pressByTestIdAsync('captured-comparison-refresh-error-action');
        expect(retries).toBe(1);
        expect(screen.findByTestId('captured-comparison-refresh-error')).toBeNull();
        expect(screen.getTextContent()).toContain('new');
    });
    it('retains an expanded pinned Review diff when the responsive presenter remounts offline', async () => {
        const opened: unknown[] = [];
        let offline = false;
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_FILE) return undefined;
            opened.push(request.payload);
            if (offline) throw new RpcError('RPC target disconnected after request submission', 'RPC_OUTCOME_UNKNOWN');
            return { success: true, diff: comparison.inventory.files[0]!.evidence.unifiedDiff,
                capturedFile: comparison.inventory.files[0] };
        } });
        const index = ScmComparisonSchema.parse({ ...comparison, inventory: { ...comparison.inventory,
            files: ['a.ts', 'b.ts'].map(path => ({ ...fileAtPath(path),
                linesAdded: 1, linesRemoved: 1, evidence: { state: 'deferred', reason: 'Read the captured file diff' } })) } });
        const scope = fixture.scope;
        let replacePresenter!: () => void;
        function Probe() {
            const [layout, setLayout] = React.useState(0);
            replacePresenter = () => setLayout(value => value + 1);
            return <CapturedComparisonFilesView key={layout} comparison={index} sessionId="s1"
                workspaceScope={scope} initialCollapsedPaths={['b.ts']} maxFiles={25} maxChangedLines={2000} />;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(opened, screen.getTextContent()).toHaveLength(1));
        expect(opened[0]).toMatchObject({ cwd: '/repo', captured: { comparisonId: comparison.id, path: 'a.ts' } });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('new'));
        offline = true;
        await act(async () => replacePresenter());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('new'));
        expect(opened).toHaveLength(1);
    });
    it('reads continuation only on request and pins it to the retained comparison', async () => {
        const requests: unknown[] = [];
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            requests.push(request.payload);
            const next = requests.length > 1;
            return { success: true, comparison: { ...comparison, inventory: { ...comparison.inventory,
                files: next ? [fileAtPath('b.ts')] : comparison.inventory.files } },
                metadata: { sourceKey: comparison.id, source: comparison.source },
                page: { totalFiles: 2, nextCursor: next ? null : 1 } };
        } });
        const currentFixture = fixture;
        let capture!: ReturnType<typeof useCapturedScmComparison>;
        let pin!: () => void;
        function Probe() {
            const [comparisonId, setComparisonId] = React.useState<string>();
            pin = () => setComparisonId(comparison.id);
            capture = useCapturedScmComparison({ host: { sessionId: 's1' }, serverId: currentFixture.scope.serverId,
                machine: { machineId: 'm1', basePath: '/repo' }, identity: { machineId: 'm1', basePath: '/repo' },
                // The measured viewport demand: no index page is read before the first layout reports one.
                indexPageSize: 1,
                comparison: { kind: 'session', ...(comparisonId ? { comparisonId } : {}) } });
            return null;
        }
        await fixture.render(<Probe />);
        await vi.waitFor(() => expect(capture.comparison).not.toBeNull());
        expect(requests).toHaveLength(1);
        expect(capture.page).toMatchObject({ totalFiles: 2, nextCursor: 1 });
        await act(async () => pin());
        expect(capture.page).toMatchObject({ totalFiles: 2, nextCursor: 1 });
        await act(async () => capture.loadMore());
        await vi.waitFor(() => expect(capture.comparison?.inventory.files.map(file => file.path)).toEqual(['a.ts', 'b.ts']));
        expect(requests).toHaveLength(2);
        expect(requests[1]).toMatchObject({ comparisonId: comparison.id, projection: { kind: 'index', cursor: 1 } });
        expect(capture.page?.nextCursor).toBeNull();
    });
    it.each(['ready', 'too_large'] as const)('opens an indexed file with a %s pinned diff', async outcome => {
        const diagnostic = 'Captured file evidence exceeds the socket response limit.';
        const requests: { method: string; payload: unknown }[] = [];
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            requests.push(request);
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return {
                success: true, comparison: { ...comparison, inventory: { ...comparison.inventory,
                    files: comparison.inventory.files.map(file => ({ ...file,
                        evidence: { state: 'deferred', reason: 'Read the captured file diff' } })) } },
                metadata: { sourceKey: comparison.id, source: comparison.source },
                page: { totalFiles: 14_592, nextCursor: null },
            };
            if (request.method === RPC_METHODS.SCM_DIFF_FILE) {
                if (outcome === 'too_large') return { success: false, errorCode: outcome, error: diagnostic };
                return { success: true, diff: comparison.inventory.files[0]!.evidence.unifiedDiff,
                    capturedFile: comparison.inventory.files[0] };
            }
            return undefined;
        } });
        const currentFixture = fixture;
        let review: FileChangesReview | undefined;
        function Probe() {
            review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                liveDiff: null, refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            return <FileChangesBody review={review} keyboardActive={false}>{() => null}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(requests.some(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE)).toBe(true));
        expect(requests.find(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE)?.payload).toMatchObject({
            projection: { kind: 'index', path: '/repo/a.ts' },
        });
        await vi.waitFor(() => expect(review?.status).toBe(outcome === 'ready' ? 'ready' : 'error'));
        expect(requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_FILE)).toMatchObject([
            { payload: { cwd: '/repo', captured: { comparisonId: comparison.id, source: comparison.source, path: 'a.ts' } } },
        ]);
        if (outcome === 'ready') {
            expect(review?.unifiedDiff).toContain('+new');
        } else {
            expect(screen.getTextContent()).toContain(t('files.fileTooLargeToPreview'));
            expect(screen.getTextContent()).not.toContain(diagnostic);
        }
    });
    it.each(['session', 'workspace'] as const)('hydrates a saved deferred file through the %s host without reading sibling patches', async hostKind => {
        const requests: { method: string; payload: unknown }[] = [];
        const captured = ScmComparisonSchema.parse({ ...comparison, source: { kind: 'workingTree' } });
        const saved = ScmComparisonSchema.parse({ ...captured, inventory: { ...captured.inventory,
            files: ['a.ts', 'b.ts'].map(path => ({ ...fileAtPath(path),
                evidence: { state: 'deferred', reason: 'Read the captured file diff' } })) } });
        const availableSaved = ScmComparisonSchema.parse({ ...saved, inventory: { ...saved.inventory,
            files: [captured.inventory.files[0], saved.inventory.files[1]] } });
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            requests.push(request);
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return {
                success: true, comparison: { ...saved, inventory: { ...saved.inventory, files: [saved.inventory.files[0]] } },
                metadata: { sourceKey: saved.id, source: saved.source }, page: { totalFiles: 2, nextCursor: null },
            };
            if (request.method === RPC_METHODS.SCM_DIFF_FILE) return { success: true,
                diff: captured.inventory.files[0]!.evidence.unifiedDiff, capturedFile: captured.inventory.files[0] };
            return undefined;
        } });
        const currentFixture = fixture;
        let capture!: ReturnType<typeof useCapturedScmComparison>;
        let hydrate!: () => void;
        function Probe() {
            const [known, setKnown] = React.useState(availableSaved);
            hydrate = () => setKnown(saved);
            capture = useCapturedScmComparison({
                host: hostKind === 'session' ? { sessionId: 's1' } : { machineId: currentFixture.scope.machineId },
                serverId: currentFixture.scope.serverId,
                machine: { machineId: currentFixture.scope.machineId, basePath: '/repo' },
                identity: { machineId: currentFixture.scope.machineId, basePath: '/repo' },
                comparison: { kind: 'workingTree', ...(hostKind === 'session' ? { comparisonId: saved.id } : {}) },
                knownComparison: known, filePath: '/repo/a.ts',
            });
            return null;
        }
        await fixture.render(<Probe />);
        await vi.waitFor(() => expect(capture.comparison).toBe(availableSaved));
        expect(requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
            || request.method === RPC_METHODS.SCM_DIFF_FILE)).toHaveLength(0);
        await act(async () => hydrate());
        await vi.waitFor(() => expect(capture.comparison?.inventory.files[0]?.evidence.state).toBe('available'));
        expect(capture.comparison?.inventory.files).toEqual(captured.inventory.files);
        const scmReads = requests.filter(request => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
            || request.method === RPC_METHODS.SCM_DIFF_FILE);
        expect(scmReads).toMatchObject([
            { method: RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, payload: {
                cwd: '/repo', source: captured.source, comparisonId: saved.id, projection: { kind: 'index', path: '/repo/a.ts' },
                ...(hostKind === 'session' ? { sessionId: 's1' } : {}),
            } },
            { method: RPC_METHODS.SCM_DIFF_FILE, payload: { cwd: '/repo',
                captured: { comparisonId: saved.id, source: captured.source, path: 'a.ts',
                    ...(hostKind === 'session' ? { sessionId: 's1' } : {}) } } },
        ]);
        expect(capture).toMatchObject({ loading: false, error: null });
    });
    it.each([
        [new HappyError('server_unreachable', false, { code: 'endpoint_offline', kind: 'network' }),
            'server_unreachable', 'settingsPlugins.targetSelection.unreachableThisHome'],
        [new RpcError('Machine socket unavailable', 'machine_socket_unavailable'),
            'machine_socket_unavailable', 'errors.daemonUnavailableBody'],
    ] as const)('presents a disconnected capture (%s) and reads the diff on Retry', async (transportError, errorCode, copyKey) => {
        let offline = true;
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            if (offline) throw transportError;
            return { success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source } };
        } });
        const currentFixture = fixture;
        let failure: FileChangesReview['failure'];
        function Probe() {
            const review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                liveDiff: null, refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            failure = review.failure;
            return <FileChangesBody review={review} keyboardActive={false}>{surface => <>{surface.unifiedDiff}</>}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(screen.findByTestId('file-changes-error')).not.toBeNull());
        expect.soft(failure?.errorCode).toBe(errorCode);
        expect(screen.getTextContent()).toContain(t(copyKey));

        offline = false;
        await screen.pressByTestIdAsync('file-changes-error-action');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('+new'));
    });

    it.each(['RPC_OUTCOME_UNKNOWN', 'FORBIDDEN'])('settles capture failure %s and retries once through the real capture owner', async errorCode => {
        const pending = createDeferred<void>();
        let captures = 0;
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: async request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            captures += 1;
            if (captures === 1) {
                await pending.promise;
                throw new RpcError('RPC target disconnected after request submission', errorCode);
            }
            return { success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source } };
        } });
        const currentFixture = fixture;
        function Probe() {
            const review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                liveDiff: null, refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            return <FileChangesBody review={review} keyboardActive={false}>{() => <React.Fragment>retained-diff</React.Fragment>}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        await vi.waitFor(() => expect(captures).toBe(1));
        expect(screen.findByTestId('file-changes-loading')).not.toBeNull();
        await act(async () => pending.resolve());
        await vi.waitFor(() => expect(screen.findByTestId('file-changes-error')).not.toBeNull());
        expect(screen.findByTestId('file-changes-loading')).toBeNull();
        await screen.pressByTestIdAsync('file-changes-error-action');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('retained-diff'));
        expect(captures).toBe(2);
    });

    it.each([
        ['Source control command failed', 'error', 'a.ts'],
        ['Source control command failed', 'error', 'logo.svg'],
        [null, 'empty', 'a.ts'],
    ] as const)('settles a live diff with error %s as %s for %s', async (error, state, filePath) => {
        fixture = await createSessionFilesViewFixture();
        const currentFixture = fixture;
        function Probe() {
            const review = useFileChangesReview({ scope: currentFixture.scope, filePath, liveDiff: null,
                liveDiffError: error, liveDiffLoading: false,
                refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            return <FileChangesBody review={review} keyboardActive={false}
                image={filePath.endsWith('.svg') ? { scope: currentFixture.scope, filePath } : null}>{() => null}</FileChangesBody>;
        }
        const screen = await fixture.render(<Probe />);
        expect(screen.findByTestId(`file-changes-${state}`)).not.toBeNull();
        expect(screen.findByTestId('file-changes-loading')).toBeNull();
    });

    it('keeps captured file-details content and Retry across a remount after its refresh fails', async () => {
        let captures = 0;
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', rpc: request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return undefined;
            captures += 1;
            if (captures === 2) throw new RpcError('RPC target disconnected after request submission', 'RPC_OUTCOME_UNKNOWN');
            return { success: true, comparison, metadata: { sourceKey: comparison.id, source: comparison.source } };
        } });
        const currentFixture = fixture;
        let review!: FileChangesReview;
        let replaceDetails!: () => void;
        function Probe() {
            review = useFileChangesReview({ scope: currentFixture.scope, sessionId: 's1', filePath: 'a.ts',
                liveDiff: null, refreshLiveDiff: () => {}, onChangesScopeChange: () => {}, active: true });
            return <FileChangesBody review={review} keyboardActive={false}>{() => <>retained-diff</>}</FileChangesBody>;
        }
        function Owner() {
            const [layout, setLayout] = React.useState(0);
            replaceDetails = () => setLayout(value => value + 1);
            return <Probe key={layout} />;
        }
        const screen = await fixture.render(<Owner />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('retained-diff'));
        await act(async () => review.refresh());
        await vi.waitFor(() => expect(review.error).not.toBeNull());
        await act(async () => replaceDetails());
        await vi.waitFor(() => expect(screen.findByTestId('file-changes-stale')).not.toBeNull());
        expect(captures).toBe(2);
        expect(screen.findByTestId('file-changes-stale')).not.toBeNull();
        expect(screen.getTextContent()).toContain('retained-diff');
        expect(screen.findByTestId('file-changes-loading')).toBeNull();
        await screen.pressByTestIdAsync('file-changes-stale-action');
        await vi.waitFor(() => expect(screen.findByTestId('file-changes-stale')).toBeNull());
        expect(captures).toBe(3);
        expect(screen.getTextContent()).toContain('retained-diff');
    });
});

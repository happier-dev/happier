/** @vitest-environment jsdom */
import { collectWorkflowPullRequestTests, projectWorkflowPullRequestReport } from '@happier-dev/protocol/workflows/workflowPullRequestReportV1';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const pushed = vi.hoisted(() => vi.fn());
// The real sheet, choices, report and readers; only the native and platform adapters and the Home's answers are stood in for.
installModalComponentCommonModuleMocks({
    reactNative: async () => {
        const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
        const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
        return vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
    },
    text: () => vi.importActual('@/text'),
});
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { KeyboardAvoidingView: View };
});
// The native text renderer: its words, and its links as links.
vi.mock('react-native-enriched-markdown', async (original) => ({ ...await original<object>(),
    EnrichedMarkdownText: ({ markdown, onLinkPress }: { markdown: string; onLinkPress?: (event: { url: string }) => void }) => <div>
        {markdown}
        {[...markdown.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(([, words, url]) => <a key={url} href={url} onClick={(event) => { event.preventDefault(); onLinkPress?.({ url: url! }); }}>{words}</a>)}
    </div> }));
vi.mock('@/components/appShell/workspace/destinationRoute', async (original) => ({ ...await original<object>(), useRouter: () => ({ push: pushed }) }));

const { ModalProvider } = await import('@/modal/ModalProvider');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { WorkflowSuitePullRequestSection } = await import('./WorkflowSuitePullRequestSection');
const { createWorkflowPullRequestPreviewSource } = await import('./workflowPullRequestPreviewSource');
const { WorkflowPullRequestRepositoriesContext } = await import('../triggers/WorkflowTriggerTestsRow');
const { createWorkflowEditorReadable } = await import('../editor/workflowEditorDraftStore');
const { createWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowEditorDraft');
const { createWorkflowSuiteRunFixture } = await import('@/dev/testkit/fixtures/workflowSuiteRunFixtures');
const { answerWorkflowSuiteRunReads, KEPT_TEST_FILM, SUITE_RUN_LIFETIME } = await import('@/dev/testkit/fixtures/workflowSuiteRunReadsFixture');

type Props = React.ComponentProps<typeof WorkflowSuitePullRequestSection>;
type Policy = ReturnType<typeof createWorkflowEditorDraft>['pullRequests'];
type Run = ReturnType<typeof createWorkflowSuiteRunFixture>;
type Repository = NonNullable<Parameters<typeof createWorkflowPullRequestPreviewSource>[0]['readRepository']>;

const failed = createWorkflowSuiteRunFixture({ id: 'run-red', state: 'failed', errorCode: 'workflow_tests_failed', tests: [
    { id: 'signin', name: 'Sign in', outcome: 'passed' }, { id: 'checkout', name: 'Checkout', outcome: 'failed' }, { id: 'search', name: 'Search', outcome: 'passed' }] });
const passed = createWorkflowSuiteRunFixture({ id: 'run-green', state: 'succeeded', tests: [{ id: 'signin', name: 'Sign in', outcome: 'passed' }, { id: 'search', name: 'Search', outcome: 'passed' }] });
/** A Run that was skipped before its tests: the definition names them, its record holds none. */
const skippedRun = (skippedReason: string): Run => ({ ...createWorkflowSuiteRunFixture({ id: `run-${skippedReason}`, state: 'skipped', skippedReason,
    tests: [{ id: 'signin', name: 'Sign in', outcome: 'skipped' }] }), invocations: [], progressById: new Map() });
const unmatched = skippedRun('no_matching_tests');
const repository = (answer: Awaited<ReturnType<Repository>>): Repository => async () => answer;

const runsOf = (...runs: readonly Run[]) => ({ rows: runs.map(({ run }) => ({ id: run.id, summary: run, automation: null })), status: 'loaded',
    retry: async () => undefined, serverId: 'home', accountLifetime: SUITE_RUN_LIFETIME }) as unknown as NonNullable<Props['runs']>;
const reading = (run: Run, over: Partial<Parameters<typeof createWorkflowPullRequestPreviewSource>[0]> = {}): Props['createSource'] => (input) => createWorkflowPullRequestPreviewSource({
    ...input, actions: answerWorkflowSuiteRunReads(run, { title: 'Shop tests', noneSelected: run === unmatched, film: (id) => id === 'test-checkout' ? KEPT_TEST_FILM : { status: 'dropped', reason: 'passed' } as never }),
    readFile: async () => { throw new Error('gone'); }, readRepository: repository({ success: true, kind: 'unknown' }), ...over });

let root: Root;
let container: HTMLElement;
beforeEach(() => {
    pushed.mockClear();
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}) });
});
afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
});

async function mount(pullRequests: Policy, props: Partial<Props>, repositories: readonly (string | null)[] = ['acme/shop']) {
    const first = { ...createWorkflowEditorDraft({ draftId: 'shop', name: 'Shop tests' }), purpose: 'suite' as const, ...(pullRequests === undefined ? {} : { pullRequests }) };
    const store = createWorkflowEditorReadable<ReturnType<typeof createWorkflowEditorDraft>>(first);
    const onChange = vi.fn((draft: ReturnType<typeof createWorkflowEditorDraft>) => store.set(draft));
    const render = (next: Partial<Props>) => act(async () => root.render(<ModalProvider><ListPresentationProvider value="page" pageInsets="contained">
        <WorkflowPullRequestRepositoriesContext.Provider value={repositories}>
            <WorkflowSuitePullRequestSection draftStore={store} onChange={onChange} editable testIDPrefix="pr" {...next} />
        </WorkflowPullRequestRepositoriesContext.Provider>
    </ListPresentationProvider></ModalProvider>));
    await render(props);
    await press('pr-preview-row');
    await shown('pr-preview-body');
    return { store, first, onChange, render };
}
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const shown = (id: string) => vi.waitFor(async () => {
    await act(async () => {});
    const element = find(id);
    expect(element, id).not.toBeNull();
    return element!;
}, 5_000);
const gone = (id: string) => vi.waitFor(async () => { await act(async () => {}); expect(find(id), id).toBeNull(); });
const press = async (id: string) => { const element = await shown(id); await act(async () => { element.focus(); element.click(); }); };
/** A choice inside the open preview. */
const choice = (name: string) => [...find('pr-preview-body')!.querySelectorAll<HTMLElement>('[role="radio"]')].find((item) => item.textContent === name);
const chosen = (name: string) => choice(name)?.getAttribute('aria-checked') === 'true';
const choose = async (name: string) => {
    const radio = choice(name);
    expect(radio, name).toBeDefined();
    await act(async () => { radio!.click(); });
};

it('shows the posted comment of the last finished Run, and follows the choices at once', async () => {
    const going = createWorkflowSuiteRunFixture({ id: 'run-going', state: 'running', tests: [{ id: 'signin', name: 'Sign in', outcome: 'running' }] });
    await mount(undefined, { runs: runsOf(going, failed, passed), createSource: reading(failed) });
    const text = (await shown('pr-preview-text')).textContent!;
    expect(text).toContain('Shop tests: 1 of 3 failed');
    expect(text).toContain('Checkout: failed');
    expect(text).toContain('2 passed');
    expect(text).toContain('Open in Happier');
    const report = projectWorkflowPullRequestReport({ state: 'failed', reason: 'workflow_tests_failed', name: 'Shop tests', purpose: 'suite', link: 'x', changedFilesIncomplete: false, pendingPosted: true,
        tests: collectWorkflowPullRequestTests(failed.invocations.map((index) => {
            const { blockKind, invocationPath, reason } = failed.progressById.get(index.id)!;
            return { recordId: index.id, blockId: invocationPath.blockId, path: invocationPath, lifecycle: index.lifecycle, ...(blockKind ? { blockKind } : {}), ...(reason ? { reason: reason.code } : {}) };
        }), failed.definition) })!;
    expect((await shown('pr-preview-status')).textContent).toContain(report.description);
    expect(find('pr-preview-verdict')).toBeNull();

    await choose('Never');
    await gone('pr-preview-comment');
    expect((await shown('pr-preview-verdict')).textContent).toBe('Nothing is posted on the pull request.');
    expect(find('pr-preview-status')).toBeNull();

    await choose('Always');
    expect((await shown('pr-preview-text')).textContent).toBe(text);
});

it('says that a passed Run posts nothing new, and still shows its text', async () => {
    await mount(undefined, { runs: runsOf(passed), createSource: reading(passed) });
    expect((await shown('pr-preview-verdict')).textContent).toContain('no new comment');
    expect((await shown('pr-preview-text')).textContent).toContain('all 2 tests passed');
    await choose('Always');
    await gone('pr-preview-verdict');
});

it('shows the commit status alone for a suite whose file turns only the comment off', async () => {
    await mount({ comment: 'off' }, { runs: runsOf(failed), createSource: reading(failed) });
    expect((await shown('pr-preview-verdict')).textContent).toBe('No comment is posted.');
    expect(find('pr-preview-status')!.textContent).toContain('Shop tests: 1 of 3 failed');
    expect(find('pr-preview-comment')).toBeNull();
});

it('keeps its words when a picture can’t be read, and says which pictures only the posted comment has', async () => {
    let refuse = true;
    const reads = answerWorkflowSuiteRunReads(failed, { title: 'Shop tests', film: (id) => id === 'test-checkout' ? KEPT_TEST_FILM : { status: 'dropped', reason: 'passed' } as never });
    await mount({ pictures: 'none' }, { runs: runsOf(failed), createSource: reading(failed, { actions: { ...reads,
        getInvocation: async (input, signal) => { if (refuse) throw new Error('offline'); return reads.getInvocation(input, signal); } } }) });
    await shown('pr-preview-text');
    expect(find('pr-preview-picture-test-checkout')).toBeNull();

    await choose('Failed only');
    await shown('pr-preview-picture-test-checkout-unread');
    expect(find('pr-preview-text')!.textContent).toContain('Checkout: failed');
    expect(find('pr-preview-picture-test-signin')).toBeNull();

    refuse = false;
    await choose('All');
    await shown('pr-preview-passed-pictures');
    const unread = find('pr-preview-picture-test-checkout-unread')!;
    await act(async () => { unread.querySelector<HTMLElement>('[role="button"]')!.click(); });
    // The film is there now; its file isn't, which the preview says in the same place.
    expect((await shown('pr-preview-picture-test-checkout-unread')).textContent).toContain('couldn’t be loaded');
});

it('names why a test has no picture', async () => {
    const reads = answerWorkflowSuiteRunReads(failed, { title: 'Shop tests', film: () => ({ status: 'not_kept', reason: 'quota_exceeded' }) });
    await mount({ pictures: 'failed' }, { runs: runsOf(failed), createSource: reading(failed, { actions: reads }) });
    expect((await shown('pr-preview-missing-test-checkout')).textContent).toBe('Checkout: Not recorded: there wasn’t enough storage');
    expect(find('pr-preview-picture-test-checkout')).toBeNull();
});

it('offers Run now while no Run has finished, and takes up the Run once it has', async () => {
    const onRunNow = vi.fn();
    const { render } = await mount(undefined, { runs: runsOf(), createSource: reading(failed), onRunNow });
    await shown('pr-preview-no-run');
    expect(find('pr-preview-comment')).toBeNull();
    await render({ runs: runsOf(failed), createSource: reading(failed), onRunNow });
    await shown('pr-preview-text');
    await gone('pr-preview-run-now');
    await render({ runs: runsOf(), createSource: reading(failed), onRunNow });
    await press('pr-preview-run-now');
    expect(onRunNow).toHaveBeenCalledOnce();
    await gone('pr-preview-body');
});

it('waits for the list of Runs, and reads it again when it failed', async () => {
    const retry = vi.fn(async () => undefined);
    const { render } = await mount(undefined, { runs: { ...runsOf(), status: 'loading' } });
    await shown('pr-preview-loading');
    expect(find('pr-preview-no-run')).toBeNull();
    await render({ runs: { ...runsOf(), status: 'failed', retry } });
    await press('pr-preview-failed-retry');
    expect(retry).toHaveBeenCalledOnce();
});

it('can be tried where the suite can’t be edited, without a way to keep it, and its link opens the Run', async () => {
    await mount({ comment: 'always' }, { runs: runsOf(failed), createSource: reading(failed), editable: false });
    const text = await shown('pr-preview-text');
    expect(choice('Never')).toBeDefined();
    expect(find('pr-preview-keep')).toBeNull();
    const link = [...text.querySelectorAll<HTMLElement>('a')].find((item) => item.textContent?.includes('Open in Happier'));
    await act(async () => { link!.click(); });
    await gone('pr-preview-body');
    expect(pushed).toHaveBeenCalledWith(expect.stringContaining('run-red'));
});

it('takes the newest finished Run, and says that no test matched instead of showing an older failure', async () => {
    await mount(undefined, { runs: runsOf(unmatched, failed), createSource: reading(unmatched) });
    const state = (await shown('pr-preview-skipped')).textContent!;
    expect(state).toContain('No test matches the changed files');
    expect(state).toContain('Nothing is posted on the pull request.');
    expect(state).toContain('A comment that is already there stays as it is.');
    expect(state).toContain('Earlier results still stand');
    expect(state).not.toMatch(/passed|failed/i);
    expect(find('pr-preview-comment')).toBeNull();
    expect(find('pr-preview-status')).toBeNull();

    await choose('Always');
    const text = (await shown('pr-preview-text')).textContent!;
    expect(text).toContain('Shop tests: no tests matched the changed files');
    expect(text).not.toMatch(/passed|failed/i);
    expect(find('pr-preview-skipped')!.textContent).not.toContain('Nothing is posted');
    expect(find('pr-preview-skipped')!.textContent).toContain('Earlier results still stand');
});

it('keeps the reason of a Run that was skipped for something else', async () => {
    const unchanged = skippedRun('unchanged');
    await mount(undefined, { runs: runsOf(unchanged, failed), createSource: reading(unchanged) });
    const state = (await shown('pr-preview-skipped')).textContent!;
    expect(state).toContain('Unchanged since last run');
    expect(state).not.toContain('No test matches');
});

it.each([
    ['private', repository({ success: true, kind: 'private' }), 'acme/shop is private'],
    ['public', repository({ success: true, kind: 'public', repository: { label: 'acme/shop', url: 'https://github.com/acme/shop' } }), 'acme/shop is public'],
    ['not found', repository({ success: true, kind: 'not_found' }), 'couldn’t find out who can open acme/shop'],
    ['unreachable', async () => { throw new Error('offline'); }, 'couldn’t find out who can open acme/shop'],
] as const)('names who can read it in this repository (%s)', async (_name, readRepository, words) => {
    const asked = vi.fn(readRepository as Repository);
    await mount(undefined, { runs: runsOf(failed), createSource: reading(failed, { readRepository: asked }) });
    await vi.waitFor(async () => { expect((await shown('pr-preview-readers')).textContent).toContain(words); });
    expect(asked).toHaveBeenCalledOnce();
    expect(asked.mock.calls[0]![0]).toMatchObject({ provider: { kind: 'github' }, repository: { nameWithOwner: 'acme/shop' } });
});

it('says that the readers are unknown while no repository is chosen, and asks nobody', async () => {
    const asked = vi.fn(repository({ success: true, kind: 'public', repository: { label: 'x', url: 'https://github.com/x/y' } }));
    await mount(undefined, { runs: runsOf(failed), createSource: reading(failed, { readRepository: asked }) }, [null]);
    expect((await shown('pr-preview-readers')).textContent).toContain('repository');
    expect(find('pr-preview-readers')!.textContent).not.toContain('is public');
    expect(asked).not.toHaveBeenCalled();
});

it('looks at the failed pictures while nobody chose any, says so, and keeps them only once asked', async () => {
    const { first, onChange, store } = await mount(undefined, { runs: runsOf(failed), createSource: reading(failed) });
    await shown('pr-preview-picture-test-checkout');
    expect(chosen('Failed only')).toBe(true);
    expect((await shown('pr-preview-trying')).textContent).toContain('doesn’t post pictures yet');

    for (const name of ['All', 'Always', 'None', 'Failed only', 'When something fails']) await choose(name);
    expect(onChange).not.toHaveBeenCalled();
    expect(store.get()).toBe(first);

    await press('pr-preview-keep');
    await gone('pr-preview-body');
    expect(onChange).toHaveBeenCalledOnce();
    expect(store.get().pullRequests).toEqual({ pictures: 'failed' });
});

it('forgets what was only tried', async () => {
    const { first, store } = await mount({ comment: 'always' }, { runs: runsOf(failed), createSource: reading(failed) });
    await choose('Never');
    // A phone's sheet closes at its head.
    await press('modal-card-close');
    await gone('pr-preview-body');
    expect(store.get()).toBe(first);
});

it('leaves a chosen None at None, and can choose it', async () => {
    const { store } = await mount({ pictures: 'none' }, { runs: runsOf(failed), createSource: reading(failed) });
    await shown('pr-preview-text');
    expect(chosen('None')).toBe(true);
    expect(find('pr-preview-trying')).toBeNull();
    expect(find('pr-preview-picture-test-checkout')).toBeNull();
    // Nothing differs from what the suite says, so there is nothing to keep.
    expect(find('pr-preview-keep')!.getAttribute('aria-disabled')).toBe('true');
    await choose('Failed only');
    await choose('None');
    expect(store.get().pullRequests).toEqual({ pictures: 'none' });
});

it('writes a None somebody chose where nothing was chosen', async () => {
    const { store } = await mount(undefined, { runs: runsOf(failed), createSource: reading(failed) });
    await choose('None');
    await press('pr-preview-keep');
    expect(store.get().pullRequests).toEqual({ pictures: 'none' });
});

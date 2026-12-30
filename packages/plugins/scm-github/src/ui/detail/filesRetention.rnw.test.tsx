// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { Button, defineUiSurface } from '@happier-dev/plugin-ui';
import { TriageActivityAgentProvider } from '@happier-dev/triage-sources/ui';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GITHUB_CONNECTED_ACCOUNT_PURPOSE,
  GITHUB_PLUGIN_ID,
} from '../../observations/githubProviderContracts.js';
import { GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1 } from '../../triage/contribution.js';

import { renderSurface } from '../renderSurface.js';
import { SourcePanelActionsFixture, invokeSourcePanelFixtureAction } from '../../../../triage/src/ui/sourcePanelActions.test-support.js';
import { createTriageEphemeralSharedScopeFixture } from '../../../../triage/src/ui/window/ephemeralSharedScope.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The paths the panel lists, as a reader sees them. A path row gives up its middle on a narrow pane, so its words
 * are drawn as two runs (`titleEllipsizeMode="middle"`); a whole-text query would miss a path that is plainly there.
 */
function listedText(): string {
  return document.body.textContent ?? '';
}

/** The List exposes each retained file, independently of its count caption. */
async function expectFiles(detail: PluginUiTestkit, paths: readonly string[]): Promise<void> {
  const files = (await detail.queryAllByRole('button')).filter(button => button.name?.startsWith('src/'));
  expect(files.map(file => file.name?.match(/^src\/[^ ]+?\.ts/u)?.[0])).toEqual(paths);
}

const SOURCE_CONTRIBUTION = Object.freeze({
  pluginId: GITHUB_PLUGIN_ID,
  localId: 'github-forge',
});

const OBSERVED_AT_MS = 1_760_000_700_000;

function launchInput(head?: string): JsonValue {
  return {
    v: 1,
    instance: {
      v: 1,
      instance: {
        source: SOURCE_CONTRIBUTION,
        sourceInstanceId: '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70',
      },
      binding: {
        purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
        account: {
          service: { pluginId: GITHUB_PLUGIN_ID, localId: 'github-account' },
          accountId: 'account-1',
        },
      },
      localInstanceKey: 'github.com',
      configuration: { v: 1, token: 'github-configuration-token-v1' },
    },
    observation: {
      entryRef: {
        source: SOURCE_CONTRIBUTION,
        kindId: 'pull-request',
        collisionScope: 'github:1296269',
        entryId: '1284',
      },
      observedAtMs: OBSERVED_AT_MS,
      locator: {
        v: 1,
        webUrl: 'https://github.com/octo-org/example-app/pull/1284',
        displayPath: 'octo-org/example-app#1284',
        routingToken: 'octo-org/example-app',
      },
      snapshot: {
        v: 1,
        title: 'Consolidate the duplicated normalizer',
        scopeLabel: 'octo-org/example-app',
        state: { presentation: 'active', nativeLabel: 'Open' },
        facts: [],
        ...(head === undefined ? {} : { reviewRevision: { baseSha: 'a'.repeat(40), headSha: head, nativeRevision: head } }),
      },
      viewer: { involvement: ['reviewRequested'] },
    },
    linkedSessions: [],
  } as JsonValue;
}

function changedFilePage(paths: readonly string[], continuation: string | null): JsonValue {
  return {
    kind: 'changedFiles',
    rows: paths.map((path) => ({
      path,
      status: 'modified',
      // A large one-sided change: its exact count is the useful fact, and the empty side says nothing.
      additions: path === 'src/alpha.ts' ? 1234 : 3,
      deletions: path === 'src/alpha.ts' ? 0 : 1,
      changes: path === 'src/alpha.ts' ? 1234 : 4,
      diffAvailable: true,
    })),
    omittedRowCount: 0,
    projectionTruncated: false,
    ...(continuation === null ? {} : { continuation }),
  } as JsonValue;
}

const FIRST_PAGE = changedFilePage(['src/alpha.ts', 'src/beta.ts'], 'github-files-page-2');
const SECOND_PAGE = changedFilePage(['src/gamma.ts'], null);
/** A second page that advertises the position it was itself served from. */
const SECOND_PAGE_REPEATING = changedFilePage(['src/gamma.ts'], 'github-files-page-2');
const PAGE_REFUSED = {
  kind: 'unavailable',
  failure: { class: 'transient', code: 'github-files-page-refused' },
} as JsonValue;

const dispatched: string[] = [];
const changedFileContinuations: Array<string | undefined> = [];
const mounted: PluginUiTestkit[] = [];

/**
 * Holds the SECOND changed-files page in flight, so a leave can be taken while
 * the walk is mid-request rather than settled.
 *
 * A real leave aborts the interval, and the request the host had already
 * dispatched settles afterwards against a signal nobody is listening to. This
 * gate is the only way to place the leave inside that window from a test: the
 * handler is the transport, and the transport is exactly what has to be slow.
 */
let secondPageGate: Promise<void> | null = null;
let refreshedFirstPageGate: Promise<void> | null = null;
/**
 * Answers for the second-page position, in order, when a case needs that
 * position to answer differently on successive asks.
 */
const secondPageAnswers: JsonValue[] = [];

function openSecondPageGate(): () => void {
  let release!: () => void;
  secondPageGate = new Promise<void>((resolve) => { release = resolve; });
  return release;
}

function openRefreshedFirstPageGate(): () => void {
  let release!: () => void;
  refreshedFirstPageGate = new Promise<void>((resolve) => { release = resolve; });
  return release;
}

/** The parent page supplies its one refresh; the Files panel draws no second refresh control. */
function PageFrame({ children }: Readonly<{ children: React.ReactNode }>) {
  const [refreshGeneration, setRefreshGeneration] = React.useState(0);
  return <TriageActivityAgentProvider value={{ events: [], tail: null, refreshGeneration }}>
    <Button title="Refresh page" onPress={() => setRefreshGeneration(value => value + 1)} />
    {children}
  </TriageActivityAgentProvider>;
}

async function mountDetail(firstPage: JsonValue = FIRST_PAGE,
  hostScope?: ReturnType<typeof createTriageEphemeralSharedScopeFixture>, head?: string): Promise<PluginUiTestkit> {
  const scope = createTriageEphemeralSharedScopeFixture();
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-200', mountNonce: 'fixture-mount-200' },
      authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
      // The host hands its shared scope to the surface's own entry, so a case that needs it mounts that entry bare.
      surface: hostScope !== undefined ? renderSurface
        : defineUiSurface(context => <PageFrame><SourcePanelActionsFixture scope={scope}>{renderSurface(context)}</SourcePanelActionsFixture></PageFrame>),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(hostScope === undefined ? {} : { ephemeralSharedScope: hostScope }),
      launchInput: launchInput(head),
      handlers: {
        executeAction: async ({ action, input, signal }) => {
          const localId = typeof action === 'string' ? action : action.localId;
          if (localId.startsWith('ui/')) return await invokeSourcePanelFixtureAction(scope, localId, input, fixture.context, signal);
          dispatched.push(localId);
          if (localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles) {
            const continuation = (input as { continuation?: string }).continuation;
            changedFileContinuations.push(continuation);
            if (continuation === undefined
              && changedFileContinuations.length > 1
              && refreshedFirstPageGate !== null
            ) {
              await refreshedFirstPageGate;
            }
            if (continuation === undefined) return firstPage;
            if (secondPageGate !== null) await secondPageGate;
            return secondPageAnswers.shift() ?? SECOND_PAGE;
          }
          if (localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listTimeline) {
            // Rows, not an empty page: a discard panel that had nothing to keep
            // would restart under any retention rule, and would not tell the two
            // rules apart.
            return {
              kind: 'timeline',
              rows: [{
                id: 'github-timeline-event:900001',
                kind: 'labeled',
                rawKind: 'labeled',
                atMs: OBSERVED_AT_MS - 60_000,
                actor: 'octocat',
                summary: 'needs-review',
              }],
              omittedRowCount: 0,
              projectionTruncated: false,
            };
          }
          if (localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readChecks) {
            return {
              kind: 'checks',
              headRevision: '9f2c1a7d4b6e08f3a5c9d2e1b0847af63d5c1e29',
              state: 'none',
              rows: [],
              omittedRowCount: 0,
              projectionTruncated: false,
            };
          }
          throw new Error(`unexpected action ${localId}`);
        },
      },
    }) as PluginUiTestkit;
  });
  mounted.push(fixture);
  return fixture;
}

async function openTab(detail: PluginUiTestkit, name: string): Promise<void> {
  await act(async () => {
    await detail.press(await detail.getByRole('tab', { name }));
  });
}

async function pressLoadMore(detail: PluginUiTestkit): Promise<void> {
  await act(async () => {
    await detail.press(await detail.getByRole('button', { name: 'Show more files' }));
  });
}

function readCount(localId: string): number {
  return dispatched.filter((id) => id === localId).length;
}

afterEach(async () => {
  dispatched.splice(0);
  changedFileContinuations.splice(0);
  secondPageAnswers.splice(0);
  secondPageGate = null;
  refreshedFirstPageGate = null;
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

/**
 * The Files panel is the ONE GitHub detail panel that declares `retain`, and the
 * declaration has to buy something a reader can feel.
 *
 * A pull request may change up to three thousand files, so a reader who walked
 * to page nine and stepped into Checks to see why a build failed has spent nine
 * provider pages of GitHub's rate budget. Returning them to page one — with the
 * rows they had gone, their place in the list gone, and nine pages owed to GitHub
 * again — is the whole cost of the walk charged twice for one glance away.
 *
 * The counter-case is in the same file on purpose: Timeline declares `discard`,
 * and it must still restart. That is what proves retention is read from the tab
 * declaration rather than applied to every panel.
 */
describe('the mounted GitHub Files panel across a tab leave', () => {
  it('keeps the pages a reader walked and asks GitHub for none of them again', async () => {
    const detail = await mountDetail();
    await openTab(detail, 'Files');
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts']);
    expect(listedText()).toContain('Totals for the first 2 files');
    expect(listedText()).toContain('+1,237 −1');
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(1);

    await pressLoadMore(detail);
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts']);
    expect(listedText()).toContain('+1,240 −2');
    expect(listedText()).not.toContain('Totals for the first 2 files');
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(2);

    await openTab(detail, 'Checks');
    await openTab(detail, 'Files');

    // Every row from both pages is still on screen, at the same position in the
    // same reading order, and GitHub was asked for nothing.
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts']);
    expect(listedText()).toContain('+1,240 −2');
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(2);
  });

  it('keeps the disclosed file after paging and revisiting Files', async () => {
    const detail = await mountDetail();
    await openTab(detail, 'Files');
    await act(async () => {
      await detail.press((await detail.queryAllByRole('button')).find(button => button.name?.startsWith('src/alpha.ts'))!);
    });
    const disclosure = () => [...document.querySelectorAll('[aria-expanded]')]
      .find(node => node.textContent?.startsWith('src/alpha.ts'));
    expect(disclosure()?.getAttribute('aria-expanded')).toBe('true');

    await pressLoadMore(detail);
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts']);
    expect(disclosure()?.getAttribute('aria-expanded')).toBe('true');
    await openTab(detail, 'Overview');
    await openTab(detail, 'Files');

    expect(disclosure()?.getAttribute('aria-expanded')).toBe('true');
  });

  // Line counts and the per-file Copy path / Open on GitHub are the host review's: their tests live at the real
  // host boundary (apps/ui PluginUiPrivateChangedFilesReview.test.tsx), not against this semantic stand-in.

  it('re-asks the page that was in flight at the leave, instead of staying pending forever', async () => {
    const detail = await mountDetail();
    await openTab(detail, 'Files');
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts']);

    // Page two is dispatched and then held, so the reader steps away while the
    // walk is mid-request.
    const releaseSecondPage = openSecondPageGate();
    await pressLoadMore(detail);
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(2);

    await openTab(detail, 'Checks');
    // The held request settles after the leave, against the interval's aborted
    // signal — so the walk never learns its outcome and stays `pending`.
    releaseSecondPage();
    await act(async () => { await Promise.resolve(); });

    await openTab(detail, 'Files');

    // Without the re-ask the retained panel is stuck for good: `loadMore` and
    // `refresh` both early-return while `pending` is set, so a reader who
    // glanced away mid-page has no way back to the rest of the files.
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(3);
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts']);
    expect(listedText()).toContain('src/gamma.ts');

    // Usable again, not merely unstuck: the page's one refresh re-reads this panel (it draws no refresh of its
    // own) and lands, which it cannot do while a page is still in flight.
    await expect(detail.queryByRole('button', { name: 'Re-read the changed files from GitHub' })).resolves.toBeUndefined();
    await act(async () => {
      await detail.press(await detail.getByRole('button', { name: 'Refresh page' }));
    });
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(4);
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts']);
  });

  it('restarts a warm refresh at page one when its active interval is cancelled', async () => {
    const detail = await mountDetail();
    await openTab(detail, 'Files');
    await pressLoadMore(detail);
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts']);

    const releaseRefresh = openRefreshedFirstPageGate();
    await act(async () => {
      await detail.press(await detail.getByRole('button', { name: 'Refresh page' }));
    });
    await openTab(detail, 'Checks');
    releaseRefresh();
    await act(async () => { await Promise.resolve(); });

    await openTab(detail, 'Files');

    expect(changedFileContinuations).toEqual([
      undefined,
      'github-files-page-2',
      undefined,
      undefined,
    ]);
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts']);
    expect(listedText()).toContain('src/alpha.ts');
    expect(listedText()).not.toContain('src/gamma.ts');
  });

  it('asks GitHub again for the page it refused, from the control the reader is looking at', async () => {
    const detail = await mountDetail();
    await openTab(detail, 'Files');
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts']);

    secondPageAnswers.push(PAGE_REFUSED);
    await pressLoadMore(detail);
    // The failure leaves the rows already read on screen and the control mounted
    // and enabled, so the reader is being offered a retry.
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts']);
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(2);

    await pressLoadMore(detail);

    // A page that failed was never read, so the position is still owed and the
    // press must reach it rather than being silently swallowed.
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(3);
    expect(changedFileContinuations).toEqual([
      undefined,
      'github-files-page-2',
      'github-files-page-2',
    ]);
    expect(listedText()).toContain('src/gamma.ts');
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts']);
  });

  it('still refuses a position GitHub already served, however often it re-advertises it', async () => {
    const detail = await mountDetail();
    await openTab(detail, 'Files');
    secondPageAnswers.push(SECOND_PAGE_REPEATING);
    await pressLoadMore(detail);
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts']);
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(2);

    await pressLoadMore(detail);

    // This position DID answer once. Reading it again is the loop the walk's own
    // guard exists to stop, and releasing failed positions must not release it.
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(2);
    await expectFiles(detail, ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts']);
  });

  it('redraws a discarded panel from the detail-owned walk without re-reading it', async () => {
    const detail = await mountDetail();
    await openTab(detail, 'Timeline');
    // Settled with a row in hand: the leave must discard something for the two
    // lifetimes to be told apart at all.
    expect(listedText()).toContain('needs-review');
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listTimeline)).toBe(1);

    await openTab(detail, 'Checks');
    await openTab(detail, 'Timeline');

    // The panel was unmounted and drawn again; the timeline it shows is the
    // detail's one answer, so GitHub is not asked a second time.
    expect(listedText()).toContain('needs-review');
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listTimeline)).toBe(1);
  });
});

// R3 (QB-72): moving the detail between the docked pane and the modal remounts Files. The remount starts from the
// last settled walk the host scope kept for this entry: its rows at once, no placeholder and no second read.
it('redraws a remounted Files panel from the host-kept walk for the same entry without re-reading it', async () => {
  const hostScope = createTriageEphemeralSharedScopeFixture();
  const head = 'b'.repeat(40);
  const docked = await mountDetail(SECOND_PAGE, hostScope, head);
  await openTab(docked, 'Files');
  await vi.waitFor(() => expect(listedText()).toContain('src/gamma.ts'));
  const reads = readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles);
  await docked.dispose();
  mounted.splice(mounted.indexOf(docked), 1);

  const modal = await mountDetail(FIRST_PAGE, hostScope, head);
  await openTab(modal, 'Files');
  expect(listedText()).toContain('src/gamma.ts');
  expect(document.querySelector('[aria-label="Reading the changed files from GitHub"]')).toBeNull();
  expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(reads);
});

it('opens Files against the new head without a retained row or diff from the previous head', async () => {
  const hostScope = createTriageEphemeralSharedScopeFixture();
  const firstPage = {
    kind: 'changedFiles',
    rows: [{ path: 'src/old.ts', status: 'modified', additions: 1, deletions: 1, changes: 2, diffAvailable: true,
      evidence: { state: 'available', patch: '@@ -1 +1 @@\n-old\n+new' } }],
    omittedRowCount: 0, projectionTruncated: false,
  } satisfies JsonValue;
  const docked = await mountDetail(firstPage, hostScope, 'b'.repeat(40));
  await openTab(docked, 'Files');
  await expectFiles(docked, ['src/old.ts']);
  const reads = readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles);
  await docked.dispose();
  mounted.splice(mounted.indexOf(docked), 1);

  const modal = await mountDetail(SECOND_PAGE, hostScope, 'c'.repeat(40));
  await openTab(modal, 'Files');
  await expectFiles(modal, ['src/gamma.ts']);
  expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(reads + 1);
});

// QB-72: the native detail entry must consume List, not the Session review host.
it('shows partial band totals in the Files list while keeping adjacent tests and import order', async () => {
  const paths = ['yarn.lock', 'src/a.test.ts', 'src/orphan.test.ts', 'src/a.ts', 'src/z.ts', 'tests/fixtures/logo.png'];
  const page = {
    kind: 'changedFiles',
    rows: paths.map(path => path.endsWith('.png')
      ? { path, status: 'added', additions: 0, deletions: 0, changes: 0, diffAvailable: false }
      : { path, status: 'modified', additions: 1, deletions: 1, changes: 2,
          diffAvailable: true, ...(path === 'src/a.ts' ? { importSpecifiers: ['./z'] } : {}) }),
    omittedRowCount: 1, projectionTruncated: false, continuation: 'github-files-page-2',
  } satisfies JsonValue;
  for (const rows of [page.rows, [...page.rows].reverse()]) {
    const detail = await mountDetail({ ...page, rows });
    await openTab(detail, 'Files');
    const list = document.querySelector('ul[aria-label="Files this pull request changes"]');
    expect(list).not.toBeNull();
    const content = list!.textContent ?? '';
    expect(content).toContain('Source');
    expect(content).toContain('Tests');
    expect(content).toContain('Mocks and fixtures');
    expect(content).toContain('Generated and lockfiles');
    expect(listedText()).toContain('Partial totals for 6 loaded files');
    expect(content).toContain('+3 −3');
    expect(content).toContain('+0 −0');
    expect(list!.querySelector('[aria-label="Lines added: 3. Lines removed: 3."]')).not.toBeNull();
    expect(list!.querySelector('[aria-label="Lines added: 0. Lines removed: 0."]')).not.toBeNull();
    // The Files tab counts the files; the panel does not repeat that count above them.
    expect(listedText()).not.toContain('Changed files');
    const expected = ['src/z.ts', 'src/a.ts', 'src/a.test.ts', 'src/orphan.test.ts', 'tests/fixtures/logo.png', 'yarn.lock'];
    expect(expected.map(path => content.indexOf(path))).toEqual(
      [...expected.map(path => content.indexOf(path))].sort((a, b) => a - b));
    for (const path of expected) expect(content).toContain(path);
    expect(document.querySelector('[role="tree"]')).toBeNull();
    expect(document.querySelector('[role="radio"][aria-label="Tree"]')).toBeNull();
    const readsBeforeOpen = readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles);
    const open = async (path: string) => {
      const row = (await detail.queryAllByRole('button')).find(button => button.name?.startsWith(path));
      expect(row).toBeDefined();
      await act(async () => { await detail.press(row!); });
    };
    await open('src/a.ts');
    expect(list!.querySelectorAll('[aria-expanded="true"]')).toHaveLength(1);
    await open('src/z.ts');
    expect(list!.querySelectorAll('[aria-expanded="true"]')).toHaveLength(1);
    // No whole-PR body prefetch: only the two explicit disclosures ask for evidence.
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(readsBeforeOpen + 2);

    await pressLoadMore(detail);
    expect(listedText()).toContain('Partial totals for 7 loaded files');
    expect(list!.querySelector('[aria-label="Lines added: 6. Lines removed: 4."]')).not.toBeNull();
    expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(readsBeforeOpen + 3);

    await detail.dispose();
    mounted.splice(mounted.indexOf(detail), 1);
  }
});

it('keeps paging available when no changed file on the first page could be projected', async () => {
  const detail = await mountDetail({
    kind: 'changedFiles',
    rows: [],
    omittedRowCount: 1,
    projectionTruncated: true,
    continuation: 'github-files-page-2',
  });
  await openTab(detail, 'Files');
  expect(listedText()).toContain('Line totals are unavailable.');
  expect(listedText()).not.toContain('No changed files');
  expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(1);

  await pressLoadMore(detail);
  await expectFiles(detail, ['src/gamma.ts']);
  expect(document.querySelector('[aria-label="Lines added: 3. Lines removed: 1."]')).not.toBeNull();
  expect(readCount(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles)).toBe(2);
});

// Opus review (SCM-FILES-REVIEW-1113): collapsed rows announce their disclosure, the paging control scrolls with the
// rows, the total leads the notices, and a modified row is one line.
it('lists GitHub Files as expandable rows under a total, with Show more inside the scrolling list', async () => {
  const row = (path: string, extra: Record<string, JsonValue> = {}) => ({ path, status: 'modified', additions: 2,
    deletions: 1, changes: 3, diffAvailable: true, ...extra });
  const detail = await mountDetail({
    kind: 'changedFiles',
    rows: [row('src/alpha.ts'), row('src/added.ts', { status: 'added' }), row('src/gone.ts', { status: 'removed' }),
      row('src/moved.ts', { status: 'renamed', previousPath: 'src/was.ts' }), row('src/logo.ts', { diffAvailable: false })],
    omittedRowCount: 0, projectionTruncated: false, continuation: 'github-files-page-2',
  } as JsonValue);
  await openTab(detail, 'Files');
  const list = document.querySelector('ul[aria-label="Files this pull request changes"]');
  expect(list).not.toBeNull();
  // Five read, more to come: no count stands above the rows (the tab owns the count).
  expect(listedText()).not.toContain('Changed files');
  // The Source band keeps its total visible even while it is the only band loaded.
  expect(list!.textContent).toContain('Source');
  expect(list!.textContent).toContain('+10 −5');
  // The file rows' own disclosure state (each row's ⋯ trigger carries one too, for its menu).
  const toggles = [...list!.querySelectorAll('[aria-expanded]')].filter(node => node.textContent?.startsWith('src/'));
  // A file GitHub sent no diff for has nothing to open: it is a plain row, not a disclosure.
  expect(toggles.map(node => node.textContent?.split('+')[0])).not.toContainEqual(expect.stringContaining('logo.ts'));
  expect(toggles.map(node => node.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false', 'false']);
  // Status speaks only when it says something: a plain modification is one line.
  const content = list!.textContent ?? '';
  expect(content).not.toContain('Modified');
  for (const words of ['Added', 'Deleted', 'Renamed from src/was.ts']) expect(content).toContain(words);
  expect(content.split('GitHub has no diff for this file.')).toHaveLength(2);
  // Show more scrolls with the rows rather than standing fixed under the scroller.
  const more = [...document.querySelectorAll('[role="button"],button')].find(node => node.textContent === 'Show more files');
  expect(more).toBeDefined();
  expect(list!.contains(more!)).toBe(true);

  const first = toggles.find(node => node.textContent?.startsWith('src/alpha.ts'))!;
  await act(async () => {
    await detail.press((await detail.queryAllByRole('button')).find(button => button.name?.startsWith('src/alpha.ts'))!);
  });
  // The pressed row is the same node, now open: it was never swapped for another element (focus stays on it).
  expect(list!.contains(first)).toBe(true);
  expect(first.getAttribute('aria-expanded')).toBe('true');
  expect(toggles.filter(node => node.getAttribute('aria-expanded') === 'true')).toEqual([first]);
});

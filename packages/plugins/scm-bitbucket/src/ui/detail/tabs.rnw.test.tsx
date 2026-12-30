// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { Button, defineUiSurface } from '@happier-dev/plugin-ui';
import { TriageActivityAgentProvider, TriageEvidenceDisclosureProvider, type TriageDetailStatusOfferV1 } from '@happier-dev/triage-sources/ui';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { afterEach, describe, expect, it } from 'vitest';

import { BITBUCKET_PLUGIN_ID } from '../../bitbucketContracts.js';
import { BITBUCKET_DETAIL_BOUNDS_V1, projectBitbucketDiffstatRows } from '../../triage/detail/projection.js';
import { BITBUCKET_TRIAGE_DETAIL_ACTION_IDS } from '../../triage/source/detailContracts.js';

import { renderSurface } from '../renderSurface.js';
import { SourcePanelActionsFixture, invokeSourcePanelFixtureAction } from '../../../../triage/src/ui/sourcePanelActions.test-support.js';
import { createTriageEphemeralSharedScopeFixture } from '../../../../triage/src/ui/window/ephemeralSharedScope.test-support.js';

/**
 * Which planes the Bitbucket pull-request detail body mounts, proven by mounting it.
 *
 * The Triage common header is the one source-neutral owner of an entry's intent and of its
 * Session relationship (`core/SURFACE.md` §2.2, `sources/SCM.md` §3.7.6). A source contributes
 * capability and provider Actions; it never contributes a second Session surface. `Work Sessions`
 * exists only on a forge's ISSUE composition, "because a PR's Session relationship is already in
 * the aggregate's common header and a second surface for it would be a second owner" — and
 * Bitbucket Cloud has exactly one entry kind, a pull request.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FIXTURE = createTriageSourceV1Fixture();
const mounted: PluginUiTestkit[] = [];
type MountedFixture = PluginUiTestkit & { controls: ReturnType<typeof createPluginUiActionControlTestHost> };

/** The parent page supplies its public refresh generation; the source has no second refresh control. */
function PageFrame({ children }: Readonly<{ children: React.ReactNode }>) {
  const [refreshGeneration, setRefreshGeneration] = React.useState(0);
  return <TriageActivityAgentProvider value={{ events: [], tail: null, refreshGeneration }}>
    <Button title="Refresh page" onPress={() => setRefreshGeneration(value => value + 1)} />
    {children}
  </TriageActivityAgentProvider>;
}

async function mountDetail(
  launchInput: JsonValue,
  results: Readonly<Record<string, JsonValue>> = {},
  /** A scripted answer per invocation, for cases whose contract is a sequence of reads. */
  scripted?: (localId: string, signal: AbortSignal) => JsonValue | undefined | Promise<JsonValue>,
  offerStatus?: (status: TriageDetailStatusOfferV1 | null) => void,
): Promise<MountedFixture> {
  const controls = createPluginUiActionControlTestHost(async () => {
    throw new Error('The tablist fixture does not perform writes.');
  });
  const scope = createTriageEphemeralSharedScopeFixture();
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-162', mountNonce: 'fixture-mount-162' },
      authorPlugin: { id: BITBUCKET_PLUGIN_ID, version: '0.0.0' },
      surface: defineUiSurface(context => <PageFrame><SourcePanelActionsFixture scope={scope}>{offerStatus === undefined ? renderSurface(context)
        : <TriageEvidenceDisclosureProvider disclosure={{ available: false, async disclose() { return { kind: 'inert' }; },
          primaryWrite: { offer() {}, offerStatus } }}>{renderSurface(context)}</TriageEvidenceDisclosureProvider>}</SourcePanelActionsFixture></PageFrame>),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      launchInput,
      handlers: {
        actionControl: controls.handler,
        executeAction: async ({ action, input, signal }) => {
          const localId = typeof action === 'string' ? action : action.localId;
          if (localId.startsWith('ui/')) return await invokeSourcePanelFixtureAction(scope, localId, input, fixture.context, signal);
          return scripted?.(localId, signal) ?? results[localId] ?? ({
            kind: 'unavailable',
            failure: { class: 'transient', code: 'unset' },
          } as unknown as JsonValue);
        },
      },
    });
  });
  mounted.push(fixture);
  return { ...fixture, controls };
}

afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

const FILES_LIST = 'ul[aria-label="Files this pull request changes"]';
const filesText = (): string => document.querySelector(FILES_LIST)?.textContent ?? '';

/** A file row of the shared Files frame; its path is drawn middle-ellipsized, so it is read from the list's text. */
async function expectFile(path: string): Promise<void> {
  for (let turn = 0; turn < 20 && !filesText().includes(path); turn += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  expect(filesText()).toContain(path);
}


describe('the mounted Bitbucket pull-request detail tablist', () => {
  it.each([true, false])('retries cold Activity failures on page Refresh without claiming emptiness (both failed: %s)', async bothFailed => {
    const reads = new Map<string, number>();
    const detail = await mountDetail({ ...FIXTURE.detailInput, panel: 'activity' } as unknown as JsonValue, {}, localId => {
      const kind = localId === BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.listActivity ? 'activity'
        : localId === BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.listComments ? 'comments' : null;
      if (kind === null) return undefined;
      const count = (reads.get(kind) ?? 0) + 1;
      reads.set(kind, count);
      return count === 1 && (bothFailed || kind === 'activity')
        ? { kind: 'unavailable', failure: { class: 'transient', code: 'fixture-read-failed' } }
        : { kind, rows: [], omittedRowCount: 0, projectionTruncated: false };
    });
    await expect(detail.getByText('The activity is unavailable')).resolves.toBeDefined();
    await expect(detail.queryByText('No recorded activity')).resolves.toBeUndefined();
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Refresh page' })); });
    await expect(detail.getByText('No recorded activity')).resolves.toBeDefined();
    expect(Object.fromEntries(reads)).toEqual({ activity: 2, comments: 2 });
  });
  it('tells the page header that it reads no merge state, checks or review for it', async () => {
    const statuses: Array<TriageDetailStatusOfferV1 | null> = [];
    await mountDetail({ ...FIXTURE.detailInput, panel: 'overview' } as unknown as JsonValue, {}, undefined, status => { statuses.push(status); });
    expect(statuses.at(-1)).toEqual({ kind: 'detail', merge: null, checks: null });
  });

  it('settles a lost diff receipt without crashing and recovers on the page refresh', async () => {
    let reads = 0;
    const detail = await mountDetail({ ...FIXTURE.detailInput, panel: 'files' } as unknown as JsonValue, {}, (localId) => {
      if (localId !== BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.readDiff) return undefined;
      reads += 1;
      if (reads === 1) throw new PluginError({ code: 'timeout', message: 'The read receipt was lost after dispatch.' });
      return {
        kind: 'diff', files: [{ path: 'recovered.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 }],
        omittedRowCount: 0, projectionTruncated: false,
      };
    });

    await expect(detail.getByText('The diff is unavailable')).resolves.toBeDefined();
    expect(reads).toBe(1);
    await detail.press(await detail.getByRole('button', { name: 'Refresh page' }));
    await expectFile('recovered.ts');
    await expect(detail.queryByText('The diff is unavailable')).resolves.toBeUndefined();
    expect(reads).toBe(2);
  });

  it('says once what the merged Activity could not show, and never how much was read', async () => {
    const detail = await mountDetail({ ...FIXTURE.detailInput, panel: 'activity' } as unknown as JsonValue, {
      [BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.listActivity]: {
        kind: 'activity', rows: [{ key: 'approval:Anouk', kind: 'approval', rawKind: 'approval', actor: 'Anouk', atMs: 1_700_000_000_000 }],
        omittedRowCount: 2, projectionTruncated: false,
      },
      [BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.listComments]: {
        kind: 'comments', rows: [], omittedRowCount: 1, projectionTruncated: false,
      },
    });
    await expect(detail.getByText('Entries that couldn’t be shown: 3.')).resolves.toBeDefined();
    expect(document.body.textContent).not.toMatch(/\bread\./u);
  });

  it('reads comments and activity as one chronological stream, each remark once', async () => {
    const detail = await mountDetail({ ...FIXTURE.detailInput, panel: 'activity' } as unknown as JsonValue, {
      [BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.listActivity]: {
        kind: 'activity',
        rows: [
          { key: 'approval:Anouk', kind: 'approval', rawKind: 'approval', actor: 'Anouk', atMs: 1_700_000_000_000 },
          // Bitbucket's activity feed carries every comment again; the comments read owns it.
          { key: 'comment:7', kind: 'comment', rawKind: 'comment', actor: 'Mara', atMs: 1_700_000_500_000, summary: 'Ship it after the fix' },
        ],
        omittedRowCount: 0, projectionTruncated: false,
      },
      [BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.listComments]: {
        kind: 'comments',
        rows: [{ id: '7', author: 'Mara', body: 'Ship it after the fix', atMs: 1_700_000_500_000, deleted: false, resolution: 'unresolved' }],
        omittedRowCount: 0, projectionTruncated: false,
      },
    });
    await expect(detail.getByText('Ship it after the fix')).resolves.toBeDefined();
    const text = document.body.textContent ?? '';
    // Exact text nodes: the reply picker's option label also names the remark, inside its own sentence.
    const walker = document.createTreeWalker(document.body, 4);
    let remarks = 0;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.textContent?.trim() === 'Ship it after the fix') remarks += 1;
    }
    expect(remarks).toBe(1);
    // The earlier approval reads before the later remark, not below a separate comments block.
    expect(text.indexOf('Anouk')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Anouk')).toBeLessThan(text.lastIndexOf('Ship it after the fix'));
    // The remark keeps its resolution controls inside the stream.
    expect(detail.controls.presentation('Resolve').disabled).not.toBe(true);
    await expect(detail.queryByRole('heading', { name: 'Activity' })).resolves.toBeUndefined();
    await expect(detail.queryByRole('tab')).resolves.toBeUndefined();
  });
  it('renders the host Overview as the ask and changes story, without a source tab strip', async () => {
    if (FIXTURE.getResult.kind !== 'present') throw new Error('fixture must be present');
    const detail = await mountDetail({ ...FIXTURE.detailInput, panel: 'overview' } as unknown as JsonValue, {
      [BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.readOverview]: {
        kind: 'overview',
        observedAtMs: 1_780_000_000_000,
        observation: FIXTURE.getResult as unknown as JsonValue,
        description: 'Repair the poller.',
        descriptionTruncated: false,
      } as unknown as JsonValue,
      [BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.readDiff]: {
        kind: 'diff',
        files: [
          { path: 'src/provider.ts', status: 'modified', linesAdded: 12, linesRemoved: 4 },
          { path: 'src/poller.ts', status: 'added', linesAdded: 30, linesRemoved: 0 },
        ],
        omittedRowCount: 0,
        projectionTruncated: false,
        raw: { kind: 'available', text: 'diff --git a/src/provider.ts b/src/provider.ts', truncated: false },
      } as unknown as JsonValue,
    });
    await expect(detail.getByRole('heading', { name: 'The ask' })).resolves.toBeDefined();
    await expect(detail.getByRole('heading', { name: 'What changed' })).resolves.toBeDefined();
    // Bitbucket's diffstat counts lines per file: totals beside the title, one bar per file, largest first.
    await expect(detail.getByText('+42')).resolves.toBeDefined();
    await expect(detail.getByText('in 2 files')).resolves.toBeDefined();
    const bars = [...document.querySelectorAll('[role="img"]')].map((node) => node.getAttribute('aria-label'))
      .filter((name) => name?.startsWith('src/'));
    expect(bars).toEqual(['src/poller.ts: 30 added, 0 removed', 'src/provider.ts: 12 added, 4 removed']);
    for (const chrome of ['Observation', 'Observed', 'No projected facts', 'Answered in the panels beside this one, not on the list row:']) {
      await expect(detail.queryByText(chrome)).resolves.toBeUndefined();
    }
    // A settled read needs no Re-read control; one appears only beside a read that failed.
    await expect(detail.queryByRole('button', { name: 'Re-read this overview from Bitbucket' })).resolves.toBeUndefined();
    await expect(detail.queryByRole('tab')).resolves.toBeUndefined();
    await expect(detail.queryByRole('heading', { name: 'Builds' })).resolves.toBeUndefined();
  });
  it('mounts no source-owned Sessions plane even when the launch input carries linked Sessions', async () => {
    // The linked Sessions are present in the launch input, so a source that still owned a Sessions
    // tab would have every reason to render one. This is what makes the case discriminating: an
    // empty projection would hide the duplicate owner rather than expose it.
    const detail = await mountDetail({
      ...FIXTURE.detailInput,
      linkedSessions: [{ sessionId: 'session-1', displayTitle: 'Repair the poller' }],
    } as unknown as JsonValue);

    await expect(detail.queryByRole('tab', { name: 'Sessions' })).resolves.toBeUndefined();

    const tabs = await detail.getAllByRole('tab');
    expect(tabs.map((tab) => tab.name)).toEqual([
      'Overview',
      'Activity',
      'Diff',
      'Builds',
    ]);
  });

  it('replaces the launch description with the provider-fresh Overview read', async () => {
    if (FIXTURE.getResult.kind !== 'present') throw new Error('fixture must be present');
    const detail = await mountDetail(FIXTURE.detailInput as unknown as JsonValue, {
      [BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.readOverview]: {
        kind: 'overview',
        observedAtMs: 1_780_000_000_000,
        description: '## Provider-fresh rich description\n\n**Complete body**, beyond the list summary.',
        descriptionTruncated: false,
        observation: {
          ...FIXTURE.getResult,
          snapshot: {
            ...FIXTURE.getResult.snapshot,
            summary: 'Provider-fresh pull request description',
          },
        },
      } as unknown as JsonValue,
    });

    // The semantic RNW adapter collapses whitespace; Markdown's isolated fallback remains literal.
    await expect(detail.getByText('## Provider-fresh rich description **Complete body**, beyond the list summary.'))
      .resolves.toBeDefined();
  });

  it.each([false, true])('opens exact diffstat paths in the shared Files viewer (only double-space row: %s)', async (onlyDouble) => {
    const single = { path: 'src/foo bar.ts', hunk: 'singleAfter', added: false };
    const double = { path: 'src/foo  bar.ts', hunk: 'doubleAfter', added: true };
    const raw = [single, double].flatMap(({ path, hunk, added }) => [
      `diff --git "a/${path}" "b/${path}"`,
      added ? '--- /dev/null' : `--- "a/${path}"`,
      `+++ "b/${path}"`,
      ...(added ? ['@@ -0,0 +1 @@'] : ['@@ -1 +1,2 @@', '-before', '+extra']),
      `+${hunk}`,
    ]).join('\n');
    const entries = onlyDouble ? [double] : [single, double];
    const { rows, omittedRowCount, projectionTruncated } = projectBitbucketDiffstatRows(entries.map(({ path, added }) => ({
      new: { path },
      ...(added ? { status: 'added', lines_added: 1, lines_removed: 0 }
        : { old: { path }, status: 'modified', lines_added: 2, lines_removed: 1 }),
    })), BITBUCKET_DETAIL_BOUNDS_V1);
    let reads = 0;
    const detail = await mountDetail(FIXTURE.detailInput as unknown as JsonValue, {}, (localId) => {
      if (localId !== BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.readDiff) return undefined;
      reads += 1;
      return {
        kind: 'diff',
        files: rows,
        omittedRowCount,
        projectionTruncated,
        raw: { kind: 'available', text: raw, truncated: false },
      };
    });

    await detail.press(await detail.getByRole('tab', { name: 'Diff' }));
    const list = document.querySelector(FILES_LIST);
    expect(list?.querySelectorAll('[aria-label="More actions"]')).toHaveLength(entries.length);
    expect(list?.textContent).toContain('Added');
    if (!onlyDouble) expect(list?.textContent).toContain('+2');
    expect(list?.textContent).not.toContain('modified');
    expect(document.body.textContent).not.toContain('Changed files');
    expect(document.body.textContent).not.toContain(single.hunk);
    expect(document.body.textContent).not.toContain(double.hunk);

    for (const [index, entry] of entries.entries()) {
      const file = (await detail.queryAllByRole('button')).filter(button => /^src\/foo +bar\.ts/u.test(button.name ?? ''))[index];
      if (!file) throw new Error(`Files did not render row ${index + 1}`);
      await act(async () => { await detail.press(file); });
      expect(document.body.textContent).toContain(entry.hunk);
      expect(document.body.textContent).not.toContain(entry === single ? double.hunk : single.hunk);
    }
    expect(reads).toBe(1);
  });

  it('keeps the native Overview description through a failed refresh and retained revisit', async () => {
    if (FIXTURE.getResult.kind !== 'present') throw new Error('fixture must be present');
    let reads = 0;
    const detail = await mountDetail(FIXTURE.detailInput as unknown as JsonValue, {}, (localId) => {
      if (localId !== BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.readOverview) return undefined;
      reads += 1;
      return reads === 1 ? {
        kind: 'overview',
        observedAtMs: 1_780_000_000_000,
        observation: FIXTURE.getResult as unknown as JsonValue,
        description: 'Retained native description',
        descriptionTruncated: false,
      } : { kind: 'unavailable', failure: { class: 'transient', code: 'offline' } };
    });
    await expect(detail.getByText('Retained native description')).resolves.toBeDefined();
    await detail.press(await detail.getByRole('button', { name: 'Re-read this overview from Bitbucket' }));
    expect(reads).toBe(2);
    await expect(detail.getByText('Retained native description')).resolves.toBeDefined();
    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await detail.press(await detail.getByRole('tab', { name: 'Overview' }));
    expect(reads).toBe(2);
    await expect(detail.getByText('Retained native description')).resolves.toBeDefined();
  });

  it('retains settled diffstat pages when returning to Diff without another provider read', async () => {
    let reads = 0;
    const detail = await mountDetail(FIXTURE.detailInput as unknown as JsonValue, {}, (localId) => {
      if (localId !== BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.readDiff) return undefined;
      reads += 1;
      if (reads > 2) return { kind: 'unavailable', failure: { class: 'transient', code: 'offline' } };
      return {
        kind: 'diff',
        files: [{ path: `src/page-${reads}.ts`, status: 'modified', linesAdded: 2, linesRemoved: 1 }],
        omittedRowCount: 0,
        projectionTruncated: false,
        ...(reads === 1 ? {
          continuation: 'diffstat-page-2',
          raw: { kind: 'available', text: 'diff --git a/retained.ts b/retained.ts', truncated: false },
        } : {}),
      };
    });
    await detail.press(await detail.getByRole('tab', { name: 'Diff' }));
    await detail.press(await detail.getByRole('button', { name: 'Show more changed files' }));
    await expectFile('src/page-2.ts');
    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await detail.press(await detail.getByRole('tab', { name: 'Diff' }));
    expect(reads).toBe(2);
    await expectFile('src/page-1.ts');
    await expectFile('src/page-2.ts');
    // The retained raw diff still backs the rows: each file opens in place without another read.
    expect((await detail.queryAllByRole('button')).some(button => button.name?.startsWith('src/page-1.ts'))).toBe(true);
  });

  it('abandons an inactive Diff page and allows that same position on return', async () => {
    const page = (path: string, continuation?: string): JsonValue => ({
      kind: 'diff',
      files: [{ path, status: 'modified', linesAdded: 1, linesRemoved: 0 }],
      omittedRowCount: 0,
      projectionTruncated: false,
      ...(continuation === undefined ? {} : { continuation }),
    });
    let reads = 0;
    let pendingSignal: AbortSignal | undefined;
    let finishPending: ((value: JsonValue) => void) | undefined;
    const detail = await mountDetail(FIXTURE.detailInput as unknown as JsonValue, {}, (localId, signal) => {
      if (localId !== BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.readDiff) return undefined;
      reads += 1;
      if (reads === 1) return page('settled.ts', 'next-diffstat');
      if (reads === 2) {
        pendingSignal = signal;
        return new Promise<JsonValue>((resolve) => { finishPending = resolve; });
      }
      return page('retried.ts');
    });
    await detail.press(await detail.getByRole('tab', { name: 'Diff' }));
    await detail.press(await detail.getByRole('button', { name: 'Show more changed files' }));
    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    expect(pendingSignal?.aborted).toBe(true);
    await detail.press(await detail.getByRole('tab', { name: 'Diff' }));
    expect(reads).toBe(2);
    await expectFile('settled.ts');
    await detail.press(await detail.getByRole('button', { name: 'Show more changed files' }));
    await expectFile('retried.ts');
    await act(async () => { finishPending?.(page('obsolete.ts')); });
    expect(filesText()).not.toContain('obsolete.ts');
    expect(reads).toBe(3);
  });

  it('retries the page a Show more press failed on, and keeps rows through a failed refresh', async () => {
    const activityPage = (actor: string, continuation?: string): JsonValue => ({
      kind: 'activity',
      rows: [{ key: `approval:${actor}`, kind: 'approval', rawKind: 'approval', actor }],
      omittedRowCount: 0,
      projectionTruncated: false,
      ...(continuation === undefined ? {} : { continuation }),
    } as unknown as JsonValue);
    const unavailable = (code: string): JsonValue => ({
      kind: 'unavailable',
      failure: { class: 'transient', code },
    } as unknown as JsonValue);

    let activityReads = 0;
    const detail = await mountDetail(FIXTURE.detailInput as unknown as JsonValue, {}, (localId) => {
      if (localId !== BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.listActivity) return undefined;
      activityReads += 1;
      if (activityReads === 1) return activityPage('Reviewer One', 'activity-page-2');
      if (activityReads === 2) return unavailable('bitbucket-later-page-failed');
      if (activityReads === 3) return activityPage('Reviewer Two');
      return unavailable('bitbucket-refresh-failed');
    });

    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await expect(detail.getByText('Reviewer One')).resolves.toBeDefined();

    // The second page fails. The control stays mounted and enabled, so pressing it again must
    // actually retry that position rather than exit on a position the walk never consumed.
    await detail.press(await detail.getByRole('button', { name: 'Show more activity' }));
    await expect(detail.getByText('Reviewer One')).resolves.toBeDefined();
    await detail.press(await detail.getByRole('button', { name: 'Show more activity' }));
    await expect(detail.getByText('Reviewer Two')).resolves.toBeDefined();
    expect(activityReads).toBe(3);

    // An explicit refresh is a warm replacement: a refresh that fails must not leave the reader
    // with an empty panel where the last-known-good walk was.
    await detail.press(await detail.getByRole('button', {
      name: 'Refresh page',
    }));
    expect(activityReads).toBe(4);
    await expect(detail.getByText('Reviewer One')).resolves.toBeDefined();
    await expect(detail.getByText('Reviewer Two')).resolves.toBeDefined();
  });

  it('shows when an Action result could not carry Bitbucket\'s next-page position', async () => {
    const detail = await mountDetail(FIXTURE.detailInput as unknown as JsonValue, {
      [BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.listActivity]: {
        kind: 'activity',
        rows: [{
          key: 'approval:1',
          kind: 'approval',
          rawKind: 'approval',
          actor: 'Reviewer',
        }],
        omittedRowCount: 0,
        projectionTruncated: false,
        incomplete: 'continuationUnavailable',
      } as unknown as JsonValue,
    });

    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await expect(detail.getByText(
      'Bitbucket offered another page, but this build could not carry its position, so this list stops here.',
    )).resolves.toBeDefined();
  });
});

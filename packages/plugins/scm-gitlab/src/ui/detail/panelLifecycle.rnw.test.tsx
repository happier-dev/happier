// @vitest-environment jsdom
import React, { act } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit, PluginUiTestkitHostHandlers } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TriageEvidenceDisclosureProvider, TriagePostMutationCompletionProvider } from '@happier-dev/triage-sources/ui';
import { afterEach, describe, expect, it } from 'vitest';

import {
  GITLAB_CONNECTED_ACCOUNT_PURPOSE,
  GITLAB_PLUGIN_ID,
  GITLAB_TRIAGE_DETAIL_ACTION_IDS,
} from '../../triage/contribution.js';
import { listGitlabPipelines } from '../../triage/detailOperations.js';
import {
  createStubGitlabTransport,
  GITLAB_TEST_COLLISION_SCOPE,
  gitlabNextLinkHeader,
  gitlabTestConfiguredInstance,
} from '../../triage/testkit/gitlabTriage.test-support.js';
import { renderSurface } from '../renderSurface.js';

/** A Files row names itself by its path (its title is middle-ellipsized, so the path is not one text node). */
async function fileShown(detail: PluginUiTestkit, path: string, settle = true): Promise<boolean> {
  for (let turn = 0; ; turn += 1) {
    const shown = (await detail.queryAllByRole('button')).some(button => button.name?.startsWith(path));
    if (shown || !settle || turn >= 20) return shown;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: GITLAB_PLUGIN_ID, localId: 'gitlab-forge' });
const LOCAL_REF = Object.freeze({
  kindId: 'merge-request',
  collisionScope: 'gitlab.com:group/project',
  entryId: '412',
});
const LOCATOR = Object.freeze({
  v: 1,
  webUrl: 'https://gitlab.com/group/project/-/merge_requests/412',
  displayPath: 'group/project !412',
  routingToken: 'group/project',
});
const SNAPSHOT = Object.freeze({
  v: 1,
  title: 'Read the provider description',
  scopeLabel: 'group/project',
  state: Object.freeze({ presentation: 'active', nativeLabel: 'Opened' }),
  facts: Object.freeze([]),
});
const VIEWER = Object.freeze({ involvement: Object.freeze(['reviewRequested']) });
const LAUNCH_INPUT = {
  v: 1,
  instance: {
    v: 1,
    instance: {
      source: SOURCE,
      sourceInstanceId: '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70',
    },
    binding: {
      purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
      account: {
        service: { pluginId: GITLAB_PLUGIN_ID, localId: 'gitlab-account' },
        accountId: 'account-1',
      },
    },
    localInstanceKey: 'gitlab-com',
    configuration: { v: 1, token: 'gitlab-configuration-token-v1' },
  },
  observation: {
    entryRef: { source: SOURCE, ...LOCAL_REF },
    observedAtMs: 1_760_000_700_000,
    locator: LOCATOR,
    snapshot: SNAPSHOT,
    viewer: VIEWER,
  },
  linkedSessions: [],
} as unknown as JsonValue;

const CURRENT_HEAD = 'b'.repeat(40);

function overviewResult(description: string): JsonValue {
  return {
    kind: 'overview',
    observedAtMs: 1_760_000_700_100,
    observation: {
      kind: 'present',
      nativeRevision: CURRENT_HEAD,
      localRef: LOCAL_REF,
      locator: LOCATOR,
      snapshot: SNAPSHOT,
      viewer: VIEWER,
    },
    description,
    descriptionTruncated: false,
  } as unknown as JsonValue;
}

function changesResult(
  path: string,
  continuation: string | null,
): JsonValue {
  return {
    kind: 'changes',
    rows: [{
      path,
      newFile: false,
      renamedFile: false,
      deletedFile: false,
      collapsed: false,
      tooLarge: false,
    }],
    diffLimitStatus: 'reported',
    omittedRowCount: 0,
    projectionTruncated: false,
    ...(continuation === null ? {} : { continuation }),
  } as unknown as JsonValue;
}

/** The typed failure a GitLab Changes read returns when the provider refuses it. */
function unavailableChanges(): JsonValue {
  return {
    kind: 'unavailable',
    failure: { class: 'transient', code: 'gitlab-changes-page-refused' },
  } as unknown as JsonValue;
}

const mounted: PluginUiTestkit[] = [];

afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

const HEADER_FACTS = [
  { id: 'gitlab/merge-status', importance: 'primary', value: { kind: 'status', value: 'Mergeable', tone: 'success' } },
  { id: 'gitlab/checks', importance: 'primary', value: { kind: 'status', value: 'No pipelines', tone: 'neutral' } },
] as const;

async function mountDetail(
  executeAction: NonNullable<PluginUiTestkitHostHandlers['executeAction']>,
  panel?: string,
  offerStatus?: NonNullable<React.ComponentProps<typeof TriageEvidenceDisclosureProvider>['disclosure']['primaryWrite']>['offerStatus'],
): Promise<PluginUiTestkit> {
  let detail!: PluginUiTestkit;
  await act(async () => {
    detail = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-194', mountNonce: 'fixture-mount-194' },
      authorPlugin: { id: GITLAB_PLUGIN_ID, version: '0.0.0' },
      surface: (context) => {
        const body = <TriagePostMutationCompletionProvider onComplete={async () => {}}>
          {renderSurface(context) as React.ReactNode}
        </TriagePostMutationCompletionProvider>;
        return offerStatus ? <TriageEvidenceDisclosureProvider disclosure={{
          available: false, async disclose() { return { kind: 'inert' }; }, primaryWrite: { offer() {}, offerStatus },
        }}>{body}</TriageEvidenceDisclosureProvider> : body;
      },
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      launchInput: panel === undefined ? LAUNCH_INPUT : { ...LAUNCH_INPUT as object, panel } as JsonValue,
      handlers: { executeAction },
    });
  });
  mounted.push(detail);
  return detail;
}

async function openTab(detail: PluginUiTestkit, name: string): Promise<void> {
  await act(async () => {
    await detail.press(await detail.getByRole('tab', { name }));
  });
}

describe('the mounted GitLab detail-panel lifecycle', () => {
  it('leaves merge readiness and no pipelines to the hosting header', async () => {
    const result = overviewResult('The requested repair.');
    if (result === null || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid fixture');
    const detail = await mountDetail(async ({ action }) => {
      const id = typeof action === 'string' ? action : action.localId;
      return id === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview ? {
        ...result,
        observation: { kind: 'present', localRef: LOCAL_REF, locator: LOCATOR,
          snapshot: { ...SNAPSHOT, facts: HEADER_FACTS }, viewer: VIEWER },
      } : unavailableChanges();
    }, 'overview', () => {});
    await expect(detail.getByText('The requested repair.')).resolves.toBeDefined();
    expect(document.body.textContent).not.toContain('Merge status: Mergeable');
    expect(document.body.textContent).not.toContain('No pipelines');
  });

  it.each([true, false])('does not claim empty Activity when a substream failed (all failed: %s)', async allFailed => {
    const detail = await mountDetail(async ({ action }) => {
      const localId = typeof action === 'string' ? action : action.localId;
      if (!allFailed && localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listNotes) return {
        kind: 'notes', rows: [], omittedRowCount: 0, projectionTruncated: false,
      };
      return unavailableChanges();
    }, 'activity');
    expect(document.body.textContent).toContain('Part of the activity is unavailable');
    await expect(detail.queryByText('No activity')).resolves.toBeUndefined();
  });
  it('reads merge-request Activity as one stream with each remark once and no story step', async () => {
    const note = { id: 'note-1', author: 'Mara', body: 'Source-only discussion.', system: false, atMs: 1_760_000_100_000 };
    const detail = await mountDetail(async ({ action, input }) => {
      const localId = (action as Readonly<{ localId?: string }>).localId;
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listNotes) return {
        kind: 'notes', rows: [note], omittedRowCount: 0, projectionTruncated: false,
      };
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listDiscussions) return {
        kind: 'discussions',
        rows: [{ id: 'discussion-1', individualNote: true, resolved: false, notes: [note], omittedNoteCount: 0 }],
        omittedRowCount: 0, projectionTruncated: false,
      };
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listActivityEvents) {
        const source = (input as Readonly<{ eventSource?: string }>).eventSource ?? 'state';
        return {
          kind: 'activityEvents', source,
          rows: source === 'state' ? [{ id: 'state-1', source: 'state', action: 'closed', actor: 'Jonas', atMs: 1_760_000_200_000 }] : [],
          omittedRowCount: 0, projectionTruncated: false,
        };
      }
      return { kind: 'unavailable', failure: { class: 'transient', code: 'fixture-unavailable' } };
    }, 'activity');
    await expect(detail.getByText('Closed')).resolves.toBeDefined();
    const text = document.body.textContent ?? '';
    // One remark, one event: the notes walk and the discussions walk return the same note.
    expect(text.split('Source-only discussion.').length - 1).toBe(1);
    expect(text.indexOf('Source-only discussion.')).toBeLessThan(text.indexOf('Closed'));
    // Activity is the host tab, not a numbered step inside it.
    await expect(detail.queryByRole('heading', { name: 'Activity' })).resolves.toBeUndefined();
    await expect(detail.queryByRole('tab')).resolves.toBeUndefined();
  });
  it('says what happened on GitLab in finished phrases, and never how much was read', async () => {
    const systemNote = (id: string, body: string, atMs: number) => ({ id, author: 'Mara', body, system: true, atMs, editedAtMs: atMs + 5 });
    const event = (id: string, source: string, action: string, subject?: string) => ({
      id, source, action, actor: 'Jonas', atMs: 1_760_000_200_000, ...(subject === undefined ? {} : { subject }) });
    const events: Readonly<Record<string, readonly JsonValue[]>> = {
      state: [event('s1', 'state', 'reopened'), event('s2', 'state', 'locked')],
      label: [event('l1', 'label', 'add', 'bug'), event('l2', 'label', 'remove', 'later'), event('l3', 'label', 'add')],
      milestone: [event('m1', 'milestone', 'add', '1.4')],
    };
    await mountDetail(async ({ action, input }) => {
      const localId = (action as Readonly<{ localId?: string }>).localId;
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listNotes) return {
        kind: 'notes', omittedRowCount: 2, projectionTruncated: false, rows: [
          systemNote('n1', 'changed due date to December 28, 2026', 1_760_000_100_000),
          systemNote('n2', 'added 1 commit\n\n<ul><li>1a2b3c - Guard the count</li></ul>', 1_760_000_110_000),
        ],
      };
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listDiscussions) return {
        kind: 'discussions', rows: [], omittedRowCount: 0, projectionTruncated: false };
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listActivityEvents) {
        const source = (input as Readonly<{ eventSource?: string }>).eventSource ?? 'state';
        return { kind: 'activityEvents', source, rows: events[source] ?? [], omittedRowCount: source === 'label' ? 1 : 0,
          projectionTruncated: false } as JsonValue;
      }
      return unavailableChanges();
    }, 'activity');
    const text = document.body.textContent ?? '';
    for (const sentence of [
      'Mara · Changed due date to December 28, 2026', 'Mara · Added 1 commit', 'Jonas · Reopened', 'Jonas · Locked',
      'Jonas · Added the label bug', 'Jonas · Removed the label later', 'Jonas · Added a label', 'Jonas · Added to the milestone 1.4',
    ]) expect.soft(text).toContain(sentence);
    expect(text).toContain('Guard the count');
    // Three entries over two walks: said once.
    expect(text.split('Entries that couldn’t be shown: 3.').length - 1).toBe(1);
    expect(text).not.toMatch(/\d+ \S+\(s\) read/u);
    expect(text).not.toContain('· activity');
  });
  it.each([
    [1, 2, 3, '1 failed', '· 3 passed · 2 running'],
    [0, 2, 3, 'Running', '2 running · 3 passed'],
    [0, 0, 3, 'Passed', 'All 3 passed'],
  ] as const)('uses the canonical job rollup for the story state (%s failing, %s running)', async (failingCount, runningCount, passingCount, label, summary) => {
    const detail = await mountDetail(async ({ action }) => {
      const localId = (action as Readonly<{ localId?: string }>).localId;
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview) return overviewResult('Repair');
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges) return changesResult('src/story.ts', null);
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listPipelines) return {
        kind: 'pipelines', rows: [{ id: 'pipeline-1', sha: CURRENT_HEAD, status: 'success' }], failingCount, runningCount, passingCount,
        rollupPipelineId: 'pipeline-1', omittedRowCount: 0, projectionTruncated: false,
      };
      return { kind: 'unavailable', failure: { class: 'transient', code: 'fixture-unavailable' } };
    }, 'overview');
    await expect(detail.getByRole('heading', { name: 'Pipelines' })).resolves.toBeDefined();
    await expect(detail.getByRole('image', { name: label })).resolves.toBeDefined();
    await expect(detail.getByText(summary)).resolves.toBeDefined();
  });
  it.each([true, false])('uses a merged result in Overview and the mounted header only for the current head (%s)', async (current) => {
    const merged = 'c'.repeat(40);
    const offered: unknown[] = [];
    const stub = createStubGitlabTransport({ respond: request => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/merge_requests/412/pipelines')) return { status: 200, body: [{
        id: 91, sha: merged, ref: 'refs/merge-requests/412/merge', status: 'success',
      }] };
      if (path.endsWith(`/repository/commits/${merged}`)) return { status: 200, body: {
        id: merged, parent_ids: ['d'.repeat(40), current ? CURRENT_HEAD : 'a'.repeat(40)],
      } };
      if (path.endsWith('/pipelines/91/jobs')) return { status: 200, body: [{ id: 1, name: 'unit', status: 'success' }] };
      return undefined;
    } });
    const detail = await mountDetail(async ({ action, input }) => {
      const localId = typeof action === 'string' ? action : action.localId;
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview) return overviewResult('Repair');
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges) return changesResult('src/story.ts', null);
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listPipelines) {
        return await listGitlabPipelines({
          ...input as object, instance: gitlabTestConfiguredInstance(),
          localRef: { ...LOCAL_REF, collisionScope: GITLAB_TEST_COLLISION_SCOPE },
        }, stub.context) as JsonValue;
      }
      return unavailableChanges();
    }, 'overview', value => { if (value !== null) offered.push(value); });
    await expect(detail.getByText('src/story.ts')).resolves.toBeDefined();
    if (current) {
      expect.soft(offered.at(-1)).toMatchObject({ kind: 'detail', checks: { rollup: { passingCount: 1 } } });
      await expect(detail.getByRole('image', { name: 'Passed' })).resolves.toBeDefined();
    } else {
      expect(offered.at(-1)).toMatchObject({ kind: 'detail', checks: null });
      await expect(detail.queryByRole('image', { name: 'Passed' })).resolves.toBeUndefined();
    }
  });

  it('keeps the newest pipeline job totals when older pipelines are appended', async () => {
    const pipelines = `/merge_requests/412/pipelines`;
    const jobs = `/pipelines/91/jobs`;
    const pipeline = { id: 91, sha: CURRENT_HEAD, ref: 'feature', status: 'success' };
    const stub = createStubGitlabTransport({ respond: request => {
      const url = new URL(request.url);
      const older = url.searchParams.get('page') === '2';
      const next = new URL(url);
      next.searchParams.set('page', '2');
      if (url.pathname.endsWith(pipelines)) return older
        ? { status: 200, body: [{ ...pipeline, id: 90, sha: 'b'.repeat(40) }] }
        : { status: 200, body: [pipeline], headers: gitlabNextLinkHeader(next.href) };
      if (url.pathname.endsWith(jobs)) return older
        ? { status: 200, body: [{ id: 2, name: 'lint', status: 'success' }] }
        : { status: 200, body: [{ id: 1, name: 'unit', status: 'success' }], headers: gitlabNextLinkHeader(next.href) };
      return undefined;
    } });
    const detail = await mountDetail(async ({ action, input }) => {
      if (typeof action === 'string' || action.localId !== GITLAB_TRIAGE_DETAIL_ACTION_IDS.listPipelines) return unavailableChanges();
      return await listGitlabPipelines({
        ...input as object, instance: gitlabTestConfiguredInstance(),
        localRef: { ...LOCAL_REF, collisionScope: GITLAB_TEST_COLLISION_SCOPE },
      }, stub.context) as JsonValue;
    });
    await openTab(detail, 'Pipelines');

    await expect(detail.getByText('Newest pipeline jobs')).resolves.toBeDefined();
    const beforeAppend = stub.requests.length;
    expect(stub.requests.filter(request => new URL(request.url).pathname.endsWith(jobs))).toHaveLength(2);
    await act(async () => detail.press(await detail.getByRole('button', { name: 'Show older pipelines' })));
    await expect(detail.getByText('#90 · success')).resolves.toBeDefined();
    await expect(detail.getByText('Newest pipeline jobs')).resolves.toBeDefined();
    expect(stub.requests.slice(beforeAppend).map(request => new URL(request.url).pathname))
      .toEqual([expect.stringContaining(pipelines)]);
  });

  it('keeps a previous head’s passing pipeline out of Overview and the hosting header', async () => {
    const offered: unknown[] = [];
    const detail = await mountDetail(async ({ action }) => {
      const localId = typeof action === 'string' ? action : action.localId;
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview) return overviewResult('Repair');
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges) return changesResult('src/story.ts', null);
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listPipelines) return {
        kind: 'pipelines', rows: [{ id: 'pipeline-1', sha: 'a'.repeat(40), status: 'success' }],
        failingCount: 0, runningCount: 0, passingCount: 3, rollupPipelineId: 'pipeline-1',
        omittedRowCount: 0, projectionTruncated: false,
      };
      return unavailableChanges();
    }, 'overview', value => { if (value !== null) offered.push(value); });
    await expect(detail.getByText('src/story.ts')).resolves.toBeDefined();
    await expect(detail.queryByRole('image', { name: 'Passed' })).resolves.toBeUndefined();
    expect(offered.at(-1)).toMatchObject({ kind: 'detail', checks: null });
  });

  it('does not turn an unavailable job breakdown into a passing story state', async () => {
    const detail = await mountDetail(async ({ action }) => {
      const localId = (action as Readonly<{ localId?: string }>).localId;
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview) return overviewResult('Repair');
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges) return changesResult('src/story.ts', null);
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listPipelines) return {
        kind: 'pipelines', rows: [], omittedRowCount: 0, projectionTruncated: false,
      };
      return { kind: 'unavailable', failure: { class: 'transient', code: 'fixture-unavailable' } };
    }, 'overview');
    await expect(detail.queryByRole('heading', { name: 'Pipelines' })).resolves.toBeUndefined();
    await expect(detail.queryByRole('image', { name: 'Passed' })).resolves.toBeUndefined();
  });
  it('renders the ask and changed files in the host Overview story without a second tab strip', async () => {
    const detail = await mountDetail(async ({ action }) => {
      const localId = (action as Readonly<{ localId?: string }>).localId;
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview) return overviewResult('The requested repair.');
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges) return changesResult('src/story.ts', null);
      return { kind: 'unavailable', failure: { class: 'transient', code: 'fixture-unavailable' } };
    }, 'overview');
    await expect(detail.getByRole('heading', { name: 'The ask' })).resolves.toBeDefined();
    await expect(detail.getByRole('heading', { name: 'What changed' })).resolves.toBeDefined();
    await expect(detail.getByText('The requested repair.')).resolves.toBeDefined();
    await expect(detail.getByText('src/story.ts')).resolves.toBeDefined();
    // GitLab's changes read carries no line counts; the story says so instead of listing every file as a fact.
    await expect(detail.getByText('1 file')).resolves.toBeDefined();
    await expect(detail.getByText('Line counts not reported')).resolves.toBeDefined();
    await expect(detail.queryByText('1 file(s) read.')).resolves.toBeUndefined();
    for (const chrome of ['No projected facts', 'Answered in the panels beside this one, not on the list row:']) {
      await expect(detail.queryByText(chrome)).resolves.toBeUndefined();
    }
    await expect(detail.queryByRole('button', { name: 'Re-read this overview from GitLab' })).resolves.toBeUndefined();
    await expect(detail.queryByRole('tab')).resolves.toBeUndefined();
  });
  it('reads the provider description when the initially active Overview mounts', async () => {
    const dispatched: string[] = [];
    const detail = await mountDetail(async ({ action }) => {
      const localId = (action as Readonly<{ localId?: string }>).localId ?? '';
      dispatched.push(localId);
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview) {
        return overviewResult('Description fetched from GitLab on the first active interval.');
      }
      throw new Error(`unexpected action ${localId}`);
    });

    await expect(detail.getByText('Description fetched from GitLab on the first active interval.'))
      .resolves.toBeDefined();
    expect(dispatched.filter((id) => id === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview))
      .toHaveLength(1);
  });

  it('returns to the Changes page model it already loaded instead of re-reading page one', async () => {
    const continuations: Array<string | undefined> = [];
    const detail = await mountDetail(async ({ action, input }) => {
      const localId = (action as Readonly<{ localId?: string }>).localId ?? '';
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview) {
        return overviewResult('Current provider description.');
      }
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges) {
        const continuation = (input as Readonly<{ continuation?: string }>).continuation;
        continuations.push(continuation);
        if (continuations.length === 1) return changesResult('src/first.ts', 'changes-page-2');
        if (continuations.length === 2) return changesResult('src/second.ts', 'changes-page-3');
        return changesResult('src/third.ts', null);
      }
      throw new Error(`unexpected action ${localId}`);
    });

    await openTab(detail, 'Changes');
    expect(await fileShown(detail, 'src/first.ts')).toBe(true);
    await act(async () => {
      await detail.press(await detail.getByRole('button', { name: 'Show more files' }));
    });
    expect(await fileShown(detail, 'src/second.ts')).toBe(true);

    await openTab(detail, 'Overview');
    await openTab(detail, 'Changes');

    // §4.6 retains the parsed per-file page model. A reader who loaded a later
    // file and glanced at Overview comes back to it, and the tab does not spend
    // GitLab's budget re-reading what it already holds.
    expect(await fileShown(detail, 'src/first.ts')).toBe(true);
    expect(await fileShown(detail, 'src/second.ts')).toBe(true);
    expect(continuations).toEqual([undefined, 'changes-page-2']);

    // The retained cursor is the one that follows the retained pages, not a
    // restart: the next request continues the walk.
    await act(async () => {
      await detail.press(await detail.getByRole('button', { name: 'Show more files' }));
    });
    expect(await fileShown(detail, 'src/third.ts')).toBe(true);
    expect(continuations).toEqual([undefined, 'changes-page-2', 'changes-page-3']);
  });

  it('keeps the Changes pages it settled when a later page failed and the reader returns', async () => {
    const continuations: Array<string | undefined> = [];
    const detail = await mountDetail(async ({ action, input }) => {
      const localId = (action as Readonly<{ localId?: string }>).localId ?? '';
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview) {
        return overviewResult('Current provider description.');
      }
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges) {
        continuations.push((input as Readonly<{ continuation?: string }>).continuation);
        if (continuations.length === 1) return changesResult('src/retained.ts', 'changes-page-2');
        if (continuations.length === 2) return unavailableChanges();
        return changesResult('src/restarted.ts', null);
      }
      throw new Error(`unexpected action ${localId}`);
    });

    await openTab(detail, 'Changes');
    expect(await fileShown(detail, 'src/retained.ts')).toBe(true);
    await act(async () => {
      await detail.press(await detail.getByRole('button', { name: 'Show more files' }));
    });
    expect(await fileShown(detail, 'src/retained.ts')).toBe(true);

    await openTab(detail, 'Overview');
    await openTab(detail, 'Changes');

    // A later page that failed says nothing about the pages that settled. §4.6
    // retains those, so the reader comes back to the file they already read
    // rather than to a walk restarted from page one over GitLab's budget.
    expect(await fileShown(detail, 'src/retained.ts')).toBe(true);
    expect(await fileShown(detail, 'src/restarted.ts', false)).toBe(false);
    expect(continuations).toEqual([undefined, 'changes-page-2']);
  });

  it('lets the reader retry the Changes continuation whose page failed', async () => {
    const continuations: Array<string | undefined> = [];
    const detail = await mountDetail(async ({ action, input }) => {
      const localId = (action as Readonly<{ localId?: string }>).localId ?? '';
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview) {
        return overviewResult('Current provider description.');
      }
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges) {
        continuations.push((input as Readonly<{ continuation?: string }>).continuation);
        if (continuations.length === 1) return changesResult('src/first.ts', 'changes-page-2');
        if (continuations.length === 2) return unavailableChanges();
        return changesResult('src/second.ts', null);
      }
      throw new Error(`unexpected action ${localId}`);
    });

    await openTab(detail, 'Changes');
    expect(await fileShown(detail, 'src/first.ts')).toBe(true);
    await act(async () => {
      await detail.press(await detail.getByRole('button', { name: 'Show more files' }));
    });

    // The position was never read, so the enabled control the reader is looking
    // at must actually ask for it again instead of being inert.
    await act(async () => {
      await detail.press(await detail.getByRole('button', { name: 'Show more files' }));
    });

    expect(await fileShown(detail, 'src/second.ts')).toBe(true);
    expect(continuations).toEqual([undefined, 'changes-page-2', 'changes-page-2']);
  });

  it('discards a Changes walk whose only read was still in flight when the reader left', async () => {
    const continuations: Array<string | undefined> = [];
    let resolveFirstPage!: (value: JsonValue) => void;
    const firstPage = new Promise<JsonValue>((resolve) => { resolveFirstPage = resolve; });
    const detail = await mountDetail(async ({ action, input }) => {
      const localId = (action as Readonly<{ localId?: string }>).localId ?? '';
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readOverview) {
        return overviewResult('Current provider description.');
      }
      if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges) {
        continuations.push((input as Readonly<{ continuation?: string }>).continuation);
        return continuations.length === 1 ? firstPage : changesResult('src/restarted.ts', null);
      }
      throw new Error(`unexpected action ${localId}`);
    });

    await openTab(detail, 'Changes');
    await openTab(detail, 'Overview');
    await act(async () => {
      resolveFirstPage(changesResult('src/abandoned.ts', null));
      await Promise.resolve();
    });
    await openTab(detail, 'Changes');

    // The abandoned read settled nothing, so there is no page model to return
    // to and the panel starts its walk again rather than waiting on a request
    // that no longer exists.
    expect(await fileShown(detail, 'src/restarted.ts')).toBe(true);
    expect(await fileShown(detail, 'src/abandoned.ts', false)).toBe(false);
    expect(continuations).toEqual([undefined, undefined]);
  });
});

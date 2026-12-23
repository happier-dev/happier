import type { TriageDetailPanelScrollOwnerV1 } from '@happier-dev/triage-protocol/v1';
import type { GitlabKindId } from '../../triage/types.js';

/**
 * The GitLab detail body's tab declarations.
 *
 * The shared tab primitive treats an omitted retention as `discard`, so a panel
 * that says nothing acquires a lifetime by accident. This module is the one
 * place that states each panel's lifetime, exactly what survives a leave, which
 * read owns its data, and which component owns its vertical scroll — the facts
 * the rendered surface follows rather than restating inline, and the facts a
 * test can check without mounting a device.
 *
 * The entry kind determines the provider tabs. Only a merge request has
 * Changes, Pipelines and Reviews (`sources/SCM.md` §4.6). The saved Review
 * tab also requires an admitted Review round in the launch input.
 */

export type GitlabDetailTabIdV1 =
  | 'overview'
  | 'activity'
  | 'changes'
  | 'pipelines'
  | 'reviews'
  | 'review'
  | 'comments'
  | 'work-sessions';

/** Which read a panel's content comes from. */
export type GitlabDetailTabReadPlaneV1 =
  /** The authoritative item reread that supplies the current description and observation. */
  | 'overview'
  /** The notes walk, a merge request's discussions walk, and the three resource-event walks, each cursored independently. */
  | 'activity'
  /** The panel's own `/diffs` changed-file walk. */
  | 'changes'
  /** The panel's own merge-request pipeline walk and its per-job rollup. */
  | 'pipelines'
  /** The panel's own discussions walk and its separate approvals read. */
  | 'reviews'
  /** The launch input's admitted Review round, read by the host's one Review changes owner. */
  | 'admittedReview'
  /** The issue's own notes walk. */
  | 'comments'
  /** The bounded linked-Session projection the launch input carried. */
  | 'linkedSessions';

export type GitlabDetailTabDeclarationV1 = Readonly<{
  id: GitlabDetailTabIdV1;
  title: string;
  titleKey: string;
  /** Stated on every concrete tab; never inherited from the shared default. */
  retention: 'retain' | 'discard';
  /** Exactly what survives a tab leave, in this panel and nothing else. */
  retainedState: string;
  readPlane: GitlabDetailTabReadPlaneV1;
  /** The single component that owns this panel's vertical scrolling. */
  scrollOwner: TriageDetailPanelScrollOwnerV1;
  /** The entry kinds this tab is present for. */
  kinds: readonly GitlabKindId[];
}>;

const BOTH_KINDS: readonly GitlabKindId[] = Object.freeze(['merge-request', 'issue']);
const MERGE_REQUEST_ONLY: readonly GitlabKindId[] = Object.freeze(['merge-request']);
const ISSUE_ONLY: readonly GitlabKindId[] = Object.freeze(['issue']);

export const GITLAB_DETAIL_TABS_V1: readonly GitlabDetailTabDeclarationV1[] = Object.freeze([
  Object.freeze({
    id: 'overview' as const,
    title: 'Overview',
    titleKey: 'plugins.gitlab.ui.tabs.overview',
    retention: 'retain' as const,
    retainedState: 'its reader scroll anchor and settled provider description render model; leaving'
      + ' aborts an in-flight read and clears transient read failure/action state',
    readPlane: 'overview' as const,
    scrollOwner: 'scrollArea' as const,
    kinds: BOTH_KINDS,
  }),
  Object.freeze({
    id: 'activity' as const,
    title: 'Activity',
    titleKey: 'plugins.gitlab.ui.tabs.activity',
    retention: 'discard' as const,
    retainedState: 'nothing: notes, discussions, the three event sources, their independent cursors,'
      + ' the union, scroll and expansion all remount at first page',
    readPlane: 'activity' as const,
    scrollOwner: 'list' as const,
    kinds: BOTH_KINDS,
  }),
  Object.freeze({
    id: 'changes' as const,
    title: 'Changes',
    titleKey: 'plugins.gitlab.ui.tabs.changes',
    retention: 'retain' as const,
    retainedState: 'its parsed per-file page model, the cursor that follows it, and the'
      + ' visible-file scroll anchor; leaving aborts /diffs paging and collapsed-file and'
      + ' raw-evidence reads, clears selected line/file, raw-text reveal and Action state,'
      + ' and no rich diff body is retained while B6 is held',
    readPlane: 'changes' as const,
    scrollOwner: 'list' as const,
    kinds: MERGE_REQUEST_ONLY,
  }),
  Object.freeze({
    id: 'pipelines' as const,
    title: 'Pipelines',
    titleKey: 'plugins.gitlab.ui.tabs.pipelines',
    retention: 'discard' as const,
    retainedState: 'nothing: pipeline rows, the rollup, cursors and scroll remount',
    readPlane: 'pipelines' as const,
    scrollOwner: 'list' as const,
    kinds: MERGE_REQUEST_ONLY,
  }),
  Object.freeze({
    id: 'reviews' as const,
    title: 'Reviews',
    titleKey: 'plugins.gitlab.ui.tabs.reviews',
    retention: 'discard' as const,
    retainedState: 'nothing: discussion rows, approval state, the root Link, reply windows,'
      + ' scroll and every draft remount from defaults',
    readPlane: 'reviews' as const,
    scrollOwner: 'list' as const,
    kinds: MERGE_REQUEST_ONLY,
  }),
  Object.freeze({
    id: 'review' as const,
    // The saved Review of this merge request: its round's walkthrough and changes, read by the host's one Review
    // changes owner. Present only while the launch input binds an admitted Review (`gitlabVisibleDetailTabs`).
    title: 'Review',
    titleKey: 'plugins.gitlab.ui.tabs.review',
    retention: 'retain' as const,
    retainedState: 'the hosted Review changes view and its Walkthrough/Files choice; its reads are the host Review owner\'s',
    readPlane: 'admittedReview' as const,
    scrollOwner: 'list' as const,
    kinds: MERGE_REQUEST_ONLY,
  }),
  Object.freeze({
    id: 'comments' as const,
    title: 'Comments',
    titleKey: 'plugins.gitlab.ui.tabs.comments',
    retention: 'discard' as const,
    retainedState: 'nothing: notes, the Link, window, scroll and expansion remount',
    readPlane: 'comments' as const,
    scrollOwner: 'list' as const,
    // A merge request's person-authored notes are part of its Activity union;
    // an issue keeps them in a tab of their own, as §4.6 declares.
    kinds: ISSUE_ONLY,
  }),
  Object.freeze({
    id: 'work-sessions' as const,
    title: 'Work Sessions',
    titleKey: 'plugins.gitlab.ui.tabs.workSessions',
    retention: 'discard' as const,
    retainedState: 'nothing; there is no provider or Session-store read to keep alive',
    readPlane: 'linkedSessions' as const,
    scrollOwner: 'list' as const,
    // A merge request's Session relationship is already a common-header fact, so
    // a second surface for it here would be a second owner of one fact.
    kinds: ISSUE_ONLY,
  }),
] as const);

const BY_ID: ReadonlyMap<GitlabDetailTabIdV1, GitlabDetailTabDeclarationV1> = new Map(
  GITLAB_DETAIL_TABS_V1.map((tab) => [tab.id, tab]),
);

export function gitlabDetailTabDeclaration(
  id: GitlabDetailTabIdV1,
): GitlabDetailTabDeclarationV1 {
  const declaration = BY_ID.get(id);
  if (declaration === undefined) {
    throw new Error(`GitLab detail tab '${id}' is not declared.`);
  }
  return declaration;
}

/**
 * The tabs one entry kind shows, in declaration order.
 *
 * A tab that does not apply to this kind is ABSENT rather than present and
 * empty: an issue has no pipelines at all, and rendering it an empty Pipelines
 * list would state that nothing ran.
 */
export function gitlabVisibleDetailTabs(
  kindId: GitlabKindId,
  /** Whether the launch input binds an admitted Review; without one the Review tab is absent, not empty. */
  options?: Readonly<{ admittedReview?: boolean }>,
): readonly GitlabDetailTabDeclarationV1[] {
  return GITLAB_DETAIL_TABS_V1.filter((tab) => tab.kinds.includes(kindId)
    && (tab.readPlane !== 'admittedReview' || options?.admittedReview === true));
}

/** The tab a body opens on, and the one a removed selection falls back to. */
export const GITLAB_DEFAULT_DETAIL_TAB_V1: GitlabDetailTabIdV1 = 'overview';

export function gitlabResolveSelectedTab(
  selected: GitlabDetailTabIdV1,
  visible: readonly GitlabDetailTabDeclarationV1[],
): GitlabDetailTabIdV1 {
  return visible.some((tab) => tab.id === selected)
    ? selected
    : GITLAB_DEFAULT_DETAIL_TAB_V1;
}

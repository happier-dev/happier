import {
  presentTriageStatusWordV1,
  formatTriageTimestampV1,
  isReviewTriageEntryRefV1,
  type TriageEntryRefV1,
  type TriageLinkedSessionProjectionV1,
  type TriagePullRequestStatusV1,
  type TriageSourceKindGlyphV1,
  type TriageSourceDescriptorV1,
  type TriageSourceEntrySnapshotV1,
  type TriageSourceWorkflowSubjectV1,
} from '@happier-dev/triage-protocol/v1';
import type { TriageDetailSourceStatusV1 } from '@happier-dev/triage-sources/ui';
import { isTriageReviewRequestedReasonV1, readTriageAttentionReasonDangerV1, readTriageAttentionReasonIconV1, readTriageAttentionReasonSlotV1, type TriageAttentionReasonSlotV1 } from '../../corpus/attention/deriveAttention.js';
import { projectPullRequestStatusFactsV1, readPullRequestLinkState, type PullRequestStatusFactsV1 } from '../../sessions/pullRequestGlance/glanceModel.js';

import type { ProjectedObservationV1 } from '../../corpus/fold/projectedObservation.js';
import type { TriageListLaneV1, TriageListRowV1 } from '../../projection/listWindow.js';
import { isInternalTaskReferenceV1, readInternalTaskSourceNameV1 } from '../../internalTasks/identity.js';
import type { TaskList } from '../../internalTasks/source.js';
import { readTriageSourceStatusSignalV1, type TriageListRowSignalV1 } from '../list/sections.js';
import { readTriagePluralCount } from '../pluralCount.js';
import { readTriageTaskPlaceV1, type TriageTaskPlaceV1 } from './job/jobModel.js';
import { readTriageKindNameInSentenceV1 } from './sourceSurface.js';
import type { TriageTaskOriginFactV1 } from './taskDiscussionLink.js';
import { projectTriageEntryDisplay, type TriageEntryDisplayTextV1, type TriageEntryDisplayV1 } from '../window/entryDisplay.js';

/**
 * The aggregate-owned common header of one selected entry.
 *
 * `core/SURFACE.md` §2.2 puts title, source and kind, the selected observing
 * connection, aggregate freshness, source health, attention and the bounded
 * Session relationship in the aggregate — and keeps them out of every source
 * detail body. Three source renderers were caught re-rendering these facts, and
 * the copy that drifts is always the one the reader is looking at, so this is
 * the single projection they come from.
 *
 * Every field is nullable and every null means "not known here", never a
 * placeholder: a connection with no display label loses the label rather than
 * showing an internal UUID.
 *
 * The source's own name and its own name for this entry kind come from the
 * contributor's declared descriptor, read from this physical mount's exact
 * host-stamped targeted snapshot. The shell uses the target-owned admission
 * helper and never takes a second daemon-side descriptor read. What is left
 * here is the naming — which of the
 * declared kinds this entry is, and what the source calls it — and that is the
 * §2.2 decision this projection exists to make in one place.
 */

export type TriageDetailHeaderV1 = Readonly<{
  title: string;
  /** What the source calls itself, when its contribution is currently admitted. */
  sourceLabel: string | null;
  /**
   * What the source calls this entry's kind.
   *
   * `null` covers both "no admitted contribution to ask" and "admitted, and its
   * declared vocabulary does not contain this kind". The raw `kindId` is never
   * substituted: it is a routing token the source chose, and showing it would
   * present an internal identifier as the source's own word for the thing.
   */
  kindLabel: string | null;
  /**
   * The source-neutral workflow subject of this entry's declared kind.
   *
   * It comes from the SAME declared-kind lookup `kindLabel` does, because they
   * are two readings of one descriptor entry and a second lookup is how a header
   * ends up calling something a pull request while the controls beside it offer
   * an issue's actions. `null` covers both "no admitted contribution to ask" and
   * "admitted, and its declared vocabulary does not contain this kind": the
   * header can still name the entry, but nothing may be offered on a subject
   * nobody has declared.
   */
  workflowSubject: TriageSourceWorkflowSubjectV1 | null;
  /** The mark the source declares for this kind, replacing its subject's while it is active (a security alert's shield). */
  kindGlyph: TriageSourceKindGlyphV1 | null;
  scopeLabel: string | null;
  /** The provider's own state word when it sent one. */
  stateLabel: string | null;
  /** Where the entry's lifecycle stands, for the glyph it shares with its row. */
  lifecyclePresentation: TriageSourceEntrySnapshotV1['state']['presentation'] | null;
  /** The configured connection this detail is being read through. */
  connectionLabel: string | null;
  /** The source plugin, for its brand mark leading the detail line. */
  sourcePluginId: string;
  /** Where the entry lives, in the source's own address for it ("owner/repo #2476"). */
  addressLabel: string | null;
  /**
   * The breadcrumb above the title, outermost first: the entry's scope, then its own designation
   * (["tidewater/checkout-web", "#2476"]). Read from the source's own two facts, never by splitting the
   * address. `null` with no present answer, and where the address below the title already says it.
   */
  breadcrumb: readonly string[] | null;
  /**
   * A pull/merge request's branch pair as the source names it: the entry's snapshot, else the live status read;
   * `null` when unknown or not a branch-based kind.
   */
  branches: Readonly<{ head: string; base: string }> | null;
  /** Who opened it: "You" when the reader did, else the source's author name (the row display's rule). */
  authorLabel: string | null;
  /** When the source says it was opened, on the source's clock. */
  openedAtMs: number | null;
  /** The job a Task belongs to, which says more about it than who opened it. */
  place: TriageTaskPlaceV1 | null;
  /**
   * How many of the reader's connections read this entry's source. The connection is named only when there is
   * more than one, which is the only time the reader has one to tell apart (or launched a different one).
   */
  sourceConnections: number;
  /** The facts the row's kind glyph and its tone are read from, so the header wears the row's own mark. */
  markFacts: Pick<TriageEntryDisplayV1, 'lifecyclePresentation' | 'detailKind' | 'tone' | 'detailDanger'>;
  /** Why this entry is asking for the reader, in the source's own words. */
  attention: Readonly<{
    level: 'required' | 'suggested'; reasonLabel: string; icon: string | null; danger: boolean;
    /** The reader's own review is requested: the facts' Reviewers cell names "you" among its people. */
    reviewRequested: boolean;
    /** Which header fact already says it, from the attention owner; the meta line leads with it only when `none`. */
    slot: TriageAttentionReasonSlotV1;
  }> | null;
  /** When the selected connection last answered for this entry; what a failed read says it still holds. */
  lastReadAtMs: number | null;
  /** How the aggregate's own knowledge of this entry stands right now. */
  presence: 'present' | 'absent' | 'unresolved';
  /** A task in the reader's own Happier list: absent means deleted or not shared with the reader, not gone from an outside source. */
  happierTask: boolean;
  webUrl: string | null;
  linkedSessions: readonly TriageLinkedSessionProjectionV1[];
  linkedSessionsHasMore: boolean;
  /**
   * A change request's glance facts (status, checks, review) from the one PR facts owner every PR presentation shares,
   * read from the source's live status. Present for every pull/merge request from its first paint, its facts unknown
   * until that read lands, so the header's cells hold their place; `null` for any other kind (an issue, an error group).
   */
  pullRequestFacts: PullRequestStatusFactsV1 | null;
  sourceStatus?: TriageDetailSourceStatusV1;
  /** `false` until the source has said what it reads: an unknown fact is then just blank, not "not available". */
  statusOffered?: boolean;
  /** The source's own primary status fact, the list's Signal ("Regressed"). */
  sourceSignal: TriageListRowSignalV1 | null;
  /** The entry is a Review: its body is the shared Review summary, whose verdict sentence says what waits on the reader. */
  review: boolean;
}>;

function readStatusBranches(status: TriagePullRequestStatusV1 | null | undefined): TriageDetailHeaderV1['branches'] {
  const head = status?.branch?.head;
  const base = status?.branch?.base;
  return head === undefined || base === undefined ? null : Object.freeze({ head, base });
}

/** The header and delivery steps use the same forge reviewers when a contributor supplies detail facts. */
export function readTriageDetailForgeReviewV1(
  sourceStatus: TriageDetailHeaderV1['sourceStatus'],
  review: PullRequestStatusFactsV1['review'],
): PullRequestStatusFactsV1['review'] {
  return sourceStatus?.review === 'reading' ? { kind: 'unknown', reading: true } : sourceStatus?.review ?? review;
}

function selectedObservation(row: TriageListRowV1): ProjectedObservationV1 | null {
  const selectedInstanceId = row.selected.kind === 'selected' ? row.selected.sourceInstanceId : null;
  if (selectedInstanceId !== null) {
    const exact = row.observations.find(
      (candidate) => candidate.sourceInstanceId === selectedInstanceId
        && candidate.outcome.kind === 'present',
    );
    if (exact !== undefined) return exact;
  }
  // A retired or unselectable connection still leaves the reader an entry they
  // recognize: the newest present answer of any connection, exactly as the list
  // row's own display projection falls back.
  let newest: ProjectedObservationV1 | null = null;
  for (const observation of row.observations) {
    if (observation.outcome.kind !== 'present') continue;
    if (newest === null || observation.observedAtMs > newest.observedAtMs) newest = observation;
  }
  return newest;
}

export type TriageDetailHeaderInputV1 = Readonly<{
  row: TriageListRowV1;
  /** The lane set of the window this row was rendered from. */
  lanes: readonly TriageListLaneV1[];
  /** The configured connection's display label, when the aggregate knows one. */
  connectionLabel: string | null;
  /**
   * The entry's source's declared descriptor, as the target parsed it from the
   * mounted snapshot. `null` for a source with no currently admitted V1
   * contribution.
   */
  sourceDescriptor: TriageSourceDescriptorV1 | null;
  linkedSessions: readonly TriageLinkedSessionProjectionV1[];
  linkedSessionsHasMore: boolean;
  /**
   * The source's own live read of a change request's status, when it offers one (the same value merge readiness
   * reads). Absent for every entry whose source reads no such status.
   */
  pullRequestStatus?: TriagePullRequestStatusV1 | null;
  /** That status has not arrived yet because the source is still reading it: the cells say "Reading…". */
  pullRequestStatusReading?: boolean;
  sourceStatus?: TriageDetailSourceStatusV1;
  /** The source has said what it reads of this change request. */
  statusOffered?: boolean;
  /** The terminal detail outcome owns the status line. */
  pullRequestDetailFailed?: boolean;
  /** The reader's own Tasks, once read. */
  taskList?: TaskList;
  /** The reader's words, for the author line ("You"); English fallbacks when absent. */
  text?: TriageEntryDisplayTextV1;
}>;

type DetailText = (key: string, fallback: string, values?: Record<string, string>) => string;
const fallbackText: DetailText = (_key, fallback) => fallback;

export function readTriageDetailRouteIdentityV1(
  entryRef: TriageEntryRefV1,
  descriptor: TriageSourceDescriptorV1 | null | undefined,
  text: DetailText = fallbackText,
) {
  const kind = descriptor?.kinds.find(candidate => candidate.id === entryRef.kindId);
  const label = kind?.displayName ?? text('plugins.triage.surface.detail.entryIdentity', 'Entry details');
  // Only issue/change subjects use number designations. Other identifiers
  // (including a numeric monitoring id) are source routing operands.
  const numbered = (kind?.workflowSubject === 'pullRequest' || kind?.workflowSubject === 'issue')
    && /^[0-9]+$/u.test(entryRef.entryId);
  return {
    kind,
    title: numbered ? text('plugins.triage.surface.detail.numberedIdentity', '{kind} #{number}',
      { kind: label, number: entryRef.entryId }).replace('{kind}', label).replace('{number}', entryRef.entryId) : label,
    sourceLabel: descriptor?.displayName ?? null,
  };
}

export function readTriageDetailReadingLineV1(text: DetailText, kindLabel: string | null, sourceLabel: string | null, locale?: string): string {
  const kind = kindLabel === null ? '' : readTriageKindNameInSentenceV1(kindLabel, locale);
  const reading = kindLabel === null
    ? text('plugins.triage.surface.detail.reading', 'Reading this entry')
    : text('plugins.triage.surface.detail.readingKind', 'Reading this {kind}', { kind }).replace('{kind}', kind);
  return sourceLabel === null ? reading : text('plugins.triage.surface.detail.readingFromSource',
    '{reading} from {source}', { reading, source: sourceLabel }).replace('{reading}', reading).replace('{source}', sourceLabel);
}

export function projectTriageDetailHeaderV1(
  input: TriageDetailHeaderInputV1,
): TriageDetailHeaderV1 {
  const { row } = input;
  const observation = selectedObservation(row);
  const present = observation?.outcome.kind === 'present' ? observation.outcome : null;

  const identity = readTriageDetailRouteIdentityV1(row.entryRef, input.sourceDescriptor, input.text);
  const { kind } = identity;
  // The row's own display owner: the "You" rule and the mark's facts are read there, never re-derived here.
  const display = projectTriageEntryDisplay(row, input.text);
  // A source may address an entry by its own title (a personal task): saying it twice is not an address.
  const builtInName = readInternalTaskSourceNameV1(row.entryRef.source, input.text ?? fallbackText);
  const addressLabel = (present?.locator.displayPath !== undefined && present.locator.displayPath !== present.snapshot.title
    ? present.locator.displayPath : undefined) ?? (present === null ? undefined : builtInName) ?? present?.snapshot.scopeDisplayName ?? present?.snapshot.scopeLabel ?? identity.sourceLabel;
  const breadcrumb = present === null ? null : Object.freeze([
    builtInName ?? present.snapshot.scopeLabel,
    ...(present.snapshot.designation === undefined ? [] : [present.snapshot.designation]),
  ]);
  const addressSaysBreadcrumb = breadcrumb?.join('') === addressLabel?.replace(/\s+(?=#)/u, '');

  return Object.freeze({
    title: present?.snapshot.title ?? row.content?.outcome.snapshot.title ?? identity.title,
    sourceLabel: identity.sourceLabel,
    kindLabel: kind?.displayName ?? null,
    workflowSubject: kind?.workflowSubject ?? null,
    kindGlyph: kind?.glyph ?? null,
    lastReadAtMs: observation?.observedAtMs ?? row.content?.observedAtMs ?? null,
    scopeLabel: present?.snapshot.scopeLabel ?? identity.sourceLabel,
    // A source that names no state gets no pill; a named one reads as on its row.
    stateLabel: present?.snapshot.state.nativeLabel === undefined ? null : display.lifecycleLabel,
    lifecyclePresentation: present?.snapshot.state.presentation ?? null,
    connectionLabel: input.connectionLabel,
    sourcePluginId: row.entryRef.source.pluginId,
    addressLabel,
    breadcrumb: addressSaysBreadcrumb ? null : breadcrumb,
    // A row read may not carry the branch names; the live status read that states the diff size does.
    branches: present?.snapshot.branches ?? readStatusBranches(input.pullRequestStatus),
    authorLabel: display.authorLabel,
    markFacts: Object.freeze({
      lifecyclePresentation: display.lifecyclePresentation,
      detailKind: display.detailKind,
      tone: display.tone,
      ...(display.detailDanger === true ? { detailDanger: true as const } : {}),
    }),
    openedAtMs: present?.snapshot.createdAtMs ?? null,
    place: readTriageTaskPlaceV1(input.taskList, row.entryRef),
    sourceConnections: input.lanes.filter((candidate) => candidate.source.pluginId === row.entryRef.source.pluginId
      && candidate.source.localId === row.entryRef.source.localId).length,
    attention: row.attention === null ? null : Object.freeze({
      level: row.attention.level,
      reasonLabel: presentTriageStatusWordV1(row.attention.reasonLabel, input.text ?? fallbackText),
      // The same mark the row's chip leads with, from the one reason-icon owner.
      icon: readTriageAttentionReasonIconV1(row.attention.reasonId),
      danger: readTriageAttentionReasonDangerV1(row.attention.reasonId),
      reviewRequested: isTriageReviewRequestedReasonV1(row.attention.reasonId),
      slot: readTriageAttentionReasonSlotV1(row.attention.reasonId),
    }),
    presence: row.presence.kind,
    happierTask: isInternalTaskReferenceV1(row.entryRef),
    webUrl: present?.locator.webUrl ?? null,
    linkedSessions: input.linkedSessions,
    linkedSessionsHasMore: input.linkedSessionsHasMore,
    pullRequestFacts: kind?.workflowSubject !== 'pullRequest' || input.pullRequestDetailFailed === true || row.presence.kind === 'absent' ? null
      : projectPullRequestStatusFactsV1(input.pullRequestStatus ?? null, readPullRequestLinkState(present?.snapshot.state.presentation),
        { reading: input.pullRequestStatusReading === true }),
    ...(input.statusOffered === undefined ? {} : { statusOffered: input.statusOffered }),
    ...(input.sourceStatus === undefined ? {} : { sourceStatus: input.sourceStatus }),
    sourceSignal: readTriageSourceStatusSignalV1(present?.snapshot.facts, input.text),
    review: isReviewTriageEntryRefV1(row.entryRef),
  });
}

/** A fact on the detail's line; the job a Task belongs to is also the way there. */
export type TriageDetailContextFactV1 = string | Readonly<{ text: string; opens: TriageEntryRefV1 }>;

function readTriageTaskPlaceWords(
  { job, phase, tasks }: TriageTaskPlaceV1,
  text: (key: string, fallback?: string, values?: Readonly<Record<string, string>>) => string,
  locale: string,
): string {
  if (tasks !== null && tasks > 0) return readTriagePluralCount(text, locale, 'tasks.job.tasksOf', tasks, { one: '{count} Task of {job}', other: '{count} Tasks of {job}' }, { job });
  return phase ? text('plugins.triage.tasks.job.phaseIn', 'In {job}', { job }) : text('plugins.triage.tasks.job.partOf', 'Part of {job}', { job });
}

/**
 * The line under the detail title: where the entry lives, then who opened it and when, or the job a Task belongs to
 * and the Discussion it came from ("example/repository #17 · You opened it 42 minutes ago"). The source's brand mark leads it and the kind glyph sits
 * beside the title, so the source's name and the state word are not repeated in words. A pull request's branch pair
 * is not here: the story's What changed says it beside the diff, and the cells under the line say its state. The connection is named
 * only when the reader has more than one connection to this source, which is the only time there is one to tell
 * apart.
 */
export function readTriageDetailContextSegmentsV1(
  header: TriageDetailHeaderV1,
  text: (key: string, fallback?: string, values?: Readonly<Record<string, string>>) => string,
  clock: Readonly<{ locale: string; nowMs: number }>,
  /** Where a Task came from; like its job, it says more than who opened it. */
  origin: TriageTaskOriginFactV1 | null = null,
  /** The issue this job has in its tracker. That is where it lives for its people, so it stands in the address's place. */
  issue: string | TriageTaskOriginFactV1 | null = null,
): readonly (TriageDetailContextFactV1 | TriageTaskOriginFactV1)[] {
  const age = header.openedAtMs === null
    ? null
    : formatTriageTimestampV1(clock.locale, header.openedAtMs, 'relative', clock.nowMs);
  const opened = age === null
    ? null
    : header.authorLabel === null
      ? text('plugins.triage.surface.detail.openedAt', 'Opened {age}', { age })
      : text('plugins.triage.surface.detail.openedBy', '{author} opened it {age}', { author: header.authorLabel, age });
  const parts = [
    issue ?? header.addressLabel,
    header.place === null ? origin === null ? opened : null : { text: readTriageTaskPlaceWords(header.place, text, clock.locale), opens: header.place.ref },
    origin,
    header.connectionLabel === null || header.sourceConnections < 2
      ? null
      : text('plugins.triage.surface.detail.via', 'via {name}', { name: readOwnConnectionName(header) }),
  ].filter((part): part is TriageDetailContextFactV1 | TriageTaskOriginFactV1 => part !== null && part !== '');
  return parts;
}

/**
 * The reason that leads the detail's meta line as one attention word with its dot, if any: exactly the reason no other
 * header fact says (its slot is `none`, decided by the attention owner). The header adds no rule of its own.
 */
export function readTriageDetailAttentionReasonV1(header: TriageDetailHeaderV1): TriageDetailHeaderV1['attention'] {
  return header.attention?.slot === 'none' ? header.attention : null;
}

/**
 * The one word with its dot that leads the meta line: a reason that adds information, else the source's own status
 * when it speaks (lab p7Issues/issue "Regressed"). A quiet status stays with the entry's facts.
 *
 * The detail meta-line reason slot stays amber (`attention`) for speaking source signals (such as PR check status
 * "2 failing"), per the polish-1130 lab ruling; check/failure status keeps its own tone in the Checks fact and Signal column.
 */
export function readTriageDetailLeadV1(
  header: TriageDetailHeaderV1,
): Readonly<{ text: string; tone: 'danger' | 'attention' }> | null {
  const reason = readTriageDetailAttentionReasonV1(header);
  if (reason !== null) return { text: reason.reasonLabel, tone: reason.danger ? 'danger' : 'attention' };
  const signal = header.sourceSignal;
  if (signal === null || (signal.tone !== 'danger' && signal.tone !== 'warning')) return null;
  return { text: signal.label, tone: 'attention' };
}

/**
 * The connection's own name: the window labels a connection "{source} · {name}", and the source is already the
 * mark leading this line, so it is not said again in words.
 */
function readOwnConnectionName(header: TriageDetailHeaderV1): string {
  const label = header.connectionLabel ?? '';
  const prefix = header.sourceLabel === null ? null : `${header.sourceLabel} · `;
  return prefix !== null && label.startsWith(prefix) && label.length > prefix.length ? label.slice(prefix.length) : label;
}

/** The same facts as one line, for a single-line text (the inline header); a host header takes the segments. */
export function readTriageDetailContextLineV1(
  header: TriageDetailHeaderV1,
  text: (key: string, fallback?: string, values?: Readonly<Record<string, string>>) => string,
  clock: Readonly<{ locale: string; nowMs: number }>,
): string | null {
  const parts = readTriageDetailContextSegmentsV1(header, text, clock);
  return parts.length === 0 ? null : parts.map(part => typeof part === 'string' ? part : part.text).join(' · ');
}

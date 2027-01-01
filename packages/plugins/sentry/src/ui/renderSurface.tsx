/**
 * The Sentry Triage detail surface artifact entry.
 *
 * Triage mounts this renderer inside its own detail pane and hands it exactly one value: the
 * published `TriageDetailSurfaceInputV1` launch input. This file admits that value through the
 * published closed schema rather than casting it — a mount that hands over something else is a
 * contract break the surface reports, not one it renders around.
 *
 * What it deliberately does **not** render is the common chrome. Title, presentation state,
 * scope, attention, viewer involvement and the linked Happier Sessions belong to the aggregate
 * detail shell, which renders and opens them for every source alike. A second rendering of them
 * here would make this source a second owner of facts it does not own.
 *
 * What it does own are Sentry's own facts: the live issue summary, the tag distribution and its
 * value drill-down, the events Sentry retained in the queried window, the release association,
 * and the recorded activity. Every one of them is a real read with its own lifetime. There is no
 * placeholder tab: an empty tab and an unbuilt tab must not look alike, so a plane this build
 * does not read has no tab at all.
 *
 * Every panel distinguishes the same three settled outcomes, because on this source they are
 * genuinely different answers: a collection the provider stated as empty says so; a first read
 * that failed says *that* instead, naming itself; and a later page that failed keeps the rows the
 * reader already had and shows the failure beside them.
 */

import * as React from 'react';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { TriageSourceReadFailureDetails } from '@happier-dev/triage-sources/ui';
import {
  Badge,
  Banner,
  Button,
  Card,
  CountedDisclosureItem,
  Divider,
  EmptyState,
  ErrorState,
  HappierBodyEdgeContext,
  Item,
  ItemGroup,
  List,
  LoadingState,
  Metadata,
  Row,
  Screen,
  ScrollArea,
  Stack,
  Status,
  Tabs,
  Text,
  defineUiSurface,
  usePluginHostApi,
  usePluginTranslation,
  type PluginTranslate,
  useSurfaceContext,
  useTabPanelActivity,
  type MetadataEntry,
  type TextTone,
} from '@happier-dev/plugin-ui';
import {
  TriageDetailSurfaceInputV1Schema,
  type TriageDetailSurfaceInputV1,
  type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';
import { TriageActivityTimeline, TriageDetailInstance, TriageDetailPanel, TriageDetailStory, useTriageEvidenceDisclosure, useTriageSourcePanelIntentV1, triageEvidenceDisclosureActionResultV1, type TriageActivityEventV1, type TriageActivityKindV1, type TriageSourcePanelCommandV1 } from '@happier-dev/triage-sources/ui';
import { projectTriageDetailStateChangeV1, TriageDetailSpread, TriageSourceWrites, useTriageDetailPanelOpener, useTriageDetailRequest, type TriageDetailSpreadTileV1, type TriageSourceWriteV1 } from '@happier-dev/triage-sources/ui';
// The presentation rules used below are projections of the Triage contract's own
// closed fact and failure vocabularies, so they are consumed from the one published
// owner rather than re-spelled here: six copies is how one declared `compact` number
// could start meaning two things in one list. They are aliased to this file's local
// vocabulary so the call sites read as the panel language they already are.
import {
  resolveTriageRowFactStatusToneV1,
  describeTriageSourceFailureV1 as failureDescription,
  formatTriageCountV1 as formatNumber,
  formatTriageTimestampV1 as formatTimestamp,
  presentTriageStatusWordV1,
  projectTriageDetailFieldTextV1 as fieldValueText,
} from '@happier-dev/triage-protocol/v1';

import type {
  SentryProjectedEventRowV1,
  SentryProjectedTagV1,
  SentryProjectedTagValueV1,
} from '../detail/detailProjection.js';
import type {
  SentryEventProjectionV1,
  SentryEventSectionV1,
  SentryFrameV1,
} from '../privacy/sentryEventProjection.js';
import { sentryProjectionHasTrace } from '../privacy/sentryEventProjection.js';
import { SENTRY_ACTION_IDS, SENTRY_PLUGIN_ID } from '../sentryContracts.js';
import { SentryIssueWriteInputV1Schema } from '../source/writeContracts.js';
import {
  createSentryEvidenceCandidate,
  summarizeSentryEvidenceDisclosure,
} from '../composer/candidate.js';

import {
  projectSentryDetailOverview,
  type SentryDetailFieldV1,
  type SentryDetailOverviewV1,
} from './detail/model.js';
import { SentryIssueAssignment } from './detail/issueAssignment.js';
import { FrameContextSnippet } from './detail/frameContextSnippet.js';
import { TagDistributionBars } from './detail/tagDistributionBars.js';
import { OccurrenceVolumeHistogram } from './detail/volumeHistogram.js';
import type { SentryAssigneeV1 } from '../detail/assignment.js';
import {
  useSentryActivityHistory,
  useSentryIssueSummary,
  useSentryOccurrences,
  useSentryTagDistribution,
  useSentryTagValues,
  type SentryActivityHistoryV1,
  type SentryIssueSummaryV1,
  type SentryPagedControllerV1,
  type SentryTagDistributionV1,
} from './detail/panelReaders.js';
import type {
  SentryDetailIncompleteReasonV1,
  SentryReadStateV1,
} from './detail/panelState.js';
import {
  useSentrySelectedEvent,
  type SentrySelectedEventControllerV1,
  type SentrySelectedEventReadV1,
} from './detail/selectedEventController.js';
import {
  SENTRY_DEFAULT_DETAIL_TAB_V1,
  SENTRY_DETAIL_TABS_V1,
  sentryResolveSelectedTab,
  sentryVisibleDetailTabs,
  type SentryDetailTabIdV1,
} from './detail/tabDeclarations.js';

const DETAIL_PANEL_RETENTION = Object.fromEntries(
  SENTRY_DETAIL_TABS_V1.map((declaration) => [declaration.id, declaration.retention] as const),
);

// Open and resolved are both quiet states of an issue; neither is a caution nor "needs you".
const STATE_TONES = Object.freeze({
  active: 'secondary',
  resolved: 'secondary',
  closed: 'neutral',
  suppressed: 'neutral',
  unknown: 'neutral',
} as const);


/* ------------------------------------------------------- selected occurrence */

/**
 * The word this surface may use for the current selection.
 *
 * Sentry's own selector is `recommended`, and the one thing this must never say is
 * "latest": `recommended` is a provider heuristic, and calling it the newest event
 * would make a reader draw a conclusion about *when* from a fact that is about
 * *which* (`SENTRY.md` §7.3).
 */
function selectionLabel(controller: SentrySelectedEventControllerV1, text: PluginTranslate): string {
  return controller.selected.kind === 'representative'
    ? text('plugins.sentry.ui.selection.recommended', 'Sentry’s recommended occurrence')
    : text('plugins.sentry.ui.selection.selected', 'the selected occurrence');
}

/**
 * The frame a reader opens a trace for.
 *
 * Sentry returns a stack oldest-first, so the innermost application frame is the
 * **last** `inApp` one, not the first. A stack with no application frame at all falls
 * back to its innermost frame rather than showing nothing.
 */
function innermostAppFrame(frames: readonly SentryFrameV1[]): SentryFrameV1 | undefined {
  for (let position = frames.length - 1; position >= 0; position -= 1) {
    const frame = frames[position];
    if (frame?.inApp === true) return frame;
  }
  return frames.at(-1);
}

function frameLabel(frame: SentryFrameV1, text: PluginTranslate): string {
  const where = frame.filename ?? text('plugins.sentry.ui.unknownFile', 'unknown file');
  const line = frame.lineNo === null ? '' : `:${String(frame.lineNo)}`;
  return frame.function === null ? `${where}${line}` : `${frame.function} — ${where}${line}`;
}

function reportedException(
  projection: SentryEventProjectionV1,
): Extract<SentryEventSectionV1, { kind: 'exception' }> | null {
  // Sentry lists chained exceptions oldest first, with the reported exception last.
  for (let index = projection.sections.length - 1; index >= 0; index -= 1) {
    const section = projection.sections[index];
    if (section?.kind === 'exception') return section;
  }
  return null;
}

/**
 * Overview's inline summary of the one selected occurrence.
 *
 * It is where the controller's single read is demanded: the event body is fetched
 * because a mounted consumer asked for it, never because the detail opened. A failure
 * here stays inside this region — the header, the facts and the Tags section below it
 * are unaffected, because a failed event read is not a failed detail.
 */
/** The frame's line gives way before its Open control does. */
const FRAME_LINE_STYLE = Object.freeze({ flex: 1, minWidth: 0 });

function SelectedOccurrenceSummary({
  controller,
  locale,
  nowMs,
  onOpenStackTrace,
  story = false,
}: Readonly<{
  controller: SentrySelectedEventControllerV1;
  locale: string;
  nowMs: number;
  /** Absent when no tab or frame panel offers the stack trace. */
  onOpenStackTrace?: (() => void) | undefined;
  /** In the story's first step a failure is one line, so the step's preview never clips a centred state (N7-S). */
  story?: boolean;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { demand, read } = controller;
  // The demand is renewed whenever the controller is idle again — on mount, after the
  // exact entry or instance changed, and after a selection replaced the projection this
  // region was showing. It is not renewed after a failure, because a settled failure is
  // an answer and re-demanding it would be a retry loop nobody asked for.
  const readKind = read.kind;
  React.useEffect(() => {
    if (readKind === 'idle') demand();
  }, [demand, readKind]);

  // A step's own read is one quiet line in its place (the Checks step's "Reading the checks from GitHub"), not a
  // centred loading page inside the story: the step stays short, so it offers no "Read more" of nothing.
  if (read.kind === 'idle' || read.kind === 'loading') {
    return <Status tone="muted" pulsing label={text('plugins.sentry.ui.readingOccurrence', 'Reading one occurrence of this issue')} />;
  }
  if (read.kind === 'error') {
    return (
      <ErrorState
        title="This occurrence could not be read"
        titleKey="plugins.sentry.ui.occurrenceUnavailable"
        {...(story ? { layout: 'line' as const } : {})}
        description={failureDescription(
          read.failure,
          text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
        )}
        action={<TriageSourceReadFailureDetails failures={[read.failure]} />}
      />
    );
  }

  const { projection } = read;
  const exception = reportedException(projection);
  const frame = exception === null ? undefined : innermostAppFrame(exception.frames);
  const when = projection.dateCreatedMs === null
    ? null
    : formatTimestamp(locale, projection.dateCreatedMs, 'absolute', nowMs);

  return (
    <Stack gap="small">
      {/* The exception is the thing itself (lab c7 error): its words and innermost app frame in one card, the
          way to the whole trace a quiet press on the frame's line. */}
      <Card padding="small">
        <Stack gap="small">
          {/* The disclosure sits directly above the values it qualifies (`SENTRY.md` §8.2): a notice under them has
              already let the reader take a scrubbed value at face value. Quiet text, so the exception still leads. */}
          <RedactionNotice projection={projection} presentation="line" />
          {exception === null
            ? <Text variant="code">{projection.message === '' ? projection.title : projection.message}</Text>
            : <Text variant="code">{`${exception.type}: ${exception.value}`}</Text>}
          {frame === undefined && (!sentryProjectionHasTrace(projection) || onOpenStackTrace === undefined)
            ? null
            : (
              <Row gap="small" align="center">
                {frame === undefined ? null : (
                  <Stack style={FRAME_LINE_STYLE}>
                    <Text variant="code" tone="secondary" numberOfLines={1}>{frameLabel(frame, text)}</Text>
                  </Stack>
                )}
                {!sentryProjectionHasTrace(projection) || onOpenStackTrace === undefined ? null : (
                  <Button
                    title="Open the stack trace"
                    titleKey="plugins.sentry.ui.openStack"
                    variant="plain"
                    size="small"
                    onPress={onOpenStackTrace}
                  />
                )}
              </Row>
            )}
        </Stack>
      </Card>
      <Text
        variant="micro"
        tone="neutral"
        valueKey={when === null
          ? 'plugins.sentry.ui.showingSelection'
          : 'plugins.sentry.ui.showingSelectionRecorded'}
        fallback={when === null
          ? 'Showing {selection}.'
          : 'Showing {selection}, recorded {when}.'}
        values={{ selection: selectionLabel(controller, text), when: when ?? '' }}
      />
      <SelectedEventRefreshNotice read={read} />
      <Button
        title="Reread this occurrence"
        titleKey="plugins.sentry.ui.rereadOccurrence"
        variant="plain"
        onPress={controller.refresh}
      />
    </Stack>
  );
}

/**
 * Honest last-known-good state for a same-selection refresh.
 *
 * The controller, not this renderer, decides whether a projection is safe to
 * retain. A selection or detail-identity change clears it synchronously; only
 * refreshing the exact same occurrence can reach this inline notice.
 */
function SelectedEventRefreshNotice({
  read,
}: Readonly<{ read: SentrySelectedEventReadV1 }>): React.ReactElement | null {
  const text = usePluginTranslation();
  if (read.kind !== 'success' || read.refresh === null) return null;
  // Rereading keeps the occurrence on screen with the same quiet line a first read uses; only a failure speaks.
  if (read.refresh.kind === 'loading') {
    return <Status tone="muted" pulsing label={text('plugins.sentry.ui.readingOccurrence', 'Reading one occurrence of this issue')} />;
  }
  return (
    <><Banner
      tone="warning"
      title={text('plugins.sentry.ui.lastObservation', 'Showing the last observation')}
      description={failureDescription(
        read.refresh.failure,
        text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
      )}
    /><TriageSourceReadFailureDetails failures={[read.refresh.failure]} /></>
  );
}

/**
 * The redaction disclosure every Tier-B/C region owes its reader.
 *
 * It is built from the projection's own arrays rather than from a boolean, so it names
 * what was withheld instead of implying a completeness the projection never had
 * (`SENTRY.md` §8.2, §8.4). All three facts are stated, because they are three
 * different things a reader can be wrong about: values this organization's own Sentry
 * rules scrubbed, values this source withheld — frame locals above all — and the
 * sensitive values that ARE on screen. A notice that spoke only of provider scrubbing
 * rendered nothing at all for an occurrence whose locals were withheld and whose event
 * user fields were retained, which is the case where saying nothing misleads most.
 *
 * The title names the strongest of them that is true here, so an event from which nothing
 * was withheld never says so. The retained values carry no number: `sensitivePaths` names
 * kinds of field (a file name, the tags), most of which another tab shows.
 */
function RedactionNotice({
  projection,
  presentation = 'banner',
}: Readonly<{
  projection: SentryEventProjectionV1;
  /** `line`: quiet text inside the exception card, above its values; `banner` elsewhere. */
  presentation?: 'banner' | 'line';
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const disclosure = summarizeSentryEvidenceDisclosure(projection);
  const { providerScrubbed, pluginWithheld, sensitivePaths } = disclosure;
  if (
    providerScrubbed === 0
    && pluginWithheld === 0
    && sensitivePaths === 0
    && !disclosure.truncated
  ) return null;

  const title = providerScrubbed > 0
    ? text('plugins.sentry.ui.valuesRedacted', 'Sentry redacted some values')
    : pluginWithheld > 0
      ? text('plugins.sentry.ui.valuesWithheld', 'Some values are withheld')
      : sensitivePaths > 0
        ? text('plugins.sentry.ui.sensitiveRetained', 'Some values may be sensitive')
        : text('plugins.sentry.ui.shortened', 'Some details were shortened');

  const description = [
    providerScrubbed === 0 ? null : text(
      'plugins.sentry.ui.valuesRedacted.description',
      'Hidden by this organization’s Sentry rules: {count}.',
      { count: providerScrubbed },
    ),
    pluginWithheld === 0 ? null : text(
      'plugins.sentry.ui.valuesWithheld.description',
      'Withheld by Happier: {count}. Local variables and device details are never shown.',
      { count: pluginWithheld },
    ),
    sensitivePaths === 0 ? null : text(
      'plugins.sentry.ui.sensitiveRetained.description',
      'Messages, file names, code, tags and user details appear as Sentry sent them. Check them before you share this event.',
    ),
    !disclosure.truncated ? null : text(
      'plugins.sentry.ui.shortened.description',
      'Open the issue in Sentry to read the complete text.',
    ),
  ].filter((line): line is string => line !== null).join(' ');

  if (presentation === 'line') {
    return (
      <Stack gap="xsmall">
        <Text variant="micro" tone="secondary" value={title} />
        {description === '' ? null : <Text variant="micro" tone="neutral" value={description} />}
      </Stack>
    );
  }
  return <Banner tone="neutral" title={title} description={description} />;
}

/* --------------------------------------------------------------------- Overview */

function LiveSummary({
  summary,
  locale,
  nowMs,
  part,
  observedState,
}: Readonly<{
  summary: SentryReadStateV1<SentryIssueSummaryV1>;
  locale: string;
  nowMs: number;
  /** The story shows the status in its chapter and the rest behind its Facts line; absent, both together. */
  part?: 'status' | 'facts';
  observedState?: TriageDetailSurfaceInputV1['observation']['snapshot']['state'];
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  if (part === 'facts' && summary.kind !== 'ready') return null;
  if (summary.kind === 'loading') {
    return <LoadingState title="Reading this issue from Sentry" titleKey="plugins.sentry.ui.readingIssue" />;
  }
  if (summary.kind === 'unavailable') {
    return (
      <><Banner
        tone="warning"
        title="Showing the last observation"
        titleKey="plugins.sentry.ui.lastObservation"
        description={failureDescription(
          summary.failure,
          text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
        )}
      /><TriageSourceReadFailureDetails failures={[summary.failure]} /></>
    );
  }

  const { value } = summary;
  // Events and users are the spread's tiles; they are stated there and only there.
  const entries: readonly MetadataEntry[] = [
    ...(value.firstSeenAtMs === undefined
      ? []
      : [{
        label: text('plugins.sentry.ui.metadata.firstSeen', 'First seen'),
        value: formatTimestamp(locale, value.firstSeenAtMs, 'relative', nowMs),
      }]),
    ...(value.lastSeenAtMs === undefined
      ? []
      : [{
        label: text('plugins.sentry.ui.metadata.lastSeen', 'Last seen'),
        value: formatTimestamp(locale, value.lastSeenAtMs, 'relative', nowMs),
      }]),
  ];

  const status = (
    <Row gap="small">
      <Status
        tone={STATE_TONES[value.statePresentation]}
        label={value.nativeStateLabel ?? value.statePresentation}
      />
    </Row>
  );
  const caveat = (
    <Text
      variant="micro"
      tone="neutral"
      valueKey="plugins.sentry.ui.retainedCount.description"
      fallback="Sentry counts what it retained for this project’s window, never every occurrence."
    />
  );
  if (part === 'status') return observedState !== undefined && projectTriageDetailStateChangeV1(observedState, {
    presentation: value.statePresentation,
    ...(value.nativeStateLabel === undefined ? {} : { nativeLabel: value.nativeStateLabel }),
  }) === null ? null : status;
  if (part === 'facts') {
    return <Stack gap="small">{entries.length === 0 ? null : <Metadata entries={entries} />}{caveat}</Stack>;
  }
  return (
    <Stack gap="small">
      {status}
      {entries.length === 0
        ? null
        : <Metadata title="Sentry now" titleKey="plugins.sentry.ui.sentryNow" entries={entries} />}
      {caveat}
    </Stack>
  );
}

function tagSubtitle(tag: SentryProjectedTagV1): string | undefined {
  const top = tag.topValues[0];
  if (top === undefined) return undefined;
  return top.count === undefined ? top.value : `${top.value} · ${String(top.count)}`;
}

/**
 * The value distribution of one tag key.
 *
 * It is the only nested walk in the body, and it lives inside the Overview panel: leaving
 * Overview ends its active interval, which aborts the page and discards every value it read.
 */
function TagValuesSection({
  input,
  tagKey,
  locale,
  nowMs,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  tagKey: string;
  locale: string;
  nowMs: number;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const controller = useSentryTagValues(input, tagKey);
  const { state } = controller;

  if (state.kind === 'idle' || state.kind === 'loading') {
    return <LoadingState title={text('plugins.sentry.ui.readingTagValues', 'Reading {tag} values', { tag: tagKey })} />;
  }
  if (state.kind === 'unavailable') {
    return (
      <ErrorState
        title={text('plugins.sentry.ui.tagValuesUnavailable', '{tag} values are unavailable', { tag: tagKey })}
        description={failureDescription(
          state.failure,
          text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
        )}
        action={<TriageSourceReadFailureDetails failures={[state.failure]} />}
      />
    );
  }
  if (state.rows.length === 0 && state.omittedRowCount === 0
    && state.failure === null && state.incomplete === null && !state.canLoadMore) {
    return (
      <EmptyState
        title={text('plugins.sentry.ui.noTagValues', 'No {tag} values', { tag: tagKey })}
        description="Sentry recorded no values for this tag on this issue."
        descriptionKey="plugins.sentry.ui.noTagValues.description"
      />
    );
  }

  return (
    <Stack gap="small">
      {state.failure === null
        ? null
        : (
          <><Banner
            tone="warning"
            title="Showing the values read so far"
            titleKey="plugins.sentry.ui.partialTagValues"
            description={failureDescription(
              state.failure,
              text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
            )}
          /><TriageSourceReadFailureDetails failures={[state.failure]} /></>
        )}
      {state.rows.length > 0 && (
        <ItemGroup accessibilityLabel={text(
          'plugins.sentry.ui.tagValuesLabel',
          'Values of {tag} on this Sentry issue',
          { tag: tagKey },
        )}>
          {state.rows.map((row: SentryProjectedTagValueV1) => (
            <Item
              key={row.value}
              title={row.value}
              {...(row.count === undefined
                ? {}
                : { subtitle: text('plugins.sentry.ui.tagDistributionTotal', '{count} event(s)', { count: formatNumber(locale, row.count, 'compact') }) })}
              {...(row.lastSeenAtMs === undefined
                ? {}
                : { detail: formatTimestamp(locale, row.lastSeenAtMs, 'relative', nowMs) })}
            />
          ))}
        </ItemGroup>
      )}
      {state.omittedRowCount > 0 && (
        <Text
          variant="micro"
          tone="neutral"
          valueKey="plugins.sentry.ui.recordsNotShown"
          fallback="Entries that couldn’t be shown: {count}."
          values={{ count: state.omittedRowCount }}
        />
      )}
      <IncompleteWalkNotice incomplete={state.incomplete} />
      {state.canLoadMore
        ? (
          <Button
            title="Load more values"
            titleKey="plugins.sentry.ui.loadMoreValues"
            variant="secondary"
            busy={state.pending}
            onPress={controller.loadMore}
          />
        )
        : null}
    </Stack>
  );
}

function TagsSection({
  input,
  distribution,
  locale,
  nowMs,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  distribution: SentryReadStateV1<SentryTagDistributionV1>;
  locale: string;
  nowMs: number;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const [openKey, setOpenKey] = React.useState<string | null>(null);

  if (distribution.kind === 'loading') {
    return <LoadingState title="Reading this issue’s tags" titleKey="plugins.sentry.ui.readingTags" />;
  }
  if (distribution.kind === 'unavailable') {
    return (
      <ErrorState
        title="Tags are unavailable"
        titleKey="plugins.sentry.ui.tagsUnavailable"
        description={failureDescription(
          distribution.failure,
          text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
        )}
        action={<TriageSourceReadFailureDetails failures={[distribution.failure]} />}
      />
    );
  }
  if (distribution.value.tags.length === 0) {
    // A hidden section and an absent one are indistinguishable to a returning
    // reader, so an issue with no tags says so rather than rendering nothing.
    return (
      <EmptyState
        title="No tags on this issue"
        titleKey="plugins.sentry.ui.noTags"
        description="Sentry recorded no tag distribution for this issue."
        descriptionKey="plugins.sentry.ui.noTags.description"
      />
    );
  }

  return (
    <Stack gap="small">
      {/*
        The disclosure this plane owes its reader (`SENTRY.md` §7.3a).

        Both the row subtitle below and the drill-down that opens under it render a
        tag's VALUE, and the only gate any of them passed is `isSentryRoutableTagKey`
        — a path-segment safety test, not a classification. Keeping every customer
        key here is deliberate: the event allow-list applies to event tags and only
        there, because applying it to this distribution would delete the custom tags
        teams triage by. So the reader is told what these values are instead of being
        shown a bounded subset that looks complete, which is the same honesty rule
        `RedactionNotice` states for a Tier-B/C body.
      */}
      <Banner
        tone="neutral"
        title="These tag values are unclassified"
        titleKey="plugins.sentry.ui.tagsUnclassified"
        description="Your own Sentry SDK chooses which tags exist, so a key such as user, url or server_name can carry personal data. Every tag Sentry indexed for this issue is shown here."
        descriptionKey="plugins.sentry.ui.tagsUnclassified.description"
      />
      <Text
        variant="micro"
        tone="neutral"
        valueKey="plugins.sentry.ui.tagValues.description"
        fallback="Tag values come from the events Sentry retained. Opening one reads its distribution."
      />
      <TagDistributionBars tags={distribution.value.tags} locale={locale} />
      <ItemGroup accessibilityLabel="Tags on this Sentry issue" accessibilityLabelKey="plugins.sentry.ui.tagsLabel">
        {distribution.value.tags.map((tag) => (
          <Item
            key={tag.key}
            title={tag.name ?? tag.key}
            {...(tagSubtitle(tag) === undefined ? {} : { subtitle: tagSubtitle(tag) ?? '' })}
            {...(tag.totalValues === undefined
              ? {}
              : { detail: text('plugins.sentry.ui.tagValueCount', '{count} value(s)', { count: formatNumber(locale, tag.totalValues, 'compact') }) })}
            accessibilityRole="button"
            accessibilityExpanded={openKey === tag.key}
            selected={openKey === tag.key}
            onPress={() => {
              setOpenKey((current) => (current === tag.key ? null : tag.key));
            }}
          />
        ))}
      </ItemGroup>
      {openKey === null
        ? null
        : <TagValuesSection input={input} tagKey={openKey} locale={locale} nowMs={nowMs} />}
      {distribution.value.omittedTagCount === 0
        ? null
        : (
          <Text
            variant="micro"
            tone="neutral"
            valueKey="plugins.sentry.ui.tagsUnreadable"
            fallback="{count} tag(s) on this issue could not be read."
            values={{ count: distribution.value.omittedTagCount }}
          />
        )}
    </Stack>
  );
}

/** The observation facts the spread states as tiles, so no other Overview row repeats them. */
const SPREAD_FACT_IDS: ReadonlySet<string> = new Set(['events', 'users']);
/** The fact a reader triages an error by stays in the story; the other facts wait behind its one Facts line. */
const STORY_LEAD_FACT_IDS: ReadonlySet<string> = new Set(['level']);

function observedCount(fields: readonly SentryDetailFieldV1[], id: string): number | null {
  const field = fields.find((candidate) => candidate.id === id);
  return field?.kind === 'number' ? field.value : null;
}

/**
 * The observation owns the issue totals, including the Occurrences tab count. The
 * separate live summary supplies the release. The history chart owns its selected sample window.
 */
function useSentrySpreadTiles(
  summary: SentryReadStateV1<SentryIssueSummaryV1>,
  fields: readonly SentryDetailFieldV1[],
  locale: string,
): readonly TriageDetailSpreadTileV1[] {
  const text = usePluginTranslation();
  const live = summary.kind === 'ready' ? summary.value : null;
  const eventCount = observedCount(fields, 'events');
  const events = eventCount === null ? null : formatNumber(locale, eventCount, 'compact');
  const userCount = observedCount(fields, 'users');
  const firstRelease = live?.firstRelease?.version ?? null;
  const windowLabel = text('plugins.sentry.ui.spread.issueLifetime', 'Issue lifetime');
  return [
    ...(events === null ? [] : [{
      kind: 'count' as const, id: 'events', label: text('plugins.sentry.ui.metadata.events', 'Events'), value: events, windowLabel,
    }]),
    ...(userCount === null ? [] : [{
      kind: 'count' as const,
      id: 'users',
      label: text('plugins.sentry.ui.spread.users', 'Users affected'),
      value: formatNumber(locale, userCount, 'compact'),
      windowLabel,
    }]),
    ...(firstRelease === null ? [] : [{
      kind: 'text' as const, id: 'first-release', label: text('plugins.sentry.ui.metadata.firstSeenIn', 'First seen in'), value: firstRelease,
    }]),
  ];
}

function OverviewPanel({
  input,
  overview,
  summary,
  selectedEvent,
  locale,
  nowMs,
  onOpenStackTrace,
  story = false,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  overview: SentryDetailOverviewV1;
  summary: SentryReadStateV1<SentryIssueSummaryV1>;
  selectedEvent: SentrySelectedEventControllerV1;
  locale: string;
  nowMs: number;
  /** Absent when no tab or frame panel offers the stack trace. */
  onOpenStackTrace?: (() => void) | undefined;
  story?: boolean;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const factLabel = (field: SentryDetailFieldV1): string => {
    switch (field.id) {
      case 'issue-category': return text('plugins.sentry.ui.fact.issue-category', field.label);
      case 'issue-type': return text('plugins.sentry.ui.fact.issue-type', field.label);
      case 'level': return text('plugins.sentry.ui.fact.level', field.label);
      case 'culprit': return text('plugins.sentry.ui.fact.culprit', field.label);
      case 'unhandled': return text('plugins.sentry.ui.fact.unhandled', field.label);
      case 'project': return text('plugins.sentry.ui.fact.project', field.label);
      case 'events': return text('plugins.sentry.ui.fact.events', field.label);
      case 'users': return text('plugins.sentry.ui.fact.users', field.label);
      case 'last-seen': return text('plugins.sentry.ui.fact.last-seen', field.label);
      case 'first-seen': return text('plugins.sentry.ui.fact.first-seen', field.label);
      case 'assignee': return text('plugins.sentry.ui.fact.assignee', field.label);
      case 'priority': return text('plugins.sentry.ui.fact.priority', field.label);
      case 'last-release': return text('plugins.sentry.ui.fact.last-release', field.label);
      default: return field.label;
    }
  };
  // The tag distribution is Tier B and belongs to this panel alone, so it is read here rather
  // than at the detail root: leaving Overview discards every value it held.
  const distribution = useSentryTagDistribution(input);

  const statusFields = overview.fields.filter(
    (field): field is Extract<SentryDetailFieldV1, { kind: 'status' }> => field.kind === 'status',
  );
  // The story answers these in the panels beside it; only the standalone tabs list them.
  const pendingFields = story ? [] : overview.fields.filter((field) => field.kind === 'pending');
  const factEntries = overview.fields.flatMap((field) => {
    if (field.kind === 'pending' || field.kind === 'status' || SPREAD_FACT_IDS.has(field.id)) return [];
    const value = fieldValueText(field, locale, nowMs);
    return value === null ? [] : [{ id: field.id, entry: { label: factLabel(field), value } satisfies MetadataEntry }];
  });
  const entries: readonly MetadataEntry[] = factEntries.map(({ entry }) => entry);
  const tiles = useSentrySpreadTiles(summary, overview.fields, locale);
  const liveSummary = summary.kind === 'ready' ? summary.value : null;
  const volumeHistogram = (
    <OccurrenceVolumeHistogram
      eventTrend={liveSummary?.eventTrend}
      eventTrend14d={liveSummary?.eventTrend14d}
      locale={locale}
      nowMs={nowMs}
    />
  );
  const spread = (
    <Stack gap="small">
      <TriageDetailSpread tiles={tiles} trend={null} locale={locale} nowMs={nowMs} />
      {volumeHistogram}
    </Stack>
  );

  if (story) {
    // The story (lab c7 error): what happened leads as the exception itself, then the issue's
    // status and the fact a reader triages by; Sentry's own times, its caveat and the reference facts wait behind
    // one Facts line, so the chapter's preview never cuts a fact in half. Writes are the frame's `actions` panel.
    const lead = factEntries.filter(({ id }) => STORY_LEAD_FACT_IDS.has(id)).map(({ entry }) => entry);
    const reference = factEntries.filter(({ id }) => !STORY_LEAD_FACT_IDS.has(id)).map(({ entry }) => entry);
    return (
      <TriageDetailStory kind="error" changes={spread}>
        <SelectedOccurrenceSummary
          controller={selectedEvent}
          locale={locale}
          nowMs={nowMs}
          onOpenStackTrace={onOpenStackTrace}
          story
        />
        {overview.summary === null ? null : <Text variant="meta">{overview.summary}</Text>}
        {/* One reading state at a time (N7-S): while the occurrence reads, its line speaks for the step; the issue's own
            read then says itself as the same quiet line, never a centred loading page inside the story. */}
        {summary.kind !== 'loading' ? <LiveSummary summary={summary} locale={locale} nowMs={nowMs} part="status"
          observedState={input.observation.snapshot.state} />
          : selectedEvent.read.kind === 'idle' || selectedEvent.read.kind === 'loading' ? null
            : <Status tone="muted" pulsing label={text('plugins.sentry.ui.readingIssue', 'Reading this issue from Sentry')} />}
        {statusFields.length === 0 ? null : (
          <Row gap="small">
            {statusFields.map((field) => (
              <Status key={field.id} tone={resolveTriageRowFactStatusToneV1(field.tone)} label={`${factLabel(field)}: ${presentTriageStatusWordV1(field.value, text)}`} />
            ))}
          </Row>
        )}
        {lead.length === 0 ? null : <Metadata entries={lead} />}
        <CountedDisclosureItem testID="sentry-facts" title={text('plugins.sentry.ui.facts', 'Facts')}
          {...(reference.length === 0 ? {} : { count: reference.length })}>
          <Stack gap="small">
            <LiveSummary summary={summary} locale={locale} nowMs={nowMs} part="facts" />
            {reference.length === 0 ? null : <Metadata entries={reference} />}
            {!overview.projectionTruncated ? null : (
              <Banner
                tone="neutral"
                title="Some details were shortened"
                titleKey="plugins.sentry.ui.shortened"
                description="Open the issue in Sentry to read the complete text."
                descriptionKey="plugins.sentry.ui.shortened.description"
              />
            )}
          </Stack>
        </CountedDisclosureItem>
        <TagsSection input={input} distribution={distribution} locale={locale} nowMs={nowMs} />
      </TriageDetailStory>
    );
  }

  return (
      <TriageDetailStory kind={story ? 'error' : undefined} changes={story ? spread : undefined}>
        {overview.summary === null ? null : <Text variant="meta">{overview.summary}</Text>}
        <LiveSummary summary={summary} locale={locale} nowMs={nowMs} />
        {story ? null : spread}
        {statusFields.length === 0 ? null : (
          <Row gap="small">
            {statusFields.map((field) => (
              <Status key={field.id} tone={resolveTriageRowFactStatusToneV1(field.tone)} label={`${factLabel(field)}: ${presentTriageStatusWordV1(field.value, text)}`} />
            ))}
          </Row>
        )}
        {/* In a Triage panel the writes are the frame's `actions` panel, beside the header's own actions. */}
        {story ? null : <SentryIssueWrites input={input} summary={summary.kind === 'ready' ? summary.value : undefined} />}
        {entries.length > 0
          ? <Metadata title="Facts" titleKey="plugins.sentry.ui.facts" entries={entries} />
          : story ? null : (
            <EmptyState
              title="No projected facts"
              titleKey="plugins.sentry.ui.noFacts"
              description="This observation carried no displayable facts."
              descriptionKey="plugins.sentry.ui.noFacts.description"
            />
          )}
        {pendingFields.length === 0 ? null : (
          <Stack gap="small">
            <Text
              variant="micro"
              tone="neutral"
              valueKey="plugins.sentry.ui.detailOnly"
              fallback="Read only in this detail body:"
            />
            <Row gap="small">
              {pendingFields.map((field) => <Badge key={field.id} value={factLabel(field)} />)}
            </Row>
          </Stack>
        )}
        {!overview.projectionTruncated ? null : (
          <Banner
            tone="neutral"
            title="Some details were shortened"
            titleKey="plugins.sentry.ui.shortened"
            description="Open the issue in Sentry to read the complete text."
            descriptionKey="plugins.sentry.ui.shortened.description"
          />
        )}
        <Divider />
        <SelectedOccurrenceSummary
          controller={selectedEvent}
          locale={locale}
          nowMs={nowMs}
          onOpenStackTrace={onOpenStackTrace}
        />
        <Divider />
        <TagsSection input={input} distribution={distribution} locale={locale} nowMs={nowMs} />
        {story ? null : <Divider />}
        {story ? null : <Metadata
          title="Observation"
          titleKey="plugins.sentry.ui.observation"
          entries={[
            {
              label: text('plugins.sentry.ui.metadata.observed', 'Observed'),
              value: formatTimestamp(locale, overview.observedAtMs, 'relative', nowMs),
            },
            ...(overview.sourceUpdatedAtMs === null
              ? []
              : [{
                label: text('plugins.sentry.ui.metadata.lastChanged', 'Sentry last changed'),
                value: formatTimestamp(locale, overview.sourceUpdatedAtMs, 'relative', nowMs),
              }]),
          ]}
        />}
      </TriageDetailStory>
  );
}

/**
 * The person's native issue writes. Resolve and Archive forever are the source's own Actions,
 * mounted as host controls, offered only where they would change the issue's state. Assignment
 * consumes the same group's hold and settlement, with project-owned named choices.
 */
function SentryIssueWrites({ input, summary }: Readonly<{ input: TriageDetailSurfaceInputV1; summary: SentryIssueSummaryV1 | undefined }>): React.ReactElement {
  const request = useTriageDetailRequest(input);
  const presentation = summary?.statePresentation ?? input.observation.snapshot.state.presentation;
  const writes = React.useMemo((): readonly TriageSourceWriteV1[] => {
    const target = SentryIssueWriteInputV1Schema.safeParse({ v: 1, ...request });
    const writeInput = target.success ? target.data : null;
    const resolve: TriageSourceWriteV1 = {
      id: 'resolve', action: { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_ACTION_IDS.resolve }, input: writeInput,
      title: 'Resolve', titleKey: 'plugins.sentry.ui.write.resolve', variant: 'secondary',
      appliedTitle: 'Resolved in Sentry', appliedTitleKey: 'plugins.sentry.ui.write.resolved',
    };
    const archive: TriageSourceWriteV1 = {
      id: 'archive', action: { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_ACTION_IDS.archive }, input: writeInput,
      title: 'Archive', titleKey: 'plugins.sentry.ui.write.archive', variant: 'secondary',
      appliedTitle: 'Archived forever in Sentry', appliedTitleKey: 'plugins.sentry.ui.write.archived',
    };
    return presentation === 'active' ? [resolve, archive] : presentation === 'suppressed' ? [resolve] : [];
  }, [presentation, request]);
  const webUrl = input.observation.locator.webUrl;
  return <TriageSourceWrites key={input.observation.observedAtMs} writes={writes} sourceName="Sentry"
    {...(webUrl === undefined ? {} : { sourceUrl: webUrl })}>
      {({ held, settle }) => <SentryIssueAssignment input={input} current={summary?.assignee} held={held} settle={settle} />}
    </TriageSourceWrites>;
}

/* ----------------------------------------------------------------- Occurrences */

/**
 * The sentence a walk owes its reader when it stopped without finishing.
 *
 * Sentry advertises its next page in a `Link` header. When that header is absent,
 * carries a cursor this build will not follow, or names a position this walk has
 * already requested, the walk ends WITHOUT reaching the end of the collection —
 * and saying nothing would present a truncated list as a complete one.
 *
 * `continuationUnavailable` is this side's own serialization failure rather
 * than provider cursor evidence. The generic stopped-short sentence is still
 * accurate for it and avoids inventing a provider fault or a size ceiling.
 */
function incompleteDescription(
  incomplete: SentryDetailIncompleteReasonV1 | null,
): Readonly<{ key: string; fallback: string }> | null {
  if (incomplete === null) return null;
  return {
    key: 'plugins.sentry.ui.walkStoppedShort',
    fallback: 'Sentry offered the next page in a form this build will not follow, so this'
      + ' list stops here.',
  };
}


/** Renders the stopped-short sentence, and nothing at all when the walk finished. */
function IncompleteWalkNotice({
  incomplete,
}: Readonly<{ incomplete: SentryDetailIncompleteReasonV1 | null }>): React.ReactElement | null {
  const text = usePluginTranslation();
  const description = incompleteDescription(incomplete);
  if (description === null) return null;
  return (
    <Text variant="micro" tone="neutral">
      {text(description.key, description.fallback)}
    </Text>
  );
}

/** The one sentence this list owes its reader, every time it is shown. */
const RETENTION_DISCLOSURE_KEY = 'plugins.sentry.ui.retentionDisclosure';
const RETENTION_DISCLOSURE
  = 'These are the events Sentry retained in the queried window, not every occurrence.';

function OccurrencesFooter({
  controller,
}: Readonly<{
  controller: SentryPagedControllerV1<SentryProjectedEventRowV1>;
}>): React.ReactElement {
  const { state } = controller;
  const text = usePluginTranslation();
  const commands = React.useMemo<readonly TriageSourcePanelCommandV1[]>(() =>
    state.canLoadMore && !state.pending ? [{ title: text('plugins.sentry.ui.loadMoreEvents', 'Load more retained events'),
      operation: { kind: 'loadMoreSourceItems', list: 'occurrences' } }] : [], [state.canLoadMore, state.pending, text]);
  const loadMore = useTriageSourcePanelIntentV1({ kind: 'loadMoreSourceItems', list: 'occurrences' }, async (operation, signal) => {
    if (operation.kind !== 'loadMoreSourceItems' || signal.aborted || !state.canLoadMore || state.pending) return { status: 'unavailable' };
    controller.loadMore();
    return { status: 'applied' };
  }, commands);
  return (
    <Stack gap="small">
      {state.omittedRowCount === 0 ? null : (
        <Text
          variant="micro"
          tone="neutral"
          valueKey="plugins.sentry.ui.recordsNotShown"
          fallback="Entries that couldn’t be shown: {count}."
          values={{ count: state.omittedRowCount }}
        />
      )}
      <IncompleteWalkNotice incomplete={state.incomplete} />
      {state.canLoadMore
        ? (
          <Button
            title="Load more retained events"
            titleKey="plugins.sentry.ui.loadMoreEvents"
            variant="secondary"
            busy={state.pending}
            onPress={() => { void loadMore({ kind: 'loadMoreSourceItems', list: 'occurrences' }); }}
          />
        )
        : null}
    </Stack>
  );
}

/**
 * The detail of the one occurrence a reader activated.
 *
 * It renders the detail-root controller's projection and starts no read of its own. The
 * event's own tags are that event's facts and are never merged into the issue-level
 * distribution Overview shows; the user fields stay behind an explicit reveal, which
 * changes only this local boolean and never rereads anything.
 *
 * Leaving the panel clears the reveal. Occurrences declares `retain`, so its subtree
 * survives a tab leave — which is exactly why the disclosure booleans must be reset
 * against the panel's own active interval rather than left to an unmount that will not
 * happen (`SENTRY.md` §7.2b).
 */
function ActivatedOccurrenceDetail({
  input,
  controller,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  controller: SentrySelectedEventControllerV1;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const disclosure = useTriageEvidenceDisclosure();
  const [revealUser, setRevealUser] = React.useState(false);
  const { active } = useTabPanelActivity();
  const { read, selected } = controller;

  React.useEffect(() => {
    if (!active) setRevealUser(false);
  }, [active]);
  React.useEffect(() => {
    setRevealUser(false);
  }, [selected]);

  const revealCommands = React.useMemo<readonly TriageSourcePanelCommandV1[]>(() =>
    selected.kind !== 'event' || read.kind !== 'success' || read.projection.user === null ? [] : [{
      title: revealUser ? text('plugins.sentry.ui.hideUserDetails', 'Hide event user details')
        : text('plugins.sentry.ui.showUserDetails', 'Show event user details'),
      operation: { kind: 'revealSourceUser', occurrenceId: read.projection.eventId, revealed: !revealUser },
    }], [read, revealUser, selected, text]);
  const reveal = useTriageSourcePanelIntentV1('revealSourceUser', async (operation, signal) => {
    if (operation.kind !== 'revealSourceUser' || signal.aborted || selected.kind !== 'event'
      || read.kind !== 'success' || read.projection.eventId !== operation.occurrenceId
      || read.projection.user === null) return { status: 'unavailable' };
    setRevealUser(operation.revealed);
    return { status: 'applied' };
  }, revealCommands);

  if (!active || selected.kind !== 'event') return null;
  if (read.kind === 'idle' || read.kind === 'loading') {
    return <LoadingState title="Reading this occurrence" titleKey="plugins.sentry.ui.readingSelectedOccurrence" />;
  }
  if (read.kind === 'error') {
    return (
      <ErrorState
        title="This occurrence could not be read"
        titleKey="plugins.sentry.ui.occurrenceUnavailable"
        description={failureDescription(
          read.failure,
          text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
        )}
        action={<TriageSourceReadFailureDetails failures={[read.failure]} />}
      />
    );
  }

  const { projection } = read;
  const user = projection.user;
  const userEntries: readonly MetadataEntry[] = user === null
    ? []
    : [
      ...(user.id === null ? [] : [{ label: text('plugins.sentry.ui.metadata.id', 'Id'), value: user.id }]),
      ...(user.name === null ? [] : [{ label: text('plugins.sentry.ui.metadata.name', 'Name'), value: user.name }]),
      ...(user.username === null ? [] : [{ label: text('plugins.sentry.ui.metadata.username', 'Username'), value: user.username }]),
      ...(user.email === null ? [] : [{ label: text('plugins.sentry.ui.metadata.email', 'Email'), value: user.email }]),
      ...(user.ipAddress === null ? [] : [{ label: text('plugins.sentry.ui.metadata.ipAddress', 'IP address'), value: user.ipAddress }]),
    ];

  return (
    <Stack gap="small">
      <Divider />
      {projection.title === ''
        ? <Text variant="label" valueKey="plugins.sentry.ui.selectedOccurrence" fallback="Selected occurrence" />
        : <Text variant="label" value={projection.title} />}
      <SelectedEventRefreshNotice read={read} />
      <RedactionNotice projection={projection} />
      <SelectedOccurrenceEvidenceAction
        key={projection.eventId}
        input={input}
        projection={projection}
        disclosure={disclosure}
      />
      {projection.tags.length === 0
        ? null
        : (
          <Metadata
            title="This event’s tags"
            titleKey="plugins.sentry.ui.eventTags"
            entries={projection.tags.map((tag) => ({ label: tag.key, value: tag.value }))}
          />
        )}
      {userEntries.length === 0
        ? null
        : (
          <Stack gap="small">
            <Button
              title={revealUser
                ? text('plugins.sentry.ui.hideUserDetails', 'Hide event user details')
                : text('plugins.sentry.ui.showUserDetails', 'Show event user details')}
              variant="secondary"
              onPress={() => {
                void reveal({ kind: 'revealSourceUser', occurrenceId: projection.eventId, revealed: !revealUser });
              }}
            />
            {revealUser ? <Metadata title="Event user" titleKey="plugins.sentry.ui.eventUser" entries={userEntries} /> : null}
          </Stack>
        )}
      <Divider />
    </Stack>
  );
}

/**
 * Named Action approval precedes candidate issuance. This source describes the
 * selected evidence; Triage still owns the one bound Composer transaction.
 */
function SelectedOccurrenceEvidenceAction({
  input,
  projection,
  disclosure,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  projection: SentryEventProjectionV1;
  disclosure: ReturnType<typeof useTriageEvidenceDisclosure>;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const [busy, setBusy] = React.useState(false);
  const action = text(
    'plugins.sentry.ui.addSelectedOccurrence',
    'Add selected occurrence to message',
  );
  const commands = React.useMemo<readonly TriageSourcePanelCommandV1[]>(() => !disclosure.available ? []
    : [{ title: action, operation: { kind: 'insertSelectedEvidence', occurrenceId: projection.eventId } }],
  [action, disclosure.available, projection.eventId]);
  const insert = useTriageSourcePanelIntentV1('insertSelectedEvidence', async (operation, signal) => {
    if (operation.kind !== 'insertSelectedEvidence' || operation.occurrenceId !== projection.eventId
      || !disclosure.available || signal.aborted) return { status: 'unavailable' };
    return triageEvidenceDisclosureActionResultV1(await disclosure.disclose(async (disclosureSignal) => {
      if (signal.aborted || disclosureSignal.aborted) return null;
      return createSentryEvidenceCandidate({
        instance: input.instance,
        localRef: {
          kindId: input.observation.entryRef.kindId,
          collisionScope: input.observation.entryRef.collisionScope,
          entryId: input.observation.entryRef.entryId,
        },
        selected: projection,
      });
    }, { signal }));
  }, commands);

  if (!disclosure.available) return null;
  // What "Add" actually forwards, counted from the projection on screen. The
  // selecting panel shows the occurrence's title and tags, while dispatch also
  // sends its frames, source context lines and breadcrumbs. Keep the exact
  // counts and exclusions visible alongside Add, while the named Action owns
  // the shared approval decision (`SENTRY.md` §8.4).
  const evidence = summarizeSentryEvidenceDisclosure(projection);
  const description = [
    text(
      'plugins.sentry.ui.evidence.includes',
      'Sends this occurrence: {frames} stack frame(s), {contextLines} source context'
        + ' line(s), {breadcrumbs} breadcrumb(s), {tags} tag(s), and its title, location,'
        + ' culprit and platform.',
      {
        frames: evidence.frames,
        contextLines: evidence.contextLines,
        breadcrumbs: evidence.breadcrumbs,
        tags: evidence.tags,
      },
    ),
    text(
      'plugins.sentry.ui.evidence.excludes',
      'Never sent: frame local variables, event user fields, request headers, cookies'
        + ' and bodies, {scrubbed} value(s) Sentry already scrubbed and {withheld} value(s)'
        + ' Happier withheld.',
      { scrubbed: evidence.providerScrubbed, withheld: evidence.pluginWithheld },
    ),
  ].join('\n\n');

  return (
    <Stack gap="small">
      <Text variant="micro" value={description} />
      <Button
        title={action}
        variant="secondary"
        busy={busy}
        onPress={async () => {
          setBusy(true);
          try {
            await insert({ kind: 'insertSelectedEvidence', occurrenceId: projection.eventId });
          } finally {
            setBusy(false);
          }
        }}
      />
    </Stack>
  );
}

function OccurrencesPanel({
  input,
  locale,
  nowMs,
  selectedEvent,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  locale: string;
  nowMs: number;
  selectedEvent: SentrySelectedEventControllerV1;
}>): React.ReactElement {
  const text = usePluginTranslation();
  // The reader's own ordering choice (`SENTRY.md` §7.4). It lives in the panel
  // because it is a way of looking at this list, not a fact about the issue —
  // and stays with the settled pages it ordered until the detail retires.
  const [spread, setSpread] = React.useState(false);
  const controller = useSentryOccurrences(input, spread);
  const { state } = controller;

  const orderCommands = React.useMemo<readonly TriageSourcePanelCommandV1[]>(() => [{
    title: spread ? text('plugins.sentry.ui.hideSpread', 'Show Sentry’s own order')
      : text('plugins.sentry.ui.showSpread', 'Show a spread of events'),
    operation: { kind: 'setSourceOrdering', order: spread ? 'provider' : 'spread' },
  }], [spread, text]);
  const order = useTriageSourcePanelIntentV1('setSourceOrdering', async (operation, signal) => {
    if (operation.kind !== 'setSourceOrdering' || signal.aborted) return { status: 'unavailable' };
    setSpread(operation.order === 'spread');
    return { status: 'applied' };
  }, orderCommands);
  const selectionCommands = React.useMemo<readonly TriageSourcePanelCommandV1[]>(() =>
    state.kind !== 'ready' ? [] : state.rows.map((row) => ({ title: row.headline,
      operation: { kind: 'selectSourceOccurrence', occurrenceId: row.eventId } })), [state]);
  const select = useTriageSourcePanelIntentV1('selectSourceOccurrence', async (operation, signal) => {
    if (operation.kind !== 'selectSourceOccurrence' || signal.aborted || state.kind !== 'ready'
      || !state.rows.some((row) => row.eventId === operation.occurrenceId)) return { status: 'unavailable' };
    selectedEvent.select({ kind: 'event', eventId: operation.occurrenceId });
    selectedEvent.demand();
    return { status: 'applied' };
  }, selectionCommands);

  const spreadControl = (
    <Stack gap="small">
      <Button
        title={spread
          ? text('plugins.sentry.ui.hideSpread', 'Show Sentry’s own order')
          : text('plugins.sentry.ui.showSpread', 'Show a spread of events')}
        variant="plain"
        onPress={() => {
          void order({ kind: 'setSourceOrdering', order: spread ? 'provider' : 'spread' });
        }}
      />
      {spread
        ? (
          <Text
            variant="micro"
            tone="neutral"
            valueKey="plugins.sentry.ui.spread.description"
            fallback={'A spread is a pseudo-random deterministic ordering of the same retained'
              + ' events, not a statistical sample.'}
          />
        )
        : null}
    </Stack>
  );

  if (state.kind === 'idle' || state.kind === 'loading') {
    // The control outlives the read it starts. Changing the ordering re-reads
    // the first page, and a control that disappeared while that page loaded
    // would move out from under the reader's own pointer every time they used
    // it.
    return (
      <Stack gap="small">
        {spreadControl}
        <LoadingState title="Reading retained events" titleKey="plugins.sentry.ui.readingEvents" />
      </Stack>
    );
  }
  if (state.kind === 'unavailable') {
    // The control stays reachable: a read that failed under the spread is
    // exactly when a reader needs to go back to the ordinary order.
    return (
      <Stack gap="small">
        <ErrorState
          title="Retained events are unavailable"
          titleKey="plugins.sentry.ui.eventsUnavailable"
          description={failureDescription(
            state.failure,
            text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
          )}
          action={<TriageSourceReadFailureDetails failures={[state.failure]} />}
        />
        {spreadControl}
      </Stack>
    );
  }

  return (
    <List
      accessibilityLabel="Events Sentry retained for this issue"
      accessibilityLabelKey="plugins.sentry.ui.eventsLabel"
      items={state.rows}
      keyForItem={(row) => row.eventId}
      header={(
        <Stack gap="small">
          <Text
            variant="micro"
            tone="neutral"
            valueKey={RETENTION_DISCLOSURE_KEY}
            fallback={RETENTION_DISCLOSURE}
          />
          {spreadControl}
          {state.failure === null
            ? null
            : (
              <><Banner
                tone="warning"
                title="Showing the events read so far"
                titleKey="plugins.sentry.ui.partialEvents"
                description={failureDescription(
                  state.failure,
                  text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
                )}
              /><TriageSourceReadFailureDetails failures={[state.failure]} /></>
            )}
          <ActivatedOccurrenceDetail input={input} controller={selectedEvent} />
        </Stack>
      )}
      empty={(
        <EmptyState
          title="No retained events"
          titleKey="plugins.sentry.ui.noEvents"
          description={RETENTION_DISCLOSURE}
          descriptionKey={RETENTION_DISCLOSURE_KEY}
        />
      )}
      footer={<OccurrencesFooter controller={controller} />}
      renderItem={(row) => (
        <Item
          title={row.headline}
          {...(row.location === undefined ? {} : { subtitle: row.location })}
          {...(row.atMs === undefined
            ? {}
            : { detail: formatTimestamp(locale, row.atMs, 'relative', nowMs) })}
          accessibilityRole="button"
          selected={selectedEvent.selected.kind === 'event'
            && selectedEvent.selected.eventId === row.eventId}
          onPress={() => {
            // Activation is the ONLY writer of the shared selection. Refresh, tab
            // switch and scroll never move it, and the event body is read because
            // this row was chosen rather than because the list rendered.
            void select({ kind: 'selectSourceOccurrence', occurrenceId: row.eventId });
          }}
        />
      )}
    />
  );
}

/* ------------------------------------------------------------------ Stack Trace */

type SentryTraceListRowV1 =
  | Readonly<{ key: string; kind: 'frame'; frame: SentryFrameV1 }>
  | Readonly<{
      key: string;
      kind: 'breadcrumb';
      title: string;
      level: string | null;
      timestampMs: number | null;
    }>;

/**
 * The full trace of the one selected occurrence.
 *
 * It shares the detail-root controller's selected projection with Overview. A direct
 * frame entry demands that same projection; a settled read failure remains visible.
 */
function StackTracePanel({
  controller,
  locale,
  nowMs,
}: Readonly<{
  controller: SentrySelectedEventControllerV1;
  locale: string;
  nowMs: number;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const [showSystemFrames, setShowSystemFrames] = React.useState(false);
  const [expandedFrames, setExpandedFrames] = React.useState<ReadonlySet<string>>(() => new Set());
  const { active } = useTabPanelActivity();
  const { demand, read } = controller;
  const readKind = read.kind;
  React.useEffect(() => {
    if (active && readKind === 'idle') demand();
  }, [active, demand, readKind]);
  React.useEffect(() => {
    setExpandedFrames(new Set());
  }, [controller.selected]);

  if (read.kind === 'idle' || read.kind === 'loading') {
    return <LoadingState title="Reading this occurrence" titleKey="plugins.sentry.ui.readingSelectedOccurrence" />;
  }
  if (read.kind === 'error') {
    return (
      <ErrorState
        title="This occurrence could not be read"
        titleKey="plugins.sentry.ui.occurrenceUnavailable"
        description={failureDescription(
          read.failure,
          text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
        )}
        action={<TriageSourceReadFailureDetails failures={[read.failure]} />}
      />
    );
  }

  const { projection } = read;
  const traceSections = projection.sections.filter(
    (section) => section.kind === 'exception' || section.kind === 'stacktrace',
  );
  const breadcrumbs = projection.sections.filter((section) => section.kind === 'breadcrumbs');
  const messages = projection.sections.filter((section) => section.kind === 'message');
  const when = projection.dateCreatedMs === null
    ? null
    : formatTimestamp(locale, projection.dateCreatedMs, 'absolute', nowMs);
  const traceListSections = [
    ...traceSections.map((section, sectionIndex) => ({
      key: `${section.kind}:${String(sectionIndex)}`,
      title: section.kind === 'exception'
        ? `${section.type}: ${section.value}`
        : text('plugins.sentry.ui.tab.stackTrace', 'Stack Trace'),
      data: section.frames.flatMap((frame, frameIndex): readonly SentryTraceListRowV1[] => (
        !showSystemFrames && !frame.inApp
          ? []
          : [{
              // Section identity is part of the row key because List's one
              // flattened navigation/window owner requires collection-wide keys.
              key: `${section.kind}:${String(sectionIndex)}:${String(frameIndex)}:${frame.filename ?? ''}:${String(frame.lineNo ?? 0)}`,
              kind: 'frame',
              frame,
            }]
      )),
    })),
    ...breadcrumbs.map((section, sectionIndex) => ({
      key: `breadcrumbs:${String(sectionIndex)}`,
      title: text('plugins.sentry.ui.breadcrumbs', 'Breadcrumbs'),
      data: section.kind !== 'breadcrumbs'
        ? []
        : section.entries.map((crumb, crumbIndex): SentryTraceListRowV1 => ({
            key: `breadcrumbs:${String(sectionIndex)}:${String(crumbIndex)}:${crumb.category ?? ''}`,
            kind: 'breadcrumb',
            title: crumb.message ?? crumb.category
              ?? text('plugins.sentry.ui.breadcrumbs', 'Breadcrumbs'),
            level: crumb.level,
            timestampMs: crumb.timestampMs,
          })),
    })),
  ];
  const displayedFrameCount = traceSections.reduce(
    (count, section) => count + section.frames.filter(
      (frame) => showSystemFrames || frame.inApp,
    ).length,
    0,
  );

  return (
    // The trace reads as the tab's own text, so its notices, headings and frames stand on the title's edge.
    <HappierBodyEdgeContext.Provider value>
    <List
      accessibilityLabel="Stack Trace"
      accessibilityLabelKey="plugins.sentry.ui.tab.stackTrace"
      sections={traceListSections}
      keyForItem={(row) => row.key}
      header={(
        <Stack gap="large">
          <Text
            variant="micro"
            tone="neutral"
            valueKey={when === null
              ? 'plugins.sentry.ui.selectionIdentity'
              : 'plugins.sentry.ui.selectionIdentityRecorded'}
            fallback={when === null
              ? 'This is {selection}.'
              : 'This is {selection}, recorded {when}.'}
          values={{ selection: selectionLabel(controller, text), when: when ?? '' }}
          />
          <SelectedEventRefreshNotice read={read} />
          <RedactionNotice projection={projection} />
          <Row gap="small">
            <Button
              title={showSystemFrames
                ? text('plugins.sentry.ui.hideSystemFrames', 'Hide system frames')
                : text('plugins.sentry.ui.showSystemFrames', 'Show system frames')}
              variant="secondary"
              onPress={() => {
                setShowSystemFrames((current) => !current);
              }}
            />
          </Row>
          {displayedFrameCount === 0
            ? (
              <EmptyState
                title="No application frames"
                titleKey="plugins.sentry.ui.noApplicationFrames"
                description="Every frame in this section came from outside your own code."
                descriptionKey="plugins.sentry.ui.noApplicationFrames.description"
              />
            )
            : null}
        </Stack>
      )}
      renderItem={(row) => {
        if (row.kind !== 'frame') {
          return (
            <Item
              title={row.title}
              {...(row.level === null ? {} : { subtitle: row.level })}
              {...(row.timestampMs === null
                ? {}
                : { detail: formatTimestamp(locale, row.timestampMs, 'relative', nowMs) })}
            />
          );
        }
        const hasContext = row.frame.inApp
          && row.frame.context !== undefined
          && row.frame.context.length > 0;
        const expanded = hasContext && expandedFrames.has(row.key);
        if (!hasContext) {
          return (
            <Item
              title={frameLabel(row.frame, text)}
              {...(row.frame.contextLine === null ? {} : { subtitle: row.frame.contextLine })}
              {...(row.frame.inApp ? {} : { detail: text('plugins.sentry.ui.systemFrame', 'system') })}
            />
          );
        }
        return (
          <Stack gap="xsmall">
            <Item
              title={frameLabel(row.frame, text)}
              {...(row.frame.contextLine === null ? {} : { subtitle: row.frame.contextLine })}
              detail={expanded
                ? text('plugins.sentry.ui.hideFrameContext', 'Hide code')
                : text('plugins.sentry.ui.showFrameContext', 'Show code')}
              accessibilityRole="button"
              accessibilityExpanded={expanded}
              onPress={() => {
                setExpandedFrames((current) => {
                  const next = new Set(current);
                  if (next.has(row.key)) next.delete(row.key);
                  else next.add(row.key);
                  return next;
                });
              }}
            />
            {expanded ? <FrameContextSnippet frame={row.frame} /> : null}
          </Stack>
        );
      }}
      footer={(
        <Stack gap="large">
          {projection.omitted.frames === 0
            ? null
            : (
              <Text
                variant="micro"
                tone="neutral"
                valueKey="plugins.sentry.ui.framesOmitted"
                fallback="{count} outer frame(s) are not shown. The frames nearest the failure are kept."
                values={{ count: projection.omitted.frames }}
              />
            )}
          {messages.map((section, index) => (
            section.kind !== 'message'
              ? null
              : <Text key={`message:${String(index)}`} variant="meta">{section.formatted}</Text>
          ))}
        </Stack>
      )}
    />
    </HappierBodyEdgeContext.Provider>
  );
}

/* ---------------------------------------------------------- Release association */

function ReleasePanel({
  summary,
  locale,
  nowMs,
}: Readonly<{
  summary: SentryReadStateV1<SentryIssueSummaryV1>;
  locale: string;
  nowMs: number;
}>): React.ReactElement {
  const text = usePluginTranslation();
  if (summary.kind === 'loading') {
    return <LoadingState title="Reading this issue from Sentry" titleKey="plugins.sentry.ui.readingIssue" />;
  }
  if (summary.kind === 'unavailable') {
    return (
      <ErrorState
        title="Sentry could not complete this read."
        titleKey="plugins.sentry.ui.readFailed"
        action={<TriageSourceReadFailureDetails failures={[summary.failure]} />}
      />
    );
  }
  const { firstRelease, lastRelease } = summary.value;
  if (firstRelease === undefined && lastRelease === undefined) {
    return <EmptyState title="No projected facts" titleKey="plugins.sentry.ui.noFacts" />;
  }

  const rows = [
    ...(firstRelease === undefined
      ? []
      : [{ label: text('plugins.sentry.ui.metadata.firstSeenIn', 'First seen in'), release: firstRelease }]),
    ...(lastRelease === undefined
      ? []
      : [{ label: text('plugins.sentry.ui.metadata.lastSeenIn', 'Last seen in'), release: lastRelease }]),
  ];

  return (
    <ScrollArea>
      <Stack gap="large">
        <Text
          variant="micro"
          tone="neutral"
          valueKey="plugins.sentry.ui.releaseEvidence.description"
          fallback="Sentry states these releases on the issue itself; nothing here is inferred from a deploy history."
        />
        <ItemGroup accessibilityLabel="Releases this Sentry issue is associated with" accessibilityLabelKey="plugins.sentry.ui.releasesLabel">
          {rows.map((row) => {
            // Either date may be absent from the untyped field; a release with
            // neither keeps its version and loses only its date.
            const atMs = row.release.dateReleasedAtMs ?? row.release.dateCreatedAtMs ?? null;
            return (
              <Item
                key={row.label}
                title={row.release.version}
                subtitle={row.label}
                {...(atMs === null
                  ? {}
                  : { detail: formatTimestamp(locale, atMs, 'absolute', nowMs) })}
              />
            );
          })}
        </ItemGroup>
      </Stack>
    </ScrollArea>
  );
}

/* -------------------------------------------------------------------- Activity */

type SentryActivityHistoryItemV1 = Extract<SentryActivityHistoryV1, { status: 'available' }>['items'][number];

/**
 * Sentry's own activity words that name what kind of change a record is. A word this
 * build has not met stays an ordinary event and keeps Sentry's spelling as its sentence.
 */
const SENTRY_ACTIVITY_KIND: Readonly<Record<string, Readonly<{ kind: TriageActivityKindV1; tone?: TextTone }>>> =
  Object.freeze({
    note: { kind: 'comment' },
    set_resolved: { kind: 'state', tone: 'secondary' },
    set_resolved_in_release: { kind: 'state', tone: 'secondary' },
    set_resolved_by_age: { kind: 'state', tone: 'secondary' },
    set_resolved_in_commit: { kind: 'state', tone: 'secondary' },
    set_resolved_in_pull_request: { kind: 'state', tone: 'secondary' },
    set_unresolved: { kind: 'state' },
    set_ignored: { kind: 'state' },
    set_regression: { kind: 'escalation', tone: 'danger' },
    set_escalating: { kind: 'escalation', tone: 'danger' },
    first_seen: { kind: 'escalation', tone: 'danger' },
    assigned: { kind: 'assignment' },
    unassigned: { kind: 'assignment' },
  });

function sentryActivityEvent(item: SentryActivityHistoryItemV1, text: ReturnType<typeof usePluginTranslation>): TriageActivityEventV1 {
  const known = SENTRY_ACTIVITY_KIND[item.type];
  return {
    id: item.id,
    atMs: item.atMs ?? null,
    kind: known?.kind ?? 'other',
    ...(known?.tone === undefined ? {} : { tone: known.tone }),
    ...(item.actor === undefined ? {} : { actor: item.actor }),
    // Human words for what happened ("First seen", "Started escalating"); an unmet type is humanized, never raw.
    summary: known === undefined ? humanizeSentryActivityType(item.type)
      : text(`plugins.sentry.ui.activity.event.${item.type}`, humanizeSentryActivityType(item.type)),
  };
}

/** `set_resolved_in_release` → "Resolved in release": Sentry's own word, said as a sentence. */
function humanizeSentryActivityType(type: string): string {
  const words = type.replace(/^set_/u, '').replace(/_/gu, ' ').trim();
  return words === '' ? type : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

function ActivityBody({
  history,
  locale,
  nowMs,
}: Readonly<{
  history: SentryActivityHistoryV1;
  locale: string;
  nowMs: number;
}>): React.ReactElement {
  const text = usePluginTranslation();
  if (history.status === 'unavailable') {
    // A malformed `activity` field is not an issue with no history, and the two
    // must never render the same.
    return (
      <ErrorState
        title="Activity could not be read"
        titleKey="plugins.sentry.ui.activityUnreadable"
        description="Sentry returned an activity history this build does not understand."
        descriptionKey="plugins.sentry.ui.activityUnreadable.description"
      />
    );
  }

  return (
    <TriageActivityTimeline
      accessibilityLabel="Recorded activity for this Sentry issue"
      accessibilityLabelKey="plugins.sentry.ui.activityLabel"
      events={history.items.map((item) => sentryActivityEvent(item, text))}
      locale={locale}
      nowMs={nowMs}
      empty={(
        <EmptyState
          title="No recorded activity"
          titleKey="plugins.sentry.ui.noActivity"
          description="Sentry has recorded no changes to this issue."
          descriptionKey="plugins.sentry.ui.noActivity.description"
        />
      )}
      footer={(
        <Stack gap="small">
          {history.malformedItemCount + history.omittedItemCount === 0
            ? null
            : (
              <Text
                variant="micro"
                tone="neutral"
                valueKey="plugins.sentry.ui.recordsNotShown"
                fallback="Entries that couldn’t be shown: {count}."
                values={{ count: history.malformedItemCount + history.omittedItemCount }}
              />
            )}
        </Stack>
      )}
    />
  );
}

function ActivityPanel({
  input,
  locale,
  nowMs,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  locale: string;
  nowMs: number;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const history = useSentryActivityHistory(input);

  if (history.kind === 'loading') {
    return <LoadingState title="Reading this issue’s activity" titleKey="plugins.sentry.ui.readingActivity" />;
  }
  if (history.kind === 'unavailable') {
    return (
      <ErrorState
        title="Activity is unavailable"
        titleKey="plugins.sentry.ui.activityUnavailable"
        description={failureDescription(
          history.failure,
          text('plugins.sentry.ui.readFailed', 'Sentry could not complete this read.'), text,
        )}
        action={<TriageSourceReadFailureDetails failures={[history.failure]} />}
      />
    );
  }
  return <ActivityBody history={history.value} locale={locale} nowMs={nowMs} />;
}

/* ------------------------------------------------------------------ detail body */

function SentryDetailBody({
  input,
  signal,
}: Readonly<{ input: TriageDetailSurfaceInputV1; signal: AbortSignal }>): React.ReactElement {
  const { locale } = useSurfaceContext();
  const text = usePluginTranslation();
  const [selected, setSelected] = React.useState<SentryDetailTabIdV1>(
    SENTRY_DEFAULT_DETAIL_TAB_V1,
  );
  // One render-time read, passed down as data, so no child owns a hidden clock.
  const nowMs = Date.now();

  // Overview and Release association share the detail root's issue summary read.
  const summary = useSentryIssueSummary(input, signal);
  // The one selected-event owner. It lives here, above the tabs, because Overview, an
  // activated occurrence and Stack Trace are three consumers of one projection — and
  // because the exact detail instance, not a tab mount, is where an event body's
  // lifetime ends.
  const selectedEvent = useSentrySelectedEvent(input, signal);
  const overview = React.useMemo(() => projectSentryDetailOverview(input), [input]);
  const openFrameStackTrace = useTriageDetailPanelOpener('stack-trace');

  const panels: Readonly<Record<SentryDetailTabIdV1, React.ReactNode>> = {
    overview: (
      <OverviewPanel
        input={input}
        overview={overview}
        summary={summary}
        selectedEvent={selectedEvent}
        locale={locale}
        nowMs={nowMs}
        onOpenStackTrace={() => {
          setSelected('stack-trace');
        }}
      />
    ),
    occurrences: (
      <OccurrencesPanel
        input={input}
        locale={locale}
        nowMs={nowMs}
        selectedEvent={selectedEvent}
      />
    ),
    'stack-trace': (
      <StackTracePanel controller={selectedEvent} locale={locale} nowMs={nowMs} />
    ),
    release: <ReleasePanel summary={summary} locale={locale} nowMs={nowMs} />,
    activity: <ActivityPanel input={input} locale={locale} nowMs={nowMs} />,
  };

  // The Triage frame draws the manifest's tabs. Reads only affect panel contents.
  if (input.panel !== undefined) {
    return (
      <Screen safeArea>
        <TriageDetailPanel
          scrollOwner={input.panelScrollOwner}
          panel={input.panel}
          retention={DETAIL_PANEL_RETENTION}
          ariaLabel={text('plugins.sentry.ui.tabsLabel', 'Sentry issue detail sections')}
          panels={{
            overview: (
              <OverviewPanel
                story
                input={input}
                overview={overview}
                summary={summary}
                selectedEvent={selectedEvent}
                locale={locale}
                nowMs={nowMs}
                // Stack trace is the frame's own panel here (r0.42), so the frame selects it.
                onOpenStackTrace={openFrameStackTrace}
              />
            ),
            activity: panels.activity,
            'stack-trace': panels['stack-trace'],
            occurrences: panels.occurrences,
            release: panels.release,
            actions: <SentryIssueWrites input={input} summary={summary.kind === 'ready' ? summary.value : undefined} />,
          }}
        />
      </Screen>
    );
  }

  const releaseSummary = summary.kind === 'ready' ? summary.value : null;
  const hasReleaseAssociation = releaseSummary !== null
    && (releaseSummary.firstRelease !== undefined || releaseSummary.lastRelease !== undefined);
  const hasTraceEvidence = selectedEvent.read.kind === 'success'
    && sentryProjectionHasTrace(selectedEvent.read.projection);
  const visible = sentryVisibleDetailTabs({ hasReleaseAssociation, hasTraceEvidence });
  const tab = sentryResolveSelectedTab(selected, visible);

  return (
    <Screen safeArea>
      <Tabs
        value={tab}
        onValueChange={(next) => {
          // The visible declarations are the only tab identities this body renders, so a value
          // that is not one of them selects nothing rather than becoming a tab id by assertion.
          const declared = visible.find((candidate) => candidate.id === next);
          if (declared !== undefined) setSelected(declared.id);
        }}
        // The strip's own name, and each tab's, reach the shared primitive as plain
        // strings — it takes no key — so this body resolves them itself. An unresolved
        // one would name the sections in English on ten of the eleven locales this
        // plugin ships, and a screen reader is where that is least recoverable.
        ariaLabel={text('plugins.sentry.ui.tabsLabel', 'Sentry issue detail sections')}
      >
        {visible.map((declaration) => (
          <Tabs.Item
            key={declaration.id}
            value={declaration.id}
            title={text(declaration.titleKey, declaration.title)}
            // Stated, never inherited: the shared primitive would otherwise discard a panel
            // this source means to keep, or keep one it means to discard.
            retention={declaration.retention}
          >
            {panels[declaration.id]}
          </Tabs.Item>
        ))}
      </Tabs>
    </Screen>
  );
}

function SentryDetailSurface(context: RenderContext): React.ReactElement {
  const admitted = React.useMemo(() => {
    const parsed = TriageDetailSurfaceInputV1Schema.safeParse(context.launchInput);
    return parsed.success
      ? { ok: true as const, input: parsed.data }
      : { ok: false as const };
  }, [context.launchInput]);

  if (!admitted.ok) {
    return (
      <Screen safeArea>
        <ErrorState
          title="This issue cannot be shown"
          titleKey="plugins.sentry.ui.invalidInput"
          description="Triage supplied a detail input this Sentry build does not accept."
          descriptionKey="plugins.sentry.ui.invalidInput.description"
        />
      </Screen>
    );
  }

  return <TriageDetailInstance scrollOwner={admitted.input.panelScrollOwner}><SentryDetailBody input={admitted.input} signal={context.signal} /></TriageDetailInstance>;
}

/**
 * The manifest names this exact universal CommonJS export.
 */
export const renderSurface = defineUiSurface(SentryDetailSurface);

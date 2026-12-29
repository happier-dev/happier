/**
 * The PostHog Triage detail surface artifact entry.
 *
 * Triage mounts this renderer inside its own detail pane and hands it exactly one value:
 * the published `TriageDetailSurfaceInputV1` launch input. This file admits that value
 * through the published closed schema rather than casting it — a mount that hands over
 * something else is a contract break the surface reports, not one it renders around.
 *
 * What it deliberately does NOT render is the common chrome. Title, presentation state,
 * scope, attention and the linked Happier Sessions belong to the aggregate detail shell,
 * which renders and opens them for every source alike. The bounded target-stamped
 * `linkedSessions` are accepted here and never projected: a second rendering of them
 * would be a second owner of a relationship this source does not own. The provider-native
 * "Affected sessions" tab below is PostHog's own session/replay concept and is not the
 * same thing.
 *
 * PostHog-derived Triage data is not an authoritative persisted corpus. The applied
 * observation paints immediately and is replaced by the live materialization only when
 * that read returns the same exact entry; a failed live read leaves the reader with what
 * they already had rather than blanking the body.
 */

import * as React from 'react';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { TriageSourceReadFailureDetails } from '@happier-dev/triage-sources/ui';
import { projectTriageSourceReadFailureV1 } from '@happier-dev/triage-sources/runtime';
import { TriageActivityTimeline, TriageDetailInstance, TriageDetailPanel, TriageDetailStory, useTriageEvidenceDisclosure, useTriageSourcePanelIntentV1, triageEvidenceDisclosureActionResultV1, type TriageActivityEventV1, type TriageSourcePanelCommandV1 } from '@happier-dev/triage-sources/ui';
import { TriageDetailSpread, TriageSourceWrites, useTriageDetailPanelOpener, useTriageDetailRequest, type TriageDetailSpreadTileV1, type TriageDetailTrendV1, type TriageSourceWriteV1 } from '@happier-dev/triage-sources/ui';
import {
    Badge,
    Banner,
    Button,
    Card,
    CountedDisclosureItem,
    Divider,
    EmptyState,
    ErrorState,
    Item,
    List,
    LoadingState,
    Metadata,
    Row,
    Screen,
    Stack,
    Status,
    Tabs,
    Text,
    defineUiSurface,
    useExecutePluginAction,
    usePluginHostApi,
    usePluginTranslation,
    useSurfaceContext,
    useTabPanelActivity,
    type MetadataEntry,
    type PluginTranslate,
} from '@happier-dev/plugin-ui';
import {
    TriageDetailSurfaceInputV1Schema,
    type TriageDetailSurfaceInputV1,
    type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';
// The presentation rules used below are projections of the Triage contract's own
// closed fact and failure vocabularies, so they are consumed from the one published
// owner rather than re-spelled here: six copies is how one declared `compact` number
// could start meaning two things in one list. They are aliased to this file's local
// vocabulary so the call sites read as the panel language they already are.
import {
  resolveTriageRowFactStatusToneV1,
  formatTriageCountV1 as formatNumber,
  formatTriageTimestampV1 as formatTimestamp,
  presentTriageStatusWordV1,
  projectTriageDetailFieldTextV1 as fieldValueText,
} from '@happier-dev/triage-protocol/v1';

import { POSTHOG_ACTION_IDS, POSTHOG_PLUGIN_ID } from '../posthogContracts.js';
import { PosthogNativeOverviewResultV1Schema } from '../source/detail/nativeOverviewContract.js';
import type { PosthogAssignmentReadV1 } from '../source/detail/nativeOverviewContract.js';
import { PosthogAssigneeProperty } from './detail/assigneeProperty.js';
import { PosthogIssueWriteInputV1Schema } from '../source/writeContracts.js';
import { createPosthogEvidenceCandidate } from '../composer/candidate.js';
import {
    projectPosthogDetailSurface,
    type PosthogDetailFieldV1,
    type PosthogDetailLiveReadV1,
    type PosthogDetailReadV1,
    type PosthogDetailSurfaceModelV1,
} from './detail/model.js';
import {
    usePosthogActivityController,
    type PosthogActivityControllerV1,
} from './detail/activityController.js';
import {
    usePosthogDetailRequest,
    usePosthogOccurrenceController,
    type PosthogOccurrenceControllerV1,
} from './detail/occurrenceController.js';
import { usePosthogCodeVariablesController } from './detail/codeVariablesController.js';
import {
    posthogAffectedSessionRows,
    posthogOccurrenceRows,
    posthogStackTrace,
    resolvePosthogSessionLinkTarget,
    type PosthogSessionLinkTargetV1,
} from './detail/sampledViews.js';
import type { PosthogProjectedActivityRecord } from './detail/activityProjection.js';
import {
    POSTHOG_DETAIL_TABS_V1,
    type PosthogDetailTabIdV1,
} from './detail/tabDeclarations.js';


/**
 * Recomputes a panel-owned derivation only while its tab is the active one.
 *
 * Every tab here declares `retain`, so a left panel keeps its subtree mounted and would
 * otherwise keep deriving rows nobody is looking at — and would publish that derivation
 * over the state a reader left behind. While the panel is inactive this returns the last
 * value it computed, which is exactly what the reader last saw.
 */
function useActiveDerivation<T>(compute: () => T, deps: React.DependencyList): T {
    const { active } = useTabPanelActivity();
    const retained = React.useRef<Readonly<{ value: T }> | null>(null);
    const next = React.useMemo(
        // A first render always computes, even when the panel mounts inactive: a retained
        // panel with nothing retained yet has nothing to show.
        () => (active || retained.current === null
            ? { value: compute() }
            : retained.current),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller owns its deps.
        [active, ...deps],
    );
    retained.current = next;
    return next.value;
}

const LIVE_READ_REFUSED: TriageSourceFailureV1 = Object.freeze({
    class: 'unsupportedContract',
    code: 'posthog/detail-get-refused',
});

const LIVE_RESULT_UNREADABLE: TriageSourceFailureV1 = Object.freeze({
    class: 'unsupportedContract',
    code: 'posthog/detail-get-unreadable',
});

/**
 * Materializes the mounted entry through the native projection of canonical `get`.
 *
 * The applied observation is a bounded list projection that may already be stale, so the
 * panels that show current entry facts ask the source for them. The read retains its
 * settled result and pauses unfinished work when those consumers leave: a late result cannot replace the body
 * of a detail the reader has already left. A read that did not answer names itself, in
 * the same typed vocabulary the sampled panels use.
 */
function useLiveEntry(
    input: TriageDetailSurfaceInputV1,
    signal: AbortSignal,
    demanded: boolean,
): Readonly<{ live: PosthogDetailLiveReadV1; reading: boolean; refresh: () => void }> {
    const action = React.useMemo(
        () => ({ pluginId: POSTHOG_PLUGIN_ID, localId: POSTHOG_ACTION_IDS.nativeOverview }),
        [],
    );
    const { execute } = useExecutePluginAction(action);
    const [live, setLive] = React.useState<PosthogDetailLiveReadV1>({ kind: 'pending' });
    const [reading, setReading] = React.useState(true);
    const [revision, setRevision] = React.useState(0);
    const includeAssignees = input.panel === undefined || input.panel === 'actions';
    const { overview } = usePosthogDetailRequest(input);
    // A changed applied status supersedes reads admitted for the previous status.
    const { presentation, nativeLabel } = input.observation.snapshot.state;
    const request = React.useMemo(() => ({ overview, includeAssignees, presentation, nativeLabel }),
        [overview, includeAssignees, presentation, nativeLabel]);
    const { active, activeSignal } = useTabPanelActivity();
    const previousRequest = React.useRef(request);
    const settledRequest = React.useRef<typeof request | null>(null);
    const refresh = React.useCallback(() => {
        settledRequest.current = null;
        setRevision(value => value + 1);
    }, []);
    if (previousRequest.current !== request) {
        previousRequest.current = request;
        setLive({ kind: 'pending' });
        setReading(true);
    }

    React.useEffect(() => {
        if (!demanded || !active || activeSignal.aborted || signal.aborted || settledRequest.current === request) return undefined;
        if (request.overview.kind !== 'ready') {
            setReading(false);
            setLive({ kind: 'failed', failure: LIVE_READ_REFUSED });
            return undefined;
        }
        const actionInput = request.includeAssignees
            ? { ...request.overview.input, includeAssignees: true }
            : request.overview.input;
        const controller = new AbortController();
        setReading(true);
        const abort = (): void => {
            controller.abort();
        };
        signal.addEventListener('abort', abort);
        activeSignal.addEventListener('abort', abort);
        void (async () => {
            const execution = await execute(actionInput, { signal: controller.signal });
            if (controller.signal.aborted) return;
            setReading(false);
            settledRequest.current = request;
            if (execution.status !== 'success') {
                setLive({
                    kind: 'failed',
                    failure: projectTriageSourceReadFailureV1(execution, LIVE_RESULT_UNREADABLE.code, 'posthog/detail-get-not-dispatched'),
                });
                return;
            }
            const parsed = PosthogNativeOverviewResultV1Schema.safeParse(execution.result);
            if (!parsed.success) {
                setLive({ kind: 'failed', failure: projectTriageSourceReadFailureV1(execution, LIVE_RESULT_UNREADABLE.code, 'posthog/detail-get-not-dispatched', LIVE_RESULT_UNREADABLE) });
                return;
            }
            const result = parsed.data;
            if (result.observation.kind === 'present_content_withheld') {
                setLive({ kind: 'failed', failure: LIVE_RESULT_UNREADABLE });
                return;
            }
            setLive({ kind: 'settled', ...result,
                observation: result.observation.kind === 'unresolved'
                    ? { ...result.observation, failure: projectTriageSourceReadFailureV1(execution, result.observation.failure.code, 'posthog/detail-get-not-dispatched', result.observation.failure) }
                    : result.observation,
                ...(result.assignment?.kind !== 'unavailable' ? {} : {
                    assignment: { ...result.assignment, failure: projectTriageSourceReadFailureV1(execution, result.assignment.failure.code, 'posthog/detail-get-not-dispatched', result.assignment.failure) },
                }),
                ...(result.enrichmentFailure === undefined ? {} : {
                    enrichmentFailure: projectTriageSourceReadFailureV1(execution, result.enrichmentFailure.code, 'posthog/detail-get-not-dispatched', result.enrichmentFailure),
                }),
            });
        })();
        return () => {
            signal.removeEventListener('abort', abort);
            activeSignal.removeEventListener('abort', abort);
            controller.abort();
        };
    }, [active, activeSignal, demanded, execute, request, revision, signal]);

    return { live, reading, refresh };
}

function posthogFactLabel(field: PosthogDetailFieldV1, text: PluginTranslate): string {
    switch (field.id) {
        case 'posthog/occurrences': return text('plugins.posthog.ui.fact.occurrences', field.label);
        case 'posthog/last-seen': return text('plugins.posthog.ui.fact.last-seen', field.label);
        case 'posthog/function': return text('plugins.posthog.ui.fact.function', field.label);
        case 'posthog/top-frame': return text('plugins.posthog.ui.fact.top-frame', field.label);
        case 'posthog/release': return text('plugins.posthog.ui.fact.release', field.label);
        case 'posthog/users': return text('plugins.posthog.ui.fact.users', field.label);
        case 'posthog/sessions': return text('plugins.posthog.ui.fact.sessions', field.label);
        case 'posthog/source': return text('plugins.posthog.ui.fact.source', field.label);
        case 'posthog/library': return text('plugins.posthog.ui.fact.library', field.label);
        case 'posthog/first-seen': return text('plugins.posthog.ui.fact.first-seen', field.label);
        case 'posthog/severity': return text('plugins.posthog.ui.fact.severity', field.label);
        default: return field.label;
    }
}

/**
 * Why the facts on screen are the last observation rather than a confirmed read.
 *
 * A live read carries a typed code and names it; a refused one has no provider outcome
 * to name and states the standing sentence alone.
 */
function lastObservationDescription(
    read: Extract<PosthogDetailReadV1, { kind: 'unavailable' | 'refused' }>,
    text: PluginTranslate,
): string {
    const sentence = text(
        'plugins.posthog.ui.lastObservation.description',
        'PostHog could not be read just now, so these facts are the ones this issue was last observed with.',
    );
    return read.kind === 'unavailable' ? `${sentence} (${read.failure.code})` : sentence;
}

/** The facts the spread states as tiles, so no other Overview row repeats them. */
const SPREAD_FIELD_IDS: ReadonlySet<string> = new Set(['posthog/occurrences', 'posthog/users', 'posthog/first-seen']);
/** The fact a reader triages an error by stays in the story; the other facts wait behind its one Facts line. */
const STORY_LEAD_FIELD_IDS: ReadonlySet<string> = new Set(['posthog/severity']);

/**
 * The spread from what PostHog stated: occurrences and users in the configured window, when
 * the issue was first seen, and the query plane's own occurrence series. PostHog states no
 * first release, so none is shown. A fact the body does not carry is absent, never zero.
 */
function posthogSpread(
    model: PosthogDetailSurfaceModelV1,
    locale: string,
    nowMs: number,
    text: PluginTranslate,
    /** The story says when it first appeared on its first chapter's line instead. */
    firstSeenTile = true,
): Readonly<{ tiles: readonly TriageDetailSpreadTileV1[]; trend: TriageDetailTrendV1 | null }> {
    const field = (id: string) => model.body.fields.find((candidate) => candidate.id === id);
    const occurrences = field('posthog/occurrences');
    const users = field('posthog/users');
    const firstSeen = field('posthog/first-seen');
    const windowLabel = text('plugins.posthog.ui.spread.configuredWindow', 'Configured window');
    const tiles: TriageDetailSpreadTileV1[] = [
        ...(occurrences?.kind !== 'number' ? [] : [{
            kind: 'count' as const,
            id: 'occurrences', label: posthogFactLabel(occurrences, text),
            value: formatNumber(locale, occurrences.value, 'compact'), windowLabel,
        }]),
        ...(users?.kind !== 'number' ? [] : [{
            kind: 'count' as const,
            id: 'users', label: text('plugins.posthog.ui.spread.users', 'Users affected'),
            value: formatNumber(locale, users.value, 'compact'), windowLabel,
        }]),
        ...(firstSeen?.kind !== 'timestamp' || !firstSeenTile ? [] : [{
            kind: 'text' as const,
            id: 'first-seen', label: posthogFactLabel(firstSeen, text),
            value: formatTimestamp(locale, firstSeen.atMs, 'relative', nowMs),
        }]),
    ];
    const trend = model.trend === undefined || model.trend.length === 0 ? null : (() => {
        const peak = model.trend.reduce((max, point) => Math.max(max, point.count), 0);
        const total = model.trend.reduce((sum, point) => sum + point.count, 0);
        return {
            label: text('plugins.posthog.ui.spread.trend', 'Occurrences'),
            windowLabel: text(
                'plugins.posthog.ui.spread.windowSummary',
                'Peak {peak} · {total} in configured window',
                {
                    peak: formatNumber(locale, peak, 'compact'),
                    total: formatNumber(locale, total, 'compact'),
                },
            ),
            points: model.trend,
        };
    })();
    return { tiles, trend };
}

/**
 * ①'s occurrence: the exception of the sampled occurrence the reader has selected (the
 * first one until they choose another) and its top application frame. It reads nothing:
 * the detail's one sample controller already holds it.
 */
/** The frame's line gives way before its Open control does. */
const FRAME_LINE_STYLE = Object.freeze({ flex: 1, minWidth: 0 });

function SampledOccurrenceSummary({
    controller,
    onOpenStackTrace,
}: Readonly<{
    controller: PosthogOccurrenceControllerV1;
    onOpenStackTrace: (() => void) | undefined;
}>): React.ReactElement | null {
    const text = usePluginTranslation();
    const trace = React.useMemo(() => posthogStackTrace(controller.selectedEvent, text), [controller.selectedEvent, text]);
    // A step's own first read is one quiet line in its place (Sentry's "What happened", the Checks step), not a
    // centred loading page inside the story: the step stays short, so it offers no "Read more" of nothing.
    if (controller.state.kind === 'loading') {
        return <Status tone="muted" pulsing label={text('plugins.posthog.ui.readingSamples', 'Reading sampled occurrences')} />;
    }
    if (controller.state.kind === 'unavailable') {
        return <SampledUnavailable failure={controller.state.failure} />;
    }
    if (controller.selectedEvent === undefined) return null;
    const frame = trace.topFrame;
    const canOpenStack = trace.frames.length > 0 && onOpenStackTrace !== undefined;
    // The exception is the thing itself (lab c7 error): its words and top frame in one card, the way to the whole
    // trace a quiet press on the frame's line, and the sample it came from said once beneath.
    return (
        <Stack gap="small">
            <Card padding="small">
                <Stack gap="small">
                    {trace.exceptionLabel === null ? null : <Text variant="code" value={trace.exceptionLabel} />}
                    {frame === null && !canOpenStack ? null : (
                        <Row gap="small" align="center">
                            {frame === null ? null : (
                                <Stack style={FRAME_LINE_STYLE}>
                                    <Text variant="code" tone="secondary" numberOfLines={1}
                                        value={frame.location === null ? frame.label : `${frame.label} — ${frame.location}`} />
                                </Stack>
                            )}
                            {!canOpenStack ? null : (
                                <Button
                                    title="Open the stack trace"
                                    titleKey="plugins.posthog.ui.openStack"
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
                valueKey="plugins.posthog.ui.showingSample"
                fallback="Showing one sampled occurrence."
            />
        </Stack>
    );
}

function OverviewPanel({
    model,
    controller,
    locale,
    nowMs,
    onOpenStackTrace,
    story = false,
    writes = null,
}: Readonly<{
    model: PosthogDetailSurfaceModelV1;
    controller: PosthogOccurrenceControllerV1;
    locale: string;
    nowMs: number;
    /** Absent when no tab or frame panel offers the stack trace. */
    onOpenStackTrace: (() => void) | undefined;
    story?: boolean;
    /** The person's native issue writes, beside the status they change. */
    writes?: React.ReactNode;
}>): React.ReactElement {
    const text = usePluginTranslation();
    const projected = useActiveDerivation(() => {
        const statusFields = model.body.fields.filter(
            (field): field is Extract<PosthogDetailFieldV1, { kind: 'status' }> => (
                field.kind === 'status'
            ),
        );
        // The story answers these in the panels beside it; only the standalone tabs list them.
        const pendingFields = story ? [] : model.body.fields.filter((field) => field.kind === 'pending');
        const entries: readonly (MetadataEntry & { lead: boolean })[] = model.body.fields.flatMap((field) => {
            if (field.kind === 'pending' || field.kind === 'status' || SPREAD_FIELD_IDS.has(field.id)) return [];
            const stated = fieldValueText(field, locale, nowMs);
            const value = stated !== null && field.id === 'posthog/severity' ? presentTriageStatusWordV1(stated, text) : stated;
            return value === null ? [] : [{ label: posthogFactLabel(field, text), value, lead: STORY_LEAD_FIELD_IDS.has(field.id) }];
        });
        const disclosures = model.body.fields.flatMap(
            (field) => (field.kind === 'number' && field.disclosure !== null
                ? [{ id: field.id, label: posthogFactLabel(field, text), disclosure: field.disclosure }]
                : []),
        );
        const firstSeen = model.body.fields.find((field) => field.id === 'posthog/first-seen');
        const firstSeenLine = !story || firstSeen?.kind !== 'timestamp' ? null
            : text('plugins.posthog.ui.story.firstSeen', 'First seen {age}', {
                age: formatTimestamp(locale, firstSeen.atMs, 'relative', nowMs),
            });
        return { statusFields, pendingFields, entries, disclosures, firstSeenLine,
            spread: posthogSpread(model, locale, nowMs, text, !story) };
    }, [locale, model, nowMs, story, text]);
    const spread = <TriageDetailSpread tiles={projected.spread.tiles} trend={projected.spread.trend} locale={locale} nowMs={nowMs} />;

    return (
            <TriageDetailStory kind={story ? 'error' : undefined} changes={story ? spread : undefined}
                {...(projected.firstSeenLine === null ? {} : {
                    trailing: <Text variant="micro" tone="neutral" value={projected.firstSeenLine} />,
                })}>
                <SampledOccurrenceSummary controller={controller} onOpenStackTrace={onOpenStackTrace} />
                {/*
                    Anything but a settled live read leaves these facts unconfirmed, and
                    a body that says nothing presents them as current. `unavailable`
                    names the typed reason it carries; a refused read has none to name
                    and states the standing sentence alone.
                */}
                {model.read.kind === 'unavailable' || model.read.kind === 'refused'
                    ? (
                        <><Banner
                            tone="warning"
                            title="Showing the last observation"
                            titleKey="plugins.posthog.ui.lastObservation"
                            description={lastObservationDescription(model.read, text)}
                        /><TriageSourceReadFailureDetails failures={[model.read.kind === 'unavailable' ? model.read.failure : null]} /></>
                    )
                    : null}
                {model.read.kind === 'materialized' && model.read.enrichmentFailure !== undefined
                    ? <><Banner
                        tone="warning"
                        title="Query enrichment is unavailable"
                        titleKey="plugins.posthog.ui.enrichmentUnavailable"
                        description={model.read.enrichmentFailure.code}
                    /><TriageSourceReadFailureDetails failures={[model.read.enrichmentFailure]} /></>
                    : null}
                {model.nativeStateNow === null
                    ? null
                    : (
                        <Banner
                            tone="secondary"
                            title="PostHog reports a different status"
                            titleKey="plugins.posthog.ui.differentStatus"
                            description={presentTriageStatusWordV1(model.nativeStateNow.nativeLabel
                                ?? model.nativeStateNow.presentation, text)}
                        />
                    )}
                {projected.statusFields.length === 0
                    ? null
                    : (
                        <Row gap="small">
                            {projected.statusFields.map((field) => (
                                <Status
                                    key={field.id}
                                    tone={resolveTriageRowFactStatusToneV1(field.tone)}
                                    label={`${posthogFactLabel(field, text)}: ${presentTriageStatusWordV1(field.value, text)}`}
                                />
                            ))}
                        </Row>
                    )}
                {writes}
                {story ? null : spread}
                {/* In the story the facts and the counts' caveats are reference, not the account of what happened:
                    one Facts line holds them, so the chapter's preview never cuts a fact in half. */}
                {story && projected.entries.some((entry) => entry.lead)
                    ? <Metadata entries={projected.entries.filter((entry) => entry.lead)} /> : null}
                {story ? (projected.entries.every((entry) => entry.lead) && projected.disclosures.length === 0 ? null : (
                    <CountedDisclosureItem testID="posthog-facts" title={text('plugins.posthog.ui.facts', 'Facts')}
                        count={projected.entries.filter((entry) => !entry.lead).length}>
                        <Stack gap="small">
                            {projected.entries.every((entry) => entry.lead) ? null
                                : <Metadata entries={projected.entries.filter((entry) => !entry.lead)} />}
                            {projected.disclosures.map((disclosure) => (
                                <Text key={disclosure.id} variant="micro" tone="neutral">
                                    {`${disclosure.label}: ${text('plugins.posthog.ui.occurrencesDisclosure', disclosure.disclosure)}`}
                                </Text>
                            ))}
                        </Stack>
                    </CountedDisclosureItem>
                )) : projected.entries.length > 0
                    ? <Metadata title="Facts" titleKey="plugins.posthog.ui.facts" entries={projected.entries} />
                    : (
                        <EmptyState
                            title="No projected facts"
                            titleKey="plugins.posthog.ui.noFacts"
                            description="This observation carried no displayable facts."
                            descriptionKey="plugins.posthog.ui.noFacts.description"
                        />
                    )}
                {story ? null : projected.disclosures.map((disclosure) => (
                    <Text key={disclosure.id} variant="micro" tone="neutral">
                        {`${disclosure.label}: ${text('plugins.posthog.ui.occurrencesDisclosure', disclosure.disclosure)}`}
                    </Text>
                ))}
                {projected.pendingFields.length === 0
                    ? null
                    : (
                        <Stack gap="small">
                            <Text
                                variant="micro"
                                tone="neutral"
                                valueKey="plugins.posthog.ui.detailOnly"
                                fallback="Read only in the detail plane:"
                            />
                            <Row gap="small">
                                {projected.pendingFields.map((field) => (
                                    <Badge key={field.id} value={posthogFactLabel(field, text)} />
                                ))}
                            </Row>
                        </Stack>
                    )}
                {model.body.projectionTruncated
                    ? (
                        <Banner
                            tone="neutral"
                            title="Some details were shortened"
                            titleKey="plugins.posthog.ui.shortened"
                            description="Open the issue in PostHog to read the complete text."
                            descriptionKey="plugins.posthog.ui.shortened.description"
                        />
                    )
                    : null}
                {story ? null : <Divider />}
                {story ? null : <Metadata
                    title="Observation"
                    titleKey="plugins.posthog.ui.observation"
                    entries={[
                        {
                            label: text('plugins.posthog.ui.metadata.observed', 'Observed'),
                            value: formatTimestamp(
                                locale,
                                model.body.appliedObservedAtMs,
                                'relative',
                                nowMs,
                            ),
                        },
                        ...(model.body.sourceUpdatedAtMs === null
                            ? []
                            : [{
                                label: text('plugins.posthog.ui.metadata.lastSaw', 'PostHog last saw'),
                                value: formatTimestamp(
                                    locale,
                                    model.body.sourceUpdatedAtMs,
                                    'relative',
                                    nowMs,
                                ),
                            }]),
                    ]}
                />}
            </TriageDetailStory>
    );
}

/** The one sentence every sampled view owes its reader. */
const SAMPLE_DISCLOSURE
    = 'PostHog returns a sample of this issue’s exceptions, never all of them.';

/**
 * The one screen the three sampled consumers show when the read itself did not answer.
 *
 * Occurrences, Stack Trace and Affected Sessions read one controller, so a failed sample
 * is one fact with three readers rather than three panel-local conclusions. Without it, a
 * failure reaches a reader as "no frames" or "no sessions in this sample" — statements
 * about the issue that the read never established.
 */
function SampledUnavailable({
    failure,
}: Readonly<{ failure: TriageSourceFailureV1 | null }>): React.ReactElement {
    const text = usePluginTranslation();
    return (
        <ErrorState
            title="Sampled occurrences are unavailable"
            titleKey="plugins.posthog.ui.samplesUnavailable"
            description={failure === null
                ? text('plugins.posthog.ui.readFailed', 'PostHog could not complete this read.')
                : failure.code}
            action={<TriageSourceReadFailureDetails failures={[failure]} />}
        />
    );
}

/**
 * The failure that arrived after rows were already visible.
 *
 * The shared paged rule keeps those rows, which is right — and leaves a list that has
 * silently stopped offering more. That shape is indistinguishable from an exhausted
 * sample, so the failure is stated beside the rows it did not take away.
 */
function SampledFailureNotice({
    failure,
}: Readonly<{ failure: TriageSourceFailureV1 }>): React.ReactElement {
    return (
        <><Banner
            tone="warning"
            title="Showing the sample read so far"
            titleKey="plugins.posthog.ui.partialSample"
            description={failure.code}
        /><TriageSourceReadFailureDetails failures={[failure]} /></>
    );
}

function OmittedSampleRows({ count }: Readonly<{ count: number }>): React.ReactElement | null {
    if (count === 0) return null;
    return <Text variant="micro" tone="warning" valueKey="plugins.posthog.ui.sampleDisclosureUnreadable"
        fallback="Rows omitted from this sample: {count}." values={{ count }} />;
}

function NoSampledOccurrences(): React.ReactElement {
    return <EmptyState title="No sampled occurrences" titleKey="plugins.posthog.ui.noSamples"
        description={SAMPLE_DISCLOSURE} descriptionKey="plugins.posthog.ui.sampleDisclosure" />;
}

function SampleFooter({
    controller,
}: Readonly<{ controller: PosthogOccurrenceControllerV1 }>): React.ReactElement {
    const text = usePluginTranslation();
    const commands = React.useMemo<readonly TriageSourcePanelCommandV1[]>(() =>
        controller.state.canLoadMore && !controller.state.pending ? [{ title: text('plugins.posthog.ui.loadMoreSamples', 'Load more sampled occurrences'),
            operation: { kind: 'loadMoreSourceItems', list: 'occurrences' } }] : [], [controller.state.canLoadMore, controller.state.pending, text]);
    const loadMore = useTriageSourcePanelIntentV1({ kind: 'loadMoreSourceItems', list: 'occurrences' }, async (operation, signal) => {
        if (operation.kind !== 'loadMoreSourceItems' || signal.aborted || !controller.state.canLoadMore || controller.state.pending) return { status: 'unavailable' };
        controller.loadMore();
        return { status: 'applied' };
    }, commands);
    return (
        <Stack gap="small">
            <Text variant="micro" tone="neutral" valueKey="plugins.posthog.ui.sampleDisclosure" fallback={SAMPLE_DISCLOSURE} />
            <OmittedSampleRows count={controller.state.omittedRowCount} />
            {/*
                The sample disclosure above says PostHog returns a sample, which is
                always true. This says something else: PostHog offered MORE of that
                sample and this build would not page to it. Without it the missing
                Load more reads as the end of what was offered.
            */}
            {controller.state.incomplete === null
                ? null
                : (
                    <Text
                        variant="micro"
                        tone="warning"
                        valueKey="plugins.posthog.ui.sampleStoppedShort"
                        fallback="PostHog offered more of this sample than this build could page, so it stops here."
                    />
                )}
            {controller.state.canLoadMore
                ? (
                    <Button
                        title="Load more sampled occurrences"
                        titleKey="plugins.posthog.ui.loadMoreSamples"
                        variant="secondary"
                        busy={controller.state.pending}
                        onPress={() => { void loadMore({ kind: 'loadMoreSourceItems', list: 'occurrences' }); }}
                    />
                )
                : null}
        </Stack>
    );
}

function OccurrencesPanel({
    controller,
    locale,
    nowMs,
}: Readonly<{
    controller: PosthogOccurrenceControllerV1;
    locale: string;
    nowMs: number;
}>): React.ReactElement {
    const text = usePluginTranslation();
    const rows = useActiveDerivation(
        () => posthogOccurrenceRows(controller.state.rows, text),
        [controller.state.rows, text],
    );
    const commands = React.useMemo<readonly TriageSourcePanelCommandV1[]>(() => rows.map((row) => ({
        title: row.headline, operation: { kind: 'selectSourceOccurrence', occurrenceId: row.uuid },
    })), [rows]);
    const select = useTriageSourcePanelIntentV1('selectSourceOccurrence', async (operation, signal) => {
        if (operation.kind !== 'selectSourceOccurrence' || signal.aborted
            || !rows.some((row) => row.uuid === operation.occurrenceId)) return { status: 'unavailable' };
        controller.select(operation.occurrenceId);
        return { status: 'applied' };
    }, commands);

    if (controller.state.kind === 'loading') {
        return <LoadingState title="Reading sampled occurrences" titleKey="plugins.posthog.ui.readingSamples" />;
    }
    if (controller.state.kind === 'unavailable') {
        return <SampledUnavailable failure={controller.state.failure} />;
    }

    return (
        <List
            accessibilityLabel="Sampled occurrences of this PostHog issue"
            accessibilityLabelKey="plugins.posthog.ui.samplesLabel"
            items={rows}
            keyForItem={(row) => row.uuid}
            selection={{
                selectedKey: controller.state.selectedUuid,
                onSelectedKeyChange: (occurrenceId) => { void select({ kind: 'selectSourceOccurrence', occurrenceId }); },
            }}
            {...(controller.state.failure === null
                ? {}
                : { header: <SampledFailureNotice failure={controller.state.failure} /> })}
            empty={controller.state.omittedRowCount === 0 ? <NoSampledOccurrences /> : undefined}
            footer={<SampleFooter controller={controller} />}
            renderItem={(row) => (
                <Item
                    title={row.headline}
                    {...(row.detail === null ? {} : { subtitle: row.detail })}
                    {...(row.atMs === null
                        ? {}
                        : { detail: formatTimestamp(locale, row.atMs, 'relative', nowMs) })}
                    accessibilityRole="option"
                />
            )}
        />
    );
}

function SelectedEvidenceDisclosure({
    input,
    controller,
}: Readonly<{
    input: TriageDetailSurfaceInputV1;
    controller: PosthogOccurrenceControllerV1;
}>): React.ReactElement | null {
    const disclosure = useTriageEvidenceDisclosure();
    const text = usePluginTranslation();
    const selected = controller.selectedEvent;
    const frozenRequest = controller.selectedFrozenRequest;
    const selectedAbsoluteOffset = controller.selectedAbsoluteOffset;
    const commands = React.useMemo<readonly TriageSourcePanelCommandV1[]>(() => !disclosure.available
        || selected === undefined || frozenRequest === undefined || selectedAbsoluteOffset === undefined ? [] : [{
            title: text('plugins.posthog.ui.addSelectedOccurrence', 'Add selected occurrence to message'),
            operation: { kind: 'insertSelectedEvidence', occurrenceId: selected.uuid },
        }], [disclosure.available, frozenRequest, selected, selectedAbsoluteOffset, text]);
    const insert = useTriageSourcePanelIntentV1('insertSelectedEvidence', async (operation, signal) => {
        if (operation.kind !== 'insertSelectedEvidence' || signal.aborted || !disclosure.available
            || selected === undefined || selected.uuid !== operation.occurrenceId
            || frozenRequest === undefined || selectedAbsoluteOffset === undefined) return { status: 'unavailable' };
        return triageEvidenceDisclosureActionResultV1(await disclosure.disclose(async (disclosureSignal) => {
            if (signal.aborted || disclosureSignal.aborted) return null;
            return createPosthogEvidenceCandidate({
                instance: input.instance,
                localRef: {
                    kindId: input.observation.entryRef.kindId,
                    collisionScope: input.observation.entryRef.collisionScope,
                    entryId: input.observation.entryRef.entryId,
                }, selected, frozenRequest, selectedAbsoluteOffset,
            });
        }, { signal }));
    }, commands);

    // The parent owns availability and the exact Composer transaction. A source only
    // shows this affordance when it can form one opaque, provider-owned candidate.
    if (!disclosure.available
        || selected === undefined
        || frozenRequest === undefined
        || selectedAbsoluteOffset === undefined) {
        return null;
    }

    return (
        <Button
            title="Add selected occurrence to message"
            titleKey="plugins.posthog.ui.addSelectedOccurrence"
            variant="secondary"
            onPress={() => {
                void insert({ kind: 'insertSelectedEvidence', occurrenceId: selected.uuid });
            }}
        />
    );
}

function StackTracePanel({
    input,
    controller,
}: Readonly<{
    input: TriageDetailSurfaceInputV1;
    controller: PosthogOccurrenceControllerV1;
}>): React.ReactElement {
    const text = usePluginTranslation();
    const codeVariables = usePosthogCodeVariablesController(input, controller);
    const trace = useActiveDerivation(
        () => posthogStackTrace(controller.selectedEvent, text),
        [controller.selectedEvent, text],
    );

    if (controller.state.kind === 'loading') {
        return <LoadingState title="Reading the sampled stack" titleKey="plugins.posthog.ui.readingStack" />;
    }
    // The frames come from the same sample. A read that never answered has no selected
    // occurrence to have carried no frames.
    if (controller.state.kind === 'unavailable') {
        return <SampledUnavailable failure={controller.state.failure} />;
    }

    return (
        <List
            accessibilityLabel="Frames of the selected sampled occurrence"
            accessibilityLabelKey="plugins.posthog.ui.framesLabel"
            items={trace.frames}
            keyForItem={(frame) => frame.id}
            header={(
                <Stack gap="small">
                    {controller.state.failure === null
                        ? null
                        : <SampledFailureNotice failure={controller.state.failure} />}
                    <OmittedSampleRows count={controller.state.omittedRowCount} />
                    {trace.exceptionLabel === null ? null : <Text variant="micro" tone="neutral" value={trace.exceptionLabel} />}
                    {controller.selectedEvent === undefined ? null : (
                        <Text
                            variant="micro"
                            tone="neutral"
                            valueKey="plugins.posthog.ui.sampleStackCounts"
                            fallback="This stack belongs to one sampled occurrence, not to the latest one. Application frames: {application}; other frames: {other}."
                            values={{ application: trace.appFrameCount, other: trace.otherFrameCount }}
                        />
                    )}
                    <SelectedEvidenceDisclosure input={input} controller={controller} />
                    {!codeVariables.available
                        ? null
                        : codeVariables.state.kind === 'loading'
                                ? (
                                    <Button
                                        title="Revealing captured variables"
                                        titleKey="plugins.posthog.ui.codeVariables.loading"
                                        variant="secondary"
                                        busy
                                        onPress={() => {}}
                                    />
                                )
                                : codeVariables.state.kind === 'revealed'
                                    ? (
                                        <Stack gap="small">
                                            <Banner
                                                tone="warning"
                                                title="Captured variables"
                                                titleKey="plugins.posthog.ui.codeVariables.title"
                                                description={codeVariables.state.truncated
                                                    ? 'The provider response exceeded the Action envelope, so the visible value was shortened.'
                                                    : 'These values are visible only in this Stack trace panel and are discarded when you leave it.'}
                                                descriptionKey={codeVariables.state.truncated
                                                    ? 'plugins.posthog.ui.codeVariables.truncated'
                                                    : 'plugins.posthog.ui.codeVariables.discardNotice'}
                                            />
                                            <Text value={codeVariables.state.variablesText} />
                                        </Stack>
                                    )
                                    : codeVariables.state.kind === 'unavailable'
                                        ? (
                                            <ErrorState
                                                title="Captured variables are unavailable"
                                                titleKey="plugins.posthog.ui.codeVariables.unavailable"
                                                description={codeVariables.state.failure.code}
                                                action={<TriageSourceReadFailureDetails failures={[codeVariables.state.failure]} />}
                                            />
                                        )
                                        : (
                                            <Button
                                                title="Reveal captured variables"
                                                titleKey="plugins.posthog.ui.codeVariables.reveal"
                                                variant="secondary"
                                                onPress={codeVariables.requestReveal}
                                            />
                                        )}
                </Stack>
            )}
            empty={controller.selectedEvent === undefined
                ? (controller.state.omittedRowCount === 0 ? <NoSampledOccurrences /> : undefined)
                : <EmptyState
                    title="No frames in this sample"
                    titleKey="plugins.posthog.ui.noFrames"
                    description="The selected sampled occurrence carried no readable stack frames."
                    descriptionKey="plugins.posthog.ui.noFrames.description"
                />}
            renderItem={(frame) => (
                <Item
                    title={frame.label}
                    {...(frame.location === null ? {} : { subtitle: frame.location })}
                    {...(frame.inApp ? { accessory: <Badge value={text('plugins.posthog.ui.appFrame', 'app')} tone="secondary" /> } : {})}
                />
            )}
        />
    );
}

function AffectedSessionsPanel({
    controller,
    sessionTarget,
}: Readonly<{
    controller: PosthogOccurrenceControllerV1;
    sessionTarget: PosthogSessionLinkTargetV1 | null;
}>): React.ReactElement {
    const text = usePluginTranslation();
    const hostApi = usePluginHostApi();
    const { active } = useTabPanelActivity();
    const rows = React.useMemo(
        () => active ? posthogAffectedSessionRows(controller.state.rows, sessionTarget) : [],
        [active, controller.state.rows, sessionTarget],
    );
    // Only anonymous row geometry survives leave. Keeping the List and its row count
    // preserves its window/anchor without retaining session correlations or URLs.
    const retainedGeometry = React.useRef<readonly boolean[]>([]);
    if (active) retainedGeometry.current = rows.map((row) => row.url !== null);
    const items: ReadonlyArray<{
        key: string;
        row: (typeof rows)[number] | null;
        hasSubtitle: boolean;
    }> = active
        ? rows.map((row, index) => ({ key: String(index), row, hasSubtitle: row.url !== null }))
        : retainedGeometry.current.map((hasSubtitle, index) => ({ key: String(index), row: null, hasSubtitle }));

    if (controller.state.kind === 'loading') {
        return <LoadingState title="Deriving affected sessions" titleKey="plugins.posthog.ui.derivingSessions" />;
    }
    // These rows are derived from the sample, so an unanswered read is not a sample that
    // named no session.
    if (controller.state.kind === 'unavailable') {
        return <SampledUnavailable failure={controller.state.failure} />;
    }

    return (
        <List
            accessibilityLabel="PostHog sessions this sample named"
            accessibilityLabelKey="plugins.posthog.ui.sessionsLabel"
            items={items}
            keyForItem={(item) => item.key}
            header={(
                <Stack gap="small">
                    {controller.state.failure === null
                        ? null
                        : <SampledFailureNotice failure={controller.state.failure} />}
                    <OmittedSampleRows count={controller.state.omittedRowCount} />
                    <Text
                        variant="micro"
                        tone="neutral"
                        valueKey="plugins.posthog.ui.sampledSessions.description"
                        fallback="These are the PostHog sessions the sampled occurrences named. A session here is not a claim that a recording exists."
                    />
                    {sessionTarget !== null ? null : (
                        <Text
                            variant="micro"
                            tone="warning"
                            valueKey="plugins.posthog.ui.sampledSessions.replayUnavailable"
                            fallback="This build cannot open a PostHog session replay, and a sampled session is not a recording."
                        />
                    )}
                </Stack>
            )}
            empty={controller.state.omittedRowCount > 0 ? undefined : (
                <EmptyState
                    title="No sessions in this sample"
                    titleKey="plugins.posthog.ui.noSessions"
                    description="None of the sampled occurrences carried a PostHog session id."
                    descriptionKey="plugins.posthog.ui.noSessions.description"
                />
            )}
            // The page a session was on is what tells one row from the next, so it leads, cut to one line; its count
            // sits beneath it rather than in a third column a phone cannot give room to.
            renderItem={({ row, hasSubtitle }) => (
                <Item
                    title={row === null ? '\u00a0' : hasSubtitle && row.url !== null ? row.url
                        : text('plugins.posthog.ui.sampledSession', 'Sampled session')}
                    titleNumberOfLines={1}
                    subtitle={row === null ? '\u00a0' : text(
                        'plugins.posthog.ui.sampledOccurrences',
                        'Sampled occurrences: {count}',
                        { count: row.occurrenceCount },
                    )}
                    // Every candidate carries its own outcome: a quiet same-origin link to
                    // the session in PostHog when the environment route is known, or an
                    // explicit unavailable badge when it is not.
                    {...(row === null ? {} : {
                        accessory: row.sessionUrl !== undefined ? (
                            <Button
                                title="Open session in PostHog"
                                titleKey="plugins.posthog.ui.openSessionInPosthog"
                                variant="plain"
                                size="small"
                                onPress={() => {
                                    void hostApi.openExternalLink(row.sessionUrl!).catch(() => undefined);
                                }}
                            />
                        ) : (
                            <Badge
                                value={text(
                                    'plugins.posthog.ui.replayUnavailable',
                                    'Replay unavailable',
                                )}
                            />
                        ),
                    })}
                />
            )}
        />
    );
}


/**
 * Who a record says acted.
 *
 * A system entry names PostHog rather than a person, and a record whose account carried
 * no readable identity names nobody at all instead of inventing one.
 */
function activityActorLabel(row: PosthogProjectedActivityRecord): string | null {
    if (row.isSystem) return 'PostHog';
    return row.actor ?? null;
}

/** PostHog's words for what usually happens to an issue, in the reader's language; any other word is shown as it came. */
function posthogActivityWord(word: string, text: PluginTranslate): string {
    switch (word) {
        case 'created': return text('plugins.posthog.ui.activity.event.created', word);
        case 'updated': return text('plugins.posthog.ui.activity.event.updated', word);
        case 'deleted': return text('plugins.posthog.ui.activity.event.deleted', word);
        default: return word;
    }
}

function posthogActivityField(field: string, text: PluginTranslate): string {
    switch (field) {
        case 'status': return text('plugins.posthog.ui.activity.field.status', field);
        case 'assignee': return text('plugins.posthog.ui.activity.field.assignee', field);
        case 'name': return text('plugins.posthog.ui.activity.field.name', field);
        case 'description': return text('plugins.posthog.ui.activity.field.description', field);
        case 'severity': return text('plugins.posthog.ui.activity.field.severity', field);
        default: return field;
    }
}

/**
 * One PostHog record as a timeline event: PostHog's activity word is the sentence and
 * the fields it changed are its quiet detail.
 */
function posthogActivityEvent(row: PosthogProjectedActivityRecord, text: PluginTranslate): TriageActivityEventV1 {
    const actor = activityActorLabel(row);
    const kind = row.activity === 'created' || row.changedFields.includes('status')
        ? 'state'
        : row.changedFields.includes('assignee') ? 'assignment' : 'other';
    return {
        id: row.id,
        atMs: row.atMs ?? null,
        kind,
        ...(actor === null ? {} : { actor }),
        summary: posthogActivityWord(row.activity, text),
        ...(row.changedFields.length === 0 ? {} : { detail: row.changedFields.map((field) => posthogActivityField(field, text)).join(', ') }),
    };
}

function ActivityFooter({
    controller,
}: Readonly<{ controller: PosthogActivityControllerV1 }>): React.ReactElement | null {
    const text = usePluginTranslation();
    const { state } = controller;
    const covered = state.rows.length;
    // Healthy is quiet: a history read whole needs no count under it. Otherwise one calm line says what is shown.
    const partial = state.totalCount !== null && covered < state.totalCount;
    if (!partial && state.omittedRowCount === 0 && state.incomplete === null) return null;
    return (
        <Text variant="micro" tone="neutral" value={[
            partial ? text('plugins.posthog.ui.activity.showing', 'Showing {covered} of {total} events.',
                { covered, total: state.totalCount ?? covered }) : null,
            state.omittedRowCount === 0 ? null
                : text('plugins.posthog.ui.activity.unshown', '{count} couldn’t be shown.', { count: state.omittedRowCount }),
            // A walk that stopped short has the shape of an exhausted one (no Load more) and the opposite meaning.
            state.incomplete === null ? null
                : text('plugins.posthog.ui.activity.older', 'PostHog keeps older events this list doesn’t reach.'),
        ].filter((line): line is string => line !== null).join(' ')} />
    );
}

/**
 * The Activity plane.
 *
 * It is the only panel here that reads its own route, and the only one that keeps
 * nothing: the controller's lifetime is this panel's active interval, so a leave aborts
 * the page and discards the rows rather than leaving a reader looking at records nobody
 * is reading any more.
 *
 * Its three settled outcomes are deliberately distinct on screen. An issue with no
 * recorded activity says so; a read that failed says that instead, keeping whatever rows
 * were already visible; and a permission failure names itself, because this is the one
 * read in this source that needs `activity_log:read` and no stable missing-scope
 * discriminator has been characterized.
 */
function ActivityPanel({
    controller,
    locale,
    nowMs,
}: Readonly<{
    controller: PosthogActivityControllerV1;
    locale: string;
    nowMs: number;
}>): React.ReactElement {
    const text = usePluginTranslation();
    const { state } = controller;

    if (state.kind === 'idle' || state.kind === 'loading') {
        return <LoadingState title="Reading this issue’s activity" titleKey="plugins.posthog.ui.readingActivity" />;
    }
    if (state.kind === 'unavailable') {
        return (
            <ErrorState
                title="Activity is unavailable"
                titleKey="plugins.posthog.ui.activityUnavailable"
                description={state.failure === null
                    ? text('plugins.posthog.ui.readFailed', 'PostHog could not complete this read.')
                    : state.failure.code}
                action={<TriageSourceReadFailureDetails failures={[state.failure]} />}
            />
        );
    }

    return (
        <TriageActivityTimeline
            accessibilityLabel="Recorded activity for this PostHog issue"
            accessibilityLabelKey="plugins.posthog.ui.activityLabel"
            events={state.rows.map((row) => posthogActivityEvent(row, text))}
            locale={locale}
            nowMs={nowMs}
            {...(state.failure === null
                ? {}
                : {
                    header: (
                        <><Banner
                            tone="warning"
                            title="Showing the activity read so far"
                            titleKey="plugins.posthog.ui.partialActivity"
                            description={state.failure.code}
                        /><TriageSourceReadFailureDetails failures={[state.failure]} /></>
                    ),
                })}
            empty={state.omittedRowCount === 0 && state.incomplete === null
                ? (
                    <EmptyState
                        title="No recorded activity"
                        titleKey="plugins.posthog.ui.noActivity"
                        description="PostHog has recorded no changes to this issue."
                        descriptionKey="plugins.posthog.ui.noActivity.description"
                    />
                )
                : (
                    // Rows the page consumed but could not read, or a walk that stopped
                    // before the end, are not "PostHog has recorded no changes": that
                    // sentence is a claim about the provider that this read cannot make.
                    <EmptyState
                        title="No readable activity"
                        titleKey="plugins.posthog.ui.noReadableActivity"
                        description="PostHog answered for this issue, but none of the records on the pages read could be shown here."
                        descriptionKey="plugins.posthog.ui.noReadableActivity.description"
                    />
                )}
            continuations={state.canLoadMore
                ? [{
                    key: 'activity',
                    title: 'Load more activity',
                    titleKey: 'plugins.posthog.ui.loadMoreActivity',
                    pending: state.pending,
                    onLoadMore: controller.loadMore,
                }]
                : []}
            footer={<ActivityFooter controller={controller} />}
        />
    );
}

/**
 * The Activity panel's own mount point.
 *
 * `usePosthogActivityController` reads the enclosing panel's active interval, which only
 * exists inside a mounted panel. Keeping the hook here rather than in the detail body is
 * what makes "leaving discards it" a structural fact instead of a convention.
 */
function ActivityTab({
    input,
    locale,
    nowMs,
}: Readonly<{
    input: TriageDetailSurfaceInputV1;
    locale: string;
    nowMs: number;
}>): React.ReactElement {
    const controller = usePosthogActivityController(input);
    return <ActivityPanel controller={controller} locale={locale} nowMs={nowMs} />;
}

/**
 * The person's native issue writes: the source's own Actions as host controls, offered only where
 * they would change the issue. Assignment and status writes share the same settlement group.
 */
function PosthogIssueWrites({ input, presentation, assignment, reading, refresh }: Readonly<{
    input: TriageDetailSurfaceInputV1;
    /** The live state when the live read disagrees with the observation, else the observation's. */
    presentation: TriageDetailSurfaceInputV1['observation']['snapshot']['state']['presentation'];
    assignment: PosthogAssignmentReadV1 | undefined;
    reading: boolean;
    refresh: () => void;
}>): React.ReactElement | null {
    const request = useTriageDetailRequest(input);
    const writes = React.useMemo((): readonly TriageSourceWriteV1[] => {
        const target = PosthogIssueWriteInputV1Schema.safeParse({ v: 1, ...request });
        const writeInput = target.success ? target.data : null;
        const write = (id: 'resolve' | 'suppress' | 'unsuppress', copy: Pick<TriageSourceWriteV1,
            'title' | 'titleKey' | 'appliedTitle' | 'appliedTitleKey'>): TriageSourceWriteV1 => ({
            id, action: { pluginId: POSTHOG_PLUGIN_ID, localId: POSTHOG_ACTION_IDS[id] }, input: writeInput,
            variant: 'secondary', ...copy,
        });
        const resolve = write('resolve', { title: 'Resolve', titleKey: 'plugins.posthog.ui.write.resolve',
            appliedTitle: 'Resolved in PostHog', appliedTitleKey: 'plugins.posthog.ui.write.resolved' });
        const suppress = write('suppress', { title: 'Suppress', titleKey: 'plugins.posthog.ui.write.suppress',
            appliedTitle: 'Suppressed in PostHog', appliedTitleKey: 'plugins.posthog.ui.write.suppressed' });
        const unsuppress = write('unsuppress', { title: 'Unsuppress', titleKey: 'plugins.posthog.ui.write.unsuppress',
            appliedTitle: 'Active again in PostHog', appliedTitleKey: 'plugins.posthog.ui.write.unsuppressed' });
        return presentation === 'active' ? [resolve, suppress]
            : presentation === 'resolved' ? [suppress]
                : presentation === 'suppressed' ? [unsuppress] : [];
    }, [presentation, request]);
    const webUrl = input.observation.locator.webUrl;
    return <TriageSourceWrites key={`${input.observation.observedAtMs}:${presentation}`} writes={writes} sourceName="PostHog"
        {...(webUrl === undefined ? {} : { sourceUrl: webUrl })}>
        {({ held, settle }) => <PosthogAssigneeProperty input={input} assignment={assignment} reading={reading}
            held={held} settle={settle} onRefresh={refresh} />}
    </TriageSourceWrites>;
}

function PosthogDetailBody({
    input,
    signal,
}: Readonly<{ input: TriageDetailSurfaceInputV1; signal: AbortSignal }>): React.ReactElement {
    const { locale } = useSurfaceContext();
    const text = usePluginTranslation();
    const [tab, setTab] = React.useState<PosthogDetailTabIdV1>('overview');
    // One render-time read, passed down as data, so no child owns a hidden clock.
    const nowMs = Date.now();

    const panel = input.panel ?? tab;
    const readPlanes = POSTHOG_DETAIL_TABS_V1.find(declaration => declaration.id === panel)?.readPlanes;
    const { live, reading, refresh } = useLiveEntry(
        input, signal, panel === 'actions' || readPlanes?.includes('entryMaterialization') === true,
    );
    const controller = usePosthogOccurrenceController(
        input, signal, readPlanes?.includes('detailInstanceSample') === true,
    );
    const openFrameStackTrace = useTriageDetailPanelOpener('stack-trace');
    const sessionTarget = React.useMemo(
        () => resolvePosthogSessionLinkTarget(input),
        [input],
    );
    const model = React.useMemo(
        () => projectPosthogDetailSurface(input, live),
        [input, live],
    );

    const writes = <PosthogIssueWrites input={input} assignment={live.kind === 'settled' ? live.assignment : undefined}
        reading={reading} refresh={refresh}
        presentation={model.nativeStateNow?.presentation ?? input.observation.snapshot.state.presentation} />;
    const panels: Readonly<Record<PosthogDetailTabIdV1, React.ReactNode>> = {
        overview: (
            <OverviewPanel
                model={model}
                controller={controller}
                locale={locale}
                nowMs={nowMs}
                story={input.panel !== undefined}
                // In a Triage panel the writes are the frame's `actions` panel, beside the header's own actions.
                writes={input.panel !== undefined ? null : writes}
                // In a Triage panel Stack trace is the frame's own panel (r0.42), so the frame selects it.
                onOpenStackTrace={input.panel !== undefined ? openFrameStackTrace : () => { setTab('stack-trace'); }}
            />
        ),
        occurrences: (
            <OccurrencesPanel controller={controller} locale={locale} nowMs={nowMs} />
        ),
        'stack-trace': <StackTracePanel input={input} controller={controller} />,
        'affected-sessions': <AffectedSessionsPanel controller={controller} sessionTarget={sessionTarget} />,
        // The Activity controller is created inside its own panel: its lifetime is the
        // panel's active interval, so hoisting it here would outlive the leave the
        // declaration promises.
        activity: <ActivityTab input={input} locale={locale} nowMs={nowMs} />,
    };

    // The Triage detail asked for one panel (r0.42): its frame draws the tabs.
    // Stack trace, occurrences and affected sessions are this source's own
    // tabs, declared after the shared ones.
    if (input.panel !== undefined) {
        return (
            <Screen safeArea>
                <TriageDetailPanel
                    scrollOwner={input.panelScrollOwner}
                    panel={input.panel}
                    retention={Object.fromEntries(POSTHOG_DETAIL_TABS_V1.map(
                        (declaration) => [declaration.id, declaration.retention] as const,
                    ))}
                    ariaLabel={text('plugins.posthog.ui.tabsLabel', 'PostHog issue detail')}
                    panels={{ ...panels, actions: writes }}
                />
            </Screen>
        );
    }

    return (
        <Screen safeArea>
            <Tabs
                value={tab}
                onValueChange={(next) => {
                    // The declarations are the only tab identities this body renders, so
                    // a value that is not one of them selects nothing rather than
                    // becoming a tab id by assertion.
                    const declared = POSTHOG_DETAIL_TABS_V1
                        .find((candidate) => candidate.id === next);
                    if (declared !== undefined) setTab(declared.id);
                }}
                ariaLabel={text('plugins.posthog.ui.tabsLabel', 'PostHog issue detail')}
            >
                {POSTHOG_DETAIL_TABS_V1.map((declaration) => (
                    <Tabs.Item
                        key={declaration.id}
                        value={declaration.id}
                        title={text(declaration.titleKey, declaration.title)}
                        // Stated, never inherited: the shared primitive would otherwise
                        // discard a panel this source means to keep.
                        retention={declaration.retention}
                    >
                        {panels[declaration.id]}
                    </Tabs.Item>
                ))}
            </Tabs>
        </Screen>
    );
}

function PosthogDetailSurface(context: RenderContext): React.ReactElement {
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
                    titleKey="plugins.posthog.ui.invalidInput"
                    description="Triage supplied a detail input this PostHog build does not accept."
                    descriptionKey="plugins.posthog.ui.invalidInput.description"
                />
            </Screen>
        );
    }

    return <TriageDetailInstance scrollOwner={admitted.input.panelScrollOwner}><PosthogDetailBody input={admitted.input} signal={context.signal} /></TriageDetailInstance>;
}

/** The manifest names this exact universal CommonJS export. */
export const renderSurface = defineUiSurface(PosthogDetailSurface);

import * as React from 'react';
import { captureSummaryFailed, type DatabaseCaptureQueryGetResultV1, type DatabaseCaptureSummaryV1 } from '@happier-dev/plugin-sdk/database';

import { useHappierCollection } from '../../presentation/collection/useCollection.js';
import { formatHappierDuration } from '../../presentation/data/dataModel.js';
import { useHappierColumnEdgeRemainder } from '../../presentation/layout/columnEdge.js';
import { HAPPIER_PAGE_METRICS } from '../../presentation/layout/pageMetrics.js';
import { Button } from '../Button.js';
import { Collection, type CollectionAnatomy, type CollectionDetailHeader, type CollectionDetailRenderContext, type CollectionRowActions } from '../Collection.js';
import { usePluginTranslation } from '../PluginUiProvider.js';
import { Stack } from '../Layout.js';
import { Text } from '../Text.js';
import { captureClockOf, captureTimeOf, displayDatabaseStatementShape } from './capturePresentation.js';

const EMPTY_SET: ReadonlySet<string> = new Set();
const summaryKey = (item: DatabaseCaptureSummaryV1) => item.id;

/** What an empty capture list says, on the sheet edge its rows' card and the tabs above it start on. */
export function CaptureEmptyLine(props: Readonly<{ value: string; testID?: string }>) {
  const insetPx = useHappierColumnEdgeRemainder(HAPPIER_PAGE_METRICS.sheetInsetPx);
  return (
    <Stack style={{ paddingHorizontal: insetPx }}>
      <Text tone="secondary" value={props.value} {...(props.testID ? { testID: props.testID } : {})} />
    </Stack>
  );
}

/**
 * A list whose rows open beside it (lab dbCapture-traces): the chosen row's detail stands beside the list where both
 * fit and is pushed in their place where they don't. Until the person picks a row the first one is shown beside the
 * list (never pushed), so a wide list always has a selection.
 */
export type CaptureListDetail<Item> = Readonly<{
  /** The row the person opened, or null to show the first beside the list. */
  openId: string | null;
  onOpenChange: (id: string | null) => void;
  render: (item: Item, context: CollectionDetailRenderContext) => React.ReactNode;
}>;

/** The next page of a list, when the read said there is one. */
export type CapturePageMore = Readonly<{ onPress: () => void; busy: boolean }>;

export function CaptureMoreButton(
  props: Readonly<{ more: CapturePageMore | null | undefined; testID: string }>,
) {
  const text = usePluginTranslation();
  if (!props.more) return null;
  return (
    <Button
      testID={props.testID}
      variant="secondary"
      size="small"
      busy={props.more.busy}
      disabled={props.more.busy}
      title={text('happier.plugin-ui.capture.older', 'Show older')}
      onPress={props.more.onPress}
    />
  );
}

/** The time at a row's end: tabular, never truncated. A failed row leads it with its status ("500 · 18 ms", lab). */
export function CaptureTimeMeta(
  props: Readonly<{
    ms: number | null | undefined;
    locale: string;
    failed?: boolean;
    status?: number | null;
  }>,
) {
  const time = props.ms === null || props.ms === undefined ? '—' : formatHappierDuration(props.ms, props.locale);
  return (
    <Text
      variant="meta"
      tone={props.failed ? 'danger' : 'secondary'}
      value={props.failed && props.status != null ? `${props.status} · ${time}` : time}
    />
  );
}

/**
 * The list beside a request's detail: room for a route and its time, the rest for the waterfall (lab dbCapture-traces,
 * about 300 of 1010). Below both minima the detail is pushed in the list's place.
 */
const CAPTURE_SPLIT = Object.freeze({ minListWidthPx: 280, minDetailWidthPx: 480, preferredListRatio: 0.3 });

/** The one list shape every capture view shares: the page's flat list, rows on the page's own scroller. */
export function CaptureList<Item>(
  props: Readonly<{
    testID: string;
    label: string;
    items: readonly Item[];
    loading: boolean;
    keyOf: (item: Item) => string;
    anatomy: CollectionAnatomy<Item>;
    empty: string;
    onOpen?: (item: Item) => void;
    useRowActions?: (item: Item) => CollectionRowActions;
    more?: CapturePageMore | null;
    /** `table` for figures compared down a column (Endpoints); a phone recomposes it to the list. */
    presentation?: 'table' | 'list';
    /**
     * The narrowest width the table reads at; narrower, the rows recompose to the list and their `byline` carries
     * the figures. Omitted, the table stands at any width and drops columns as it narrows.
     */
    tableMinWidth?: number;
    detail?: CaptureListDetail<Item>;
    /**
     * The open row's title band. Given it, the detail stands on the platform's body edge beside the list and pushed,
     * and a pushed detail is named by it; without it the detail draws its own edge (Traces).
     */
    detailHeader?: (item: Item) => CollectionDetailHeader;
  }>,
) {
  const { items, keyOf, onOpen, detail, detailHeader } = props;
  const byKey = React.useMemo(
    () => new Map(items.map((item) => [keyOf(item), item])),
    [items, keyOf],
  );
  // The person's pick while its row is listed; otherwise the row first shown, beside the list only. That row stays
  // while newer rows arrive above it, so the request being read is never swapped under the reader; it moves to the
  // first row only once it leaves the list.
  const picked = detail?.openId != null && byKey.has(detail.openId) ? detail.openId : null;
  const first = items[0];
  const [landing, setLanding] = React.useState<string | null>(null);
  const landingKey = landing !== null && byKey.has(landing) ? landing : first === undefined ? null : keyOf(first);
  if (detail !== undefined && landingKey !== landing) setLanding(landingKey);
  const openKey = detail === undefined ? null : picked ?? landingKey;
  const model = useHappierCollection({
    items,
    keyOf,
    openKey,
    onOpenChange: (key) => {
      if (detail) {
        detail.onOpenChange(key);
        return;
      }
      const item = key === null ? undefined : byKey.get(String(key));
      if (item && onOpen) onOpen(item);
    },
  });
  const renderDetail = React.useCallback(
    (key: string, context: CollectionDetailRenderContext) => {
      const item = byKey.get(String(key));
      return item && detail ? detail.render(item, context) : null;
    },
    [byKey, detail],
  );
  const headerOf = React.useCallback(
    (key: string) => {
      const item = byKey.get(key);
      return item && detailHeader ? detailHeader(item) : { title: props.label };
    },
    [byKey, detailHeader, props.label],
  );
  const pager = props.more ? <CaptureMoreButton more={props.more} testID={`${props.testID}.older`} /> : undefined;
  return (
    <Collection
      testID={props.testID}
      accessibilityLabel={props.label}
      model={model}
      anatomy={props.anatomy}
      presentation={props.presentation ?? 'list'}
      collapsedGroups={EMPTY_SET}
      loading={props.loading && items.length === 0}
      {...(props.useRowActions ? { useRowActions: props.useRowActions } : {})}
      empty={<CaptureEmptyLine value={props.empty} />}
      scroll="page"
      {...(detail
        ? {
            // The rows and the chosen one's detail share the page (lab dbCapture-traces: a short list, a wide detail).
            detail: 'auto' as const,
            // A pushed detail returns to this list by name ("‹ Traces"), not a bare Back beside the page's own.
            detailBackLabel: props.label,
            detailOpenIntent: picked === null ? ('landing' as const) : ('explicit' as const),
            renderDetail,
            ...(detailHeader ? { detailHeader: headerOf } : {}),
            minListWidth: CAPTURE_SPLIT.minListWidthPx,
            minDetailWidth: CAPTURE_SPLIT.minDetailWidthPx,
            preferredListRatio: CAPTURE_SPLIT.preferredListRatio,
          }
        : {
            // The list is the whole answer here: no detail beside it, rows on the page's own scroller.
            detail: 'none' as const,
            minListWidth: props.tableMinWidth ?? 0,
            minDetailWidth: 0,
            preferredListRatio: 1,
          })}
      afterRows={items.length > 0 ? pager : undefined}
      footer={items.length === 0 ? pager : undefined}
    />
  );
}

/**
 * Queries: each statement the app ran, its shape, where and when, its time at the row's end. A host that shows one
 * statement's detail (Workbench Insights) opens it beside the list through `detail`, as Traces does.
 */
export function CaptureQueries(
  props: Readonly<{
    items: readonly DatabaseCaptureSummaryV1[];
    loading: boolean;
    locale: string;
    more?: CapturePageMore | null;
    detail?: CaptureListDetail<DatabaseCaptureSummaryV1>;
    onOpen?: (item: DatabaseCaptureSummaryV1) => void;
    /** The groups page already shows the statement shape. */
    statementExecutions?: true;
  }>,
) {
  const text = usePluginTranslation();
  const { locale, statementExecutions } = props;
  const { facts, shape } = React.useMemo(() => {
    return {
      facts: (item: DatabaseCaptureSummaryV1) =>
        (statementExecutions
          ? [[item.endpointMethod, item.endpointRoute].filter(Boolean).join(' '), item.serviceName]
          : [item.serviceName, captureTimeOf(locale, item.at)])
          .filter(Boolean)
          .join(' · '),
      shape: (item: DatabaseCaptureSummaryV1) => {
        // One request runs the statement many times in a second: the clock to the millisecond tells them apart.
        if (statementExecutions) return captureClockOf(locale, item.at);
        if (item.kind === 'transaction') {
          switch (item.outcome) {
            case 'commit': return text('happier.plugin-ui.capture.transactionCommitted', 'Transaction · committed');
            case 'rollback': return text('happier.plugin-ui.capture.transactionRolledBack', 'Transaction · rolled back');
            case 'incomplete': return text('happier.plugin-ui.capture.transactionIncomplete', 'Transaction · incomplete');
            default: return text('happier.plugin-ui.capture.transaction', 'Transaction');
          }
        }
        return item.shape == null
          ? text('happier.plugin-ui.capture.unnamedQuery', 'Statement')
          : displayDatabaseStatementShape(item.shape);
      },
    };
  }, [locale, statementExecutions, text]);
  const anatomy = React.useMemo<
    CollectionAnatomy<DatabaseCaptureSummaryV1>
  >(() => {
    return {
      glyph: () => null,
      loadingGlyph: false,
      title: shape,
      titleIdentifier: !statementExecutions,
      byline: facts,
      titleMeta: (item) => (
        <CaptureTimeMeta
          ms={item.durationMs}
          locale={locale}
          failed={captureSummaryFailed(item)}
        />
      ),
      titleMetaAlign: 'row',
      accessibilityLabel: (item) => [shape(item), facts(item)].filter(Boolean).join(', '),
      testID: (item) => `telemetry.capture.query.${item.id}`,
      columnTitles: {
        title: text('happier.plugin-ui.capture.statement', 'Statement'),
      },
    };
  }, [facts, locale, shape, statementExecutions, text]);
  // The open statement is named by its shape, with where and when under it; its full SQL is the body.
  const detailHeader = React.useCallback(
    (item: DatabaseCaptureSummaryV1) => ({ title: shape(item), subtitle: facts(item) }),
    [facts, shape],
  );
  return (
    <CaptureList
      testID="telemetry.capture.queries"
      label={text('happier.plugin-ui.capture.queries', 'Queries')}
      items={props.items}
      loading={props.loading}
      keyOf={summaryKey}
      anatomy={anatomy}
      empty={text(
        'happier.plugin-ui.capture.noQueries',
        'No queries in this window',
      )}
      {...(props.detail ? { detail: props.detail } : {})}
      {...(props.onOpen ? { onOpen: props.onOpen } : {})}
      detailHeader={detailHeader}
      more={props.more ?? null}
    />
  );
}

/** The already-masked detail returned by Capture's finite query read, shared by worktree and Environment hosts. */
export function CaptureQueryDetail({ detail }: Readonly<{
  detail: Extract<DatabaseCaptureQueryGetResultV1, { ok: true }>['detail'];
}>) {
  const text = usePluginTranslation();
  const unavailable = text('happier.plugin-ui.capture.notCaptured', 'Not captured');
  const display = (value: unknown) => value == null ? unavailable
    : typeof value === 'string' ? value : JSON.stringify(value);
  const span = detail?.span;
  const database = span && typeof span === 'object' && !Array.isArray(span) ? span.database : null;
  const otlp = database && typeof database === 'object' && !Array.isArray(database) ? database : null;
  const sql = detail?.sql || otlp?.maskedSql;
  const outcome = detail?.transactionOutcome === undefined ? null : (
    <Stack gap="small">
      <Text variant="label" value={text('happier.plugin-ui.capture.transactionOutcome', 'Transaction outcome')} />
      <Text value={display(detail.transactionOutcome)} />
    </Stack>
  );
  // A transaction row has no statement of its own: its stored detail is its outcome, with no SQL, parameters or error.
  if (outcome && !sql) return outcome;
  return <Stack gap="medium">
    <Text variant="code" value={typeof sql === 'string' ? displayDatabaseStatementShape(sql) : unavailable} />
    <Stack gap="small">
      <Text variant="label" value={text('happier.plugin-ui.capture.maskedParameters', 'Masked parameters')} />
      <Text variant="code" value={display(detail?.parameters ?? otlp?.maskedParameters)} />
    </Stack>
    <Stack gap="small">
      <Text variant="label" value={text('happier.plugin-ui.capture.queryError', 'Error')} />
      <Text variant="code" value={display(detail?.error)} />
    </Stack>
    {outcome}
  </Stack>;
}

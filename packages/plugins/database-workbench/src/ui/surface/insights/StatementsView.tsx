import * as React from 'react';
import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import {
  displayDatabaseStatementShape,
  CapacityBar,
  Collection,
  useHappierCollection,
  useHappierCollectionLayout,
  type CollectionAnatomy,
  type CollectionField,
} from '@happier-dev/plugin-ui/components';
import {
  ContentInset,
  Metric,
  Row,
  Stack,
  Text,
  usePluginTheme,
  usePluginTranslation,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { WorkbenchProvider, useWorkbenchInstance } from '../../hooks.js';
import { formatCount, formatDuration, formatPercent } from './format.js';
import { type DetailIsPageChange, useDetailIsPage } from './detailIsPage.js';
import { StatementDetail } from './StatementDetail.js';
import { summarizeChanges, summarizeTotals, type StatementView } from './statements.js';

const EMPTY_SET: ReadonlySet<string> = new Set();
const statementKey = (view: StatementView) => view.row.key;

/** What a list row says changed since your last look; a table gives it a column of its own. */
function statementComparison(view: StatementView, translate: PluginTranslate): string | null {
  const mean = formatDuration(view.change?.meanTimeMs);
  if (mean !== null) {
    return translate('plugins.database.insights.meanSinceLine', 'mean {mean} since your last look', { mean });
  }
  return view.isNew
    ? translate('plugins.database.insights.newLine', 'new since your last look')
    : null;
}

/**
 * A list row's quiet second line (a phone, or a list beside an opened statement). It draws no Calls or Mean column, so
 * it says them first, then what changed since your last look (lab dbInsights/statementsp "18,420 calls · 41.2 ms").
 */
export function statementByline(
  view: StatementView,
  translate: PluginTranslate,
): string {
  const parts: string[] = [];
  const calls = formatCount(view.row.calls) ?? view.row.calls;
  parts.push(
    view.row.calls === '1'
      ? translate('plugins.database.insights.oneCallLine', '1 call')
      : translate('plugins.database.insights.callsLine', '{calls} calls', { calls }),
  );
  const mean = formatDuration(view.meanMs);
  if (mean !== null) parts.push(mean);
  const comparison = statementComparison(view, translate);
  if (comparison !== null) parts.push(comparison);
  return parts.join(' · ');
}

export function statementTitle(
  view: StatementView,
  translate: PluginTranslate,
): string {
  return (
    (view.row.shape === undefined ? undefined : displayDatabaseStatementShape(view.row.shape)) ??
    translate(
      'plugins.database.insights.shapeHiddenTitle',
      'Statement text hidden',
    )
  );
}

/** Four facts lead when the comparison covers rows; otherwise the list stands alone (no invented totals). */
const SinceLastLook = React.memo(function SinceLastLook(
  props: Readonly<{ views: readonly StatementView[]; complete: boolean }>,
) {
  const translate = usePluginTranslation();
  const changes = React.useMemo(() => summarizeChanges(props.views), [props.views]);
  // A first look has no comparison yet: the glance row says the totals shown, so it always leads (review D-7b).
  const totals = React.useMemo(() => changes ? null : summarizeTotals(props.views), [changes, props.views]);
  const summary = changes ?? totals;
  const top = props.views[0];
  if (!summary || !top) return null;
  // The calls figure is what changed since the last look, or (first look) the calls in the statements shown.
  // Statements the last look did not have are outside that figure, so the caption counts them beside it.
  const added = changes ? props.views.filter(view => view.isNew).length : 0;
  const scope = changes
    ? added > 0
      ? translate('plugins.database.insights.sinceLastLookWithNew', 'since your last look · {count} new', { count: added })
      : translate('plugins.database.insights.sinceLastLook', 'since your last look')
    : translate('plugins.database.insights.inStatementsShown', 'in the statements shown');
  return (
    <ContentInset>
      <Row gap="large" wrap>
        <Metric
          size="stat"
          showLabel
          label={translate('plugins.database.insights.calls', 'Calls')}
          value={
            formatCount(summary.calls.toString()) ?? summary.calls.toString()
          }
          // Said once for the facts beside it: both compare only the statements seen both times.
          caption={scope}
        />
        {summary.meanMs !== null ? (
          <Metric
            size="stat"
            showLabel
            label={translate('plugins.database.insights.meanTime', 'Mean time')}
            value={formatDuration(summary.meanMs) ?? ''}
          />
        ) : null}
        <Metric
          size="stat"
          showLabel
          label={translate(
            'plugins.database.insights.topShare',
            'Costliest statement',
          )}
          value={formatPercent(top.share) ?? ''}
          caption={
            props.complete
              ? translate(
                  'plugins.database.insights.ofStatementTime',
                  'of statement time',
                )
              : translate(
                  'plugins.database.insights.ofShownTime',
                  'of the time shown',
                )
          }
        />
      </Row>
    </ContentInset>
  );
});

/**
 * The summary leads the list. Where an opened statement is the page (a phone's push), the statement stands alone:
 * a list's lead above a pushed detail would stack the two (ui-craft "lists push details").
 */
const StatementsLead = React.memo(function StatementsLead(
  props: Readonly<{ views: readonly StatementView[]; complete: boolean; mysqlPreparedStatementsNotice: boolean }>,
) {
  const translate = usePluginTranslation();
  if (useHappierCollectionLayout()?.composition === 'detail') return null;
  return <>
    <SinceLastLook views={props.views} complete={props.complete} />
    {props.mysqlPreparedStatementsNotice ? <ContentInset>
      <Text tone="secondary" value={translate('plugins.database.insights.mysqlPreparedStatements',
        'MySQL statement statistics can omit prepared statements.')} />
    </ContentInset> : null}
  </>;
});

/** The statement's share of the time shown as a bar; the share's words are its accessible name. */
function ShareBar(props: Readonly<{ view: StatementView }>) {
  const theme = usePluginTheme();
  const translate = usePluginTranslation();
  return (
    <CapacityBar
      theme={theme}
      size="inline"
      showCaption={false}
      // A share is context for the row, not a state: muted ink, as a request's waterfall draws its steps (lab
      // dbInsights/statements); a full-ink bar out-shouted the statement it measures.
      color={theme.colors.mutedText}
      label={translate('plugins.database.insights.shareLabel', '{share} of time', {
        share: formatPercent(props.view.share) ?? '',
      })}
      value={Math.round(props.view.share * 1000) / 10}
      capacity={100}
    />
  );
}

const SPAN_CELL = { alignSelf: 'stretch' } as const;

// Shares line up down the column whatever their digits, so the bars before them start and end together.
const SHARE_CELL = { width: 44, alignItems: 'flex-end' } as const;
const TIME_CELL = { width: 76, alignItems: 'flex-end' } as const;

/**
 * Total time under its title at the column's end, led by its share of the time shown: the bar, the share, then the
 * value, so a table row reads where the time goes at rest (lab dbInsights/statements), as a list row's bar under its
 * statement does. A table row has one exact height, so the cell never takes a second line, whatever the reader's
 * text size.
 */
function TotalTime(props: Readonly<{ view: StatementView }>) {
  return (
    // This row spans the cell so the bar has the column's width to fill.
    <Row gap="small" align="center" style={SPAN_CELL}>
      <Stack grow><ShareBar view={props.view} /></Stack>
      <Stack style={SHARE_CELL}>
        <Text variant="meta" tone="secondary" numberOfLines={1} value={formatPercent(props.view.share) ?? ''} />
      </Stack>
      <Stack style={TIME_CELL}>
        <Text variant="body" numberOfLines={1} value={formatDuration(props.view.row.totalTimeMs) ?? ''} />
      </Stack>
    </Row>
  );
}

function rowsPerCallLabel(view: StatementView): string {
  if (view.rowsPerCall === null) return '—';
  const rows = Math.round(view.rowsPerCall);
  return formatCount(rows) ?? String(rows);
}

// The bar stands clear of the row's hairline, so a full bar never reads as an underline.
const BYLINE = { paddingBottom: 4 } as const;

/** The second line under the shape, then its share of time as a bar across the statement column. */
function StatementByline(props: Readonly<{ view: StatementView }>) {
  const translate = usePluginTranslation();
  const line = statementByline(props.view, translate);
  return (
    <Stack gap="xsmall" style={BYLINE}>
      {line ? <Text variant="meta" tone="secondary" value={line} numberOfLines={1} /> : null}
      <ShareBar view={props.view} />
    </Stack>
  );
}

/** The opened statement, and whether it is the page (pushed over its list on a phone). */
function StatementPage(props: Readonly<{ isPage: boolean; onDetailIsPageChange?: DetailIsPageChange; children: React.ReactNode }>) {
  useDetailIsPage(props.isPage, props.onDetailIsPageChange);
  return props.children;
}

/**
 * Where the database spends its time: statements by total time, the producer's ranking (P4 §9: no thresholds).
 * A statement opens in the details pane; on a phone it pushes.
 */
export function StatementsView(
  props: Readonly<{
    views: readonly StatementView[];
    complete: boolean;
    mysqlPreparedStatementsNotice: boolean;
    loading: boolean;
    descriptor: DatabaseDescriptorV1;
    onOpenConsole?: (sql: string) => void;
    onDetailIsPageChange?: DetailIsPageChange;
  }>,
) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const [openKey, setOpenKey] = React.useState<string | null>(null);
  const model = useHappierCollection({
    items: props.views,
    keyOf: statementKey,
    openKey,
    onOpenChange: setOpenKey,
  });
  // A first look has nothing to compare, so the table draws no empty column for it.
  const compared = props.views.some((view) => view.isNew || view.change !== undefined);
  const anatomy = React.useMemo<CollectionAnatomy<StatementView>>(() => {
    const fields: CollectionField<StatementView>[] = [
      {
        key: 'calls',
        title: translate('plugins.database.insights.calls', 'Calls'),
        minWidth: 64,
        priority: 2,
        align: 'end',
        render: (view) => (
          <Text
            variant="body"
            value={formatCount(view.row.calls) ?? view.row.calls}
          />
        ),
      },
      {
        key: 'mean',
        title: translate('plugins.database.insights.mean', 'Mean'),
        // A whole duration ("14 min 58 s") on one line.
        minWidth: 84,
        priority: 1,
        align: 'end',
        render: (view) => (
          <Text variant="body" numberOfLines={1} value={formatDuration(view.meanMs) ?? '—'} />
        ),
      },
      ...(compared ? [{
        key: 'since',
        // Beside Mean, which covers the whole time the statistics do: the same figure for the calls since.
        title: translate('plugins.database.insights.sinceLookTitle', 'Since last look'),
        minWidth: 100,
        priority: 1.5,
        align: 'end' as const,
        render: (view: StatementView) => (
          <Text variant="body" numberOfLines={1} value={formatDuration(view.change?.meanTimeMs)
            ?? (view.isNew ? translate('plugins.database.insights.newTitle', 'New') : '—')} />
        ),
      }] : []),
      {
        key: 'rows',
        title: translate('plugins.database.insights.rowsPerCall', 'Rows per call'),
        minWidth: 84,
        priority: 0,
        align: 'end',
        render: (view) => <Text variant="body" value={rowsPerCallLabel(view)} />,
      },
      {
        key: 'total',
        title: translate('plugins.database.insights.totalTime', 'Total time'),
        // A bar, the share and the value on one line.
        minWidth: 188,
        priority: 3,
        align: 'end',
        render: (view) => <TotalTime view={view} />,
      },
    ];
    return {
      glyph: () => null,
      loadingGlyph: false,
      testID: (view) => `database-insights-statement:${statementKey(view)}`,
      title: (view) => statementTitle(view, translate),
      titleIdentifier: true,
      byline: (view) => <StatementByline view={view} />,
      fields,
      accessibilityLabel: (view) => statementTitle(view, translate),
      columnTitles: {
        title: translate('plugins.database.insights.statement', 'Statement'),
      },
    };
  }, [compared, translate]);
  const viewsByKey = React.useMemo(() => {
    const map = new Map<string, StatementView>();
    for (let i = 0; i < props.views.length; i += 1) {
      const view = props.views[i]!;
      map.set(statementKey(view), view);
    }
    return map;
  }, [props.views]);
  const open = openKey ? viewsByKey.get(openKey) : undefined;
  const header = React.useMemo(
    () => <StatementsLead views={props.views} complete={props.complete} mysqlPreparedStatementsNotice={props.mysqlPreparedStatementsNotice} />,
    [props.views, props.complete, props.mysqlPreparedStatementsNotice],
  );
  const { descriptor, onOpenConsole } = props;
  // Collection also renders while its panes lay out. Only a new statement or its inputs rebuild the detail.
  const detail = React.useMemo(() => open === undefined ? null : (
    <WorkbenchProvider instance={instance}>
      <StatementDetail view={open} descriptor={descriptor}
        {...(onOpenConsole === undefined ? {} : { onOpenConsole })} />
    </WorkbenchProvider>
  ), [descriptor, instance, onOpenConsole, open]);
  return (
    <Stack gap="large" grow>
      <Collection
        testID="database-insights-statements"
        header={header}
        accessibilityLabel={translate(
          'plugins.database.insights.statements',
          'Statements',
        )}
        model={model}
        anatomy={anatomy}
        presentation="table"
        detail="auto"
        detailOpenIntent="explicit"
        collapsedGroups={EMPTY_SET}
        loading={props.loading && props.views.length === 0}
        empty={
          <ContentInset>
            <Text
              tone="secondary"
              value={translate(
                'plugins.database.insights.noStatements',
                'No statements yet. They appear here as your apps run them.',
              )}
            />
          </ContentInset>
        }
        minListWidth={420}
        minDetailWidth={340}
        preferredListRatio={0.62}
        detailBackLabel={translate('plugins.database.insights.statements', 'Statements')}
        detailHeader={() => ({
          title: translate('plugins.database.insights.statement', 'Statement'),
        })}
        renderDetail={(_key, { pushed }) => (
          <StatementPage isPage={pushed} onDetailIsPageChange={props.onDetailIsPageChange}>{detail}</StatementPage>
        )}
      />
    </Stack>
  );
}

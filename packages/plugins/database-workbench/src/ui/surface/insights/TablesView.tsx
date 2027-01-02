import { CatalogueReadFailure } from '../CatalogueReadFailure.js';
import * as React from 'react';
import type { DatabaseRelationV1, DatabaseStatsObservationV1 } from '@happier-dev/plugin-sdk/database';
import {
  Collection,
  formatHappierDataBytes,
  useHappierCollection,
  type CollectionAnatomy,
  type CollectionField,
} from '@happier-dev/plugin-ui/components';
import {
  ContentInset,
  Item,
  ItemGroup,
  ScrollArea,
  Select,
  Stack,
  Text,
  usePluginTranslation,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { useDatabaseRelations, useDatabaseSchemaStats, useWorkbenchInstance } from '../../hooks.js';
import { isDatabaseIndexUnused } from '../../../insights/presentation.js';
import { CataloguePagination } from '../CataloguePagination.js';
import { approxRowsLabel } from '../sizes.js';
import { formatAgo, formatPercent, ratio } from './format.js';
import { InsightsSetup } from './InsightsSetup.js';

type TableRow = Extract<
  DatabaseStatsObservationV1,
  { status: 'available'; group: 'tables' }
>['data'][number];
const tableRowKey = (row: TableRow) => row.relation.name;
type IndexRow = Extract<
  DatabaseStatsObservationV1,
  { status: 'available'; group: 'indexes' }
>['data'][number];
const EMPTY_SET: ReadonlySet<string> = new Set();
const NO_ROWS: readonly never[] = Object.freeze([]);

function bytes(value: string | undefined): string | null {
  if (value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number)
    ? formatHappierDataBytes(number, { kind: 'storage' })
    : null;
}

/** The figures a table's statistics and a table's finding both carry; what the engine doesn't report is absent. */
type TableFigures = Pick<TableRow, 'estimatedRows' | 'liveRows' | 'deadRows' | 'sequentialScans' | 'indexScans'>
  & Readonly<{ size?: Readonly<{ bytes: string }> }>;

/** Dead rows as a share of all rows the table holds; unknown stays unknown. */
function deadShare(row: TableFigures): number | null {
  if (row.deadRows === undefined || row.liveRows === undefined) return null;
  return ratio(row.deadRows, (BigInt(row.liveRows) + BigInt(row.deadRows)).toString());
}

/** Index-scan evidence (D27 #5): how many scans read the whole table. Evidence only, never advice. */
function scanLine(row: TableFigures, translate: PluginTranslate): string | null {
  if (row.sequentialScans === undefined || row.indexScans === undefined)
    return null;
  const share = ratio(
    row.sequentialScans,
    (BigInt(row.sequentialScans) + BigInt(row.indexScans)).toString(),
  );
  if (share === null) return null;
  return translate(
    'plugins.database.insights.seqShare',
    '{share} of scans read the whole table',
    {
      share: formatPercent(share) ?? '',
    },
  );
}

/** A table's size in rows: the catalogue's estimate, as the rail and Overview say it, else the statistics' live rows. */
const rowsLabel = (row: TableFigures) => approxRowsLabel(row.estimatedRows ?? row.liveRows);

function tableByline(row: TableFigures, translate: PluginTranslate): string {
  const rows = rowsLabel(row);
  return [
    rows !== undefined
      ? translate('plugins.database.insights.rowsApprox', '{rows} rows', { rows })
      : null,
    scanLine(row, translate),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** One table's figures in words, for a finding's row and its detail; null where the database reports none. */
export function describeTableFigures(row: TableFigures, translate: PluginTranslate) {
  const size = bytes(row.size?.bytes);
  return {
    size,
    rows: rowsLabel(row) ?? null,
    dead: formatPercent(deadShare(row)),
    scans: scanLine(row, translate),
    byline: [size, tableByline(row, translate)].filter(Boolean).join(' · ') || null,
  };
}

/** Rows, Size and Dead rows, as every list of tables draws them. */
export function tableFigureFields<Item>(figures: (item: Item) => TableFigures, translate: PluginTranslate): CollectionField<Item>[] {
  return [
    {
      // A table names its size in rows first (lab dbInsights-health "1.2M rows"); a phone says it in the byline.
      key: 'rows',
      title: translate('plugins.database.insights.rows', 'Rows'),
      minWidth: 90,
      priority: 4,
      align: 'end',
      render: (item) => <Text variant="body" value={rowsLabel(figures(item)) ?? '—'} />,
    },
    {
      key: 'size',
      title: translate('plugins.database.insights.size', 'Size'),
      minWidth: 90,
      priority: 3,
      align: 'end',
      render: (item) => <Text variant="body" value={bytes(figures(item).size?.bytes) ?? '—'} />,
    },
    {
      key: 'dead',
      title: translate('plugins.database.insights.deadRows', 'Dead rows'),
      minWidth: 96,
      priority: 2,
      align: 'end',
      render: (item) => <Text variant="body" value={formatPercent(deadShare(figures(item))) ?? '—'} />,
    },
  ];
}

function vacuumText(row: TableRow, translate: PluginTranslate): string {
  const manual = Date.parse(row.lastVacuum ?? '');
  const automatic = Date.parse(row.lastAutovacuum ?? '');
  const latest = manual > automatic || !Number.isFinite(automatic) ? manual : automatic;
  return formatAgo(translate, latest) ?? translate('plugins.database.insights.never', 'never');
}

function TablesCollection(
  props: Readonly<{
    rows: readonly TableRow[];
    loading: boolean;
    /** Only PostgreSQL leaves dead rows for a vacuum; another engine's tables show neither. */
    vacuums: boolean;
    footer?: React.ReactNode;
    onOpenTable?: (relation: DatabaseRelationV1) => void;
  }>,
) {
  const translate = usePluginTranslation();
  const model = useHappierCollection({
    items: props.rows,
    keyOf: tableRowKey,
    // A table opens its rows in the workbench.
    openKey: null,
    onOpenChange: (key) => {
      const row = props.rows.find((item) => item.relation.name === key);
      if (row) props.onOpenTable?.(row.relation);
    },
  });
  const anatomy = React.useMemo<CollectionAnatomy<TableRow>>(() => {
    const figures = tableFigureFields<TableRow>(row => row, translate);
    const fields: CollectionField<TableRow>[] = !props.vacuums ? figures.filter(field => field.key !== 'dead') : [
      ...figures,
      {
        key: 'vacuum',
        title: translate('plugins.database.insights.lastVacuum', 'Last vacuum'),
        minWidth: 110,
        priority: 1,
        align: 'end',
        render: (row) => (
          <Text
            variant="body"
            tone="secondary"
            value={vacuumText(row, translate)}
          />
        ),
      },
    ];
    return {
      glyph: () => null,
      loadingGlyph: false,
      title: (row) => row.relation.name,
      titleIdentifier: true,
      byline: (row) => tableByline(row, translate) || null,
      fields,
      accessibilityLabel: (row) => row.relation.name,
      columnTitles: {
        title: translate('plugins.database.insights.table', 'Table'),
      },
    };
  }, [props.vacuums, translate]);
  return (
    <Collection
      accessibilityLabel={translate(
        'plugins.database.insights.tables',
        'Tables',
      )}
      title={translate('plugins.database.insights.tables', 'Tables')}
      titleKind="section"
      // The section leads with its name, then what its order and its Dead rows mean (lab dbInsights-health).
      header={(slots) => (
        <ContentInset>
          <Stack gap="xsmall">
            {slots.title}
            <Text
              tone="secondary"
              value={props.vacuums ? translate(
                'plugins.database.insights.tablesDescription',
                'Biggest first. Dead rows are space a vacuum hasn’t reclaimed yet.',
              ) : translate('plugins.database.insights.tablesOrder', 'Biggest first')}
            />
          </Stack>
        </ContentInset>
      )}
      footer={props.footer}
      model={model}
      anatomy={anatomy}
      presentation="table"
      // The page scrolls: a list that scrolls itself has no height between the blocks around it.
      scroll="page"
      collapsedGroups={EMPTY_SET}
      loading={props.loading && props.rows.length === 0}
      empty={
        <ContentInset>
          <Text
            tone="secondary"
            value={translate(
              'plugins.database.insights.noTables',
              'No tables in this schema',
            )}
          />
        </ContentInset>
      }
      minListWidth={420}
      minDetailWidth={320}
      preferredListRatio={1}
    />
  );
}

/** Indexes the database never used for a read since its statistics started: evidence, not a verdict. */
function UnusedIndexes(props: Readonly<{ rows: readonly IndexRow[]; paged: boolean }>) {
  const translate = usePluginTranslation();
  const unused = props.rows.filter(
    isDatabaseIndexUnused,
  );
  if (unused.length === 0 && !props.paged) return null;
  return (
    <ItemGroup
      title={translate(
        'plugins.database.insights.unusedIndexes',
        'Indexes with no scans',
      )}
      description={translate(
        'plugins.database.insights.unusedIndexesLine',
        'No read has used these since statistics started. Each one still costs every write; check replicas and rare jobs before removing one.',
      )}
    >
      {unused.length === 0 && <Text tone="secondary" value={translate('plugins.database.insights.nothingFoundOnPage', 'Nothing found on this page')} />}
      {unused.map((row) => (
        <Item
          key={`${row.relation.name}.${row.name}`}
          title={row.name}
          // An index's name is an identifier: the code face, as the tables above draw theirs.
          identifier
          titleEllipsizeMode="middle"
          subtitle={[row.relation.name, bytes(row.bytes)]
            .filter(Boolean)
            .join(' · ')}
        />
      ))}
    </ItemGroup>
  );
}

/** Table and index health for one schema: catalog facts read on open, no time window. */
export function TablesView(props: Readonly<{ targetKey: string; onOpenTable?: (relation: DatabaseRelationV1) => void }>) {
  return <InsightsSchemaSelection targetKey={props.targetKey}>
    {schema => <SchemaHealth targetKey={props.targetKey} schema={schema}
      {...(props.onOpenTable ? { onOpenTable: props.onOpenTable } : {})} />}
  </InsightsSchemaSelection>;
}

export function InsightsSchemaSelection(props: Readonly<{
  targetKey: string; children: (schema: string) => React.ReactNode;
}>) {
  const translate = usePluginTranslation();
  const relations = useDatabaseRelations(props.targetKey);
  const [chosen, setChosen] = React.useState<string | null>(null);
  const schema = relations.schemas.find(item => item.name === chosen)?.name ?? relations.schemas[0]?.name;
  if (relations.status === 'unavailable') {
    return (
      <>
        <CatalogueReadFailure error={relations.error} refresh={relations.refresh} />
        <CataloguePagination kind="schemas" previousPage={relations.previousPage} />
      </>
    );
  }
  return (
    <Stack gap="large" grow>
      {relations.schemas.length > 1 ? (
        // A schema count is open-ended, so the choice is one bordered field select (ui-craft control table), on the
        // page's text edge with the section titles.
        <ContentInset>
          <Select
            label={translate('plugins.database.insights.schema', 'Schema')}
            presentation="field"
            options={relations.schemas.map((item) => ({
              value: item.name,
              label: item.name,
            }))}
            value={schema ?? ''}
            onChange={(value) => { if (typeof value === 'string') setChosen(value); }}
          />
        </ContentInset>
      ) : null}
      <CataloguePagination kind="schemas" previousPage={relations.previousPage} nextPage={relations.nextPage} />
      {schema ? props.children(schema) : null}
    </Stack>
  );
}

function SchemaHealth(props: Readonly<{ targetKey: string; schema: string; onOpenTable?: (relation: DatabaseRelationV1) => void }>) {
  const translate = usePluginTranslation();
  const vacuums = useWorkbenchInstance().target(props.targetKey).engine === 'postgresql';
  const tables = useDatabaseSchemaStats(props.targetKey, props.schema, 'tables');
  const indexes = useDatabaseSchemaStats(props.targetKey, props.schema, 'indexes');
  const tableObservation = tables.observation;
  const tableRows =
    tableObservation?.status === 'available' &&
    tableObservation.group === 'tables'
      ? tableObservation.data
      : NO_ROWS;
  const indexObservation = indexes.observation;
  const indexRows =
    indexObservation?.status === 'available' &&
    indexObservation.group === 'indexes'
      ? indexObservation.data
      : NO_ROWS;
  return (
    <ScrollArea><Stack gap="xlarge">
      {tableObservation?.status === 'unavailable' ? <InsightsSetup observation={tableObservation} />
        : tables.status === 'unavailable' ? <>
          <CatalogueReadFailure layout="centered" error={tables.error} refresh={tables.refresh}
            title={translate('plugins.database.insights.tablesFailed', 'Table statistics could not be read')} />
          <CataloguePagination kind="tables" previousPage={tables.previousPage} />
        </> : <TablesCollection rows={tableRows} vacuums={vacuums} loading={tables.status === 'loading'}
          footer={<CataloguePagination kind="tables" previousPage={tables.previousPage} nextPage={tables.nextPage} />}
          {...(props.onOpenTable ? { onOpenTable: props.onOpenTable } : {})} />}
      {indexes.status === 'unavailable' ? <CatalogueReadFailure error={indexes.error} refresh={indexes.refresh} />
        : <UnusedIndexes rows={indexRows} paged={indexObservation?.status === 'available' && Boolean(indexes.previousPage || indexes.nextPage)} />}
      <CataloguePagination kind="indexes" previousPage={indexes.previousPage} nextPage={indexes.nextPage} />
    </Stack></ScrollArea>
  );
}

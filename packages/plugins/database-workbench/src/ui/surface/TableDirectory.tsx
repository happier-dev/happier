import * as React from 'react';
import { ContentInset, Icon, Row, Stack, Text, usePluginTranslation } from '@happier-dev/plugin-ui';
import {
  Collection,
  useHappierCollection,
  type CollectionAnatomy,
  type CollectionField,
} from '@happier-dev/plugin-ui/components';
import {
  useDatabaseRelations,
  useDatabaseSchemaRelations,
  useWorkbenchInstance,
} from '../hooks.js';
import { approxRowsLabel, bytesLabel } from './sizes.js';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { CataloguePagination } from './CataloguePagination.js';

type DirectoryRow = ReturnType<
  typeof useDatabaseSchemaRelations
>['relations'][number];
const directoryRowKey = (row: DirectoryRow) => row.name;
type Sized = DirectoryRow &
  Readonly<{
    size?: Readonly<{
      bytes: string;
      tableBytes?: string;
      indexBytes?: string;
    }>;
  }>;

const EMPTY_SET: ReadonlySet<string> = new Set();

/** Biggest first (D27 #1); a table the producer could not size keeps its catalogue order after the sized ones. */
function sortBySize(relations: readonly Sized[]): Sized[] {
  const keyed: Array<{ row: Sized; bytes: bigint }> = [];
  for (let i = 0; i < relations.length; i += 1) {
    const row = relations[i]!;
    if (row.kind === 'view') continue;
    keyed.push({ row, bytes: row.size ? BigInt(row.size.bytes) : -1n });
  }
  keyed.sort((left, right) => (left.bytes === right.bytes ? 0 : left.bytes > right.bytes ? -1 : 1));
  return keyed.map((entry) => entry.row);
}

/**
 * The database Overview's table directory (D27 #1–2): name, the database's own row estimate, and data, index
 * and total bytes. It reads the same relation page the rail's open schema reads; no second catalogue demand.
 */
export function TableDirectory(props: Readonly<{ targetKey: string }>) {
  const { navigate } = useWorkbenchInstance();
  const schemas = useDatabaseRelations(props.targetKey);
  const schema = schemas.schemas[0]?.name;
  return (
    <>
      {schemas.status === 'unavailable' || schemas.status === 'stale' ? (
        <CatalogueReadFailure error={schemas.error} refresh={schemas.refresh} />
      ) : null}
      {schema ? (
        <SchemaDirectory
          targetKey={props.targetKey}
          schema={schema}
          onOpen={(name) =>
            void navigate({
              relation: { schema, name },
              mode: 'data',
            })
          }
        />
      ) : null}
    </>
  );
}

function SchemaDirectory(
  props: Readonly<{
    targetKey: string;
    schema: string;
    onOpen: (name: string) => void;
  }>,
) {
  const translate = usePluginTranslation();
  const page = useDatabaseSchemaRelations(props.targetKey, props.schema);
  const rows = React.useMemo(
    () => sortBySize(page.relations as readonly Sized[]),
    [page.relations],
  );
  // A database that keeps no row estimates or table sizes (SQLite) has nothing to say beside a name: its rows are names
  // alone, and the header says so instead of promising an order by size (lab p7AddNow/directory).
  const measured = React.useMemo(
    () => rows.some((row) => (row.approxRows !== undefined && row.approxRows !== null) || row.size !== undefined),
    [rows],
  );
  const { onOpen } = props;
  const onOpenChange = React.useCallback(
    (key: string | null) => {
      if (key) onOpen(String(key));
    },
    [onOpen],
  );
  const model = useHappierCollection({
    items: rows,
    keyOf: directoryRowKey,
    openKey: null,
    onOpenChange,
  });
  const anatomy = React.useMemo<CollectionAnatomy<Sized>>(() => {
    const figure = (
      key: string,
      title: string,
      value: (row: Sized) => string | null | undefined,
      minWidth: number,
      priority: number,
    ): CollectionField<Sized> => ({
      key,
      title,
      minWidth,
      priority,
      align: 'end',
      render: (row) => (
        <Text variant="body" value={value(row) ?? '—'} />
      ),
    });
    return {
      // Plain views hold no data and are left out; a materialized view stores rows, so it stays, marked as the view
      // it is (the rail marks it the same way).
      glyph: (row) => <Icon name={row.kind === 'table' ? 'table' : 'view'} tone="secondary" />,
      title: (row) => row.name,
      titleIdentifier: true,
      // Narrow (phone): the figures drop, so the row says its estimate and total under the name (lab directoryp).
      byline: measured ? (row, layout) => {
        if (layout?.fieldColumns) return null;
        const approx = approxRowsLabel(row.approxRows);
        return [
          approx &&
            translate('plugins.database.directory.rowsLine', '{rows} rows', { rows: approx }),
          bytesLabel(row.size?.bytes),
        ]
          .filter(Boolean)
          .join(' · ') || null;
      } : undefined,
      fields: measured ? [
        figure(
          'rows',
          translate('plugins.database.directory.rows', 'Rows'),
          (row) => approxRowsLabel(row.approxRows),
          88,
          4,
        ),
        figure(
          'data',
          translate('plugins.database.directory.data', 'Data'),
          (row) => bytesLabel(row.size?.tableBytes),
          88,
          2,
        ),
        figure(
          'indexes',
          translate('plugins.database.directory.indexes', 'Indexes'),
          (row) => bytesLabel(row.size?.indexBytes),
          88,
          1,
        ),
        figure(
          'total',
          translate('plugins.database.directory.total', 'Total'),
          (row) => bytesLabel(row.size?.bytes),
          88,
          3,
        ),
      ] : [],
      accessibilityLabel: (row) => row.name,
      columnTitles: {
        title: translate('plugins.database.directory.table', 'Table'),
      },
    };
  }, [measured, translate]);
  if (page.status === 'unavailable') {
    return (
      <>
        <CatalogueReadFailure error={page.error} refresh={page.refresh} />
        <CataloguePagination kind="tables" previousPage={page.previousPage} />
      </>
    );
  }
  return (
    <Collection
      accessibilityLabel={translate(
        'plugins.database.directory.title',
        'Tables',
      )}
      title={translate('plugins.database.directory.title', 'Tables')}
      titleKind="section"
      // The section leads with its name and count, then what the order means (lab p7AddNow/directory).
      header={(slots) => (
        <ContentInset>
          <Stack gap="xsmall">
            <Row gap="small" align="center">
              {slots.title}
              {rows.length > 0 ? <Text tone="secondary" variant="heading" value={String(rows.length)} /> : null}
            </Row>
            {page.status === 'stale' ? <CatalogueReadFailure error={page.error} refresh={page.refresh} /> : null}
            <Text
              tone="secondary"
              value={measured || rows.length === 0
                ? translate(
                  'plugins.database.directory.description',
                  'Biggest first. Row counts are the database’s own estimates, so they can be a little behind.',
                )
                : translate('plugins.database.directory.unmeasured', 'This database doesn’t estimate row counts or table sizes.')}
            />
          </Stack>
        </ContentInset>
      )}
      model={model}
      footer={<CataloguePagination kind="tables" nextPage={page.nextPage} previousPage={page.previousPage} />}
      anatomy={anatomy}
      presentation="table"
      collapsedGroups={EMPTY_SET}
      loading={page.status === 'loading' && rows.length === 0}
      empty={
        <ContentInset>
          <Text
            tone="secondary"
            value={translate(
              'plugins.database.directory.empty',
              'No tables in {schema}',
              { schema: props.schema },
            )}
          />
        </ContentInset>
      }
      scroll="page"
      minListWidth={420}
      minDetailWidth={320}
      preferredListRatio={1}
    />
  );
}

import * as React from 'react';
import {
  Button,
  ContentInset,
  IconButton,
  Icon,
  PageHeader,
  Row,
  Select,
  Stack,
  Text,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import { CollectionConditionTokens, useHappierCollectionLayout, useHappierPageChrome } from '@happier-dev/plugin-ui/components';
import {
  useRelationSummary,
  useWorkbenchInstance,
  useWorkbenchLocation,
} from '../hooks.js';
import { bytesLabel, formatCount } from './sizes.js';

/**
 * A relation's identity (name over schema, rows and size) and its one toolbar: the Data/Structure switch, then what
 * narrows and orders the rows (`filters`, the sort token), then `trailing` (Export) at its end; Refresh stands at the
 * title's end, where the lab keeps the relation's own actions. The row wraps on a phone (lab dbBrowse/grid, gridp).
 */
export function RelationHeader(
  props: Readonly<{
    targetKey: string;
    /** The rows' filters (tokens + Filter), in Data. */
    filters?: React.ReactNode;
    /** The row actions, in Data. */
    trailing?: React.ReactNode;
    /**
     * The row actions as page operations beside Refresh, where a phone's navigation folds them (lab dbBrowse/gridp:
     * the toolbar keeps the view and the filter on one line).
     */
    operations?: React.ReactNode;
    /** The row actions in the header's "…" on a wider page (lab dbBrowse/grid). */
    more?: React.ReactNode;
    /**
     * The rows have no key, so they can be added but not changed or removed: said once beside the toolbar, before
     * a row is opened (lab dbBrowse/noPk). `insert` says whether adding is still offered.
     */
    unkeyed?: Readonly<{ insert: boolean }>;
  }>,
) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const location = useWorkbenchLocation();
  const relation = location.relation!;
  const previous = location.fkTrail.at(-1);
  const layout = useHappierCollectionLayout();
  // A phone's stack header keeps Refresh among its actions; a wider page draws it at the toolbar's end (lab dbBrowse/grid).
  const folded = useHappierPageChrome()?.showsTitle === true;
  const { summary, estimatesUnavailable } = useRelationSummary(props.targetKey, relation,
    layout?.mode === 'split' || layout?.mode === 'measuring');
  const rows = formatCount(summary?.approxRows, { approximate: true, full: true });
  const size = bytesLabel(summary?.size?.bytes);
  // A view's structure is its query, so its second mode reads Definition (lab p7AddNow/viewDef).
  const isView = summary?.kind === 'view' || summary?.kind === 'matview';
  const modes = React.useMemo(
    () => [
      { value: 'data', label: translate('plugins.database.mode.data', 'Data') },
      {
        value: 'structure',
        label: isView
          ? translate('plugins.database.mode.definition', 'Definition')
          : translate('plugins.database.mode.structure', 'Structure'),
      },
    ],
    [isView, translate],
  );
  const sort = location.mode === 'data' ? location.sort[0] : undefined;
  const sortTokens = React.useMemo(
    () =>
      sort
        ? [
            {
              rowId: 'sort',
              fieldId: sort.column,
              field: sort.column,
              whole: false,
              operator: '',
              operatorChoices: [],
              value:
                sort.direction === 'desc'
                  ? translate('plugins.database.sort.descending', 'descending')
                  : translate('plugins.database.sort.ascending', 'ascending'),
              unknown: false,
              removable: true,
            },
          ]
        : [],
    [sort, translate],
  );
  const refresh = (
    <IconButton
      accessibilityLabel={translate('plugins.database.refresh', 'Refresh')}
      icon={<Icon name="refresh" />}
      onPress={() => instance.refresh(props.targetKey, relation)}
    />
  );
  return (
    <Stack gap="small">
      {previous ? (
        // D27 #3: a reference jump keeps the way back to the row it came from, as a line above the title (lab
        // dbBrowse/fk). It is not the header's identity mark, which would hold the title and its actions in a block.
        <ContentInset>
          <Row>
            <Button
              variant="plain"
              size="small"
              icon={<Icon name="back" tone="secondary" />}
              title={previous.relation.name}
              accessibilityLabel={translate('plugins.database.reference.back', 'Back to {table}', {
                table: previous.relation.name,
              })}
              onPress={() => void location.back()}
            />
          </Row>
        </ContentInset>
      ) : null}
      <PageHeader
        title={relation.name}
        meta={[
          { key: 'schema', text: relation.schema },
          ...(isView
            ? [
                {
                  key: 'kind',
                  text: translate('plugins.database.rail.view', 'view'),
                },
              ]
            : []),
          ...(rows
            ? [
                {
                  key: 'rows',
                  text: translate(
                    'plugins.database.directory.rowsLine',
                    '{rows} rows',
                    { rows },
                  ),
                },
              ]
            : []),
          ...(size ? [{ key: 'size', text: size }] : []),
          ...(estimatesUnavailable
            ? [{ key: 'estimates', text: translate('plugins.database.relation.estimatesUnavailable', 'Estimates unavailable') }]
            : []),
        ]}
        actions={
          <>
            {props.operations}
            {props.more}
            {folded ? refresh : null}
          </>
        }
      />
      {/* The toolbar stands on the page's text edge with the title and section titles (DESIGN "one set of measures"). */}
      <ContentInset>
        <Stack gap="small">
          <Row gap="small" align="center" wrap>
            <Select
              label={translate('plugins.database.mode.label', 'View')}
              presentation="segmented"
              options={modes}
              value={location.mode}
              onChange={(value) =>
                void location.navigate({
                  mode: value === 'structure' ? 'structure' : 'data',
                })
              }
            />
            {props.filters}
            {sortTokens.length > 0 ? (
              <CollectionConditionTokens
                testIDPrefix="database-sort"
                tokens={sortTokens}
                onRemove={() => void location.navigate({ sort: [] })}
                removeLabel={(column) =>
                  translate('plugins.database.sort.clear', 'Clear sort by {column}', { column })}
              />
            ) : null}
            <Stack grow />
            {props.trailing}
            {folded ? null : refresh}
          </Row>
          {isView && location.mode === 'data' ? (
            // A view's rows are a query's answer: say why they cannot be edited, with the way to its query
            // (lab dbBrowse/view).
            <Row gap="small" align="center" wrap>
              <Icon name="view" size="small" tone="secondary" />
              <Text
                variant="meta"
                tone="secondary"
                value={translate(
                  'plugins.database.relation.viewNote',
                  'A view shows the result of a query, so its rows can’t be edited here. Change the tables it reads instead.',
                )}
              />
              <Button
                variant="plain"
                size="small"
                title={translate('plugins.database.relation.showDefinition', 'Show definition')}
                onPress={() => void location.navigate({ mode: 'structure' })}
              />
            </Row>
          ) : null}
          {props.unkeyed && !isView && location.mode === 'data' ? (
            <Row gap="small" align="center" wrap>
              <Icon name="locked" size="small" tone="secondary" />
              <Text
                variant="meta"
                tone="secondary"
                value={props.unkeyed.insert
                  ? translate(
                    'plugins.database.relation.noKeyNoteInsert',
                    'This table has no primary key, so its rows can’t be changed or removed here. You can still add rows.',
                  )
                  : translate(
                    'plugins.database.relation.noKeyNote',
                    'This table has no primary key, so its rows can’t be changed or removed here.',
                  )}
              />
            </Row>
          ) : null}
        </Stack>
      </ContentInset>
    </Stack>
  );
}

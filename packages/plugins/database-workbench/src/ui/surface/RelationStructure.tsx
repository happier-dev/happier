import * as React from 'react';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import type { DatabaseRelationV1 } from '@happier-dev/plugin-sdk/database';
import { UI_DATABASE_NAVIGATE_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { SessionInputHandoffInputV1 } from '@happier-dev/plugin-sdk/sessions';
import {
  Action,
  CodeBlock,
  ContentInset,
  EmptyState,
  Icon,
  Item,
  ItemGroup,
  LoadingState,
  Row,
  Stack,
  Text,
  useExecutePluginAction,
  usePluginTranslation,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';
import {
  Collection,
  useHappierCollection,
  type CollectionAnatomy,
} from '@happier-dev/plugin-ui/components';
import { useHostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import { createDatabaseMigrationHandoffControl } from '../../insights/migration.js';
import { useStructure, useWorkbenchInstance } from '../hooks.js';
import { useWorkbenchReadRecovery, workbenchReadRefusal } from './readRecovery.js';

type StructureColumn = ReturnType<typeof useStructure>['columns'][number];
const structureColumnKey = (column: StructureColumn) => column.name;
const EMPTY_SET: ReadonlySet<string> = new Set();

/**
 * Columns are records people compare down a column (lab dbBrowse/structure): a table of name, type, whether a value
 * is required and its default, the key and reference said beside the type.
 */
function ColumnsTable(
  props: Readonly<{
    columns: readonly StructureColumn[];
    primaryKey: ReadonlySet<string>;
    references: ReadonlyMap<string, string>;
  }>,
) {
  const translate = usePluginTranslation();
  const model = useHappierCollection({
    items: props.columns,
    keyOf: structureColumnKey,
    openKey: null,
    onOpenChange: () => {},
  });
  const anatomy = React.useMemo<CollectionAnatomy<StructureColumn>>(() => {
    const text = (value: string, tone?: 'secondary') => (
      <Text variant="body" {...(tone ? { tone } : {})} value={value} numberOfLines={1} />
    );
    // A type and a default are code, so they read in the code face beside the name (lab dbBrowse/structure, structurep).
    const code = (value: string) => <Text variant="code" tone="secondary" value={value} numberOfLines={1} />;
    const typeLine = (column: StructureColumn) => {
      const key = props.primaryKey.has(column.name)
        ? translate('plugins.database.structure.primaryKey', 'Primary key')
        : props.references.get(column.name);
      return key ? `${column.type} · ${key}` : column.type;
    };
    return {
      glyph: () => null,
      loadingGlyph: false,
      title: (column) => column.name,
      titleIdentifier: true,
      // Narrow (phone), the Type, Null and Default columns drop: the row says its type and key under the name, then
      // whether it may be empty and its default, so nothing the table shows is lost (lab structurep).
      byline: (column, layout) => (layout?.fieldColumns ? null : code([
        typeLine(column),
        column.nullable ? translate('plugins.database.structure.nullable', 'nullable') : null,
        column.default ? translate('plugins.database.structure.defaultValue', 'default {value}', { value: column.default }) : null,
      ].filter(Boolean).join(' · '))),
      fields: [
        {
          key: 'type',
          title: translate('plugins.database.structure.type', 'Type'),
          minWidth: 200,
          priority: 4,
          render: (column) => code(typeLine(column)),
        },
        {
          key: 'null',
          title: translate('plugins.database.structure.nullTitle', 'Null'),
          minWidth: 88,
          priority: 2,
          render: (column) =>
            column.nullable
              ? text(translate('plugins.database.structure.nullable', 'nullable'), 'secondary')
              : text(translate('plugins.database.structure.required', 'required')),
        },
        {
          key: 'default',
          title: translate('plugins.database.structure.defaultTitle', 'Default'),
          minWidth: 160,
          priority: 1,
          render: (column) => (column.default ? code(column.default) : text('—', 'secondary')),
        },
      ],
      accessibilityLabel: (column) => column.name,
      columnTitles: { title: translate('plugins.database.structure.name', 'Name') },
    };
  }, [props.primaryKey, props.references, translate]);
  return (
    <Collection
      accessibilityLabel={translate('plugins.database.structure.columns', 'Columns')}
      title={translate('plugins.database.structure.columns', 'Columns')}
      titleKind="section"
      header={(slots) => (
        <ContentInset>
          <Row gap="small" align="center">
            {slots.title}
            <Text tone="secondary" variant="heading" value={String(props.columns.length)} />
          </Row>
        </ContentInset>
      )}
      model={model}
      anatomy={anatomy}
      presentation="table"
      detail="none"
      collapsedGroups={EMPTY_SET}
      scroll="page"
      minListWidth={420}
      minDetailWidth={320}
      preferredListRatio={1}
    />
  );
}

function ViewMigrationAction({ relation, targetKey }: Readonly<{ relation: DatabaseRelationV1; targetKey: string }>) {
  const translate = usePluginTranslation();
  const { target, engine, placement: { serverId, machineId } } = useWorkbenchInstance().target(targetKey);
  const surface = useSurfaceContext();
  const sourceScope = { serverId, machineId };
  const session = surface.target.kind === 'session' ? surface.target.sessionId : null;
  const account = surface.accountScope;
  const host = useHostDatabaseWorkbench();
  const handoff = async (): Promise<Omit<SessionInputHandoffInputV1, 'input' | 'idempotencyKey'>> => {
    if (session && account) return {
      v: 1, delivery: 'compose', sessionChoice: { kind: 'existing',
        session: { selector: 'sessions', addresses: [{ serverId: account.serverId, sessionId: session }] } },
    };
    const placement = 'environment' in target
      ? host?.readEnvironmentProjectPlacement?.(target.environment)
      : { kind: 'exactTarget' as const, ...sourceScope,
        ...(target.kind === 'worktree' ? { directory: target.workspace.rootPath } : {}),
      };
    return {
      v: 1, delivery: 'compose', sessionChoice: { kind: 'new' },
      newSession: { kind: 'new', seed: placement ? { placement } : {} },
    };
  };
  const migration = createDatabaseMigrationHandoffControl({ task: { kind: 'migration', target, sourceScope, engineId: engine },
    view: relation, handoff, idempotencyKey: () => globalThis.crypto.randomUUID() });
  return <Action.Control {...migration} variant="secondary" title={translate(
    'plugins.database.structure.migration', 'Ask an agent to add a migration',
  )} />;
}

/** Columns, keys, references and indexes: read once per relation and held for the session. */
export function RelationStructure(
  props: Readonly<{ relation: DatabaseRelationV1 }>,
) {
  const translate = usePluginTranslation();
  const { mountId } = useSurfaceContext();
  const navigate = useExecutePluginAction(databaseActionLocalIdV1(UI_DATABASE_NAVIGATE_ACTION_ID_V1));
  const structure = useStructure(props.relation);
  const recovery = useWorkbenchReadRecovery(useWorkbenchInstance().target(structure.targetKey).target,
    workbenchReadRefusal(structure.error), structure.refresh);
  const keyed = React.useMemo(() => new Set(structure.primaryKey), [structure.primaryKey]);
  const references = React.useMemo(() => new Map(
    structure.foreignKeys.flatMap((key) =>
      key.columns.map((column, index) => [
        column,
        `→ ${key.target.name}.${key.targetColumns[index] ?? ''}`,
      ] as const),
    ),
  ), [structure.foreignKeys]);
  if (structure.status === 'loading')
    return <LoadingState layout="line" rows={6} />;
  if (structure.status === 'unsupported') {
    return (
      recovery.render({ size: 'pane' }) ?? <CatalogueReadFailure layout="centered" error={structure.error} refresh={structure.refresh}
          title={translate('plugins.database.structure.failed', 'Couldn’t read the structure of {relation}', { relation: props.relation.name })} />
    );
  }
  if (structure.status === 'empty')
    return (
      <EmptyState
        layout="line"
        title={translate(
          'plugins.database.structure.empty',
          'This relation has no columns',
        )}
      />
    );
  return (
    <Stack gap="large">
      {structure.viewDefinition ? (
        // D27 #7: a view's query as code. Changing it belongs in a migration, not an edit here.
        <Stack gap="small">
          <CodeBlock
            code={structure.viewDefinition}
            language="sql"
            copyLabel={translate('plugins.database.structure.copyDefinition', 'Copy definition')}
          />
          <ContentInset>
            <Stack gap="small">
              <Text
                tone="secondary"
                variant="meta"
                value={translate(
                  'plugins.database.structure.viewNote',
                  'Rows come from this query. To change what it shows, change the view in a migration.',
                )}
              />
              {/* The action keeps its own width beside the note, as Copy definition does, never a bar across the page. */}
              <Row>
                <ViewMigrationAction relation={props.relation} targetKey={structure.targetKey} />
              </Row>
            </Stack>
          </ContentInset>
        </Stack>
      ) : null}
      {structure.viewDefinition ? null : (
        // A view's Definition is its query alone (lab p7AddNow/viewDef); its columns head its Data.
        <ColumnsTable columns={structure.columns} primaryKey={keyed} references={references} />
      )}
      {structure.foreignKeys.length > 0 ? (
        <ItemGroup
          title={translate(
            'plugins.database.structure.references',
            'References',
          )}
        >
          {structure.foreignKeys.map((key) => (
            // A reference opens its table's rows: a navigation row with the table mark and the chevron, as the row
            // pane's "Referenced by" draws them (lab dbBrowse/structure "customer_id → customers.id").
            <Item
              key={`${key.columns.join(',')}>${key.target.schema}.${key.target.name}`}
              title={`${key.columns.join(', ')} → ${key.target.name}.${key.targetColumns.join(', ')}`}
              identifier
              {...(key.target.schema === props.relation.schema ? {} : { subtitle: key.target.schema })}
              {...(mountId ? {
                icon: <Icon name="table" tone="secondary" />,
                showChevron: true,
                accessibilityLabel: translate('plugins.database.structure.openReference', 'Open {table} rows', { table: key.target.name }),
                onPress: () => void navigate.execute(projectNativeJsonValueForTransport({
                  address: { mountId }, relation: key.target, mode: 'data',
                })),
              } : {})}
            />
          ))}
        </ItemGroup>
      ) : null}
      <Action.Failure execution={navigate.execution} />
      {structure.indexes.length > 0 ? (
        <ItemGroup
          title={translate('plugins.database.structure.indexes', 'Indexes')}
        >
          {structure.indexes.map((index) => (
            <Item
              key={index.name}
              title={index.name}
              subtitle={index.columns
                .map((part) =>
                  part.kind === 'column' ? part.column : part.expression,
                )
                .join(', ')}
              {...(index.unique
                ? {
                    detail: translate(
                      'plugins.database.structure.unique',
                      'Unique',
                    ),
                  }
                : {})}
            />
          ))}
        </ItemGroup>
      ) : null}
    </Stack>
  );
}

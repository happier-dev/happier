import * as React from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { DATABASE_ACCESS_SET_ACTION_ID_V1, DatabaseAccessSetResultV1Schema, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { DatabaseAccessSummaryV1, DatabaseAgentAccessV1, DatabaseDescriptorV1, DatabaseRelationV1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';
import {
  Action,
  Button,
  EmptyState,
  ErrorState,
  Icon,
  LoadingState,
  ModalCardFooterActions,
  Field,
  Popover,
  Row,
  Select,
  Stack,
  Text,
  useHappierPageChrome,
  usePluginTranslation,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { isPluginActionConfirmationDeclined, projectPluginActionControlExecutionV1, useHostDatabaseWorkbench, type PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';
import {
  useDatabaseAccess,
  useDatabaseRelations,
  useDatabaseSavedQueryRecord,
  useDatabaseRelationSearch,
  useDatabaseSchemaRelations,
  useWorkbenchInstance,
  useWorkbenchPlace,
} from '../hooks.js';
import { sameRelation } from '../location.js';
import { workbenchTargetKey } from '../workbench.js';
import { approxRowsLabel } from './sizes.js';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { databaseAgentAccessLabels, databaseCurrentAgentAccessLabel, databaseWriteAccessReason, type MachineAgentLevel } from './databaseAccessCopy.js';
import { databaseFacts } from './engines.js';
import { CataloguePagination } from './CataloguePagination.js';
import { NavigationList } from '@happier-dev/plugin-ui/components';
import { SavedQueriesRailGroup } from './SavedQueries.js';
import { workbenchPageDestination } from './openWorkbenchPage.js';


/** What a rail press asks for; the page navigates in place, the Session rail opens a details tab. */
export type RailIntent = Readonly<
  | { mode: 'overview' }
  | { mode: 'console' }
  | { mode: 'insights' }
  | { mode: 'data' | 'structure'; relation: DatabaseRelationV1 }
>;

/** The access word, once, at the database identity (decision E); the Popover says what it means. */
export function AccessWord(
  props: Readonly<{ descriptor: DatabaseDescriptorV1; queryOnly?: boolean }>,
) {
  const translate = usePluginTranslation();
  const host = useHostDatabaseWorkbench();
  const [open, setOpen] = React.useState(false);
  const { target } = props.descriptor;
  const targetKey = workbenchTargetKey(target);
  const selected = useDatabaseAccess(targetKey, open);
  const policy = selected.value?.setBy === 'environment' ? selected.value : null;
  const { environmentTarget, summary: access } = selected;
  if (!access) return null;
  const unavailable = selected.status === 'unavailable' || selected.status === 'stale';
  const failure = isPluginError(selected.error) ? selected.error : undefined;
  const word = unavailable
    ? translate('plugins.database.access.unavailable', 'Access unavailable')
    : selected.canWrite
    ? translate('plugins.database.access.canEdit', 'Can edit')
    : translate('plugins.database.access.readOnly', 'Read only');
  return (
    <Popover
      open={open}
      onOpenChange={next => {
        if (next && !environmentTarget && selected.status !== 'loading') selected.refresh();
        setOpen(next);
      }}
      trigger={word}
      triggerAccessibilityLabel={word}
      triggerAppearance="text"
      triggerSize="small"
      triggerDisclosure
      // On a phone the loaded choices need the width: the host's sheet, not a popover over the rail.
      sheet={{ title: translate('plugins.database.access.title', 'Database access') }}
    >
      <Stack gap="small">
        {/* The state leads, as a heading with its mark (lab dbAccess/chip "Read only"); the sentence explains it. */}
        {unavailable ? null : <Row gap="xsmall" align="center">
          <Icon name={selected.canWrite ? 'edit' : 'locked'} size="small" tone="secondary" />
          <Text variant="label" value={word} />
        </Row>}
        {unavailable ? <ErrorState layout="line" kind="unavailable"
          title={failure?.data.message ?? (failure?.code === 'machine_unavailable' && !environmentTarget
            ? translate('plugins.database.access.machineUnavailable', 'Access is stored on the Machine, which is unavailable.')
            : translate('plugins.database.access.readUnavailable', 'Database access could not be read'))}
          details={failure?.code}
          onRetry={selected.refresh} retryLabel={translate('plugins.database.retry', 'Try again')} /> :
          <Text value={databaseAccessLine(translate, access, environmentTarget !== null, props.queryOnly)} />}
        {open && selected.status === 'loading' ? <LoadingState layout="line" rows={1} /> : null}
        {open && !unavailable && selected.value?.setBy === 'machine'
          ? <MachineAgentAccess key={targetKey} targetKey={targetKey} current={selected.value} /> : null}
        {open && !unavailable && selected.value?.setBy === 'connectionOwner'
          ? <Stack gap="small">
            <Field label={translate('plugins.database.access.agents', 'Agents')}>
              <Text value={databaseAgentAccessLabels(translate)[selected.value.agentAccess]} />
            </Field>
            <Text tone="secondary" variant="meta"
              value={translate('plugins.database.access.setByConnectionOwner', 'Agent access is managed by the connection owner.')} />
          </Stack> : null}
        {open && !unavailable && policy && environmentTarget ? host?.renderEnvironmentAccessSettings?.({
          target: environmentTarget, policy,
        }) ?? <Text tone="secondary" variant="meta"
          value={translate('plugins.database.access.setByEnvironment', 'Agent access is managed by the Environment.')} /> : null}
      </Stack>
    </Popover>
  );
}

function databaseAccessLine(t: PluginTranslate, access: DatabaseAccessSummaryV1, isEnvironment: boolean, queryOnly?: boolean): string {
  if (access.canWrite) {
    return t('plugins.database.access.canEditLine', 'You can edit rows here. Every change is reviewed before it’s applied.');
  }
  return databaseWriteAccessReason(t, access.reason, isEnvironment)
    ?? (queryOnly
      ? t('plugins.database.console.readModeRefusal', 'Read mode only runs statements that leave the database unchanged.')
      : t('plugins.database.access.readOnlyLine', 'You can browse tables and run read-only SQL.'));
}

const setAgentAccess = databaseActionLocalIdV1(DATABASE_ACCESS_SET_ACTION_ID_V1);

function MachineAgentAccess({ targetKey, current }: Readonly<{ targetKey: string; current: MachineAgentLevel }>) {
  const t = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const [draft, setDraft] = React.useState<DatabaseAgentAccessV1 | null>(null);
  const [notice, setNotice] = React.useState<Readonly<{ text: string; error?: true; pending?: true; execution?: never }>
    | Readonly<{ execution: PluginActionExecution; pending?: never }>
    | null>(null);
  // A starting level is its own choice until a level is saved, so "asks first" can be told from it and saved over it.
  const level = current.agentAccessIsDefault ? 'default' : current.agentAccess;
  const selected = draft ?? level;
  const choices = databaseAgentAccessLabels(t);
  const levels = Object.keys(choices) as DatabaseAgentAccessV1[];
  const input = projectNativeJsonValueForTransport({
    target: instance.target(targetKey).target, agentAccess: draft ?? current.agentAccess,
  });
  function settle(execution: PluginUiActionControlExecution) {
    const result = projectPluginActionControlExecutionV1(execution, t);
    if (isPluginActionConfirmationDeclined(result)) return;
    if (result.status === 'success') {
      if (isPluginActionApprovalRequestCreated(result.result)) {
        setNotice({ text: t('plugins.database.access.pending', 'Waiting for approval.'), pending: true });
        return;
      }
      const reply = DatabaseAccessSetResultV1Schema.safeParse(result.result);
      if (reply.success) {
        if (instance.target(targetKey).target.kind !== 'worktree') {
          const resource = instance.access(targetKey);
          const read = resource.get().data;
          if (read?.setBy === 'machine') resource.accept({ ...read, agentAccess: reply.data.agentAccess });
        }
        setDraft(previous => previous === selected ? null : previous);
        setNotice(null);
        return;
      }
    }
    setNotice('code' in result ? { execution: result }
      : { text: t('plugins.database.access.changeFailed', 'The access change could not be confirmed.'), error: true });
  }
  const agentsTitle = t('plugins.database.access.agents', 'Agents');
  return <Stack gap="small">
    {/* The Environment's own agent choice and this one are one concept, titled "Agents". Four long options make it
        the shared field select (the control table); in a sheet or popover its title stands above it. The select says
        the level, so no line under it repeats (or, before Save, contradicts) it. */}
    <Field label={agentsTitle}>
      <Select presentation="field" label={agentsTitle} value={selected} disabled={notice?.pending}
        options={[...(level === 'default' ? [{ value: level, label: databaseCurrentAgentAccessLabel(t, current) }] : []),
          ...levels.map(agentAccess => ({ value: agentAccess, label: choices[agentAccess] }))]}
        onChange={value => setDraft(levels.find(key => key === value) ?? null)} />
    </Field>
    {/* Save and Cancel appear once a level is chosen: a resting sheet shows no bare disabled button (review D-6b). */}
    {selected === level && !notice?.pending ? null : <ModalCardFooterActions
      cancelLabel={t('plugins.database.access.cancel', 'Cancel')}
      cancel={{ disabled: notice?.pending, onPress: () => setDraft(null) }}>
      <Action.Control action={setAgentAccess} title={t('plugins.database.access.save', 'Save')}
        variant="primary"
        disabled={notice?.pending}
        reviewedInput={input}
        controller={{ prepare: () => ({ input }), onSettled: settle }} />
    </ModalCardFooterActions>}
    {notice?.execution ? <Action.Failure execution={notice.execution} />
      : notice?.error ? <ErrorState layout="line" title={notice.text} />
      : notice ? <Text tone="secondary" variant="meta" value={notice.text} /> : null}
  </Stack>;
}

/** The database identity the page leads with; the Session rail uses the same header as its picker trigger. */
export function DatabaseIdentity(
  props: Readonly<{
    descriptor: DatabaseDescriptorV1;
    /** The rail picker renders the access control beside its own trigger. */
    hideAccess?: boolean;
    queryOnly?: boolean;
    /** The navigation bar above already names the database (a phone's root): the facts and access stand alone. */
    nameInChrome?: boolean;
  }>,
) {
  return (
    <DatabaseIdentityLines name={props.descriptor.label} facts={databaseFacts(props.descriptor)}
      nameInChrome={props.nameInChrome}
      access={props.hideAccess ? undefined : <AccessWord descriptor={props.descriptor} queryOnly={props.queryOnly} />} />
  );
}

/** The identity's layout: the database's mark, then its name, its facts line and (once read) its access. */
function DatabaseIdentityLines(props: Readonly<{ name: string; facts: string; nameInChrome?: boolean; access?: React.ReactNode }>) {
  if (props.nameInChrome) {
    // A phone's bar names the database; the page keeps its mark with the facts and access it leads, never a lone mark
    // beside an engine line (lab dbBrowse/tablesp "PostgreSQL 16.4 · Read only", review D-2d).
    return (
      <Row gap="small" align="center" grow>
        <Icon name="database" tone="secondary" size="small" />
        {props.facts ? <Text variant="meta" tone="secondary" value={props.facts} numberOfLines={1} /> : null}
        {props.access}
      </Row>
    );
  }
  return (
    // It takes the column's width and no more, so a long name or facts line ellipsizes inside the rail.
    <Row gap="small" align="flex-start" grow>
      {/* The database's mark leads its name; the facts and access stand under the name (lab dbRail). */}
      <Icon name="database" tone="secondary" />
      <Stack gap="xsmall" grow>
        {props.nameInChrome ? null : <Text variant="heading" value={props.name} numberOfLines={1} />}
        {props.facts ? <Text variant="meta" tone="secondary" value={props.facts} numberOfLines={1} /> : null}
        {props.access}
      </Stack>
    </Row>
  );
}

/**
 * A schema's group. Its label stays one mounted disclosure whether the schema is open or folded, so Enter on it keeps
 * keyboard focus where it was (2b9c9ee3e74 rail traversal). Only an open schema reads its relations: an unopened schema
 * reads nothing and shows no count (no catalogue-count query, DBW-UILOGIC 23:39Z).
 */
const SchemaGroup = React.memo(function SchemaGroup(
  props: Readonly<{
    targetKey: string;
    schema: string;
    open: boolean;
    onToggle: (schema: string, expanded: boolean) => void;
    translate: PluginTranslate;
    selectedName: string | undefined;
    selectedDatabase: string | undefined;
    openMode: 'data' | 'structure';
    onOpen: (intent: RailIntent) => void;
    pageDescriptor: DatabaseDescriptorV1 | undefined;
  }>,
) {
  const { schema, onToggle } = props;
  const onExpandedChange = React.useCallback(
    (expanded: boolean) => onToggle(schema, expanded),
    [onToggle, schema],
  );
  // The count is the relations the open schema's first page read, said only when that page is the whole schema.
  const view = useDatabaseSchemaRelations(props.targetKey, props.schema, { expanded: props.open });
  const { relations, nextPageAfter, previousPage, status } = view;
  const count = (status === 'ready' || status === 'empty') && !previousPage && nextPageAfter === undefined
    ? relations.length : undefined;
  return (
    <NavigationList.Group
      title={props.schema}
      {...(props.open && count !== undefined ? { count } : {})}
      expanded={props.open}
      onExpandedChange={onExpandedChange}
      {...(props.open && status === 'empty'
        ? { empty: props.translate('plugins.database.insights.noTables', 'No tables in this schema') } : {})}
    >
      {props.open ? renderRelationCatalogue(view, () => (
        <>
          {view.relations.map((relation) => (
            <SchemaRelationRow
              key={relation.name}
              schema={relation.schema}
              name={relation.name}
              kind={relation.kind}
              approxRows={relation.approxRows}
              selected={props.selectedName === relation.name}
              openMode={props.openMode}
              database={props.selectedDatabase}
              translate={props.translate}
              onOpen={props.onOpen}
              pageDescriptor={props.pageDescriptor}
            />
          ))}
        </>
      )) : null}
    </NavigationList.Group>
  );
});

type RelationPage = ReturnType<typeof useDatabaseSchemaRelations>;
type RelationNavigation = Readonly<{
  selected: DatabaseRelationV1 | undefined;
  onOpen: (intent: RailIntent) => void;
  /** The page's database: its rows also name the page place they open, for the host's open-in and drag. */
  pageDescriptor?: DatabaseDescriptorV1;
  translate: PluginTranslate;
  mode: RailIntent['mode'] | undefined;
}>;

const SchemaRelationRow = React.memo(function SchemaRelationRow(
  props: Readonly<{
    schema: string;
    name: string;
    kind: RelationPage['relations'][number]['kind'];
    approxRows: string | null | undefined;
    selected: boolean;
    openMode: 'data' | 'structure';
    database: string | undefined;
    translate: PluginTranslate;
    onOpen: (intent: RailIntent) => void;
    pageDescriptor?: DatabaseDescriptorV1 | undefined;
  }>,
) {
  const { schema, name, kind, approxRows, selected, openMode, database, translate, onOpen, pageDescriptor } = props;
  const relation = React.useMemo((): DatabaseRelationV1 => ({
    ...(database ? { database } : {}),
    schema,
    name,
  }), [database, schema, name]);
  const onPress = React.useCallback(() => onOpen({ relation, mode: openMode }), [relation, openMode, onOpen]);
  // The page place the press navigates to in place: the host offers it to open in a tab or split, and to drag.
  const destination = React.useMemo(() => pageDescriptor
    ? workbenchPageDestination(pageDescriptor, { mode: openMode, relation }) : undefined, [pageDescriptor, openMode, relation]);
  const rows = approxRowsLabel(approxRows);
  return (
    <NavigationList.Row
      title={name}
      // A table or view says what it is by its mark; the estimate is the row's one quiet fact.
      icon={kind === 'table' ? 'table' : 'view'}
      selected={selected}
      {...(rows ? { detail: rows } : {})}
      {...(destination ? { destination } : {})}
      accessibilityLabel={kind === 'table' ? name : `${name}, ${
        kind === 'view'
          ? translate('plugins.database.rail.view', 'view')
          : translate('plugins.database.rail.matview', 'materialized view')}`}
      onPress={onPress}
    />
  );
});

function renderRelationCatalogue(
  { relations, status, error, refresh, nextPage, previousPage }: RelationPage,
  content: () => React.ReactNode,
) {
  if (status === 'loading' && relations.length === 0)
    return <LoadingState layout="line" rows={4} rowShape="compact" />;
  if (status === 'unavailable') {
    return (
      <>
        <CatalogueReadFailure error={error} refresh={refresh} />
        <CataloguePagination kind="tables" previousPage={previousPage} />
      </>
    );
  }
  return (
    <>
      {status === 'stale' ? <CatalogueReadFailure error={error} refresh={refresh} /> : null}
      {content()}
      <CataloguePagination kind="tables" nextPage={nextPage} previousPage={previousPage} />
    </>
  );
}

function renderRelationRows(props: RelationNavigation, relations: RelationPage['relations']) {
  const relationIsCurrent = props.mode === 'data' || props.mode === 'structure';
  const openMode = props.mode === 'structure' ? 'structure' : 'data';
  const database = props.selected?.database;
  return relations.map((relation) => (
    <SchemaRelationRow
      key={relation.name}
      schema={relation.schema}
      name={relation.name}
      kind={relation.kind}
      approxRows={relation.approxRows}
      selected={relationIsCurrent && sameRelation(props.selected, {
        ...(database ? { database } : {}),
        schema: relation.schema,
        name: relation.name,
      })}
      openMode={openMode}
      database={database}
      translate={props.translate}
      onOpen={props.onOpen}
      pageDescriptor={props.pageDescriptor}
    />
  ));
}

function RelationSearchResults(props: RelationNavigation & { targetKey: string; search: string }) {
  const view = useDatabaseRelationSearch(props.targetKey, props.search);
  return renderRelationCatalogue(view, () => {
    // A real query that finds nothing says so in one quiet row (`NavigationList` search contract).
    if (view.status === 'empty') {
      return <EmptyState layout="line" title={props.translate('plugins.database.rail.noMatch', 'No table matches “{query}”.',
        { query: props.search })} />;
    }
    const groups = new Map<string, RelationPage['relations'][number][]>();
    for (const relation of view.relations) {
      const group = groups.get(relation.schema);
      if (group) group.push(relation);
      else groups.set(relation.schema, [relation]);
    }
    return Array.from(groups, ([schema, relations]) => (
      <NavigationList.Group key={schema} title={schema}>
        {renderRelationRows(props, relations)}
      </NavigationList.Group>
    ));
  });
}

type ConsoleRowStatus = React.ComponentProps<typeof NavigationList.Row>['status'];

/** The database's own pages, first in its rail. */
function WorkbenchPlaces(props: Readonly<{ mode: RailIntent['mode'] | undefined; onOpen: (intent: RailIntent) => void; showOverview: boolean;
  /** A saved query open in the Console is the selected row; Console itself then is not (lab data-views v1). */
  savedQueryOpen?: boolean; consoleStatus?: ConsoleRowStatus }>) {
  const translate = usePluginTranslation();
  const { mode } = props;
  return (
    <NavigationList.Group first>
      {props.showOverview ? (
        <NavigationList.Row
          title={translate('plugins.database.rail.overview', 'Overview')}
          icon="file"
          selected={mode === 'overview'}
          onPress={() => props.onOpen({ mode: 'overview' })}
        />
      ) : null}
      <NavigationList.Row
        title={translate('plugins.database.rail.console', 'Console')}
        icon="terminal"
        selected={mode === 'console' && !props.savedQueryOpen}
        status={props.consoleStatus}
        onPress={() => props.onOpen({ mode: 'console' })}
      />
      {props.showOverview ? (
        <NavigationList.Row
          title={translate('plugins.database.rail.insights', 'Insights')}
          icon="chart"
          selected={mode === 'insights'}
          onPress={() => props.onOpen({ mode: 'insights' })}
        />
      ) : null}
    </NavigationList.Group>
  );
}

/**
 * The rail of a database the page could not reach (stopped, refused, its Machine away): its identity from the page's
 * address and its own pages, beside the state that says why. Its catalogue (Find a table, schemas) needs a reachable
 * database, so it is not offered until the database answers (lab dbFind/offline).
 */
export function UnreachedWorkbenchRail(props: Readonly<{
  name: string;
  facts: string;
  mode: RailIntent['mode'] | undefined;
  onOpen: (intent: RailIntent) => void;
}>) {
  return (
    <NavigationList rovingFocus titleControl={<DatabaseIdentityLines name={props.name} facts={props.facts} />}>
      <WorkbenchPlaces mode={props.mode} onOpen={props.onOpen} showOverview />
    </NavigationList>
  );
}

/**
 * The workbench list column: the database's identity (`header`), Find a table, the database's own pages, then its
 * schemas, each folding its tables. The page and the Session rail mount this one column (the shell's navigation
 * column anatomy); only what a press opens differs.
 */
export function WorkbenchRailList(
  props: Readonly<{
    targetKey: string;
    /** What names the column: the database's identity, or the Session rail's picker. */
    header: React.ReactNode;
    /** What is open now; nothing is selected when nothing is open. */
    selected: Readonly<{
      mode: RailIntent['mode'];
      relation?: DatabaseRelationV1;
    }> | null;
    onOpen: (intent: RailIntent) => void;
    showOverview: boolean;
    queryOnly?: boolean;
    /** The page's saved queries for this database, between its own pages and its schemas (lab data-views v1). */
    savedQueries?: React.ReactNode;
    /** A saved query is open in the Console: its rail row, not Console, is selected. */
    savedQueryOpen?: boolean;
    /** The Console's own write failed while a saved query stands in its place. */
    consoleStatus?: ConsoleRowStatus;
    /**
     * On the page, the database it shows: each table row also names the page place its press navigates to, so the
     * host offers that place in a tab or split and as a drag. The Session rail opens details tabs and passes none.
     */
    pageDescriptor?: DatabaseDescriptorV1;
  }>,
) {
  if (props.queryOnly) {
    return (
      <NavigationList rovingFocus titleControl={props.header}>
        <WorkbenchPlaces mode={props.selected?.mode} onOpen={props.onOpen}
          showOverview={props.showOverview} savedQueryOpen={props.savedQueryOpen} consoleStatus={props.consoleStatus} />
        {props.savedQueries}
      </NavigationList>
    );
  }
  return <WorkbenchCatalogueRail {...props} />;
}

function WorkbenchCatalogueRail(props: Parameters<typeof WorkbenchRailList>[0]) {
  const translate = usePluginTranslation();
  const { schemas, status, error, refresh, nextPage, previousPage } = useDatabaseRelations(
    props.targetKey,
  );
  const [query, setQuery] = React.useState('');
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(
    () =>
      new Set(props.selected?.relation ? [props.selected.relation.schema] : []),
  );
  // The first schema opens by itself once known, unless the person already chose what is open.
  const firstSchema = schemas[0]?.name;
  React.useEffect(() => {
    if (firstSchema)
      setExpanded((held) => (held.size === 0 ? new Set([firstSchema]) : held));
  }, [firstSchema]);
  const setSchemaOpen = React.useCallback(
    (schema: string, open: boolean) =>
      setExpanded((held) => {
        const next = new Set(held);
        if (open) next.add(schema);
        else next.delete(schema);
        return next;
      }),
    [],
  );
  const mode = props.selected?.mode;
  const search = query.trim();
  const [submittedSearch, setSubmittedSearch] = React.useState('');
  React.useEffect(() => {
    if (!search) {
      setSubmittedSearch('');
      return;
    }
    // Match the existing interactive search cadence, with no reads while typing or while idle.
    const timer = setTimeout(() => setSubmittedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);
  return (
    <NavigationList
      rovingFocus
      titleControl={props.header}
      search={{
        value: query,
        onValueChange: setQuery,
        label: translate('plugins.database.rail.find', 'Find a table'),
      }}
    >
      <WorkbenchPlaces mode={mode} onOpen={props.onOpen} showOverview={props.showOverview} savedQueryOpen={props.savedQueryOpen}
        consoleStatus={props.consoleStatus} />
      {search ? null : props.savedQueries}
      {search ? (
        search === submittedSearch
          ? <RelationSearchResults targetKey={props.targetKey} search={search} translate={translate}
              selected={props.selected?.relation} onOpen={props.onOpen} mode={mode} pageDescriptor={props.pageDescriptor} />
          : <LoadingState layout="line" rows={6} rowShape="compact" />
      ) : <>
        {status === 'loading' && schemas.length === 0 ? (
          <LoadingState layout="line" rows={6} rowShape="compact" />
        ) : null}
        {status === 'unavailable' || status === 'stale' ? (
          <CatalogueReadFailure error={error} refresh={refresh} />
        ) : null}
        {status === 'empty' ? (
          <Text
            tone="secondary"
            variant="meta"
            value={translate(
              'plugins.database.rail.noSchemas',
              'This database has no schemas yet',
            )}
          />
        ) : null}
        {schemas.map((schema) => {
          const open = expanded.has(schema.name);
          const relationIsCurrent = mode === 'data' || mode === 'structure';
          const selectedName = relationIsCurrent && props.selected?.relation?.schema === schema.name
            ? props.selected.relation.name
            : undefined;
          return (
            <SchemaGroup
              key={schema.name}
              targetKey={props.targetKey}
              schema={schema.name}
              open={open}
              onToggle={setSchemaOpen}
              translate={translate}
              selectedName={selectedName}
              selectedDatabase={props.selected?.relation?.database}
              openMode={mode === 'structure' ? 'structure' : 'data'}
              onOpen={props.onOpen}
              pageDescriptor={props.pageDescriptor}
            />
          );
        })}
        <CataloguePagination kind="schemas" nextPage={nextPage} previousPage={previousPage} />
      </>}
    </NavigationList>
  );
}

/** The page's rail: identity, then the list; presses navigate the page in place. */
export function WorkbenchRail(props: Readonly<{
  targetKey: string;
  /** The rail is the whole page (a phone): its presses push, and a navigation bar that shows the title names it. */
  pushes?: boolean;
  queryOnly?: boolean;
}>) {
  const instance = useWorkbenchInstance();
  const selected = useWorkbenchPlace();
  const descriptor = instance.target(props.targetKey);
  const chromeShowsTitle = useHappierPageChrome()?.showsTitle === true;
  const nameInChrome = props.pushes === true && chromeShowsTitle;
  const open = React.useCallback(
    (intent: RailIntent) => {
      void instance.navigate(
        intent.mode === 'overview'
          ? { mode: 'overview', relation: undefined }
          : intent.mode === 'console' || intent.mode === 'insights'
            ? { mode: intent.mode }
            : { mode: intent.mode, relation: intent.relation },
      );
    },
    [instance],
  );
  const openConsole = React.useCallback(() => open({ mode: 'console' }), [open]);
  const rail = {
    targetKey: props.targetKey,
    header: <DatabaseIdentity descriptor={descriptor} nameInChrome={nameInChrome} queryOnly={props.queryOnly} />,
    selected, onOpen: open, showOverview: !props.queryOnly, queryOnly: props.queryOnly, pageDescriptor: descriptor,
  } as const;
  // Queries are saved against a saved connection; a Dev servers database has none and reads nothing for them.
  return descriptor.target.kind === 'connection'
    ? <SavedQueryRail {...rail} onOpenedSaved={openConsole} consoleOpen={selected.mode === 'console'} />
    : <WorkbenchRailList {...rail} />;
}

/** A saved connection's rail: its saved queries, and the open one (not Console) selected while it is in the Console. */
function SavedQueryRail({ onOpenedSaved, consoleOpen, ...rail }: Parameters<typeof WorkbenchRailList>[0] & Readonly<{
  onOpenedSaved(): void; consoleOpen: boolean;
}>) {
  const record = useDatabaseSavedQueryRecord(rail.targetKey);
  const savedQueryOpen = consoleOpen && record.query !== null;
  const translate = usePluginTranslation();
  const consoleStatus: ConsoleRowStatus = record.writeFailure ? { kind: 'attention', label: record.writeFailure.outcomeUnknown
    ? translate('plugins.database.failure.database_outcome_unknown',
      'Workbench could not confirm the result, so check what changed in the database before trying again.')
    : translate('plugins.database.console.historyFailed', 'Failed') } : undefined;
  const instance = useWorkbenchInstance();
  const { targetKey, onOpen } = rail;
  const open = React.useCallback((intent: RailIntent) => {
    if (intent.mode === 'console') {
      // The Console row leaves the saved query, also one still being read. Its SQL stays as the draft.
      const console = instance.console(targetKey);
      console.beginOpening();
      console.closeSaved();
    }
    onOpen(intent);
  }, [instance, targetKey, onOpen]);
  return <WorkbenchRailList {...rail} onOpen={open} savedQueryOpen={savedQueryOpen} consoleStatus={consoleStatus}
    savedQueries={<SavedQueriesRailGroup targetKey={rail.targetKey} selected={consoleOpen} onOpened={onOpenedSaved} />} />;
}

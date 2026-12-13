import * as React from 'react';
import { SavedDatabaseQueryReadResultV1Schema, type AnalyticsViewDefinitionInputV1, type SavedDatabaseQueryRefV1 } from '@happier-dev/database-protocol/v1';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID, ArtifactActionOutputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import {
  Action,
  Button,
  Field,
  HAPPIER_PAGE_METRICS,
  ModalCardFooterActions,
  ModalHeader,
  Popover,
  Select,
  Stack,
  Text,
  TextField,
  usePluginTranslation,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { NavigationList } from '@happier-dev/plugin-ui/components';
import {
  isPluginActionConfirmationDeclined,
  projectPluginActionControlExecutionV1,
  projectPluginActionRejectionV1,
  usePluginHostApi,
  usePluginSurfaceActivity,
  type PluginActionExecution,
} from '@happier-dev/plugin-ui/hostApi';
import {
  SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1,
} from '../../actionIdsSavedQueries.js';
import {
  useDatabaseSavedQuery,
  useDatabaseSavedQueryRecord,
  useWorkbenchInstance,
} from '../hooks.js';
import { parameterInput, readConsoleParameter, type ConsoleParameterInput } from '../consoleParameters.js';
import { projectConsoleParameterSlots, readConsoleStatementLayout } from '../consoleSelection.js';
import {
  canAttestSavedQuery,
  isOwnSavedQuery,
  latestSavedQueries,
  listSavedQueries,
  listSavedQueryTeams,
  normalizeSavedQuerySql,
  readSavedQuery,
  savedQueryRef,
  type SavedQuery,
  type SavedQueryBadge,
  type SavedQueryTeam,
} from '../savedQueries.js';
import { isOneTimeConnectionTarget } from '../../targetIdentity.js';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { ConsoleParameters } from './ConsoleParameters.js';
import { workbenchPageDestination } from './openWorkbenchPage.js';

/** Save and Share are flow sheets over the Console pane: one centred column at the shared dialog width. */
const FLOW_STYLE = { width: '100%', maxWidth: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, alignSelf: 'center' } as const;

/** The trust word, said the same way on the rail, in the catalogue and beside the Console title. */
export function savedQueryBadgeWord(
  t: PluginTranslate,
  badge: SavedQueryBadge,
): string {
  switch (badge) {
    case 'verified':
      return t('plugins.database.savedQuery.verified', 'Verified');
    case 'deprecated':
      return t('plugins.database.savedQuery.deprecated', 'Deprecated');
    case 'edited':
      return t('plugins.database.savedQuery.edited', 'Edited, not saved');
    default:
      return t('plugins.database.savedQuery.draft', 'Draft');
  }
}

/** A saved revision one of the query Actions answered with; anything else is the owner's typed refusal. */
function settleQuery(
  execution: PluginUiActionControlExecution,
  t: PluginTranslate,
):
  | Readonly<{ kind: 'query'; query: SavedQuery }>
  | Readonly<{ kind: 'pending' | 'declined' }>
  | Readonly<{ kind: 'failed'; execution: PluginActionExecution }> {
  const settled = projectPluginActionControlExecutionV1(execution, t);
  if (isPluginActionConfirmationDeclined(settled)) return { kind: 'declined' };
  if (settled.status !== 'success')
    return { kind: 'failed', execution: settled };
  if (isPluginActionApprovalRequestCreated(settled.result))
    return { kind: 'pending' };
  const parsed = SavedDatabaseQueryReadResultV1Schema.safeParse(settled.result);
  return parsed.success
    ? { kind: 'query', query: parsed.data }
    : {
        kind: 'failed',
        execution: projectPluginActionRejectionV1(
          new TypeError('The saved query answer was not readable.'),
          t,
        ),
      };
}

export function useSavedQueryTeams(open: boolean) {
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const [teams, setTeams] = React.useState<
    readonly SavedQueryTeam[] | 'loading' | 'unavailable'
  >('loading');
  React.useEffect(() => {
    if (!open || !active) return;
    const controller = new AbortController();
    void listSavedQueryTeams(host, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setTeams(value);
      },
      () => {
        if (!controller.signal.aborted) setTeams('unavailable');
      },
    );
    return () => controller.abort();
  }, [host, open, active]);
  return teams;
}

const ONLY_YOU = 'only-you';

/**
 * Save query (lab data-views v2): the Console's one read statement becomes a draft revision. Who can use it is the
 * owner's choice: only them, or view-only for a Team, which shares the saved revision after the save.
 */
export function SaveQueryFlow(
  props: Readonly<{ targetKey: string; onClose(): void }>,
) {
  const t = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const descriptor = instance.target(props.targetKey);
  const { saved, adoptSaved } = useDatabaseSavedQuery(props.targetKey);
  const console = instance.console(props.targetKey);
  const sql = console.text.get().sql;
  const own = saved ? isOwnSavedQuery(saved) : false;
  const [label, setLabel] = React.useState(saved?.label ?? '');
  const [editedDefaults, setEditedDefaults] = React.useState<readonly ConsoleParameterInput[]>();
  const [audience, setAudience] = React.useState(ONLY_YOU);
  const [execution, setExecution] = React.useState<PluginActionExecution>({
    status: 'idle',
  });
  const [sharing, setSharing] = React.useState<SavedQuery | null>(null);
  const teams = useSavedQueryTeams(true);
  // A saved query names a saved connection; a one-time connection has none to name.
  if (descriptor.target.kind !== 'connection' || isOneTimeConnectionTarget(descriptor.target)) return null;
  const connectionRef = {
    ownerAccountId: descriptor.target.ownerAccountId,
    connectionId: descriptor.target.connectionId,
  };
  const statement = normalizeSavedQuerySql(sql);
  const layout = readConsoleStatementLayout(sql, descriptor.engine);
  const single = layout.length === 1;
  const selection = console.selection.get('selection');
  // Console inputs follow the execution selection. Only a whole-statement selection can supply defaults here.
  const selectsStatement = selection.start === selection.end
    || normalizeSavedQuerySql(sql.slice(selection.start, selection.end)) === statement;
  const defaults = selectsStatement ? console.parameterInputs.get('parameters')[0] : undefined;
  const slots = single
    ? projectConsoleParameterSlots(sql, { start: 0, end: 0 }, 'read', descriptor.engine, layout)[0] ?? []
    : [];
  const shownDefaults: ConsoleParameterInput[] = [];
  let invalidDefault = false;
  const parameters = slots.map((slot, position) => {
    const index = slot.index - 1;
    const override = defaults?.[index];
    const previous = own ? saved?.parameters[position] : undefined;
    const retained = previous?.name === slot.placeholder ? previous.defaultValue : undefined;
    const retainedInput = retained && parameterInput(retained);
    const input = editedDefaults?.[index]
      ?? (override && (override.type === 'null' || override.text !== '') ? override : retainedInput ?? slot.defaultInput);
    shownDefaults[index] = input;
    const hasValue = input.type === 'null' || input.text !== '';
    const value = hasValue ? readConsoleParameter(input)
      : retainedInput?.type === input.type && retainedInput.text === '' ? retained : undefined;
    invalidDefault ||= hasValue && value === undefined;
    return {
      name: slot.placeholder,
      ...(value ? { defaultValue: value } : {}),
    };
  });
  const input = projectNativeJsonValueForTransport({
    label: label.trim(),
    connectionRef,
    sql: statement,
    parameters,
    ...(saved && own ? { previous: savedQueryRef(saved) } : {}),
  });
  const team = Array.isArray(teams)
    ? teams.find((candidate) => candidate.id === audience)
    : undefined;
  if (sharing && team) {
    return (
      <ShareSavedQuery
        query={sharing}
        team={team}
        step
        onDone={props.onClose}
        onCancel={props.onClose}
      />
    );
  }
  const nextRevision = saved && own ? saved.revision + 1 : 1;
  const blocked = layout.length === 0
    ? t('plugins.database.savedQuery.noStatement', 'Write a read statement to save it.')
    : !single
    ? t(
        'plugins.database.savedQuery.oneStatement',
        'Save one statement at a time.',
      )
    : label.trim() === ''
      ? undefined
      : invalidDefault
        ? t('plugins.database.savedQuery.invalidDefault', 'Correct the highlighted parameter values to save this query.')
        : null;
  return (
    <Stack gap="medium" style={FLOW_STYLE}>
      <ModalHeader
        presentation="question"
        title={t('plugins.database.savedQuery.saveTitle', 'Save this query')}
        subtitle={t(
          'plugins.database.savedQuery.saveLead',
          'Agents and other views can use it. The SQL stays in one place.',
        )}
        onClose={props.onClose}
      />
      <Field label={t('plugins.database.savedQuery.name', 'Name')} required>
        <TextField
          label={t('plugins.database.savedQuery.name', 'Name')}
          value={label}
          onChange={setLabel}
          required
        />
      </Field>
      {parameters.length > 0 ? (
        <Field
          label={t('plugins.database.savedQuery.parameters', 'Parameters')}
        >
          <ConsoleParameters
            slots={slots}
            inputs={shownDefaults}
            onChange={setEditedDefaults}
            lead={t('plugins.database.savedQuery.defaultsLead', 'These defaults apply whenever a run leaves the parameter unset.')}
          />
        </Field>
      ) : null}
      <Field label={t('plugins.database.savedQuery.audience', 'Who can use it')}>
      <Select
        presentation="field"
        label={t('plugins.database.savedQuery.audience', 'Who can use it')}
        value={audience}
        disabled={!Array.isArray(teams)}
        options={[
          {
            value: ONLY_YOU,
            label: t('plugins.database.savedQuery.onlyYou', 'Only you'),
          },
          ...(Array.isArray(teams)
            ? teams.map((candidate) => ({
                value: candidate.id,
                label: t(
                  'plugins.database.savedQuery.teamView',
                  '{team}, view only',
                  { team: candidate.name },
                ),
              }))
            : []),
        ]}
        onChange={(value) =>
          setAudience(typeof value === 'string' ? value : ONLY_YOU)
        }
      />
      </Field>
      {team ? (
        <Text
          variant="meta"
          tone="secondary"
          value={shareConsequence(t, team.name)}
        />
      ) : null}
      <Action.Failure execution={execution} />
      <ModalCardFooterActions
        cancel={{ onPress: props.onClose }}
        note={
          blocked ??
          t(
            'plugins.database.savedQuery.savedAs',
            'Saved as a draft, revision {revision}',
            { revision: String(nextRevision) },
          )
        }
        noteTone={blocked ? 'danger' : 'secondary'}
      >
        <Action.Control
          action={SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1}
          title={t('plugins.database.savedQuery.save', 'Save query')}
          variant="primary"
          disabled={blocked !== null}
          reviewedInput={input}
          controller={{
            prepare: () => (blocked === null ? { input } : null),
            onSettled(value) {
              const settled = settleQuery(value, t);
              if (settled.kind === 'failed') {
                setExecution(settled.execution);
                return;
              }
              if (settled.kind !== 'query') return;
              adoptSaved(settled.query, statement);
              if (team) setSharing(settled.query);
              else props.onClose();
            },
          }}
        />
      </ModalCardFooterActions>
    </Stack>
  );
}

function shareConsequence(t: PluginTranslate, team: string) {
  return t(
    'plugins.database.savedQuery.shareConsequence',
    'People in {team} get view access to this SQL. They can run it using their own access to the database.',
    { team },
  );
}

/** View-only share of one saved revision with a Team; its consequence is said before the owner confirms. */
export function ShareSavedQuery(
  props: Readonly<{
    query: SavedQuery;
    team?: SavedQueryTeam;
    /** The second step of Save query: the revision is already saved. */
    step?: boolean;
    onDone(): void;
    onCancel(): void;
  }>,
) {
  const t = usePluginTranslation();
  const teams = useSavedQueryTeams(props.team === undefined);
  const [chosen, setChosen] = React.useState<string | undefined>(
    props.team?.id,
  );
  const [execution, setExecution] = React.useState<PluginActionExecution>({
    status: 'idle',
  });
  const [pending, setPending] = React.useState(false);
  const team =
    props.team ??
    (Array.isArray(teams)
      ? teams.find((candidate) => candidate.id === chosen)
      : undefined);
  const input = team
    ? projectNativeJsonValueForTransport({
        query: savedQueryRef(props.query),
        audience: { kind: 'team', teamId: team.id },
      })
    : null;
  return (
    <Stack gap="medium" style={FLOW_STYLE}>
      <ModalHeader
        presentation="question"
        title={t('plugins.database.savedQuery.shareTitle', 'Share {name}', {
          name: props.query.label,
        })}
        subtitle={
          props.step
            ? t(
                'plugins.database.savedQuery.shareSaved',
                'Saved. Now share it for viewing.',
              )
            : undefined
        }
        onClose={props.onCancel}
      />
      {props.team ? null : (
        <Field label={t('plugins.database.savedQuery.team', 'Team')}>
        <Select
          presentation="field"
          label={t('plugins.database.savedQuery.team', 'Team')}
          value={chosen}
          disabled={!Array.isArray(teams) || teams.length === 0}
          options={
            Array.isArray(teams)
              ? teams.map((candidate) => ({
                  value: candidate.id,
                  label: candidate.name,
                }))
              : []
          }
          onChange={(value) =>
            setChosen(typeof value === 'string' ? value : undefined)
          }
        />
        </Field>
      )}
      {teams === 'unavailable' && !props.team ? (
        <Text
          variant="meta"
          tone="secondary"
          value={t(
            'plugins.database.savedQuery.teamsUnavailable',
            'Your Teams could not be read.',
          )}
        />
      ) : Array.isArray(teams) && teams.length === 0 && !props.team ? (
        <Text
          variant="meta"
          tone="secondary"
          value={t(
            'plugins.database.savedQuery.noTeams',
            'You are not in a Team yet.',
          )}
        />
      ) : null}
      {team ? <Text value={shareConsequence(t, team.name)} /> : null}
      {pending ? (
        <Text
          variant="meta"
          tone="secondary"
          value={t(
            'plugins.database.savedQuery.pending',
            'Waiting for approval.',
          )}
        />
      ) : null}
      <Action.Failure execution={execution} />
      <ModalCardFooterActions
        cancel={{ onPress: props.onCancel }}
        cancelLabel={
          props.step
            ? t('plugins.database.savedQuery.notNow', 'Not now')
            : undefined
        }
      >
        <Action.Control
          action={SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1}
          title={t('plugins.database.savedQuery.share', 'Share for viewing')}
          variant="primary"
          disabled={!input}
          {...(input ? { reviewedInput: input } : {})}
          controller={{
            prepare: () => (input ? { input } : null),
            onSettled(value) {
              const settled = projectPluginActionControlExecutionV1(value, t);
              if (isPluginActionConfirmationDeclined(settled)) return;
              if (settled.status !== 'success') {
                setExecution(settled);
                return;
              }
              if (isPluginActionApprovalRequestCreated(settled.result)) {
                setPending(true);
                return;
              }
              props.onDone();
            },
          }}
        />
      </ModalCardFooterActions>
    </Stack>
  );
}

/**
 * Owners and editors can Verify or Deprecate the exact saved revision open in the Console.
 * The menu hides these actions for viewers and while the SQL has unsaved edits.
 *
 * A hook, called by the Console page: the phone navigation bar mounts what the page puts in its header
 * outside the page's providers, so the menu reads the Workbench here and hands the header an element that
 * needs only the surface contexts the bar re-provides. Its plain buttons also fold into the bar's rows.
 */
export function useSavedQueryMenu(
  props: Readonly<{ targetKey: string; onShare(): void; onEditDefaults(): void; onNew(): void }>,
): React.ReactElement | null {
  const t = usePluginTranslation();
  const host = usePluginHostApi();
  const instance = useWorkbenchInstance();
  const { saved, badge, adoptSaved } = useDatabaseSavedQuery(props.targetKey);
  const [open, setOpen] = React.useState(false);
  const [execution, setExecution] = React.useState<PluginActionExecution>({
    status: 'idle',
  });
  if (!saved) return null;
  const own = isOwnSavedQuery(saved);
  const attests = canAttestSavedQuery(saved);
  const exact = badge !== 'edited';
  const input = projectNativeJsonValueForTransport(savedQueryRef(saved));
  const viewInput = projectNativeJsonValueForTransport({
    title: saved.label,
    source: { kind: 'database-query', savedQuery: savedQueryRef(saved) },
    presentation: { kind: 'table' },
  } satisfies AnalyticsViewDefinitionInputV1);
  const settleView = (value: PluginUiActionControlExecution) => {
    const settled = projectPluginActionControlExecutionV1(value, t);
    if (isPluginActionConfirmationDeclined(settled)) return;
    if (settled.status !== 'success') {
      setExecution(settled);
      return;
    }
    const pending = isPluginActionApprovalRequestCreated(settled.result);
    if (!pending && !ArtifactActionOutputSchemasV1['artifact.create'].safeParse(settled.result).success) {
      setExecution(projectPluginActionRejectionV1(new TypeError('The Data View receipt was not readable.'), t));
      return;
    }
    setOpen(false);
    void host.notify(pending
      ? t('plugins.database.savedQuery.viewApprovalPending', 'Sent for approval')
      : t('plugins.database.savedQuery.viewCreated', 'Data View created')).catch(() => undefined);
  };
  const settle = (value: PluginUiActionControlExecution) => {
    const settled = settleQuery(value, t);
    if (settled.kind === 'failed') {
      setExecution(settled.execution);
      return;
    }
    if (settled.kind !== 'query' || saved.sql === undefined) return;
    adoptSaved(settled.query, saved.sql);
    setOpen(false);
  };
  const label = t('plugins.database.savedQuery.more', 'More');
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setExecution({ status: 'idle' });
      }}
      trigger={label}
      triggerAccessibilityLabel={label}
      triggerIcon="more"
      sheet={{ title: saved.label }}
    >
      <Stack gap="small">
        {exact ? (
          <Action.Control
            action={{ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create }}
            variant="plain"
            title={t('plugins.database.savedQuery.createView', 'Create Data View')}
            controller={{ prepare: () => ({ input: viewInput }), onSettled: settleView }}
          />
        ) : null}
        {attests && exact && saved.status === 'draft' ? (
          <Action.Control
            action={SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1}
            variant="plain"
            title={t(
              'plugins.database.savedQuery.verify',
              'Mark revision {revision} Verified',
              { revision: String(saved.revision) },
            )}
            reviewedInput={input}
            controller={{ prepare: () => ({ input }), onSettled: settle }}
          />
        ) : null}
        {attests && exact && saved.status !== 'deprecated' ? (
          <Action.Control
            action={SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1}
            variant="plain"
            title={t(
              'plugins.database.savedQuery.deprecate',
              'Deprecate revision {revision}',
              { revision: String(saved.revision) },
            )}
            reviewedInput={input}
            controller={{ prepare: () => ({ input }), onSettled: settle }}
          />
        ) : null}
        {own && exact && saved.parameters.length > 0 ? (
          <Button variant="plain" title={t('plugins.database.savedQuery.editDefaults', 'Edit parameter defaults')}
            onPress={() => {
              setOpen(false);
              props.onEditDefaults();
            }} />
        ) : null}
        {own ? (
          <Button
            variant="plain"
            title={t(
              'plugins.database.savedQuery.shareOpen',
              'Share for viewing…',
            )}
            onPress={() => {
              setOpen(false);
              props.onShare();
            }}
          />
        ) : null}
        <Button
          variant="plain"
          title={t('plugins.database.savedQuery.new', 'New query')}
          onPress={() => {
            setOpen(false);
            instance.console(props.targetKey).closeSaved();
            props.onNew();
          }}
        />
        <Action.Failure execution={execution} />
      </Stack>
    </Popover>
  );
}

type QueryListState = Readonly<
  | { status: 'loading' }
  | { status: 'ready'; queries: readonly SavedQuery[]; nextCursor?: string;
      continuation?: { status: 'loading' } | { status: 'unavailable'; error: unknown } }
  | { status: 'unavailable'; error: unknown }
>;

/** Read the first page of the selected audience, then advance only on request. */
export function useSavedQueryList(teamId?: string, enabled = true, listRevision?: number) {
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const [state, setState] = React.useState<QueryListState>({
    status: 'loading',
  });
  const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
  const readyPage = React.useRef<{ signal: AbortSignal; nextCursor?: string } | null>(null);
  React.useEffect(() => {
    readyPage.current = null;
    if (!enabled || !active) return;
    const controller = new AbortController();
    // A refresh keeps the last list on screen until the new page arrives.
    setState(held => (held.status === 'unavailable' ? { status: 'loading' } : held));
    void listSavedQueries(
      host,
      teamId ? { teamId } : {},
      controller.signal,
    ).then(
      (page) => {
        if (!controller.signal.aborted) {
          readyPage.current = { signal: controller.signal, nextCursor: page.nextCursor };
          setState({
            status: 'ready',
            queries: latestSavedQueries(page.queries),
            nextCursor: page.nextCursor,
          });
        }
      },
      (error) => {
        if (!controller.signal.aborted)
          setState({ status: 'unavailable', error });
      },
    );
    return () => controller.abort();
  }, [host, teamId, attempt, enabled, active, listRevision]);

  const loadMore = async () => {
    const pending = readyPage.current;
    if (state.status !== 'ready' || !pending?.nextCursor || pending.nextCursor !== state.nextCursor || pending.signal.aborted) return;
    const { signal, nextCursor: cursor } = pending;
    readyPage.current = null;
    setState({ ...state, continuation: { status: 'loading' } });
    try {
      const page = await listSavedQueries(host, { ...(teamId ? { teamId } : {}), cursor }, signal);
      if (signal.aborted) return;
      readyPage.current = { signal, nextCursor: page.nextCursor };
      setState({ status: 'ready', queries: latestSavedQueries([...state.queries, ...page.queries]), nextCursor: page.nextCursor });
    } catch (error) {
      if (signal.aborted) return;
      readyPage.current = pending;
      setState({ ...state, continuation: { status: 'unavailable', error } });
    }
  };
  return { ...state, retry, loadMore };
}

/** Open a saved revision into this database's Console: its SQL, its badge, then the Console. */
export function useOpenSavedQuery(targetKey: string, onOpened: () => void) {
  const host = usePluginHostApi();
  const instance = useWorkbenchInstance();
  const [failure, setFailure] = React.useState<unknown>();
  const open = React.useCallback(
    async (ref: SavedDatabaseQueryRefV1) => {
      setFailure(undefined);
      try {
        const read = await readSavedQuery(host, ref, new AbortController().signal);
        if (read.sql === undefined)
          throw new TypeError('The saved query has no SQL for this reader.');
        await instance.console(targetKey).openSaved({ ...read, sql: read.sql });
        onOpened();
      } catch (error) {
        setFailure(error);
      }
    },
    [host, instance, targetKey, onOpened],
  );
  return { open, failure };
}

/** The database's saved queries in its rail (lab data-views v1), between its own pages and its schemas. */
export function SavedQueriesRailGroup(
  props: Readonly<{ targetKey: string; selected: boolean; onOpened(): void }>,
) {
  const t = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const descriptor = instance.target(props.targetKey);
  const { target } = descriptor;
  const { query: saved, listRevision } = useDatabaseSavedQueryRecord(props.targetKey);
  const savable = target.kind === 'connection' && !isOneTimeConnectionTarget(target);
  const list = useSavedQueryList(undefined, savable, listRevision);
  const { open, failure } = useOpenSavedQuery(props.targetKey, props.onOpened);
  if (!savable || list.status === 'loading') return null;
  const title = t('plugins.database.savedQuery.railTitle', 'Saved queries');
  if (list.status === 'unavailable') return (
    <NavigationList.Group title={title}>
      <CatalogueReadFailure error={list.error} refresh={list.retry} />
    </NavigationList.Group>
  );
  const queries = list.queries.filter(
    (query) =>
      query.connectionRef.ownerAccountId === target.ownerAccountId &&
      query.connectionRef.connectionId === target.connectionId,
  );
  if (queries.length === 0 && !list.nextCursor) return null;
  return (
    <NavigationList.Group
      title={title}
      count={queries.length}
    >
      {queries.map((query) => (
        <NavigationList.Row
          key={query.queryId}
          title={query.label}
          icon="file"
          detail={
            query.status === 'draft'
              ? undefined
              : savedQueryBadgeWord(t, query.status)
          }
          selected={props.selected && saved?.queryId === query.queryId}
          // The page's Console with this revision, as the catalogue's Open does: the host's open-in and drag carry it.
          destination={workbenchPageDestination(descriptor, { mode: 'console' }, savedQueryRef(query))}
          onPress={() => open(savedQueryRef(query))}
        />
      ))}
      {list.continuation?.status === 'unavailable' ? (
        <CatalogueReadFailure error={list.continuation.error} refresh={list.loadMore} />
      ) : list.nextCursor ? (
        <NavigationList.Row
          title={list.continuation?.status === 'loading'
            ? t('plugins.database.savedQuery.loadingMore', 'Loading saved queries…')
            : t('plugins.database.savedQuery.morePages', 'More saved queries')}
          disabled={list.continuation?.status === 'loading'}
          onPress={list.loadMore}
        />
      ) : null}
      {failure ? (
        <Action.Failure
          execution={projectPluginActionRejectionV1(failure, t)}
        />
      ) : null}
    </NavigationList.Group>
  );
}

/** A page opened for one saved query (from the Databases catalogue) opens it in the Console once, then shows the Console. */
export function OpenSavedQueryIntent(props: Readonly<{ targetKey: string; savedQuery: SavedDatabaseQueryRefV1 }>) {
  const t = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const opened = React.useCallback(() => { void instance.navigate({ mode: 'console' }).catch(() => undefined); }, [instance]);
  const { open, failure } = useOpenSavedQuery(props.targetKey, opened);
  const { ownerAccountId, rowId, revision } = props.savedQuery;
  React.useEffect(() => { void open({ ownerAccountId, rowId, revision }); }, [open, ownerAccountId, rowId, revision]);
  return failure ? <Action.Failure execution={projectPluginActionRejectionV1(failure, t)} /> : null;
}

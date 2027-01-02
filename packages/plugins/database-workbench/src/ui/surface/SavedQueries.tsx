import * as React from 'react';
import { computeSavedDatabaseQueryContentDigestV1, type SavedDatabaseQueryRefV1 } from '@happier-dev/database-protocol/v1';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginUiActionControlExecution, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
  Action,
  Button,
  ContentInset,
  Field,
  FlowSheet,
  HAPPIER_PAGE_METRICS,
  LoadingState,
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
import { usePluginUiDataClientOrNull } from '@happier-dev/plugin-ui/data';
import {
  isPluginActionConfirmationDeclined,
  projectPluginActionControlExecutionV1,
  projectPluginActionRejectionV1,
  usePluginHostApi,
  usePluginHostReadiness,
  usePluginSurfaceActivity,
  type PluginActionExecution,
} from '@happier-dev/plugin-ui/hostApi';
import {
  SAVED_DATABASE_QUERY_DELETE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1,
} from '../../actionIdsSavedQueries.js';
import { savedDatabaseQueries, type SaveSavedDatabaseQueryResult } from '../../savedQueries.js';
import {
  type useDatabaseSavedQuery,
  useDatabaseSavedQueryRecord,
  useWorkbenchInstance,
} from '../hooks.js';
import { parameterInput, readConsoleParameter, type ConsoleParameterInput, type ConsoleParameterInputs } from '../consoleParameters.js';
import { consoleParameterSlots, readConsoleStatementLayout } from '../consoleSelection.js';
import {
  canAttestSavedQuery,
  isOwnSavedQuery,
  advanceSavedQueryStatus,
  listedSavedQueryRevisions,
  savedQueryRowKey,
  listSavedQueries,
  listSavedQueryTeams,
  normalizeSavedQuerySql,
  readSavedQuery,
  revisionsOfSavedQuery,
  savedQueryRef,
  type SavedQuery,
  type SavedQueryBadge,
  type SavedQueryTeam,
} from '../savedQueries.js';
import { savedQueryParameterKey } from '../../statementParameters.js';
import { isSavedConnectionTarget, workbenchTargetKey } from '../../targetIdentity.js';
import { createResource } from '../resource.js';
import { useResource } from '../resourceHooks.js';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { ConsoleParameters } from './ConsoleParameters.js';
import { SavedQueryViewForm } from './SavedQueryViewForm.js';
import { createHostTargetCatalogueClient } from './hostClient.js';
import { openWorkbenchPage, workbenchPageDestination } from './openWorkbenchPage.js';

/** Open an exact saved revision on the connection it names. */
export async function openSavedQueryWorkbenchPage(
    host: PluginUiHostApi,
    query: SavedQuery,
    { descriptor, signal }: Readonly<{
        descriptor?: DatabaseDescriptorV1;
        signal?: AbortSignal;
    }> = {},
) {
    const resolved = descriptor ?? (await createHostTargetCatalogueClient(host).targets({
        scope: { kind: 'connection', ...query.connectionRef },
    }, signal)).targets[0];
    if (signal?.aborted) return;
    if (!resolved) throw new PluginError({ code: 'database_target_unavailable' });
    await openWorkbenchPage(host, resolved, { mode: 'console' }, signal, savedQueryRef(query));
}

/** Beside the value on a wide page, on its own line under it on a phone. */
const PARAMETER_NAME_FIELD = { width: 160, maxWidth: '100%' } as const;

/** `:from`, `@from` and `$from` are called `from`; `?`, `?1` and `$1` have no word to take. */
function defaultParameterName(placeholder: string): string {
  return placeholder.replace(/^[:@$](?=\D)/u, '');
}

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

export function savedQueryRevisionLabel(t: PluginTranslate, query: Pick<SavedQuery, 'status' | 'revision'>): string {
  return t('plugins.database.savedQuery.trustLine', '{status} · revision {revision}', {
    status: savedQueryBadgeWord(t, query.status), revision: String(query.revision),
  });
}

/** A saved revision one of the query Actions answered with; anything else is the owner's typed refusal. */
function settleQuery(
  execution: PluginUiActionControlExecution,
  t: PluginTranslate,
):
  | Readonly<{ kind: 'query'; query: SavedQuery; shareApplied?: boolean }>
  | Readonly<{ kind: 'pending' | 'declined' }>
  | Readonly<{ kind: 'failed'; execution: PluginActionExecution }> {
  const settled = projectPluginActionControlExecutionV1(execution, t);
  if (isPluginActionConfirmationDeclined(settled)) return { kind: 'declined' };
  if (settled.status !== 'success')
    return { kind: 'failed', execution: settled };
  if (isPluginActionApprovalRequestCreated(settled.result))
    return { kind: 'pending' };
  // Save, Verify and Deprecate declare the saved revision as their host-validated output.
  const { shareApplied, ...query } = settled.result as SaveSavedDatabaseQueryResult;
  return { kind: 'query', query, shareApplied };
}

export function useSavedQueryTeams(open: boolean) {
  const host = usePluginHostApi();
  const resource = React.useMemo(() => createResource(signal => listSavedQueryTeams(host, signal)), [host]);
  const snapshot = useResource(resource, { demand: open });
  React.useEffect(() => () => resource.cancel(), [resource]);
  return snapshot.status === 'failed' ? 'unavailable' : snapshot.data ?? 'loading';
}

/** The one Team choice of a share: the person's own Teams by name, and why it is empty when it is. */
export function TeamField({ teams, value, onChange }: Readonly<{
  teams: ReturnType<typeof useSavedQueryTeams>;
  value: string | undefined;
  onChange(teamId: string | undefined): void;
}>) {
  const t = usePluginTranslation();
  const listed = Array.isArray(teams) ? teams : [];
  const empty = teams === 'unavailable'
    ? t('plugins.database.savedQuery.teamsUnavailable', 'Your Teams could not be read.')
    : Array.isArray(teams) && teams.length === 0 ? t('plugins.database.savedQuery.noTeams', 'You are not in a Team yet.') : null;
  return <>
    <Field label={t('plugins.database.savedQuery.team', 'Team')}>
      <Select presentation="field" label={t('plugins.database.savedQuery.team', 'Team')} value={value} disabled={listed.length === 0}
        options={listed.map(team => ({ value: team.id, label: team.name }))}
        onChange={next => onChange(typeof next === 'string' ? next : undefined)} />
    </Field>
    {empty ? <Text variant="meta" tone="secondary" value={empty} /> : null}
  </>;
}

const KEEP_AUDIENCE = 'keep-audience';

function useSavedQueryGrants(retainedRowId?: string) {
  const data = usePluginUiDataClientOrNull();
  const { active } = usePluginSurfaceActivity();
  const resource = React.useMemo(() => active && data && retainedRowId
    ? createResource(signal => data.collection(savedDatabaseQueries).sharing.listGrants(retainedRowId, { signal }))
    : null, [active, data, retainedRowId]);
  const snapshot = useResource(resource);
  React.useEffect(() => {
    if (!active || !data || !resource) return;
    const controller = new AbortController();
    // Grant changes use the same Account feed as collection row changes.
    void data.watchAccountData({ kind: 'collection', collectionId: savedDatabaseQueries.id },
      () => resource.invalidate(), { signal: controller.signal }).catch(() => undefined);
    return () => controller.abort();
  }, [active, data, resource]);

  return {
    grants: snapshot.status === 'ready' ? snapshot.data?.grants : undefined,
    loading: resource !== null && snapshot.status === 'loading',
  };
}

function SaveQueryAudience({ retainedRowId, teams, value, onChange }: Readonly<{
  retainedRowId?: string;
  teams: ReturnType<typeof useSavedQueryTeams>;
  value: string;
  onChange(value: string): void;
}>) {
  const t = usePluginTranslation();
  const { grants, loading } = useSavedQueryGrants(retainedRowId);
  const keptAudience = grants?.length
    ? t('plugins.database.connect.sharedWith', 'Shared with {teams}', {
      teams: grants.map(({ display, principal }) => display.name ?? (principal.kind === 'team' ? principal.teamId
        : principal.kind === 'group' ? principal.groupId : principal.accountId)).join(', '),
    })
    : !retainedRowId || grants
      ? t('plugins.database.savedQuery.onlyYou', 'Only you')
      : loading
        ? t('happier.plugin-ui.state.loading', 'Loading')
        : t('plugins.database.access.unavailable', 'Access unavailable');
  const label = t('plugins.database.savedQuery.audience', 'Who can use it');
  return (
    <Field label={label}>
      <Select
        presentation="field"
        label={label}
        value={value}
        disabled={!Array.isArray(teams)}
        options={[
          { value: KEEP_AUDIENCE, label: keptAudience },
          ...(Array.isArray(teams) ? teams.map(team => ({
            value: team.id,
            label: t('plugins.database.savedQuery.teamView', '{team}, view only', { team: team.name }),
          })) : []),
        ]}
        onChange={next => onChange(typeof next === 'string' ? next : KEEP_AUDIENCE)}
      />
      {value !== KEEP_AUDIENCE && retainedRowId && grants?.length
        ? <Text variant="meta" tone="secondary" value={keptAudience} /> : null}
    </Field>
  );
}

/**
 * Save query (lab data-views v2): the Console's one read statement becomes a draft revision. Who can use it is the
 * owner's choice: only them, or view-only for a Team, which the same Save shares it with.
 */
export function SaveQueryFlow(
  props: Readonly<{
    targetKey: string;
    savedQuery: ReturnType<typeof useDatabaseSavedQuery>;
    onSaved(query: SavedQuery, sql: string, from: object, retryTeam?: SavedQueryTeam): void;
    onClose(): void;
  }>,
) {
  const t = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const descriptor = instance.target(props.targetKey);
  const { saved, badge } = props.savedQuery;
  const console = instance.console(props.targetKey);
  const held = console.held();
  const sql = console.text.get().sql;
  const own = saved ? isOwnSavedQuery(saved) : false;
  const savedSql = own ? saved?.sql : undefined;
  const savedDefinitions = console.savedParameterDefinitions();
  const [label, setLabel] = React.useState(saved?.label ?? '');
  const [editedDefaults, setEditedDefaults] = React.useState<ConsoleParameterInputs>();
  const [editedNames, setEditedNames] = React.useState<Readonly<Record<number, string>>>({});
  const [audience, setAudience] = React.useState(KEEP_AUDIENCE);
  const [execution, setExecution] = React.useState<PluginActionExecution>({
    status: 'idle',
  });
  const teams = useSavedQueryTeams(true);
  // A saved query names a saved connection; a one-time connection has none to name.
  if (!isSavedConnectionTarget(descriptor.target)) return null;
  const connectionRef = saved && own ? saved.connectionRef : {
    ownerAccountId: descriptor.target.ownerAccountId,
    connectionId: descriptor.target.connectionId,
  };
  const statement = savedSql !== undefined && badge !== 'edited' ? savedSql : normalizeSavedQuerySql(sql);
  const layout = readConsoleStatementLayout(sql, descriptor.engine);
  const single = layout.length === 1;
  const slots = single ? consoleParameterSlots(layout[0]!) : [];
  // Editing an unchanged revision starts from its saved defaults. Saving SQL can seed defaults from Console inputs.
  const defaults = single && (!own || badge === 'edited') ? console.readStatementInputs(0, slots) : undefined;
  const shownDefaults: ConsoleParameterInput[] = [];
  const shownNames: Record<number, string> = {};
  let invalidDefault = false;
  const slotParameters = slots.map(slot => {
    const index = slot.index - 1;
    const override = defaults?.[index];
    const previous = savedDefinitions?.get(savedQueryParameterKey(slot, descriptor.engine));
    const defaultName = defaultParameterName(slot.placeholder);
    const savedName = previous?.name ?? defaultName;
    shownNames[index] = editedNames[index] ?? (savedName === defaultName ? '' : savedName);
    const retained = previous?.defaultValue;
    const retainedInput = retained && parameterInput(retained);
    const edited = editedDefaults?.[index];
    const input = edited ?? override ?? retainedInput ?? slot.defaultInput;
    shownDefaults[index] = input;
    const hasValue = input.type === 'null' || input.text !== '';
    const isRetainedEmptyText = retainedInput?.type === input.type && retainedInput.text === '';
    // Changing one default hands all shown ones back; a value still as the Console holds it counts as unedited.
    const value = hasValue || (override && input === override) ? readConsoleParameter(input)
      : isRetainedEmptyText ? retained : undefined;
    invalidDefault ||= hasValue && value === undefined;
    return {
      name: editedNames[index] === undefined ? savedName : editedNames[index].trim() || defaultName,
      ...(value ? { defaultValue: value } : {}),
    };
  });
  const parameters = slots.length === 0 && saved && statement === savedSql ? saved.parameters : slotParameters;
  const team = Array.isArray(teams)
    ? teams.find((candidate) => candidate.id === audience)
    : undefined;
  const input = projectNativeJsonValueForTransport({
    label: label.trim(),
    connectionRef,
    sql: statement,
    parameters,
    ...(saved && own ? { previous: savedQueryRef(saved) } : {}),
    ...(team ? { audience: { kind: 'team', teamId: team.id } } : {}),
  });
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
      {slotParameters.length > 0 ? (
        <Field
          label={t('plugins.database.savedQuery.parameters', 'Parameters')}
        >
          <ConsoleParameters
            slots={slots}
            inputs={shownDefaults}
            onChange={setEditedDefaults}
            lead={[
              t('plugins.database.savedQuery.defaultsLead', 'These defaults apply whenever a run leaves the parameter unset.'),
              ...(slots.length > 1 ? [t('plugins.database.savedQuery.periodHint',
                'To let a chart fill in its period, name two integer parameters from and to and give each a value. They receive Unix time in milliseconds.')] : []),
            ].join('\n')}
            renderNameField={(slot) => {
              const index = slot.index - 1;
              const defaultName = defaultParameterName(slot.placeholder);
              return (
                <Stack style={PARAMETER_NAME_FIELD}><TextField
                  presentation="field"
                  label={t('plugins.database.savedQuery.parameterName', 'Name of {placeholder}', { placeholder: slot.placeholder })}
                  placeholder={defaultName === slot.placeholder ? t('plugins.database.savedQuery.name', 'Name') : defaultName}
                  value={shownNames[index] ?? ''}
                  onChange={(name) => setEditedNames((names) => ({ ...names, [index]: name }))}
                  autoCorrect={false}
                  autoCapitalize="none"
                /></Stack>
              );
            }}
          />
        </Field>
      ) : null}
      <SaveQueryAudience
        retainedRowId={saved && own && saved.contentDigest === computeSavedDatabaseQueryContentDigestV1({
          connectionRef, sql: statement, parameters,
        }) ? saved.rowId : undefined}
        teams={teams}
        value={audience}
        onChange={setAudience}
      />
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
          (saved && own ? undefined : t(
            'plugins.database.savedQuery.savedAs',
            'Saves as a draft, revision {revision}',
            { revision: '1' },
          ))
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
              // The save shares it too. Only when that part failed is the share offered again.
              props.onSaved(settled.query, statement, held, settled.shareApplied === false ? team : undefined);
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
    /** Save query saved the revision, but could not share it. */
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
      {props.team ? null : <TeamField teams={teams} value={chosen} onChange={setChosen} />}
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
export type SavedQueryMenu = Readonly<{
  /** For the page header's actions: "More" on a wide page, the actions themselves under a phone header's "…". */
  header: React.ReactElement | null;
  /** For the stable page body: the Data View form and, on a phone, header Action failures. */
  body: React.ReactElement | null;
}>;

const NO_SAVED_QUERY_MENU: SavedQueryMenu = { header: null, body: null };

export function useSavedQueryMenu(
  props: Readonly<{ targetKey: string; savedQuery: ReturnType<typeof useDatabaseSavedQuery>; onShare(): void; onEditDefaults(query: SavedQuery): void;
    /** A phone header folds its actions into "…": the actions are its rows, never a second menu inside it. */
    folded?: boolean }>,
): SavedQueryMenu {
  const t = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const host = usePluginHostApi();
  const { saved, badge, adoptSaved } = props.savedQuery;
  const [open, setOpen] = React.useState(false);
  const [creatingView, setCreatingView] = React.useState(false);
  const [choosingRevision, setChoosingRevision] = React.useState(false);
  const [execution, setExecution] = React.useState<PluginActionExecution>({
    status: 'idle',
  });
  const exact = badge !== 'edited';
  const folded = props.folded === true;
  const input = React.useMemo(() => (open || folded) && saved && exact && canAttestSavedQuery(saved)
    ? savedQueryRef(saved)
    : null, [open, folded, saved, exact]);
  const own = saved ? isOwnSavedQuery(saved) : false;
  const { listRevision } = useDatabaseSavedQueryRecord(props.targetKey);
  const list = useSavedQueryList(undefined, saved !== null && choosingRevision, listRevision, saved?.connectionRef, saved);
  const closeRevisions = React.useCallback(() => setChoosingRevision(false), []);
  const { open: openRevision, failure: revisionFailure, clearFailure: clearRevisionFailure } = useOpenSavedQuery(props.targetKey, closeRevisions);
  if (!saved) return NO_SAVED_QUERY_MENU;
  const held = instance.console(props.targetKey).held();
  const settleChange = (value: PluginUiActionControlExecution, onDone?: () => void) => {
    const settled = projectPluginActionControlExecutionV1(value, t);
    if (isPluginActionConfirmationDeclined(settled)) return;
    if (settled.status !== 'success') {
      setExecution(settled);
      return;
    }
    if (isPluginActionApprovalRequestCreated(settled.result)) return;
    onDone?.();
    setOpen(false);
  };
  const settle = (value: PluginUiActionControlExecution) => {
    const settled = settleQuery(value, t);
    if (settled.kind === 'failed') {
      setExecution(settled.execution);
      return;
    }
    if (settled.kind !== 'query' || saved.sql === undefined) return;
    if (adoptSaved(settled.query, saved.sql, held)) setOpen(false);
  };
  const label = t('plugins.database.savedQuery.more', 'More');
  const createViewLabel = t('plugins.database.savedQuery.createView', 'Create Data View');
  const viewOpen = creatingView && exact;
  const revisions = list.status === 'ready' ? revisionsOfSavedQuery(list.revisions, saved) : [];
  // The number alone says it, so opening the menu reads nothing. Somebody else's revisions are not in this list.
  const hasEarlierRevisions = own && saved.revision > 1;
  const revisionsLabel = t('plugins.database.savedQuery.earlierRevisions', 'Earlier revisions');
  const actions = (
    <>
      {exact ? (
        <Button
          variant="plain"
          title={createViewLabel}
          onPress={() => {
            setOpen(false);
            setCreatingView(true);
          }}
        />
      ) : null}
      {input && saved.status === 'draft' ? (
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
      {input && saved.status !== 'deprecated' ? (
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
      {own && exact ? (
        <Button variant="plain" title={saved.parameters.length > 0
          ? t('plugins.database.savedQuery.editDefaults', 'Edit parameter defaults')
          : t('plugins.database.savedQuery.save', 'Save query')}
          onPress={async () => {
            if (saved.parameters.length === 0) {
              setOpen(false);
              props.onEditDefaults(saved);
              return;
            }
            const console = instance.console(props.targetKey);
            const signal = console.beginOpening();
            const text = console.text.get().sql;
            try {
              const latest = await host.executeAction(
                SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
                { preferLatestForEditing: savedQueryRef(saved) },
                { signal },
              ) as SavedQuery;
              if (signal.aborted || console.saved.get('saved') !== saved || console.text.get().sql !== text) return;
              if (workbenchTargetKey({ kind: 'connection', ...latest.connectionRef }) !== props.targetKey) {
                await openSavedQueryWorkbenchPage(host, latest, { signal });
                if (!signal.aborted) setOpen(false);
                return;
              }
              if (latest.revision !== saved.revision) {
                if (latest.sql === undefined) throw new TypeError('The saved query has no SQL for this reader.');
                const opened = { ...latest, sql: latest.sql };
                await console.openSaved(opened);
                if (signal.aborted || console.saved.get('saved') !== opened || console.text.get().sql !== opened.sql) return;
              }
              setOpen(false);
              props.onEditDefaults(latest);
            } catch (error) {
              if (!signal.aborted) setExecution(projectPluginActionRejectionV1(error, t));
            }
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
      {/* An older revision can still be shared, and there is no query-wide grant read. */}
      {own ? (
        <Action.Control
          action={SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1}
          variant="plain"
          title={t('plugins.database.query.unshareAll', 'Stop sharing with all Teams')}
          reviewedInput={savedQueryRef(saved)}
          controller={{ prepare: () => ({ input: savedQueryRef(saved) }), onSettled: value => settleChange(value) }}
        />
      ) : null}
      {own ? (
        <Action.Control
          action={SAVED_DATABASE_QUERY_DELETE_ACTION_LOCAL_ID_V1}
          variant="plain"
          title={t('plugins.database.savedQuery.delete', 'Delete query')}
          reviewedInput={savedQueryRef(saved)}
          controller={{ prepare: () => ({ input: savedQueryRef(saved) }),
            onSettled: value => settleChange(value, () => instance.console(props.targetKey).savedDeleted(held)) }}
        />
      ) : null}
      <Button
        variant="plain"
        title={t('plugins.database.savedQuery.new', 'New query')}
        onPress={() => {
          setOpen(false);
          void instance.console(props.targetKey).newQuery();
        }}
      />
      {hasEarlierRevisions ? (
        <Button
          variant="plain"
          title={revisionsLabel}
          onPress={() => {
            setOpen(false);
            clearRevisionFailure();
            setChoosingRevision(true);
          }}
        />
      ) : null}
    </>
  );
  return {
    header: folded ? actions : (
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
          {actions}
          <Action.Failure execution={execution} />
        </Stack>
      </Popover>
    ),
    body: (
      <>
        <FlowSheet open={viewOpen} onOpenChange={setCreatingView} title={saved.label}>
          {viewOpen ? <SavedQueryViewForm key={JSON.stringify(savedQueryRef(saved))} query={saved}
            onDone={() => setCreatingView(false)} /> : null}
        </FlowSheet>
        <FlowSheet open={choosingRevision} onOpenChange={setChoosingRevision} title={revisionsLabel} subtitle={saved.label}
          footer={<ModalCardFooterActions cancel={{ onPress: closeRevisions, bordered: true }} />}>
          {list.status === 'loading' ? <LoadingState layout="line" rows={2} /> : null}
          {list.status === 'unavailable' ? <CatalogueReadFailure error={list.error} refresh={list.retry} /> : null}
          {revisions.map(query => (
            <NavigationList.Row
              key={savedQueryRowKey(query)}
              title={savedQueryRevisionLabel(t, query)}
              icon="file"
              {...(query.label === saved.label ? {} : { description: query.label })}
              selected={query.rowId === saved.rowId}
              onPress={() => openRevision(savedQueryRef(query))}
            />
          ))}
          <SavedQueryListContinuation list={list} />
          {revisionFailure ? <Action.Failure execution={projectPluginActionRejectionV1(revisionFailure, t)} /> : null}
        </FlowSheet>
        {folded && execution.status !== 'idle' ? <ContentInset><Action.Failure execution={execution} /></ContentInset> : null}
      </>
    ),
  };
}

type QueryListContinuation = { status: 'loading' } | { status: 'unavailable'; error: unknown };

/** Read the first page of the selected audience, then advance only on request. */
export function useSavedQueryList(teamId?: string, enabled = true, listRevision?: number, connection?: SavedQuery['connectionRef'], observed?: SavedQuery | null) {
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const ownerAccountId = connection?.ownerAccountId;
  const connectionId = connection?.connectionId;
  const selection = React.useMemo(() => ({
    teamId,
    connectionRef: ownerAccountId && connectionId ? { ownerAccountId, connectionId } : undefined,
  }), [teamId, ownerAccountId, connectionId]);
  const resource = React.useMemo(() => createResource(signal => listSavedQueries(host, selection, signal)), [host, selection]);
  const { pending: machinePending, revision: readmissionRevision } = usePluginHostReadiness();
  const snapshot = useResource(resource, { demand: enabled && !machinePending, readmissionRevision });
  const loadedRevisions = snapshot.data?.queries;
  const revisions = React.useMemo(() => {
    if (!observed || !loadedRevisions) return loadedRevisions;
    return loadedRevisions.map(revision => advanceSavedQueryStatus(revision, observed, observed.status));
  }, [loadedRevisions, observed]);
  const queries = React.useMemo(() => listedSavedQueryRevisions(revisions ?? []), [revisions]);
  const pending = React.useRef<AbortController | null>(null);
  const [more, setMore] = React.useState<{ page: typeof snapshot.data; state: QueryListContinuation }>();
  const cancelMore = React.useCallback(() => {
    pending.current?.abort();
    pending.current = null;
  }, []);
  React.useEffect(() => () => resource.cancel(), [resource]);
  React.useEffect(() => () => {
    cancelMore();
  }, [active, enabled, resource, cancelMore]);
  const retry = React.useCallback(() => {
    cancelMore();
    setMore(undefined);
    resource.invalidate();
  }, [cancelMore, resource]);
  const lastRevision = React.useRef(listRevision);
  React.useEffect(() => {
    if (lastRevision.current === listRevision) return;
    lastRevision.current = listRevision;
    retry();
  }, [listRevision, retry]);

  if (!machinePending && snapshot.status === 'failed') return { status: 'unavailable' as const, error: snapshot.error, retry };
  if (!snapshot.data) return { status: 'loading' as const, retry };
  const page = snapshot.data;
  const loadMore = async () => {
    if (!active || !enabled || !page.nextCursor || pending.current || resource.get().data !== page) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setMore({ page, state: { status: 'loading' } });
    try {
      const next = await listSavedQueries(host, { ...selection, cursor: page.nextCursor }, signal);
      if (!signal.aborted) {
        resource.accept({
          ...next,
          queries: [...page.queries, ...next.queries],
          unavailable: page.unavailable || next.unavailable,
        });
        setMore(undefined);
      }
    } catch (error) {
      if (!signal.aborted) setMore({ page, state: { status: 'unavailable', error } });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  const continuation = more?.page === page && (more.state.status !== 'loading' || pending.current !== null) ? more.state : undefined;
  // `queries` is what a list shows; `revisions` is every row read so far.
  return { status: 'ready' as const, ...page, queries, revisions: revisions ?? page.queries, continuation, retry, loadMore };
}

/** The end of a list of saved queries: its next page, or why that page could not be read. */
function SavedQueryListContinuation({ list }: Readonly<{ list: ReturnType<typeof useSavedQueryList> }>) {
  const t = usePluginTranslation();
  if (list.status !== 'ready') return null;
  const { continuation } = list;
  if (continuation?.status === 'unavailable') return <CatalogueReadFailure error={continuation.error} refresh={list.loadMore} />;
  const loading = continuation?.status === 'loading';
  return list.nextCursor ? (
    <NavigationList.Row
      title={loading
        ? t('plugins.database.savedQuery.loadingMore', 'Loading saved queries…')
        : t('plugins.database.savedQuery.morePages', 'More saved queries')}
      disabled={loading}
      onPress={list.loadMore}
    />
  ) : null;
}

/** Open a saved revision into this database's Console: its SQL, its badge, then the Console. */
export function useOpenSavedQuery(targetKey: string, onOpened: () => void) {
  const host = usePluginHostApi();
  const instance = useWorkbenchInstance();
  const [failure, setFailure] = React.useState<unknown>();
  const open = React.useCallback(
    async (ref: SavedDatabaseQueryRefV1) => {
      setFailure(undefined);
      const console = instance.console(targetKey);
      const signal = console.beginOpening();
      try {
        const read = await readSavedQuery(host, ref, signal);
        if (signal.aborted) return;
        if (read.sql === undefined)
          throw new TypeError('The saved query has no SQL for this reader.');
        await console.openSaved({ ...read, sql: read.sql });
        if (!signal.aborted) onOpened();
      } catch (error) {
        if (!signal.aborted) setFailure(error);
      }
    },
    [host, instance, targetKey, onOpened],
  );
  const clearFailure = React.useCallback(() => setFailure(undefined), []);
  return { open, failure, clearFailure };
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
  const savable = isSavedConnectionTarget(target);
  const list = useSavedQueryList(undefined, savable, listRevision, savable ? target : undefined, saved);
  const { open, failure } = useOpenSavedQuery(props.targetKey, props.onOpened);
  if (!savable || list.status === 'loading') return null;
  const title = t('plugins.database.savedQuery.railTitle', 'Saved queries');
  if (list.status === 'unavailable') return (
    <NavigationList.Group title={title}>
      <CatalogueReadFailure error={list.error} refresh={list.retry} />
    </NavigationList.Group>
  );
  const { queries } = list;
  if (queries.length === 0 && !list.nextCursor) return null;
  return (
    <NavigationList.Group
      title={title}
      count={queries.length}
    >
      {queries.map((query) => (
        <NavigationList.Row
          key={savedQueryRowKey(query)}
          title={query.label}
          icon="file"
          description={savedQueryRevisionLabel(t, query)}
          selected={props.selected && saved?.ownerAccountId === query.ownerAccountId && saved.rowId === query.rowId}
          // The page's Console with this revision, as the catalogue's Open does: the host's open-in and drag carry it.
          destination={workbenchPageDestination(descriptor, { mode: 'console' }, savedQueryRef(query))}
          onPress={() => open(savedQueryRef(query))}
        />
      ))}
      <SavedQueryListContinuation list={list} />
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

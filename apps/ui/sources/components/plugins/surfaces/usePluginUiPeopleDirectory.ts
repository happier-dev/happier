import * as React from 'react';
import type { AccountDisplayProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import {
  InternalTaskAccessOutputSchema,
  InternalTaskMutationOutputSchema,
  type InternalTaskAccessOutput,
} from '@happier-dev/protocol/actions/internalTaskActions';
import type { TaskAccessGrantRowV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type {
  HostPeopleDirectory,
  HostPeopleDirectoryRequest,
  HostPerson,
} from '@happier-dev/plugin-ui/hostApi';

import { endPersonTaskOfferAccess, type AccessKept } from '@/components/sessions/stayInCharge/personTaskOffer';
import { useSessionAccessDirectory } from '@/components/sessions/access/useSessionAccessDirectory';
import type {
  SessionAccessCandidateRowModel,
  SessionAccessGrantOperationModel,
} from '@/components/sessions/access/sessionAccessEditorTypes';
import { presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { shareRecipientReadinessLabels } from '@/components/sharing/shareRecipientReadinessLabels';
import { failureCode, presentTaskShareFailure } from '@/components/sharing/tasks/taskShareFailure';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

const NO_OPERATIONS: Readonly<
  Record<string, SessionAccessGrantOperationModel>
> = Object.freeze({});
const NO_TEAMS = Object.freeze([]);
const ACCOUNT_ONLY = Object.freeze(['account'] as const);
const NO_PEOPLE: readonly HostPerson[] = [];
const NO_ROWS: readonly SessionAccessCandidateRowModel[] = Object.freeze([]);

function person(
  principal: SessionAccessCandidateRowModel['principal'],
  profile: AccountDisplayProfileV1 | null | undefined,
): HostPerson | null {
  if (principal.ref.kind !== 'account') return null;
  return {
    accountId: principal.ref.accountId,
    name: principal.displayName,
    ...(profile && formatAccountDisplayName(profile) ? {} : { nameIsFallback: true as const }),
    ...(principal.secondaryLabel === undefined
      ? {}
      : { handle: principal.secondaryLabel }),
  };
}

type TaskRosterGrant = Pick<TaskAccessGrantRowV1, 'accessLevel' | 'readiness'> & Partial<Pick<TaskAccessGrantRowV1, 'display'>>;

type TaskRoster = Readonly<{
  key: string;
  access: Extract<InternalTaskAccessOutput, { status: 'access' }>['access'];
  accounts: ReadonlyMap<string, TaskRosterGrant>;
  hasGroupAudience: boolean;
}>;

function readinessNote(grant: TaskRosterGrant | undefined): string | undefined {
  return shareRecipientReadinessLabels(grant?.readiness, false).join(' · ') || undefined;
}

function taskAccessLine(roster: TaskRoster, accountId: string): Pick<HostPerson, 'note' | 'gainsAccess'> | undefined {
  const grant = roster.accounts.get(accountId);
  const note = readinessNote(grant);
  if (note) return { note };
  if (grant && hasResourceAccessLevelV1(grant.accessLevel, 'edit')) return undefined;
  const mayShare = hasResourceAccessLevelV1(roster.access, 'admin');
  if (grant) return mayShare ? { gainsAccess: true, note: t('sessionWork.cameBack.person.getsEdit') } : undefined;
  if (roster.hasGroupAudience) return undefined;
  return mayShare ? { gainsAccess: true, note: t('sessionWork.cameBack.person.getsTask') }
    : { note: t('sessionWork.cameBack.person.cantOpenYet') };
}

/** The one grants read per opening supplies both the visible line and any follow-up it promises. */
function useTaskReadinessNotes(
  scope: HostPeopleDirectoryRequest['scope'],
  task: HostPeopleDirectoryRequest['task'],
) {
  const { serverId, accountId } = scope;
  const { taskId, ownerAccountId, opened = 0 } = task ?? {};
  const key = JSON.stringify([serverId, accountId, ownerAccountId, taskId, opened]);
  const [read, setRead] = React.useState<TaskRoster | null>(null);
  const [answered, setAnswered] = React.useState<string | null>(null);
  const [execute] = React.useState(() => createFrontDoorActionExecute());
  const context = React.useMemo(() => ({ surface: 'ui' as const, serverId, expectedAccountId: accountId }), [serverId, accountId]);
  const readRoster = React.useCallback(async (): Promise<TaskRoster | null> => {
    if (taskId === undefined || ownerAccountId === undefined) return null;
    const result = await execute('tasks.internal.grants', { taskId, ownerAccountId }, context).catch(() => null);
    const parsed = result?.ok ? InternalTaskAccessOutputSchema.safeParse(result.result) : null;
    if (!parsed?.success || parsed.data.status !== 'access' || parsed.data.access === null
      || parsed.data.taskId !== taskId || parsed.data.ownerAccountId !== ownerAccountId) return null;
    const { access, grants } = parsed.data;
    const accounts = new Map<string, TaskRosterGrant>();
    let hasGroupAudience = false;
    for (const grant of grants) {
      if (grant.principal.kind === 'account') accounts.set(grant.principal.accountId, grant);
      else hasGroupAudience = true;
    }
    return { key, access, accounts, hasGroupAudience };
  }, [context, execute, key, ownerAccountId, taskId]);
  React.useEffect(() => {
    if (opened === 0) return undefined;
    let shown = true;
    void readRoster().then((next) => {
      if (!shown) return;
      if (next) setRead(next);
      setAnswered(key);
    });
    return () => { shown = false; };
  }, [key, opened, readRoster]);

  const roster = read?.key === key ? read : null;
  const current = React.useRef(roster);
  React.useLayoutEffect(() => {
    current.current = roster;
    return () => { current.current = null; };
  }, [roster]);
  const readTaskAccessNote = React.useCallback(async (recipient: string) => {
    const latest = await readRoster();
    if (latest && current.current?.key === key) setRead(latest);
    return readinessNote(latest?.accounts.get(recipient));
  }, [key, readRoster]);
  const giveTask = React.useCallback(async (recipient: string): Promise<string | null> => {
    const admitted = current.current;
    if (taskId === undefined || ownerAccountId === undefined || admitted?.key !== key
      || !taskAccessLine(admitted, recipient)?.gainsAccess) return null;
    const address = { taskId, ownerAccountId };
    const shared = await execute('tasks.internal.share', { ...address, scope,
      principal: { kind: 'account', accountId: recipient }, accessLevel: 'edit' }, context).catch(() => null);
    const share = shared?.ok ? InternalTaskMutationOutputSchema.safeParse(shared.result) : null;
    if (!share?.success || share.data.status !== 'applied') {
      return presentTaskShareFailure(failureCode(shared, share?.success ? share.data : null)).message;
    }
    if (current.current?.key !== key) return null;
    setRead((read) => {
      if (read?.key !== key) return read;
      const accounts = new Map(read.accounts);
      accounts.set(recipient, { ...accounts.get(recipient), accessLevel: 'edit' });
      return { ...read, accounts };
    });
    if (share.data.todo.owner !== recipient) return null;
    const asked = await execute('tasks.internal.edit', { ...address, scope,
      expectedVersion: share.data.todo.version, ask: { ask: recipient } }, context).catch(() => null);
    const ask = asked?.ok ? InternalTaskMutationOutputSchema.safeParse(asked.result) : null;
    if (ask?.success && ask.data.status === 'applied') return null;
    const code = failureCode(asked, ask?.success ? ask.data : null);
    // The access was given. Only the Home knows why they still can't open the Task.
    const note = code === 'task_share_required' ? await readTaskAccessNote(recipient) : undefined;
    return note ?? presentTaskShareFailure(code).message;
  }, [context, execute, key, ownerAccountId, readTaskAccessNote, scope, taskId]);
  const endTaskOfferAccess = React.useCallback(async (entry: AccessKept) => {
    if (taskId === undefined || ownerAccountId === undefined) return null;
    const person = current.current?.accounts.get(entry.accountId)?.display?.name || resolveUnknownAccountActorName('sentence');
    const outcome = await endPersonTaskOfferAccess({
      execute: (action, input) => execute(action, input, context),
      address: { taskId, ownerAccountId }, scope, ...entry,
    });
    return outcome.kind === 'ended' ? null : t('stayInCharge.personStillOpens', { person });
  }, [context, execute, ownerAccountId, scope, taskId]);
  const readingAccess = opened > 0 && taskId !== undefined && answered !== key;
  return { roster, readingAccess, giveTask, readTaskAccessNote, endTaskOfferAccess };
}

/**
 * The plugin-ui people directory, bound to the collaboration directory the share sheet uses: the viewer first,
 * then the Accounts they may name (accepted friends and current Team co-members), as that owner pages them. The
 * picker supplies its active query and continues the matching page through the same directory.
 */
export function usePluginUiPeopleDirectory(
  request: HostPeopleDirectoryRequest,
): HostPeopleDirectory {
  const { enabled, task } = request;
  const taskPicker = task !== undefined;
  const query = request.query?.trim() ?? '';
  const { serverId, accountId } = request.scope;
  const scope = React.useMemo(
    () => ({ serverId, accountId }),
    [serverId, accountId],
  );
  const directory = useSessionAccessDirectory({
    scope,
    availability: 'available',
    contextTeams: NO_TEAMS,
    operations: NO_OPERATIONS,
    revision: 0,
    enabled,
    principalKinds: ACCOUNT_ONLY,
  });
  const viewerProfile = useShareViewerProfile(scope);
  const { roster, readingAccess, giveTask: giveCurrentTask, readTaskAccessNote, endTaskOfferAccess } = useTaskReadinessNotes(scope, task);
  const resolve = directory.sections.find(
    (section) => section.kind === 'account',
  )?.resolveCandidates;
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!enabled || resolve === undefined) return;
    const controller = new AbortController();
    void resolve(query, controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, [enabled, resolve, query, attempt]);
  const page = directory.accountSearchPage?.query === query ? directory.accountSearchPage : undefined;
  const rows = page?.rows ?? NO_ROWS;
  const status = !enabled ? 'idle' : page?.failed ? 'failed' : page && !readingAccess ? 'ready' : 'loading';
  const retryAccounts = directory.retry;
  const loadMoreAccounts = directory.loadMore;
  const retry = React.useCallback(() => {
    retryAccounts('account');
    if (!page?.nextCursor) setAttempt((current) => current + 1);
  }, [page?.nextCursor, retryAccounts]);
  const loadMore = React.useCallback(() => loadMoreAccounts('account'), [loadMoreAccounts]);
  const continuationLabel = t(page?.loadingMore ? 'common.loading' : 'common.loadMore');
  const people = React.useMemo(() => {
    // Nobody can be picked before the picker can say what the person gets.
    if (readingAccess) return NO_PEOPLE;
    const viewer = person(presentSharePrincipal({
      ref: { kind: 'account', accountId },
      profile: viewerProfile,
      viewerProfile,
      viewerAccountId: accountId,
    }), viewerProfile)!;
    // The Home searches collaborators. Match the separately presented viewer by the same name-word and username prefixes.
    const search = query.toLowerCase();
    const name = viewer.name.toLowerCase();
    const username = viewerProfile?.username?.trim().toLowerCase();
    const showViewer = name.startsWith(search) || name.includes(` ${search}`)
      || username?.startsWith(search.replace(/^@/, '')) === true;
    return [
      ...(showViewer ? [viewer] : []),
      ...rows.flatMap((row) => {
        const profile = row.principalSummary?.kind === 'account' ? row.principalSummary : undefined;
        const candidate = person(row.principal, profile);
        return candidate === null || candidate.accountId === accountId
          ? []
          : [candidate];
      }),
    ].map((candidate): HostPerson => {
      const line = roster && candidate.accountId !== accountId && candidate.accountId !== task?.ownerAccountId
        ? taskAccessLine(roster, candidate.accountId) : undefined;
      return line === undefined ? candidate : { ...candidate, ...line };
    });
  }, [accountId, query, readingAccess, roster, rows, task?.ownerAccountId, viewerProfile]);
  // Everybody this opening told "Gets …": the list moves on (its search closes) before the edit of the pick is saved.
  const rosterKey = roster?.key;
  const told = React.useRef<Readonly<{ key: string | undefined; ids: Set<string> }>>({ key: undefined, ids: new Set() });
  React.useLayoutEffect(() => {
    if (told.current.key !== rosterKey) told.current = { key: rosterKey, ids: new Set() };
    if (enabled) for (const person of people) if (person.gainsAccess) told.current.ids.add(person.accountId);
  }, [enabled, people, rosterKey]);
  const giveTask = React.useCallback((id: string) => told.current.ids.has(id) ? giveCurrentTask(id) : Promise.resolve(null), [giveCurrentTask]);
  return React.useMemo(() => ({
    status,
    people,
    retry,
    searchable: true,
    ...(taskPicker ? { giveTask, readTaskAccessNote, endTaskOfferAccess } : {}),
    ...(page?.nextCursor && !page.failed
      ? { continuation: { label: continuationLabel, loading: page.loadingMore === true, load: loadMore } }
      : {}),
  }), [continuationLabel, endTaskOfferAccess, giveTask, loadMore, page?.failed, page?.loadingMore, page?.nextCursor, people, readTaskAccessNote, retry, status, taskPicker]);
}

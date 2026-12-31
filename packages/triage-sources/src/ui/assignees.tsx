import * as React from 'react';
import { Avatar, useAccountActorName, usePluginTranslation, type PropertyChoice, type PropertyChoiceDirectory } from '@happier-dev/plugin-ui';
import { useHostPeopleDirectory, type HostPeopleDirectory } from '@happier-dev/plugin-ui/hostApi';

/** Reuse the Account display owner without a profile read; unrecognized source handles stay native. */
export function useTriageSelfAssigneeLabel(accountId: string | undefined) {
  const name = useAccountActorName({ kind: 'self' });
  return React.useMemo(() => accountId === undefined ? undefined : new Map([[accountId, name]]), [accountId, name]);
}

const NO_PEOPLE_SCOPE = Object.freeze({ serverId: '', accountId: '' });
type TriageAssigneeDirectory = Readonly<{
  choices: readonly PropertyChoice[];
  state: PropertyChoiceDirectory;
  names?: ReadonlyMap<string, string>;
  gainingPeople?: ReadonlySet<string>;
  readTaskAccessNote?(accountId: string): Promise<string | undefined>;
  giveTask?: HostPeopleDirectory['giveTask'];
  endTaskOfferAccess?: HostPeopleDirectory['endTaskOfferAccess'];
}>;
const NO_PEOPLE_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * The people picker for Happier-owned entries with no source directory uses the host's (the share sheet's people owner), read once the picker opens or
 * somebody assigned has no name yet; any other source gets the
 * `otherwise` state it can truthfully offer. Assignees are never typed.
 */
export function useTriageAssigneeDirectory(input: Readonly<{
  happier: boolean;
  scope: Readonly<{ serverId: string; accountId: string }> | undefined;
  assignedIds?: readonly string[];
  otherwise?: PropertyChoiceDirectory;
  /** The Happier Task the person gets: whoever can't open it says so in the picker. */
  task?: Readonly<{ taskId: string; ownerAccountId: string }> | null;
}>): TriageAssigneeDirectory | undefined {
  const text = usePluginTranslation();
  const [opened, setOpened] = React.useState(0);
  const [query, setQuery] = React.useState('');
  // An assigned person is stored by Account id; only the directory has their name. The viewer's own name is known.
  const someoneAssigned = input.assignedIds?.some(id => id !== input.scope?.accountId) === true;
  const host = useHostPeopleDirectory({
    scope: input.scope ?? NO_PEOPLE_SCOPE, enabled: input.happier && (opened > 0 || someoneAssigned) && input.scope !== undefined,
    ...(query ? { query } : {}),
    ...(input.task ? { task: { taskId: input.task.taskId, ownerAccountId: input.task.ownerAccountId, opened } } : {}),
  });
  // The people become choices once per people list the host read, never per caller render: a draft re-renders on every
  // title keystroke while its picker is closed (round-9 P2 #2).
  const people = host?.people;
  const giveTask = host?.giveTask;
  const readTaskAccessNote = host?.readTaskAccessNote;
  const endTaskOfferAccess = host?.endTaskOfferAccess;
  const gainingPeople = React.useMemo(() => new Set(people?.filter(person => person.gainsAccess).map(person => person.accountId)), [people]);
  const choices = React.useMemo((): readonly PropertyChoice[] => people === undefined ? NO_PEOPLE_CHOICES
    : people.map(person => {
      const subtitle = [person.handle, person.note].filter(Boolean).join(' \u00b7 ');
      return { id: person.accountId, label: person.name, ...(subtitle ? { subtitle } : {}) };
    }),
  [people]);
  const serverId = input.happier ? input.scope?.serverId : undefined;
  const accountId = input.happier ? input.scope?.accountId : undefined;
  const [observed, setObserved] = React.useState({ serverId, accountId, names: NO_PEOPLE_NAMES });
  const sameDirectory = observed.serverId === serverId && observed.accountId === accountId;
  const previousNames = sameDirectory ? observed.names : NO_PEOPLE_NAMES;
  const names = React.useMemo(() => {
    if (serverId === undefined || accountId === undefined) return NO_PEOPLE_NAMES;
    let next: Map<string, string> | undefined;
    for (const { id, label } of choices) {
      if (previousNames.get(id) !== label) (next ??= new Map(previousNames)).set(id, label);
    }
    return next ?? previousNames;
  }, [accountId, choices, previousNames, serverId]);
  // Selected names outlive the current results. Reset them when the picker's Home or Account changes.
  if (!sameDirectory || names !== observed.names) setObserved({ serverId, accountId, names });
  const hostMissing = host === null || input.scope === undefined;
  const status = host?.status;
  const retry = host?.retry;
  const search = host?.searchable;
  const continuation = host?.continuation;
  const happierDirectory = React.useMemo((): TriageAssigneeDirectory => hostMissing
    ? { choices: NO_PEOPLE_CHOICES, state: { status: 'unavailable',
      unavailableLabel: text('plugins.triage.tasks.assignees.noPeople', 'People can\u2019t be listed here') } }
    : { choices, names, gainingPeople, ...(giveTask === undefined ? {} : { giveTask }),
      ...(readTaskAccessNote === undefined ? {} : { readTaskAccessNote }),
      ...(endTaskOfferAccess === undefined ? {} : { endTaskOfferAccess }), state: {
      onOpen: () => setOpened(count => count + 1),
      ...(search === true ? { onSearchChange: setQuery } : {}),
      ...(continuation === undefined ? {} : { continuation }),
      ...(status === 'failed'
        ? { status: 'unavailable', unavailableLabel: text('plugins.triage.tasks.assignees.peopleFailed', 'Your people couldn\u2019t be loaded'),
          ...(retry === undefined ? {} : { retry }) }
        : { status: status === 'ready' ? 'ready' : 'loading' }),
    } },
  [hostMissing, endTaskOfferAccess, choices, names, gainingPeople, giveTask, readTaskAccessNote, status, retry, search, continuation, text]);
  if (!input.happier) return input.otherwise === undefined ? undefined : { choices: NO_PEOPLE_CHOICES, state: input.otherwise };
  return happierDirectory;
}

const NO_PEOPLE_CHOICES: readonly PropertyChoice[] = Object.freeze([]);

/**
 * Every assignee name the properties can say: the person owner's names first, then the names the people directory read for
 * the rest, then (an item assigned to one person the others cannot name) the source's own name for that person. One Map
 * per unchanged set of those, never per render (round-9 P2 #2).
 */
export function useTriageAssigneeNames(
  labels: ReadonlyMap<string, string | null> | undefined,
  directory: TriageAssigneeDirectory | undefined,
  fallback?: Readonly<{ id: string; name: string | null }>,
): ReadonlyMap<string, string | null> | undefined {
  const directoryNames = directory?.names;
  const fallbackId = fallback?.id;
  const fallbackName = fallback?.name;
  return React.useMemo(() => {
    const merged = directoryNames === undefined || directoryNames.size === 0 ? labels : (() => {
      const names = new Map<string, string | null>(directoryNames);
      for (const [id, name] of labels ?? []) names.set(id, name);
      return names;
    })();
    if (fallbackId === undefined || merged?.has(fallbackId) === true) return merged;
    return new Map<string, string | null>([...(merged ?? []), [fallbackId, fallbackName ?? null]]);
  }, [labels, directoryNames, fallbackId, fallbackName]);
}

/** One assignee's mark, from Happier's person owner (never an image URL). Their Account, when they have one here, gives their own face. */
export function renderTriageAssigneeFace(name: string, accountId?: string): React.ReactNode {
  return <Avatar name={name} {...(accountId === undefined ? {} : { accountId })} size="small" />;
}

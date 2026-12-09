import * as React from 'react';
import { Avatar, useAccountActorName, usePluginTranslation, type PropertyChoice, type PropertyChoiceDirectory } from '@happier-dev/plugin-ui';
import { useHostPeopleDirectory } from '@happier-dev/plugin-ui/hostApi';

/** Reuse the Account display owner without a profile read; unrecognized source handles stay native. */
export function useTriageSelfAssigneeLabel(accountId: string | undefined) {
  const name = useAccountActorName({ kind: 'self' });
  return React.useMemo(() => accountId === undefined ? undefined : new Map([[accountId, name]]), [accountId, name]);
}

const NO_PEOPLE_SCOPE = Object.freeze({ serverId: '', accountId: '' });
type TriageAssigneeDirectory = Readonly<{ choices: readonly PropertyChoice[]; state: PropertyChoiceDirectory }>;

/**
 * The people picker for Happier-owned entries with no source directory uses the host's (the share sheet's people owner), read only once the picker opens; any other source gets the
 * `otherwise` state it can truthfully offer. Assignees are never typed.
 */
export function useTriageAssigneeDirectory(input: Readonly<{
  happier: boolean;
  scope: Readonly<{ serverId: string; accountId: string }> | undefined;
  otherwise?: PropertyChoiceDirectory;
}>): TriageAssigneeDirectory | undefined {
  const text = usePluginTranslation();
  const [demanded, setDemanded] = React.useState(false);
  const host = useHostPeopleDirectory({ scope: input.scope ?? NO_PEOPLE_SCOPE, enabled: input.happier && demanded && input.scope !== undefined });
  // The people become choices once per people list the host read, never per caller render: a draft re-renders on every
  // title keystroke while its picker is closed (round-9 P2 #2).
  const people = host?.people;
  const choices = React.useMemo((): readonly PropertyChoice[] => people === undefined ? NO_PEOPLE_CHOICES
    : people.map(person => ({ id: person.accountId, label: person.name, ...(person.handle === undefined ? {} : { subtitle: person.handle }) })),
  [people]);
  const hostMissing = host === null || input.scope === undefined;
  const status = host?.status;
  const retry = host?.retry;
  const happierDirectory = React.useMemo((): TriageAssigneeDirectory => hostMissing
    ? { choices: NO_PEOPLE_CHOICES, state: { status: 'unavailable',
      unavailableLabel: text('plugins.triage.tasks.assignees.noPeople', 'People can\u2019t be listed here') } }
    : { choices, state: status === 'failed'
      ? { status: 'unavailable', unavailableLabel: text('plugins.triage.tasks.assignees.peopleFailed', 'Your people couldn\u2019t be loaded'),
        ...(retry === undefined ? {} : { retry }) }
      : { status: status === 'ready' ? 'ready' : 'loading', onOpen: () => setDemanded(true) } },
  [hostMissing, choices, status, retry, text]);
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
  const directoryChoices = directory?.choices;
  const fallbackId = fallback?.id;
  const fallbackName = fallback?.name;
  return React.useMemo(() => {
    const merged = directoryChoices === undefined || directoryChoices.length === 0 ? labels : (() => {
      const names = new Map<string, string | null>(directoryChoices.map(choice => [choice.id, choice.label]));
      for (const [id, name] of labels ?? []) names.set(id, name);
      return names;
    })();
    if (fallbackId === undefined || merged?.has(fallbackId) === true) return merged;
    return new Map<string, string | null>([...(merged ?? []), [fallbackId, fallbackName ?? null]]);
  }, [labels, directoryChoices, fallbackId, fallbackName]);
}

/** One assignee's mark, from Happier's person owner (never an image URL). */
export function renderTriageAssigneeFace(name: string): React.ReactNode {
  return <Avatar name={name} size="small" />;
}

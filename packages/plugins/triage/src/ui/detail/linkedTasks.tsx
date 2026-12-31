import * as React from 'react';

import { Button, Item, ItemGroup, Menu, Stack, Status, Step, usePluginTranslation } from '@happier-dev/plugin-ui';
import { renderTriageAssigneeFace, useTriageAssigneeDirectory, useTriageAssigneeNames } from '@happier-dev/triage-sources/ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { triageEntryRowKey } from '../../projection/listWindow.js';
import { useIssueTaskStates } from '../useIssueTaskStates.js';
import type { useDetailTaskLinks } from './useDetailTaskLinks.js';

/**
 * The Happier Tasks this issue belongs to, each one press away. It stands only while a Task is linked or the person
 * is choosing one, or when the Tasks could not be read: an issue without a Task says nothing about Tasks. Linking writes to the Task, never to the tracker.
 */
export function TriageLinkedTasks(props: Readonly<{
  links: ReturnType<typeof useDetailTaskLinks>;
  accountScope: Parameters<typeof useTriageAssigneeDirectory>[0]['scope'];
  choosing: boolean;
  onChoosingChange: (choosing: boolean) => void;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const { links, choosing } = props;
  const [query, setQuery] = React.useState('');
  const [last, setLast] = React.useState<Readonly<{ title: string; linking: boolean }> | null>(null);
  const people = links.tasks.flatMap((task) => task.responsibleAccountId ?? []);
  const names = useTriageAssigneeNames(undefined, useTriageAssigneeDirectory({
    scope: props.accountScope, happier: people.length > 0, assignedIds: people,
  }));
  const offers = links.choices.filter((choice) => !choice.linked);
  // Only an agent that has the Task now can change its word, and an offer's only while the person is choosing.
  const { wordOf } = useIssueTaskStates(React.useMemo(() => [...links.tasks, ...(choosing ? links.choices : [])]
    .flatMap(({ facts }) => (facts.atWork ? facts : [])), [links.tasks, links.choices, choosing]));
  const failed = links.failure !== null && last !== null;
  if (links.tasks.length === 0 && !choosing && !failed && !links.busy && !links.readFailed) return null;
  const heading = links.tasks.length > 1 ? text('plugins.triage.surface.detail.linkedTasks.many', 'Tasks')
    : text('plugins.triage.tasks.column.task', 'Task');
  const chooseLabel = text('plugins.triage.surface.detail.linkedTasks.choose', 'Choose a Task');
  const unlinkLabel = text('plugins.triage.surface.detail.fixPr.unlink', 'Unlink');
  const write = (address: TriageEntryRefV1, title: string, linking: boolean) => {
    setLast({ title, linking });
    void (linking ? links.link(address) : links.unlink(address));
  };
  return (
    <Step marker={{ kind: 'state', state: 'open', label: heading }} title={heading} testID="triage-story-linked-tasks">
      <Stack gap="small" align="stretch">
        {links.tasks.length === 0 ? null : (
          <ItemGroup accessibilityLabel={heading}>
            {links.tasks.map((task) => {
              const personId = task.responsibleAccountId;
              const person = personId === undefined ? undefined : names?.get(personId) ?? undefined;
              return <Item
                key={triageEntryRowKey(task.address)}
                {...(personId === undefined ? {} : { icon: renderTriageAssigneeFace(person ?? '', personId) })}
                title={task.title}
                subtitle={person === undefined ? wordOf(task.facts) : `${person} · ${wordOf(task.facts)}`}
                accessibilityLabel={task.title}
                onPress={() => { void links.openTask(task.address); }}
                {...(task.taken ? {} : { accessoryOutsidePressable: true, accessory: (
                  <Button title={unlinkLabel} accessibilityLabel={`${unlinkLabel} ${task.title}`} variant="plain" size="small"
                    disabled={links.busy} onPress={() => { write(task.address, task.title, false); }} />
                ) })}
              />;
            })}
          </ItemGroup>
        )}
        {!links.readFailed ? null : (
          <Status
            tone="warning"
            labelKey="plugins.triage.surface.detail.linkedTasks.readFailed"
            label="Linked Tasks could not be read."
            action={<Button titleKey="plugins.triage.surface.actions.retry" title="Retry"
              accessibilityLabel={`${text('plugins.triage.surface.actions.retry', 'Retry')}: ${heading}`}
              variant="plain" size="small" onPress={links.retryRead} />}
          />
        )}
        {!links.known || (!choosing && !(failed && links.tasks.length === 0)) ? null : (
          <Stack align="flex-start">
            <Menu
              testID="triage-linked-tasks-choose"
              open={choosing}
              onOpenChange={(open) => { if (!open) setQuery(''); props.onChoosingChange(open); }}
              trigger={chooseLabel}
              triggerAppearance="control"
              triggerIcon="add"
              triggerAccessibilityLabel={chooseLabel}
              search={{ value: query, onValueChange: setQuery, when: 'long', placeholder: text('plugins.triage.tasks.search', 'Search tasks') }}
              items={offers.length === 0
                ? [{ id: 'none', label: text('plugins.triage.surface.detail.linkedTasks.none', 'No Task to link'), disabled: true }]
                : offers.map((offer) => ({ id: triageEntryRowKey(offer.address), label: offer.title, subtitle: wordOf(offer.facts) }))}
              onSelect={(id) => {
                const offer = offers.find((candidate) => triageEntryRowKey(candidate.address) === id);
                props.onChoosingChange(false);
                setQuery('');
                if (offer !== undefined) write(offer.address, offer.title, true);
              }}
            />
          </Stack>
        )}
        {links.busy && last !== null && last.linking ? (
          <Status tone="muted" pulsing label={text('plugins.triage.surface.detail.linkedTasks.linking', 'Linking {task}…', { task: last.title })} />
        ) : null}
        {!failed || links.busy ? null : (
          <Status tone="warning" label={last.linking
            ? text('plugins.triage.surface.detail.linkedTasks.linkFailed', '{task} could not be linked. Try again.', { task: last.title })
            : text('plugins.triage.surface.detail.linkedTasks.unlinkFailed', '{task} could not be unlinked. Try again.', { task: last.title })} />
        )}
      </Stack>
    </Step>
  );
}

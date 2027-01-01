import type { PluginUiActionBinding } from '@happier-dev/plugin-sdk/ui';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';

import { HAPPIER_COLLECTION_LIST_METRICS } from '../presentation/collection/CollectionList.js';
import { HAPPIER_COLLECTION_ROW_METRICS } from '../presentation/collection/CollectionRowContent.js';
import { HappierPressable } from '../presentation/interaction/Pressable.js';
import { matchesHappierMenuQuery } from '../presentation/interaction/Menu.js';
import { useHappierPrecisePointer } from '../presentation/interaction/precisePointer.js';
import { IconButton } from './Button.js';
import { mapActionBindingValue } from './actionBindingValue.js';
import { Icon } from './Icon.js';
import { Row, Stack } from './Layout.js';
import { Item, ItemGroup } from './List.js';
import { Menu, type MenuItem } from './Overlay.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';
import { propertyChoiceMenuItem, type PropertyChoice, type PropertyChoiceList } from './PropertyList.js';
import { TaskStatusGlyph, type TaskStatusCategory } from './TaskStatusGlyph.js';
import { Text } from './Text.js';

/** One related thing: its status, short designation and title, and what can be done with it here. */
export type RelationListEntry = Readonly<{
  /** Stable within the list. */
  id: string;
  title: string;
  /** The related thing's short native designation ("CHK-214", "#2470"); presentation only. */
  designation?: string;
  /** Its task status category, drawn as the shared status glyph. */
  status?: TaskStatusCategory;
  /** Its own mark (where it lives), in place of the status glyph. */
  mark?: ReactElement;
  /** One quiet trailing fact ("Ready to merge", "Codex"). */
  detail?: string;
  /** Who has it (a face or an Agent's mark), at the row's end under a chapter that names the relation. */
  who?: ReactNode;
  /** Opens the related thing. */
  onOpen?(): void;
  /**
   * Relations this list cannot name here, said as one quiet row ("1 blocker you can't see here"): secondary ink, a
   * dashed mark for a status nobody read, and nothing to open.
   */
  unavailable?: boolean;
  /** Removes this relation; one deliberate write. */
}> & (Readonly<{ onRemove?(): unknown; removeAction?: never }>
  | Readonly<{ onRemove?: never; removeAction: PluginUiActionBinding<string> }>);

export type RelationListProps = Readonly<{
  /**
   * Sentence-case title of the relation ("Blocked by", "Sub-tasks"). Omit it where an enclosing step or chapter
   * already names the relation (a detail's numbered story); `accessibilityLabel` then names the list, and the add
   * control follows the rows instead of sitting beside a title.
   */
  title?: string;
  /** The list's accessible name when it has no visible `title`. */
  accessibilityLabel?: string;
  entries: readonly RelationListEntry[];
  /**
   * What the source says about the whole relation ("3 of 5 done", "1 open"). Only facts the source read: when the
   * relation was not read, leave the list out instead of saying "None".
   */
  summary?: string;
  /** The relation holds more than these rows (a bounded read); said once beneath them. */
  more?: string;
  /** Shown when the source read the relation and it is empty. */
  emptyLabel?: string;
  /**
   * Adds one relation from the given choices ("Add a blocker"). The choices may come as their count and a read the
   * picker calls when it opens, so a closed picker never lists a whole window of candidates.
   */
  add?: Readonly<{
    label: string;
    choices: PropertyChoiceList;
    /**
     * The choices are still arriving (the owner's candidate list is reading). The picker opens anyway, says so while it
     * has nothing to offer, and fills in place as they arrive.
     */
    loading?: boolean;
    /**
     * The choices nearest to this thing, in order: what the picker offers until something is typed. A search then
     * finds every choice, these first, and the picker never lists more than a handful at once.
     */
    first?: readonly string[];
    /** The picker's own heading on a phone, where it isn't the control's words ("Needs"). */
    heading?: string;
    /** What is typed can become something new: the picker's last row, and what a press on it does. */
    create?: Readonly<{ placeholder: string; label(typed: string): string; onCreate(typed: string): unknown }>;
  }> & (Readonly<{ action: PluginUiActionBinding<string>; onAdd?: never }>
    | Readonly<{ action?: never; onAdd(id: string): unknown }>);
  /** Holds the add and remove controls while a write is in flight. */
  disabled?: boolean;
  testID?: string;
}>;

const ADD_NEW_ID = 'happier.relation-list.new';
const NEAREST_CHOICES_SHOWN = 7;
function nearestChoices(all: readonly PropertyChoice[], first: readonly string[], typed: string): readonly PropertyChoice[] {
  const byId = new Map(all.map(choice => [choice.id, choice]));
  const near = first.flatMap(id => byId.get(id) ?? []);
  // With nothing near, the rest is offered at once: an empty list would say that there is nothing.
  if (typed === '' && near.length > 0) return near.slice(0, NEAREST_CHOICES_SHOWN);
  const nearIds = new Set(near.map(choice => choice.id));
  return [...near, ...all.filter(choice => !nearIds.has(choice.id))]
    .filter(choice => matchesHappierMenuQuery({ label: choice.label, ...(choice.subtitle === undefined ? {} : { description: choice.subtitle }), query: typed }))
    .slice(0, NEAREST_CHOICES_SHOWN);
}

/**
 * A relation of one thing to others (its parent, what blocks it, its sub-tasks) as one titled section: each row is
 * the related thing's status glyph, designation and title, the section says the source's completeness, and an
 * optional add opens a picker. Rows are what the source read; an unread relation is absent, never "none".
 */
export function RelationList(props: RelationListProps): ReactElement {
  const translate = usePluginTranslation();
  const theme = usePluginTheme();
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const add = props.add;
  const choices = add?.choices;
  const addBinding = add?.action;
  const first = add?.first;
  // Only a picker with nearest choices narrows its own rows: the menu searches every other one itself.
  const typed = first === undefined ? '' : query.trim();
  const create = add?.create;
  const written = create === undefined ? '' : query.trim();
  const held = props.disabled === true;
  const arriving = add?.loading === true;
  const loadingLabel = translate('happier.plugin-ui.propertyList.loading', 'Loading\u2026');
  // The open picker's rows, kept while its options and binding are unchanged: a search keystroke re-renders the list
  // without listing or re-describing its options (round-6 re-hunt P3 #4). A press always opens the picker: while the
  // list is held (its owner is still getting ready, or a write is in flight) or its choices are still arriving and none
  // has come yet, it says so, and fills in place when they come (delta checks 34 and 35: such presses opened nothing).
  const addItems = useMemo((): readonly MenuItem[] => {
    if (!adding || choices === undefined) return NO_ADD_ITEMS;
    const count = 'read' in choices ? choices.count : choices.length;
    if (held || (arriving && count === 0)) return [{ id: ADD_STATUS_ID, label: loadingLabel, disabled: true }];
    const all = 'read' in choices ? choices.read() : choices;
    return (first === undefined ? all : nearestChoices(all, first, typed))
      .map(choice => ({ ...propertyChoiceMenuItem(choice), ...(addBinding ? { action: addBinding } : {}) }));
  }, [adding, choices, addBinding, first, typed, held, arriving, loadingLabel]);
  // Only a settled list with nothing left to add holds the control itself: nothing is arriving and nothing holds it.
  const settledEmpty = !held && !arriving && (choices === undefined || ('read' in choices ? choices.count : choices.length) === 0);
  const action =
    add === undefined ? undefined : (
      <Menu
        open={adding}
        onOpenChange={(open) => { setQuery(''); setAdding(open); }}
        disabled={settledEmpty && create === undefined}

        trigger={add.label}
        triggerContent={props.title === undefined ? (
          <View style={RELATION_ROW_LINE_STYLE}>
            <View style={RELATION_ROW_MARK_STYLE} testID={props.testID === undefined ? undefined : `${props.testID}.add.mark`}>
              <Icon name="add" size="small" tone="muted" />
            </View>
            <Text variant="body" tone="secondary" value={add.label} numberOfLines={1} />
          </View>
        ) : (
          <Row gap="small" align="center">
            <Icon name="add" size="small" tone="secondary" />
            <Text variant="meta" tone="secondary" value={add.label} />
          </Row>
        )}
        triggerAccessibilityLabel={add.label}
        sheet={{ title: add.heading ?? add.label }}
        // The options become menu rows only while the picker is open.
        items={written === '' || create === undefined || held ? addItems : [...addItems, { id: ADD_NEW_ID, label: create.label(written), icon: 'add' }]}
        // The same picker as the Parent and Blocked by values: find an entry by its title or designation.
        search={{ value: query, onValueChange: setQuery, ...(create === undefined ? {} : { placeholder: create.placeholder }), ...(first === undefined ? {} : { filter: false as const }) }}
        onSelect={(id) => {
          if (id === ADD_STATUS_ID || held) return;
          if (id === ADD_NEW_ID) { void create?.onCreate(written); return; }
          void add.onAdd?.(id);
        }}
        {...(props.testID === undefined
          ? {}
          : { testID: `${props.testID}.add` })}
      />
    );
  const removeLabel = translate(
    'happier.plugin-ui.relationList.remove',
    'Remove',
  );
  const titled = props.title !== undefined;
  // Under a chapter that names the relation (a detail's story) the rows are compact list rows on the chapter title's
  // edge: the entry's mark and title, "Add a blocker" a quiet row on the same edge (round 2, decision 14).
  if (!titled) {
    return (
      <View accessibilityRole="list" {...(props.accessibilityLabel === undefined ? {} : { accessibilityLabel: props.accessibilityLabel })}
        testID={props.testID === undefined ? undefined : `${props.testID}.sheet`}>
        {props.entries.length === 0 && props.emptyLabel !== undefined ? (
          <RelationRow testID={props.testID === undefined ? undefined : `${props.testID}.empty`} title={props.emptyLabel} quiet />
        ) : null}
        {props.entries.map((entry) => (
          <RelationRow
            key={entry.id}
            title={entry.title}
            {...(entry.designation === undefined ? {} : { designation: entry.designation })}
            {...(entry.unavailable === true ? { quiet: true, mark: <TaskStatusGlyph category="backlog" /> }
              : entry.mark !== undefined ? { mark: entry.mark }
              : entry.status === undefined ? {} : { mark: <TaskStatusGlyph category={entry.status} /> })}
            {...(entry.who == null ? {} : { who: entry.who })}
            {...(entry.onOpen === undefined || entry.unavailable === true ? {} : { onOpen: entry.onOpen })}
            {...(entry.onRemove === undefined && entry.removeAction === undefined ? {} : {
              remove: (
                <IconButton
                  icon={<Icon name="close" size="small" />}
                  disabled={props.disabled === true}
                  accessibilityLabel={`${removeLabel}, ${entry.title}`}
                  {...(entry.removeAction ? { action: mapActionBindingValue(entry.removeAction, () => entry.id) }
                    : { onPress: () => entry.onRemove?.() })}
                  {...(props.testID === undefined ? {} : { testID: `${props.testID}.${entry.id}.remove` })}
                />
              ),
            })}
            {...(props.testID === undefined ? {} : { testID: `${props.testID}.${entry.id}` })}
          />
        ))}
        {props.more === undefined ? null : <RelationRow title={props.more} quiet />}
        {action === undefined ? null : (
          <View testID={props.testID === undefined ? undefined : `${props.testID}.addRow`}
            style={{ minHeight: HAPPIER_COLLECTION_ROW_METRICS.height.compact, justifyContent: 'center', alignItems: 'flex-start' }}>
            {action}
          </View>
        )}
      </View>
    );
  }
  const group = (
    <ItemGroup
      {...(titled ? { title: props.title } : {})}
      {...(props.accessibilityLabel === undefined ? {} : { accessibilityLabel: props.accessibilityLabel })}
      {...(props.summary === undefined || !titled ? {} : { description: props.summary })}
      {...(action === undefined || !titled ? {} : { action })}
    >
      {props.entries.length === 0 && props.emptyLabel !== undefined ? (
        <Item
          title={props.emptyLabel}
          {...(props.testID === undefined
            ? {}
            : { testID: `${props.testID}.empty` })}
        />
      ) : null}
      {props.entries.map((entry) => (
        <Item
          key={entry.id}
          title={entry.title}
          {...(entry.designation === undefined
            ? {}
            : { subtitle: entry.designation })}
          {...(entry.detail === undefined ? {} : { detail: entry.detail })}
          {...(entry.mark !== undefined ? { icon: entry.mark } : entry.status === undefined
            ? {}
            : { icon: <TaskStatusGlyph category={entry.status} /> })}
          {...(entry.onOpen === undefined ? {} : { onPress: entry.onOpen })}
          {...(entry.onRemove === undefined && entry.removeAction === undefined
            ? {}
            : {
                accessoryOutsidePressable: true,
                accessory: (
                  <IconButton
                    icon={<Icon name="close" size="small" />}
                    disabled={props.disabled === true}
                    accessibilityLabel={`${removeLabel}, ${entry.title}`}
                    {...(entry.removeAction ? { action: mapActionBindingValue(entry.removeAction, () => entry.id) }
                      : { onPress: () => entry.onRemove?.() })}
                    {...(props.testID === undefined
                      ? {}
                      : { testID: `${props.testID}.${entry.id}.remove` })}
                  />
                ),
              })}
          {...(props.testID === undefined
            ? {}
            : { testID: `${props.testID}.${entry.id}` })}
        />
      ))}
      {props.more === undefined ? null : <Item title={props.more} />}
      {titled || action === undefined ? null : (
        <View style={{ paddingHorizontal: theme.spacing.medium, paddingVertical: theme.spacing.small, alignItems: 'flex-start' }}>{action}</View>
      )}
    </ItemGroup>
  );
  return group;
}

/**
 * One compact relation row: the mark in the list's glyph box on the content edge, the title in body type on one line,
 * the row's own height on the one-line list step. The pointer's fill reaches into the list gutter, as every list row's
 * does, and nothing in the row moves. Remove stands at the far end, shown while the row is hovered or holds focus (on
 * touch always), and stays in the Tab order whether shown or not.
 */
function RelationRow(props: Readonly<{
  title: string;
  designation?: string;
  mark?: ReactElement;
  who?: ReactNode;
  quiet?: boolean;
  onOpen?(): void;
  remove?: ReactElement;
  testID?: string;
}>): ReactElement {
  const theme = usePluginTheme();
  const precisePointer = useHappierPrecisePointer();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const words = (
    <>
      <View style={RELATION_ROW_MARK_STYLE} testID={props.testID === undefined ? undefined : `${props.testID}.mark`}>
        {props.mark ?? null}
      </View>
      <View style={RELATION_ROW_TITLE_STYLE}>
        <Text variant="body" tone={props.quiet === true ? 'secondary' : 'neutral'} value={props.title} numberOfLines={1} />
      </View>
      {props.designation === undefined ? null : (
        <View style={RELATION_ROW_DESIGNATION_STYLE}><Text variant="meta" tone="secondary" value={props.designation} numberOfLines={1} /></View>
      )}
      {props.who === undefined ? null : <View style={RELATION_ROW_WHO_STYLE}>{props.who}</View>}
    </>
  );
  const removeShown = props.remove !== undefined && (!precisePointer || hovered || focused);
  return (
    <View
      testID={props.testID}
      role="listitem"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      // Focus inside the row (its title or its remove) shows the remove for the keyboard.
      {...{ onFocus: () => setFocused(true), onBlur: () => setFocused(false) }}
      style={RELATION_ROW_STYLE}
    >
      <View aria-hidden style={[RELATION_ROW_FILL_STYLE, { borderRadius: HAPPIER_COLLECTION_LIST_METRICS.rowRadius,
        backgroundColor: hovered && props.onOpen !== undefined ? theme.colors.control : 'transparent' }]} />
      {props.onOpen === undefined ? <View style={RELATION_ROW_LINE_STYLE}>{words}</View> : (
        <HappierPressable accessibilityRole="button" accessibilityLabel={props.title} onPress={props.onOpen} style={RELATION_ROW_LINE_STYLE}>
          {words}
        </HappierPressable>
      )}
      {props.remove === undefined ? null : <View style={removeShown ? RELATION_ROW_REMOVE_STYLE : RELATION_ROW_REMOVE_HIDDEN_STYLE}>{props.remove}</View>}
    </View>
  );
}

const NO_ADD_ITEMS: readonly MenuItem[] = [];
const ADD_STATUS_ID = '\u0000status';
/** The list's own gutter: a row's fill sits there, its words on the content edge (fill 8, text 20). */
const RELATION_ROW_BLEED_PX = HAPPIER_COLLECTION_LIST_METRICS.contentInset - HAPPIER_COLLECTION_LIST_METRICS.rowInset;
const RELATION_ROW_STYLE = Object.freeze({ position: 'relative' as const, flexDirection: 'row' as const, alignItems: 'center' as const,
  height: HAPPIER_COLLECTION_ROW_METRICS.height.compact });
const RELATION_ROW_FILL_STYLE = Object.freeze({ position: 'absolute' as const, top: 0, bottom: 0, left: -RELATION_ROW_BLEED_PX,
  right: -RELATION_ROW_BLEED_PX });
const RELATION_ROW_LINE_STYLE = Object.freeze({ flex: 1, minWidth: 0, flexDirection: 'row' as const, alignItems: 'center' as const,
  gap: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap, alignSelf: 'stretch' as const });
const RELATION_ROW_MARK_STYLE = Object.freeze({ width: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox, alignItems: 'center' as const,
  justifyContent: 'center' as const });
const RELATION_ROW_TITLE_STYLE = Object.freeze({ flexShrink: 1, minWidth: 0 });
/** Short, and what tells two titles apart: a long title gives way to it. */
const RELATION_ROW_DESIGNATION_STYLE = Object.freeze({ flexShrink: 0 });
const RELATION_ROW_WHO_STYLE = Object.freeze({ flexShrink: 0, marginLeft: 'auto' as const });
const RELATION_ROW_REMOVE_STYLE = Object.freeze({ flexShrink: 0 });
const RELATION_ROW_REMOVE_HIDDEN_STYLE = Object.freeze({ flexShrink: 0, opacity: 0 });

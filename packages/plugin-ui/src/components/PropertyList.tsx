import type { PluginUiActionBinding } from '@happier-dev/plugin-sdk/ui';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Platform, View } from 'react-native';

import {
  HappierInputField,
  type HappierInputFieldDescriptor,
} from '../presentation/form/InputField.js';
import { HappierFormActions } from '../presentation/form/Fields.js';
import { HAPPIER_FACT_LABEL_WIDTH_PX } from '../presentation/content/Foundation.js';
import { Button, IconButton, useButtonFace } from './Button.js';
import type { HappierPressableStyleState } from '../presentation/interaction/Pressable.js';
import { Row, Stack } from './Layout.js';
import { Menu, Popover, type MenuItem, type MenuSubmenu } from './Overlay.js';
import { useHappierUiLocalization } from '../environment/context.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';
import type { TaskStatusCategory } from './TaskStatusGlyph.js';
import { Text } from './Text.js';
import { Badge } from './Foundation.js';
import { Icon, type IconName } from './Icon.js';
import { resolveHappierMarkColor, type HappierMarkColor } from '../presentation/semantics.js';
import { HappierStatusDot } from '../presentation/status/StatusDot.js';
import { usePropertyCommit } from './propertyCommit.js';
import { mapActionBindingValue } from './actionBindingValue.js';
import { HappierTextActionEdgeContext } from '../presentation/interaction/textActionEdge.js';

/** One choice a property can take: a stable id the author maps back to its value, and the words people read. */
export type PropertyChoice = Readonly<{
  id: string;
  label: string;
  /** Supporting identity ("CHK-214 · Linear"), kept apart from the label. */
  subtitle?: string;
  /** This choice is a person: their name, drawn as an `Avatar` beside the label. */
  person?: string;
  /** That person's Account on the surface's Home, when known: the host then shows their own face. */
  personAccountId?: string;
  /** A short quiet fact at the row's end (a designation such as "#877"). */
  meta?: string;
  /** This choice is a task: its status's own glyph before the label. */
  taskStatus?: TaskStatusCategory;
}>;

/**
 * A picker's choices: the list itself, or how many there are and a read that lists them. A read is called only while a
 * picker that shows them is open, so a page that re-renders (a draft's title being typed) never lists a whole window of
 * candidates for a closed picker (round-6 re-hunt P2 #2).
 */
export type PropertyChoiceList = readonly PropertyChoice[] | Readonly<{
  count: number;
  read(): readonly PropertyChoice[];
  /** One choice by its id without listing them all: what a closed trigger needs to name the chosen values. */
  byId?(id: string): PropertyChoice | undefined;
}>;

/** @internal The choices themselves: a list as given, or the read's listing. */
export function readPropertyChoices(list: PropertyChoiceList): readonly PropertyChoice[] {
  return 'read' in list ? list.read() : list;
}

/** @internal One chosen value's name for a closed trigger: by id where the list offers it, else from the listing. */
function chosenChoiceLabel(list: PropertyChoiceList, id: string): string {
  if ('read' in list && list.byId !== undefined) return list.byId(id)?.label ?? id;
  return readPropertyChoices(list).find((choice) => choice.id === id)?.label ?? id;
}

/** @internal One choice as a picker row: its words, supporting identity, person and trailing fact. */
export function propertyChoiceMenuItem(choice: PropertyChoice): PropertyChoice {
  return {
    id: choice.id,
    label: choice.label,
    ...(choice.subtitle === undefined ? {} : { subtitle: choice.subtitle }),
    ...(choice.person === undefined ? {} : { person: choice.person }),
    ...(choice.personAccountId === undefined ? {} : { personAccountId: choice.personAccountId }),
    ...(choice.meta === undefined ? {} : { meta: choice.meta }),
    ...(choice.taskStatus === undefined ? {} : { taskStatus: choice.taskStatus }),
  };
}

/**
 * Choices read from a directory rather than known up front (a people directory). The picker asks for it when it
 * opens, says while it is read, and says in one line when it cannot be read, with one retry when there is one.
 */
export type PropertyChoiceDirectory = Readonly<{
  status: 'loading' | 'ready' | 'unavailable';
  /** The owner reads on demand: called each time the picker opens. */
  onOpen?(): void;
  onSearchChange?(query: string): void;
  /** A directory can offer a follow-up when the current single choice is pressed again. */
  onSelectCurrent?(id: string): unknown;
  continuation?: Readonly<{ label: string; loading: boolean; load(): void }>;
  /** Why no list can be shown, in one line. Defaults to "This list couldn't be loaded". */
  unavailableLabel?: string;
  /** Read it again; absent when there is nothing to retry. */
  retry?(): void;
}>;

/**
 * How a property's value is changed. Each kind is one typed control, and each `onCommit` is one deliberate
 * change: a choice commits when it is picked, typed values when Save is pressed. Nothing commits per keystroke.
 * `null` (or an empty list) means "not set"; a property offers it only when `clearable` is not false.
 */
type PropertyCommit<Value> = Readonly<{ onCommit(value: Value): unknown; action?: never }>
  | Readonly<{ action: PluginUiActionBinding<Value>; onCommit?: never }>;

export type PropertyEditor =
  | Readonly<{
      kind: 'text';
      value: string | null;
      multiline?: boolean;
      placeholder?: string;
    }> & PropertyCommit<string | null>
  | Readonly<{
      kind: 'number';
      value: number | null;
      integer?: boolean;
    }> & PropertyCommit<number | null>
  /** A calendar day, `YYYY-MM-DD`, never an instant: no timezone is invented for it. */
  | Readonly<{
      kind: 'date';
      value: string | null;
    }> & PropertyCommit<string | null>
  /** Free names with individual removal and a comma-separated line for additions. */
  | Readonly<{
      kind: 'list';
      value: readonly string[];
      placeholder?: string;

      /** Each saved name's colour, chosen beside it in the editor (a label's theme colour). Absent: names have none. */
      tones?: PropertyNameTones;
      /** Say the saved names as chips instead of joined words (labels), with or without colours. */
      chips?: boolean;
    }> & PropertyCommit<readonly string[]>
  | Readonly<{
      kind: 'choice';
      value: string | null;
      choices: PropertyChoiceList;
      /** Find choices by their name or supporting identity. */
      searchable?: boolean;
      /** The choices are read from a directory (a place's projects): its state is said in the picker. */
      directory?: PropertyChoiceDirectory;
    }> & PropertyCommit<string | null>
  | Readonly<{
      kind: 'choices';
      value: readonly string[];
      choices: PropertyChoiceList;
      /** Find choices by their name or supporting identity. */
      searchable?: boolean;
      /** Say the chosen names as chips instead of joined words (labels). */
      chips?: boolean;
      /** The choices are read from a directory (people): its state is said in the picker. */
      directory?: PropertyChoiceDirectory;
    }> & PropertyCommit<readonly string[]>;

/** The colours a name can take, by theme tone, and the one change that sets or clears a name's colour. */
export type PropertyNameTones = Readonly<{
  choices: readonly Readonly<{ id: string; label: string; tone: HappierMarkColor }>[];
  valueOf(name: string): string | null;
}> & (Readonly<{ action: PluginUiActionBinding<Readonly<{ name: string; colorToken: string | null }>>; onCommit?: never }>
  | Readonly<{ action?: never; onCommit(name: string, choiceId: string | null): unknown }>);

export type PropertyListItem = Readonly<{
  /** Stable within the list; also the row's test id suffix. */
  id: string;
  label: string;
  /** Accessible identity of the committing control, independent of its visible value. */
  accessibilityLabel?: string;
  /** The value as people read it. `null` reads as the list's "None". */
  value: string | null;
  /** A mark before the value (a person's `Avatar` beside their name). The value's words stay its accessible name. */
  valueLeading?: ReactNode;
  /** Absent: the property is read-only and its value is plain text. */
  editor?: PropertyEditor;
  /** Whether the value can be set back to "not set". Defaults to true. */
  clearable?: boolean;
  /** The unset choice's name, such as "Unassigned". Defaults to "Clear". */
  clearLabel?: string;
  /** This property's change is being written; its control is held. */
  busy?: boolean;
  /**
   * The property's glyph (a person for Assignee, a tag for Labels). A pill (`presentation="pills"`) leads with it
   * while the value has no mark of its own; rows never draw it, since their label names the property.
   */
  icon?: IconName;
  /**
   * Pills only: a rarer property (a parent, a blocker) waits behind the row's ⋯ while unset, where its own picker
   * opens as that menu's submenu. Use 'always' for a single choice that stays in the menu even after it is set.
   */
  behindMore?: boolean | 'always';
}>;

export type PropertyListProps = Readonly<{
  items: readonly PropertyListItem[];
  /** Holds every control (an entry being written, a read-only snapshot). Values stay readable. */
  disabled?: boolean;
  /**
   * `rows` (the default): a quiet label beside each value. `pills`: each property is one compact control on a row
   * that wraps (a detail's action row, a New task form), its mark and value, or its glyph and name while unset
   * ("Nobody", "Labels"). Either way a press opens the same picker and a change commits that one property.
   */
  presentation?: 'rows' | 'pills';
  /** Pills only: the thing's own state control (a task's Status), first in the flow, before the properties. */
  leading?: ReactNode;
  /** Pills only: the property `leading` stands after ("To do", then "Who does it"); first in the flow when omitted. */
  leadingAfter?: string;
  /** A local action beside the pill row's extra properties. */
  moreAction?: Readonly<{ label: string; onPress(): Promise<void> }>;
  /**
   * Pills only: the verbs that end the flow's first line (a detail's Ask, its primary, "…"). The pills fill that line up
   * to them and wrap beneath it from the first pill's edge, under the verbs too (lab polish-1130 round 2, decision 13).
   * A property without a value never makes a second line: when the row is full it waits behind the row's ⋯, the last first.
   */
  trailing?: ReactNode;
  accessibilityLabel?: string;
  testID?: string;
}>;

const CLEAR_ID = '\u0000clear';
const MORE_ACTION_ID = '\u0000action';
const DIRECTORY_STATUS_ID = '\u0000directory';
const DIRECTORY_RETRY_ID = '\u0000retry';
const DIRECTORY_CONTINUE_ID = '\u0000continue';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function validCalendarDay(text: string): boolean {
  if (!DATE_PATTERN.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function readCalendarDay(text: string, locale: string): string | null {
  if (DATE_PATTERN.test(text)) return validCalendarDay(text) ? text : null;

  // Match the App's medium calendar date, then round-trip it to rule out overflow and ambiguity.
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const normalizeText = (value: string) => value.replace(/\s/gu, ' ').replace(/\b0+(?=\d)/gu, '');
  const pattern = formatter.formatToParts(Date.UTC(2000, 0, 1)).map(({ type, value }) => {
    if (type === 'year' || type === 'day') return `(?<${type}>\\d+)`;
    if (type === 'month') return '.+?';
    return normalizeText(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  const displayed = normalizeText(text);
  const parts = new RegExp(`^${pattern}$`, 'u').exec(displayed)?.groups;
  if (!parts?.year || !parts.day) return null;

  let match: string | null = null;
  for (let month = 1; month <= 12; month++) {
    const candidate = `${parts.year.padStart(4, '0')}-${String(month).padStart(2, '0')}-${parts.day.padStart(2, '0')}`;
    if (!validCalendarDay(candidate) || normalizeText(formatter.format(Date.parse(candidate))) !== displayed) continue;
    if (match !== null) return null;
    match = candidate;
  }
  return match;
}

/**
 * Typed properties of one thing (a task's owner, due date, labels, parent): a quiet label beside a value that is
 * its own control. Pressing a value opens that value's picker, and a change commits that one property, so an edit
 * never saves a whole form and a property the thing does not support is simply not in the list.
 */
export function PropertyList(props: PropertyListProps): ReactElement {
  const theme = usePluginTheme();
  const translate = usePluginTranslation();
  const host = useOptionalPluginUiPresentationHost();
  if (props.items.some(item => item.editor?.action)) {
    if (host?.renderActionPropertyList) return host.renderActionPropertyList(props);
    return <Stack gap="small"><PropertyList {...props} items={props.items.map(item => item.editor?.action
      ? { ...item, editor: undefined } : item)} /><Text value={translate('happier.plugin-ui.actions.inlineUnavailable', 'Inline actions are unavailable on this host.')} /></Stack>;
  }
  if (props.presentation === 'pills') {
    const waiting = props.items.filter(isWaitingBehindMore);
    const leading = props.leading == null ? [] : [['\u0000leading', props.leading] as const];
    const shown = props.items.filter((item) => !isWaitingBehindMore(item));
    const leadsAt = props.leadingAfter === undefined ? 0 : shown.findIndex(item => item.id === props.leadingAfter) + 1;
    const pillOf = (item: PropertyListItem) => [item.id, (
        <PropertyValue
          item={item}
          pill
          disabled={props.disabled === true || item.busy === true}
          {...(props.testID === undefined ? {} : { testID: `${props.testID}.${item.id}.value` })}
        />
      )] as const;
    const pills: Array<readonly [string, ReactNode]> = [
      ...shown.slice(0, leadsAt).map(pillOf), ...leading, ...shown.slice(leadsAt).map(pillOf),
    ];
    const unset = new Map(props.trailing == null ? [] : shown.filter(canYieldToMore).map((item) => [item.id, item] as const));
    const renderMore = (yielded: ReadonlySet<string>) => {
      const items = yielded.size === 0 ? waiting
        : props.items.filter((item): item is WaitingProperty => isWaitingBehindMore(item) || (yielded.has(item.id) && unset.has(item.id)));
      return items.length === 0 && props.moreAction === undefined ? null : (
        <PropertyMoreMenu items={props.disabled && props.moreAction !== undefined ? [] : items}
          action={props.moreAction} disabled={props.disabled === true && props.moreAction === undefined}
          {...(props.testID === undefined ? {} : { testID: `${props.testID}.more` })} />
      );
    };
    return <PropertyPillsFlow pills={pills} unset={unset} renderMore={renderMore} trailing={props.trailing} gap={theme.spacing.small}
      {...(props.accessibilityLabel === undefined ? {} : { accessibilityLabel: props.accessibilityLabel })}
      {...(props.testID === undefined ? {} : { testID: props.testID })} />;
  }
  return (
    <View
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      style={{ gap: theme.spacing.xsmall }}
    >
      {props.items.map((item) => (
        <PropertyListRow key={item.id} label={item.label}
          testID={props.testID === undefined ? undefined : `${props.testID}.${item.id}`}>
          {item.value === null || item.valueLeading === undefined ? null : (
            // Decoration: the value's words already name it, so the mark is not announced a second time.
            <View aria-hidden importantForAccessibility="no-hide-descendants">{item.valueLeading}</View>
          )}
          <View style={{ flexShrink: 1, minWidth: 0 }}>
            <PropertyValue
              item={item}
              disabled={props.disabled === true || item.busy === true}
              {...(props.testID === undefined
                ? {}
                : { testID: `${props.testID}.${item.id}.value` })}
            />
          </View>
        </PropertyListRow>
      ))}
    </View>
  );
}

/** The shared label and value columns. A field that needs room can put its value below its label and type. */
export function PropertyListRow(props: Readonly<{
  label: string;
  typeLabel?: string;
  detail?: ReactNode;
  valueBelow?: boolean;
  children: ReactNode;
  testID?: string;
}>): ReactElement {
  const { spacing } = usePluginTheme();
  return (
    <View testID={props.testID} style={{
      flexDirection: props.valueBelow ? 'column' : 'row',
      alignItems: props.valueBelow ? 'stretch' : 'center',
      gap: props.valueBelow ? spacing.xsmall : spacing.medium,
      minHeight: spacing.xlarge + spacing.small,
    }}>
      <View style={props.valueBelow ? undefined : { width: HAPPIER_FACT_LABEL_WIDTH_PX, flexShrink: 0 }}>
        <Text variant={props.typeLabel === undefined ? 'meta' : 'label'} tone={props.typeLabel === undefined ? 'secondary' : 'neutral'}
          value={props.label} numberOfLines={props.valueBelow ? undefined : 1} />
        {props.typeLabel === undefined ? null : <Text variant="code" tone="secondary" value={props.typeLabel} />}
        {props.detail}
      </View>
      <View style={{ flex: props.valueBelow ? undefined : 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.xsmall }}>
        <HappierTextActionEdgeContext.Provider value="start">
          {props.valueBelow ? <View style={{ flex: 1, minWidth: 0 }}>{props.children}</View> : props.children}
        </HappierTextActionEdgeContext.Provider>
      </View>
    </View>
  );
}

function PropertyValue(
  props: Readonly<{
    item: PropertyListItem;
    disabled: boolean;
    /** The property as one compact control (`presentation="pills"`). */
    pill?: boolean;
    testID?: string;
  }>,
): ReactElement {
  const translate = usePluginTranslation();
  const { item } = props;
  const none = translate('happier.plugin-ui.propertyList.none', 'None');
  // Unset, a row says the unset choice's name ("Unassigned") or "None"; a pill shows that name or the property's own
  // ("Labels"), and its accessible name still says the state ("Labels, None").
  const spoken = item.value ?? item.clearLabel ?? none;
  const shown = props.pill === true && item.value === null && item.clearLabel === undefined ? item.label : spoken;
  const toneOfValue =
    item.value === null ? ('secondary' as const) : ('neutral' as const);
  const editor = item.editor;
  const pill = props.pill === true ? readPropertyPill(item, shown, toneOfValue, editor) : null;
  if (editor === undefined)
    return pill === null
      ? <Text variant="body" tone={toneOfValue} value={shown} numberOfLines={1} />
      : <PropertyReadOnlyPill pill={pill} shown={shown} accessibilityLabel={item.accessibilityLabel ?? `${item.label}, ${spoken}`}
        {...(props.testID === undefined ? {} : { testID: props.testID })} />;
  const triggerAccessibilityLabel = item.accessibilityLabel ?? `${item.label}, ${spoken}`;
  if (editor.kind === 'choice' || editor.kind === 'choices') {
    return (
      <PropertyChoiceMenu
        item={item}
        editor={editor}
        shown={shown}
        toneOfValue={toneOfValue}
        pill={pill}
        triggerAccessibilityLabel={triggerAccessibilityLabel}
        disabled={props.disabled}
        {...(props.testID === undefined ? {} : { testID: props.testID })}
      />
    );
  }
  return (
    <PropertyFieldPopover
      item={item}
      editor={editor}
      shown={shown}
      toneOfValue={toneOfValue}
      pill={pill}
      triggerAccessibilityLabel={triggerAccessibilityLabel}
      disabled={props.disabled}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    />
  );
}

/** The control face at rest: a read-only pill is never hovered, pressed, focused or busy. */
const READ_ONLY_PILL_STATE: HappierPressableStyleState = Object.freeze({ pressed: false, hovered: false, focused: false,
  highlighted: false, selected: false, busy: false, disabled: false });

/**
 * A property the person can read but not change here (a view-only task, a pull request's state): the same pill as an
 * editable one — the `Menu`/`Popover` control face (secondary, small), its mark, its words — drawn at rest and not as
 * a control. Nothing to press, no caret, and it is announced as its words rather than as a button.
 */
function PropertyReadOnlyPill(props: Readonly<{
  pill: PropertyPillTrigger; shown: string; accessibilityLabel: string; testID?: string;
}>): ReactElement {
  const face = useButtonFace('secondary', 'small', false);
  return (
    <View accessible accessibilityLabel={props.accessibilityLabel} aria-label={props.accessibilityLabel}
      style={face.style(READ_ONLY_PILL_STATE)} {...(props.testID === undefined ? {} : { testID: props.testID })}>
      {face.renderContent(READ_ONLY_PILL_STATE, {
        ...(props.pill.triggerMark === undefined ? {} : { icon: props.pill.triggerMark }),
        children: props.pill.triggerContent ?? props.shown,
        singleLine: true,
      })}
    </View>
  );
}

/** A pill's trigger: the compact control face of `Menu`/`Popover`, its mark, then its value or chips. */
type PropertyPillTrigger = Readonly<{
  triggerAppearance: 'control';
  triggerMark?: ReactNode;
  triggerContent?: ReactNode;
}>;

/**
 * How one property reads as a pill: the person's face (`valueLeading`) or the property's glyph while unset leads;
 * set names with colours read as their dots and words; an unset value says itself in secondary ink. All of them in
 * the button label's own size, so a row of pills reads as one line. The same
 * `Menu`/`Popover` trigger the row uses, drawn as the compact control.
 */
function readPropertyPill(
  item: PropertyListItem,
  shown: string,
  toneOfValue: 'secondary' | 'neutral',
  editor: PropertyEditor | undefined,
): PropertyPillTrigger {
  const names = editor === undefined ? null
    : editor.kind === 'choices' && editor.chips === true && editor.value.length > 0
      ? { names: editor.value.map((id) => chosenChoiceLabel(editor.choices, id)) }
      : editor.kind === 'list' && (editor.tones !== undefined || editor.chips === true) && editor.value.length > 0
        ? { names: editor.value, ...(editor.tones === undefined ? {} : { tones: editor.tones }) }
        : null;
  const mark = item.value !== null && item.valueLeading !== undefined
    ? <View aria-hidden importantForAccessibility="no-hide-descendants">{item.valueLeading}</View>
    : item.icon !== undefined && names === null && (item.value === null || item.valueLeading === undefined)
      ? <Icon name={item.icon} size="small" tone="secondary" />
      : undefined;
  return {
    triggerAppearance: 'control',
    ...(mark === undefined ? {} : { triggerMark: mark }),
    ...(names !== null ? { triggerContent: <PropertyNameChips {...names} presentation="inline" /> }
      : toneOfValue === 'secondary' ? { triggerContent: <Text variant="body" emphasis="semiBold" tone="secondary" value={shown} numberOfLines={1} /> }
      : {}),
  };
}

type ChoiceEditor = Extract<PropertyEditor, { kind: 'choice' | 'choices' }>;

type WaitingProperty = PropertyListItem & Readonly<{ editor: PropertyEditor & Readonly<{ onCommit(value: never): unknown }> }>;

/**
 * Which unset properties leave a full first line for ⋯: the last ones first, and only as many as the line lacks room
 * for. What has a value never leaves; if those alone are too wide they wrap, and no unset one adds to a second line.
 */
export function resolveYieldedProperties(input: Readonly<{
  /** The pills in their order; `unset` ones may yield. A pill not measured yet takes no room, so it is drawn and measured. */
  pills: ReadonlyArray<Readonly<{ key: string; width: number | undefined; unset: boolean }>>;
  moreWidthPx: number;
  /** ⋯ stands in the row already (rarer properties, a local action). */
  hasMore: boolean;
  roomPx: number;
  trailingWidthPx: number;
  gapPx: number;
}>): ReadonlySet<string> {
  const yielded = new Set<string>();
  let used = input.trailingWidthPx + (input.hasMore ? input.gapPx + input.moreWidthPx : 0);
  for (const { width } of input.pills) used += width === undefined ? 0 : input.gapPx + width;
  for (let index = input.pills.length - 1; index >= 0 && used > input.roomPx; index -= 1) {
    const pill = input.pills[index]!;
    if (!pill.unset || pill.width === undefined) continue;
    if (yielded.size === 0 && !input.hasMore) used += input.gapPx + input.moreWidthPx;
    yielded.add(pill.key);
    used -= input.gapPx + pill.width;
  }
  return yielded;
}

/**
 * How many of the flow's pills share its first line with the trailing verbs: the leading run whose widths, with the
 * gaps between them, fit in the room the verbs leave. A pill not measured yet ends the run, so it never draws under
 * the verbs.
 */
export function resolvePropertyPillsOnFirstLine(input: Readonly<{
  widths: ReadonlyArray<number | undefined>;
  roomPx: number;
  trailingWidthPx: number;
  gapPx: number;
}>): number {
  let used = input.trailingWidthPx;
  let count = 0;
  for (const width of input.widths) {
    if (width === undefined || used + input.gapPx + width > input.roomPx) break;
    used += input.gapPx + width;
    count += 1;
  }
  return count;
}

/**
 * The pills as one wrapping flow. With trailing verbs, the verbs stand at the first line's far end and a hidden room
 * of their size sits after the pills that fit beside them, so every later pill wraps to the next line from the first
 * pill's edge. The verbs never move in the tree (a focused verb keeps its focus); only the room changes place, by the
 * pills' measured widths. Until the pills are measured the room follows the state control alone (line 1 holds the
 * state and the verbs, as a narrow column draws it) and the pills that fit join line 1 once measured. On the web the
 * first measurement is read before the first paint, so line 1 is decided in the frame the row first draws (delta check
 * 39: the unmeasured first frame stood the row 8 px taller and moved everything below it).
 */
function PropertyPillsFlow(props: Readonly<{
  pills: ReadonlyArray<readonly [string, ReactNode]>;
  /** The pills without a value: they wait behind ⋯ when the first line has no room for them. */
  unset: Readonly<{ has(key: string): boolean }>;
  /** The row's ⋯ with what waits behind it, or `null` when nothing does. */
  renderMore(yielded: ReadonlySet<string>): ReactNode;
  trailing?: ReactNode;
  gap: number;
  accessibilityLabel?: string;
  testID?: string;
}>): ReactElement {
  const [widths, setWidths] = useState<ReadonlyMap<string, number>>(NO_PILL_WIDTHS);
  const [roomPx, setRoomPx] = useState<number | null>(null);
  const [trailingSize, setTrailingSize] = useState<Readonly<{ width: number; height: number }> | null>(null);
  const trailing = props.trailing == null ? null : props.trailing;
  const flowRef = useRef<View>(null);
  const trailingRef = useRef<View>(null);
  const pillRefs = useRef(new Map<string, unknown>());
  const pillRefCallbacks = useRef(new Map<string, (node: unknown) => void>());
  // The same three measurements `onLayout` reports, read from the laid-out DOM before the browser paints; later
  // changes still arrive through `onLayout`. Native lays out before its first frame and needs no seed.
  useLayoutEffect(() => {
    if (!SEEDS_FIRST_PAINT || trailing === null || typeof HTMLElement === 'undefined') return;
    const flow = readWebBox(flowRef.current);
    const verbs = readWebBox(trailingRef.current);
    if (flow === null || verbs === null) return;
    const measured = new Map<string, number>();
    for (const [key, node] of pillRefs.current) {
      const box = readWebBox(node);
      if (box !== null) measured.set(key, box.width);
    }
    setRoomPx(current => current ?? flow.width);
    setTrailingSize(current => current ?? { width: verbs.width, height: verbs.height });
    setWidths(current => current.size > 0 ? current : measured);
    // Seeded once per trailing presence; `onLayout` owns every later change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trailing === null]);
  // One ref callback per pill key for the row's lifetime (a row holds a handful of keys), so a render does not
  // re-attach every pill's ref.
  const pillRef = (key: string) => {
    const known = pillRefCallbacks.current.get(key);
    if (known !== undefined) return known;
    const callback = (node: unknown) => {
      if (node === null) pillRefs.current.delete(key);
      else pillRefs.current.set(key, node);
    };
    pillRefCallbacks.current.set(key, callback);
    return callback;
  };
  const measurePill = (key: string) => (event: MeasuredLayoutEvent) => {
    const { width } = readMeasuredLayout(event);
    setWidths(current => current.get(key) === width ? current : new Map(current).set(key, width));
  };
  // A property takes another room with a value than without one, so the two are measured apart. Until a changed one is
  // measured, its earlier room stands in: a layout that stays the same reports nothing.
  const measureKey = (key: string) => props.unset.has(key) ? `${key}${UNSET_WIDTH_SUFFIX}` : key;
  const widthOf = (key: string) => widths.get(measureKey(key)) ?? widths.get(props.unset.has(key) ? key : `${key}${UNSET_WIDTH_SUFFIX}`);
  const yielded = trailing === null || roomPx === null || trailingSize === null ? NOTHING_YIELDED
    : resolveYieldedProperties({ pills: props.pills.map(([key]) => ({ key, width: widthOf(key), unset: props.unset.has(key) })),
      moreWidthPx: widths.get(MORE_PILL_KEY) ?? 0, hasMore: props.renderMore(NOTHING_YIELDED) !== null,
      roomPx, trailingWidthPx: trailingSize.width, gapPx: props.gap });
  const more = props.renderMore(yielded);
  const pills: ReadonlyArray<readonly [string, ReactNode]> = [
    ...props.pills.filter(([key]) => !yielded.has(key)), ...(more === null ? [] : [[MORE_PILL_KEY, more] as const]),
  ];
  const firstLine = trailing === null ? pills.length
    : roomPx === null || trailingSize === null
      ? (pills[0]?.[0] === '\u0000leading' ? 1 : 0)
      : resolvePropertyPillsOnFirstLine({ widths: pills.map(([key]) => widthOf(key)), roomPx,
        trailingWidthPx: trailingSize.width, gapPx: props.gap });
  const room = trailing === null ? null : (
    <View key={'\u0000trailing-room'} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      // Unmeasured, the room takes a line of its own, so no pill draws under verbs whose width is not known yet.
      style={trailingSize === null ? UNMEASURED_ROOM_STYLE : { flexGrow: 1, width: trailingSize.width, height: trailingSize.height }} />
  );
  return (
    <View ref={flowRef} accessibilityLabel={props.accessibilityLabel} testID={props.testID}
      {...(trailing === null ? {} : { onLayout: (event: MeasuredLayoutEvent) => {
        const { width } = readMeasuredLayout(event);
        setRoomPx(current => current === width ? current : width);
      } })}
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: props.gap, minWidth: 0, flexShrink: 1,
        ...(trailing === null ? { maxWidth: '100%' as const } : { flexGrow: 1, flexBasis: 0, minHeight: trailingSize?.height ?? 0 }) }}>
      {pills.flatMap(([key, pill], index) => {
        const node = trailing === null ? <View key={key} style={PILL_CELL_STYLE}>{pill}</View>
          : <View key={key} ref={SEEDS_FIRST_PAINT ? pillRef(measureKey(key)) : undefined} style={PILL_CELL_STYLE} onLayout={measurePill(measureKey(key))}>{pill}</View>;
        return index === firstLine - 1 || (index === 0 && firstLine === 0) ? (firstLine === 0 ? [room, node] : [node, room]) : [node];
      })}
      {pills.length === 0 ? room : null}
      {trailing === null ? null : (
        <View ref={trailingRef} style={TRAILING_STYLE} onLayout={(event) => {
          const { width, height } = readMeasuredLayout(event);
          setTrailingSize(current => current?.width === width && current.height === height ? current : { width, height });
        }}>{trailing}</View>
      )}
    </View>
  );
}

const NO_PILL_WIDTHS: ReadonlyMap<string, number> = new Map();
const NOTHING_YIELDED: ReadonlySet<string> = new Set();
const MORE_PILL_KEY = '\u0000more';
const UNSET_WIDTH_SUFFIX = '\u0000unset';
/** Only the web paints before `onLayout` reports, so only the web reads the pill row's DOM before first paint. */
const SEEDS_FIRST_PAINT = Platform.OS === 'web';

/** A laid-out web element's size (React Native Web hands its DOM node to a View ref); anything else has none. */
function readWebBox(node: unknown): Readonly<{ width: number; height: number }> | null {
  if (!(node instanceof HTMLElement)) return null;
  const { width, height } = node.getBoundingClientRect();
  return { width, height };
}
type MeasuredLayoutEvent = Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ width: number; height: number }>; target?: unknown }> }>;

/** The web's layout event rounds to whole pixels: a row its pills just fill then reads as fitting, and still wraps. */
function readMeasuredLayout(event: MeasuredLayoutEvent): Readonly<{ width: number; height: number }> {
  return (SEEDS_FIRST_PAINT && typeof HTMLElement !== 'undefined' ? readWebBox(event.nativeEvent.target) : null) ?? event.nativeEvent.layout;
}
const UNMEASURED_ROOM_STYLE = Object.freeze({ width: '100%' as const, height: 0 });
const PILL_CELL_STYLE = Object.freeze({ flexShrink: 0, maxWidth: '100%' as const });
const TRAILING_STYLE = Object.freeze({ position: 'absolute' as const, top: 0, right: 0, flexDirection: 'row' as const,
  alignItems: 'center' as const });

/** A property without a value that the person can set from a menu: its pill may leave a full row for ⋯. */
function canYieldToMore(item: PropertyListItem): item is WaitingProperty {
  const { editor } = item;
  if (item.value !== null || editor?.onCommit === undefined) return false;
  // A picker whose owner searches for it stays a pill: ⋯ only filters the choices it holds.
  return !('directory' in editor) || editor.directory?.onSearchChange === undefined;
}

/** A rarer property with a choice picker of its own: it waits behind ⋯ rather than standing as a pill. */
function isWaitingBehindMore(item: PropertyListItem): item is WaitingProperty {
  const { editor, behindMore } = item;
  return editor?.onCommit !== undefined && (
    (behindMore === 'always' && editor.kind === 'choice')
    || (behindMore === true && item.value === null && (editor.kind === 'choice' || editor.kind === 'choices'))
  );
}

const MORE_ID_SEPARATOR = '\u0000';
const NO_MENU_ITEMS: readonly MenuItem[] = [];
const SELECTION_SEPARATOR = '\u0000';

/**
 * The pill row's ⋯ opens a property's choices with its search and directory read. A property can move to a pill
 * once set or stay in this menu.
 */
function PropertyMoreMenu(props: Readonly<{
  items: readonly WaitingProperty[]; disabled: boolean; testID?: string; action?: PropertyListProps['moreAction'];
}>): ReactElement {
  const translate = usePluginTranslation();
  const [open, setOpen] = useState(false);
  // A property without choices (a due date) opens its own small form from here, at ⋯.
  const [fieldId, setFieldId] = useState<string | null>(null);
  const fieldItem = props.items.find((item) => item.id === fieldId);
  const write = usePropertyCommit();
  const label = translate('happier.plugin-ui.propertyList.more', 'More properties');
  // ⋯'s rows exist only while it is open: a page re-rendering under a closed ⋯ (a draft's title being typed) describes
  // nothing (round-8 P3 #3).
  const items = useMemo((): readonly MenuItem[] => !open ? NO_MENU_ITEMS : [...props.items.map(({ editor, ...item }): MenuItem => ({
    id: item.id,
    label: item.label,
    ...(item.icon === undefined ? {} : { icon: item.icon }),
    ...(editor.kind !== 'choice' && editor.kind !== 'choices' ? {} : { submenu: {
      title: item.label,
      // The presentation host reads the choices while this submenu is open (`readChoices`), so a page re-rendering under
      // ⋯ (a draft's title being typed) and ⋯ itself list nothing (round-6 re-hunt P2 #2).
      items: NO_MENU_ITEMS,
      readChoices: () => {
        const id = (choiceId: string) => `${item.id}${MORE_ID_SEPARATOR}${choiceId}`;
        const rows = readPropertyChoices(editor.choices).map((choice): ReturnType<NonNullable<MenuSubmenu['readChoices']>>[number] => {
          const row = { ...propertyChoiceMenuItem(choice), id: id(choice.id) };
          return item.behindMore === 'always' && editor.kind === 'choice'
            ? { ...row, kind: 'checkbox', checked: editor.value === choice.id } : row;
        });
        if (item.behindMore === 'always' && editor.kind === 'choice' && editor.value !== null && item.clearable !== false) {
          rows.push({ id: id(CLEAR_ID), label: item.clearLabel ?? translate('happier.plugin-ui.propertyList.clear', 'Clear') });
        }
        const directory = item.behindMore === true ? undefined : editor.directory;
        if (directory?.status === 'unavailable' && directory.retry) {
          rows.push({ id: id(DIRECTORY_RETRY_ID), label: translate('happier.plugin-ui.propertyList.retry', 'Try again'), keepMenuOpen: true });
        }
        if (directory?.continuation) {
          rows.push({ id: id(DIRECTORY_CONTINUE_ID), label: directory.continuation.label, disabled: directory.continuation.loading, keepMenuOpen: true });
        }
        return rows;
      },
      ...(editor.searchable === true ? { search: { placeholder: item.label } } : {}),
      ...(editor.directory?.onOpen === undefined ? {} : { onOpen: editor.directory.onOpen }),
      // Its empty line says why there is nothing to pick: still loading, unavailable, or nothing to choose yet.
      emptyLabel: editor.directory?.status === 'loading'
        ? translate('happier.plugin-ui.propertyList.loading', 'Loading\u2026')
        : editor.directory?.status === 'unavailable'
          ? editor.directory.unavailableLabel ?? translate('happier.plugin-ui.propertyList.unavailable', 'This list couldn\u2019t be loaded')
          : translate('happier.plugin-ui.propertyList.nothingToChoose', 'Nothing to choose yet'),
    } }),
  })), ...(props.action === undefined ? [] : [{ id: MORE_ACTION_ID, label: props.action.label }])],
  [open, props.action, props.items, translate]);
  return (
    <Stack gap="small"><Menu
      open={open && !props.disabled}
      onOpenChange={(next) => setOpen(next && !props.disabled && !write.busy)}
      disabled={props.disabled || write.busy}
      trigger={label}
      triggerIcon="more"
      triggerAccessibilityLabel={label}
      items={items}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      onSelect={(id) => {
        if (id === MORE_ACTION_ID) {
          const action = props.action;
          if (action) {
            setOpen(false);
            void write.commit(action.onPress);
          }
          return;
        }
        const at = id.indexOf(MORE_ID_SEPARATOR);
        if (at < 0) {
          setOpen(false);
          setFieldId(id);
          return;
        }
        const item = props.items.find((candidate) => candidate.id === id.slice(0, at));
        const choiceId = id.slice(at + MORE_ID_SEPARATOR.length);
        if (item === undefined) return;
        const { editor } = item;
        if (editor.kind !== 'choice' && editor.kind !== 'choices') return;
        if (choiceId === DIRECTORY_RETRY_ID) { editor.directory?.retry?.(); return; }
        if (choiceId === DIRECTORY_CONTINUE_ID) { editor.directory?.continuation?.load(); return; }
        setOpen(false);
        if (editor.kind === 'choices') {
          void write.commit(() => (editor.onCommit as (value: readonly string[]) => unknown)([...editor.value, choiceId]));
        } else if (choiceId !== editor.value) {
          void write.commit(() => (editor.onCommit as (value: string | null) => unknown)(choiceId === CLEAR_ID ? null : choiceId));
        }
      }}
    />
    {fieldItem === undefined || fieldItem.editor.kind === 'choice' || fieldItem.editor.kind === 'choices' ? null : (
      <PropertyFieldPopover key={fieldItem.id} item={fieldItem} editor={fieldItem.editor} shown={fieldItem.label} toneOfValue="secondary"
        pill={null} triggerAccessibilityLabel={fieldItem.accessibilityLabel ?? fieldItem.label} disabled={props.disabled}
        onClosed={() => setFieldId(null)}
        {...(props.testID === undefined ? {} : { testID: `${props.testID}.${fieldItem.id}` })} />
    )}
    {write.notice}</Stack>
  );
}
type FieldEditor = Exclude<PropertyEditor, ChoiceEditor>;

function PropertyChoiceMenu(
  props: Readonly<{
    item: PropertyListItem;
    editor: ChoiceEditor;
    shown: string;
    toneOfValue: 'secondary' | 'neutral';
    pill: PropertyPillTrigger | null;
    triggerAccessibilityLabel: string;
    disabled: boolean;
    testID?: string;
  }>,
): ReactElement {
  const translate = usePluginTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const write = usePropertyCommit();
  const { editor, item } = props;
  const multiple = editor.kind === 'choices';
  const selected = new Set(
    editor.kind === 'choices'
      ? editor.value
      : editor.value === null
        ? []
        : [editor.value],
  );
  const clearable = item.clearable !== false && selected.size > 0;
  const radioGroupId = 'property';
  const directory = editor.directory;
  // What the rows show is the choices, the selection, the clear row and the directory's state, never the search: built
  // once per unchanged set of those while the picker is open, and the query only filters them (round-8 P2 #2).
  const selection = editor.kind === 'choices' ? editor.value.join(SELECTION_SEPARATOR) : editor.value ?? '';
  const clearLabel = item.clearLabel;
  const items = useMemo((): readonly MenuItem[] => {
    if (!open) return NO_MENU_ITEMS;
    const chosen = new Set(selection === '' ? [] : multiple ? selection.split(SELECTION_SEPARATOR) : [selection]);
    // A directory's state is a line of the picker itself, never a second surface; picking stays the only way in.
    const directoryItems: MenuItem[] = directory === undefined || directory.status === 'ready' ? []
      : directory.status === 'loading'
        ? [{ id: DIRECTORY_STATUS_ID, label: translate('happier.plugin-ui.propertyList.loading', 'Loading\u2026'), disabled: true }]
        : [{ id: DIRECTORY_STATUS_ID, label: directory.unavailableLabel
            ?? translate('happier.plugin-ui.propertyList.unavailable', 'This list couldn\u2019t be loaded'), disabled: true },
          ...(directory.retry === undefined ? [] : [{ id: DIRECTORY_RETRY_ID, label: translate('happier.plugin-ui.propertyList.retry', 'Try again'), keepMenuOpen: true }])];
    const continuation = directory?.continuation;
    // One choice is the whole answer: the menu closes with it. Several choices keep it open.
    return [
      ...readPropertyChoices(editor.choices).map((choice): MenuItem => ({
        ...propertyChoiceMenuItem(choice),
        ...(multiple
          ? { kind: 'checkbox' as const, checked: chosen.has(choice.id) }
          : { kind: 'radio' as const, radioGroupId }),
      })),
      ...(clearable && !multiple
        ? [{ id: CLEAR_ID, label: clearLabel ?? translate('happier.plugin-ui.propertyList.clear', 'Clear') }]
        : []),
      ...directoryItems,
      ...(continuation === undefined ? [] : [{ id: DIRECTORY_CONTINUE_ID, label: continuation.label,
        disabled: continuation.loading, keepMenuOpen: true }]),
    ];
  }, [open, editor.choices, selection, multiple, clearable, clearLabel, directory, translate]);
  const radioGroups = useMemo(() => {
    const choices = items.filter(item => item.kind === 'radio');
    if (choices.length === 0) return undefined;
    const selectedId = choices.some(item => item.id === selection) ? selection : null;
    return [{ id: radioGroupId, accessibilityLabel: item.label, selectedId }];
  }, [items, item.label, selection]);
  return (
    <Stack gap="small"><Menu
      open={open && !props.disabled}
      onOpenChange={(next) => {
        if (next && (props.disabled || write.busy)) return;
        if (!directory?.onSearchChange) setQuery('');
        setOpen(next);
        if (next) directory?.onOpen?.();
      }}
      disabled={props.disabled || write.busy}
      trigger={props.shown}
      triggerTextTone={props.toneOfValue}
      triggerTextVariant="body"
      {...(props.pill !== null ? props.pill
        : editor.kind === 'choices' && editor.chips === true && editor.value.length > 0
        ? { triggerContent: <PropertyNameChips names={editor.value.map((id) => chosenChoiceLabel(editor.choices, id))} /> }
        : { triggerAppearance: 'status' as const })}
      triggerAccessibilityLabel={props.triggerAccessibilityLabel}
      sheet={{ title: item.label }}
      items={items}
      {...(editor.searchable === true ? { search: {
        value: query,
        ...(directory?.onSearchChange ? { filter: false as const } : {}),
        onValueChange: (value: string) => {
          setQuery(value);
          directory?.onSearchChange?.(value);
        },
      } } : {})}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      {...(radioGroups === undefined ? {} : { radioGroups })}
      onSelect={(id) => {
        if (id === DIRECTORY_STATUS_ID) return;
        if (id === DIRECTORY_RETRY_ID) { directory?.retry?.(); return; }
        if (id === DIRECTORY_CONTINUE_ID) { directory?.continuation?.load(); return; }
        if (editor.kind === 'choices') {
          const next = selected.has(id)
            ? editor.value.filter((value) => value !== id)
            : [...editor.value, id];
          void write.commit(() => editor.onCommit!(next));
          return;
        }
        if (id === CLEAR_ID) {
          void write.commit(() => editor.onCommit!(null));
          return;
        }
        if (id !== editor.value) {
          void write.commit(() => editor.onCommit!(id));
        } else {
          const selectCurrent = directory?.onSelectCurrent;
          if (selectCurrent) void write.commit(() => selectCurrent(id));
        }
      }}
    />{write.notice}</Stack>
  );
}

function fieldText(editor: FieldEditor): string {
  if (editor.kind === 'list') return '';
  if (editor.kind === 'number')
    return editor.value === null ? '' : String(editor.value);
  return editor.value ?? '';
}

function PropertyFieldPopover(
  props: Readonly<{
    item: PropertyListItem;
    editor: FieldEditor;
    shown: string;
    toneOfValue: 'secondary' | 'neutral';
    pill: PropertyPillTrigger | null;
    triggerAccessibilityLabel: string;
    disabled: boolean;
    /** Opened from the row's ⋯: it starts open, draws no trigger of its own, and says when it is closed. */
    onClosed?(): void;
    testID?: string;
  }>,
): ReactElement {
  const theme = usePluginTheme();
  const { locale, translate } = useHappierUiLocalization();
  const { editor, item, onClosed } = props;
  const [open, setOpenState] = useState(onClosed !== undefined);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    if (!next) onClosed?.();
  };
  const [draft, setDraft] = useState<Readonly<{ text: string; names: readonly string[] }>>({ text: '', names: [] });
  const [issue, setIssue] = useState<string | null>(null);
  const write = usePropertyCommit();
  const saving = write.busy;
  const openWith = (next: boolean) => {
    if (next && props.disabled) return;
    if (next) {
      setDraft({ text: fieldText(editor), names: editor.kind === 'list' ? editor.value : [] });
      setIssue(null);
    }
    if (!saving) setOpen(next);
  };
  const widget = editor.kind === 'text' ? (editor.multiline === true ? 'textarea' as const : 'text' as const)
    : editor.kind === 'number' ? (editor.integer === true ? 'integer' as const : 'number' as const) : 'text' as const;
  const placeholder = editor.kind === 'date' ? translate('happier.plugin-ui.propertyList.datePlaceholder', 'YYYY-MM-DD')
    : editor.kind === 'list' ? editor.placeholder ?? translate('happier.plugin-ui.propertyList.listPlaceholder', 'Separate names with commas')
      : editor.kind === 'text' ? editor.placeholder : undefined;
  const descriptor: HappierInputFieldDescriptor = { path: item.id, title: item.label, widget, ...(placeholder === undefined ? {} : { placeholder }) };
  const commit = async (next: unknown) => {
    if (await write.commit(() => (editor.onCommit as (value: unknown) => unknown)(next))) setOpen(false);
  };
  const save = () => {
    const text = draft.text.trim();
    if (editor.kind === 'list') {
      const additions = text.split(',').map((name) => name.trim()).filter((name) => name.length > 0);
      void commit([...draft.names, ...additions]);
      return;
    }
    if (text.length === 0) {
      if (item.clearable === false) {
        setIssue(
          translate(
            'happier.plugin-ui.propertyList.required',
            'This needs a value.',
          ),
        );
        return;
      }
      void commit(null);
      return;
    }
    if (editor.kind === 'number') {
      const value = Number(text);
      if (
        !Number.isFinite(value) ||
        (editor.integer === true && !Number.isInteger(value))
      ) {
        setIssue(
          translate('happier.plugin-ui.propertyList.number', 'Enter a number.'),
        );
        return;
      }
      void commit(value);
      return;
    }
    if (editor.kind === 'date') {
      const day = readCalendarDay(text, locale);
      if (day === null) {
        setIssue(translate('happier.plugin-ui.propertyList.date', 'Enter a day as YYYY-MM-DD.'));
        return;
      }
      void commit(day);
      return;
    }
    void commit(editor.kind === 'text' ? draft.text : text);
  };
  const changed = editor.kind === 'list'
    ? draft.text !== '' || draft.names.length !== editor.value.length || draft.names.some((name, index) => name !== editor.value[index])
    : draft.text !== fieldText(editor);
  const saveLabel = translate('happier.plugin-ui.propertyList.save', 'Save');
  const removeLabel = editor.kind === 'list' ? translate('happier.plugin-ui.propertyList.remove', 'Remove') : '';
  return (
    <Popover
      open={open}
      onOpenChange={openWith}
      disabled={props.disabled}
      triggerHidden={onClosed !== undefined}
      trigger={props.shown}
      triggerTextTone={props.toneOfValue}
      triggerTextVariant="body"
      {...(props.pill !== null ? props.pill
        : editor.kind === 'list' && (editor.tones !== undefined || editor.chips === true) && editor.value.length > 0
        ? { triggerContent: <PropertyNameChips names={editor.value} {...(editor.tones === undefined ? {} : { tones: editor.tones })} /> }
        : { triggerAppearance: 'status' as const })}
      triggerAccessibilityLabel={props.triggerAccessibilityLabel}
      contentAccessibilityLabel={item.label}
      sheet={{ title: item.label }}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    >
      <Stack gap="medium">
        {write.notice}
        <HappierInputField
          field={descriptor}
          value={draft.text}
          onChange={(next) => {
            setDraft((current) => ({ ...current, text: next === undefined || next === null ? '' : String(next) }));
            setIssue(null);
          }}
          disabled={saving}
          theme={theme}
          {...(issue === null ? {} : { issue })}
          {...(props.testID === undefined
            ? {}
            : { controlTestID: `${props.testID}.input` })}
        />
        {editor.kind === 'list' && draft.names.length > 0 ? (
          <Stack gap="xsmall">
            {draft.names.map((name) => (
              <Row key={name} gap="small" align="center">
                <View style={{ flex: 1, minWidth: 0 }}>
                  {editor.tones === undefined
                    ? <Row><Badge value={name} /></Row>
                    : <PropertyNameTone name={name} tones={editor.tones} disabled={saving} />}
                </View>
                <IconButton
                  icon={<Icon name="close" size="small" />}
                  accessibilityLabel={`${removeLabel}, ${name}`}
                  disabled={saving}
                  onPress={() => setDraft((current) => ({ ...current, names: current.names.filter((saved) => saved !== name) }))}
                />
              </Row>
            ))}
          </Stack>
        ) : null}
        <HappierFormActions>
          <Row gap="small">
            <Button
              title={saveLabel}
              size="small"
              busy={saving}
              disabled={saving || !changed}
              accessibilityLabel={item.accessibilityLabel}
              onPress={save}
              {...(props.testID === undefined
                ? {}
                : { testID: `${props.testID}.save` })}
            />
            <Button
              title={translate(
                'happier.plugin-ui.propertyList.cancel',
                'Cancel',
              )}
              size="small"
              variant="secondary"
              disabled={saving}
              onPress={() => setOpen(false)}
            />
          </Row>
        </HappierFormActions>
      </Stack>
    </Popover>
  );
}

const NO_TONE_ID = '__none__';

/**
 * Coloured names (labels) as chips: each name in neutral words, with its chosen colour as a dot. A name without a
 * colour is a plain chip, the quiet default.
 */
function PropertyNameChips(props: Readonly<{
  names: readonly string[];
  tones?: PropertyNameTones;
  /** `chips` (default): each name its own chip. `inline`: inside a pill, each name its dot and words, no chip of its own. */
  presentation?: 'chips' | 'inline';
}>): ReactElement {
  const theme = usePluginTheme();
  const inline = props.presentation === 'inline';
  const tones = props.tones;
  const toneByChoiceId = useMemo(() => {
    if (!tones) return null;
    const byId = new Map<string, PropertyNameTones['choices'][number]['tone']>();
    for (const choice of tones.choices) {
      if (!byId.has(choice.id)) byId.set(choice.id, choice.tone);
    }
    return byId;
  }, [tones]);
  return (
    <View style={{ flexDirection: 'row', flexWrap: inline ? 'nowrap' : 'wrap', alignItems: 'center', gap: inline ? theme.spacing.small : theme.spacing.xsmall, minWidth: 0 }}>
      {props.names.map((name) => {
        const toneId = tones ? tones.valueOf(name) : null;
        const tone = toneId != null ? toneByChoiceId?.get(toneId) : undefined;
        return inline
          ? <Row key={name} gap="xsmall" align="center">
            {tone === undefined ? null : <HappierStatusDot color={resolveHappierMarkColor(theme, tone)} />}
            <Text variant="body" emphasis="semiBold" value={name} numberOfLines={1} />
          </Row>
          : <Badge key={name} value={name} {...(tone === undefined ? {} : { dot: tone })} />;
      })}
    </View>
  );
}

/** One saved name with its colour beside it: the tinted tag, the name, and a menu of the colours it can take. */
function PropertyNameTone(
  props: Readonly<{ name: string; tones: PropertyNameTones; disabled: boolean }>,
): ReactElement {
  const translate = usePluginTranslation();
  const [open, setOpen] = useState(false);
  const write = usePropertyCommit();
  const { name, tones } = props;
  const current = tones.choices.find((choice) => choice.id === tones.valueOf(name));
  const none = translate('happier.plugin-ui.propertyList.noColour', 'No colour');
  const shown = current?.label ?? none;
  const groupId = 'tone';
  const boundTone = (colorToken: string | null): Pick<MenuItem, 'action'> => tones.action ? {
    action: mapActionBindingValue(tones.action, () => {
      setOpen(false);
      return colorToken === (current?.id ?? null) ? null : { name, colorToken };
    }),
  } : {};
  return (
    <Stack gap="small"><Row gap="small" align="center">
      <View style={{ flex: 1, minWidth: 0, flexDirection: 'row' }}>
        <Badge value={name} {...(current === undefined ? {} : { dot: current.tone })} />
      </View>
      <Menu
        open={open && !props.disabled && !write.busy}
        onOpenChange={(next) => setOpen(next && !props.disabled && !write.busy)}
        disabled={props.disabled || write.busy}
        trigger={shown}
        triggerTextTone="secondary"
        triggerAccessibilityLabel={`${translate('happier.plugin-ui.propertyList.colourOf', 'Colour of {name}', { name })}, ${shown}`}
        sheet={{ title: name }}
        items={[
          ...tones.choices.map((choice): MenuItem => ({ ...boundTone(choice.id), id: choice.id, label: choice.label, swatch: choice.tone, kind: 'radio', radioGroupId: groupId })),
          { ...boundTone(null), id: NO_TONE_ID, label: none, kind: 'radio', radioGroupId: groupId },
        ]}
        radioGroups={[{ id: groupId, accessibilityLabel: name, selectedId: current?.id ?? NO_TONE_ID }]}
        onSelect={(id) => {
          setOpen(false);
          const next = id === NO_TONE_ID ? null : id;
          if (next !== (current?.id ?? null)) void write.commit(() => tones.onCommit?.(name, next));
        }}
      />
    </Row>{write.notice}</Stack>
  );
}

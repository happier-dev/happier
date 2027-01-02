import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import {
  TITLE_ROW_HEADER_CONTROL,
  useHeaderControlMetrics,
} from '@/components/ui/icons/iconButtonGlyphSize';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import {
  ActionListSection,
  type ActionListItem,
} from '@/components/ui/lists/ActionListSection';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import {
  MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
  Popover,
} from '@/components/ui/popover';
import {
  EntityFlatReorderList,
  EntityFlatReorderRow,
  type EntityFlatReorderBinding,
} from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useProfile } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import type { HeaderFoldedChooser } from '@/components/ui/layout/NavigationHeaderActions';

import type { CollectionColumnDeclaration } from './collectionColumns';
import {
  buildCollectionColumnReorderBinding,
  useCollectionColumns,
  type CollectionColumnsController,
} from './useCollectionColumns';

/** One column as the Columns menu names it: the table's short header, what it shows, and where it comes from. */
export type CollectionColumnsMenuColumn = CollectionColumnDeclaration &
  Readonly<{
    /** What it shows, with its window ("Per second, with the last 24 h"). */
    description?: string;
    /** The group a hidden column waits in ("Telemetry"); omitted: built in. */
    source?: string;
  }>;

/**
 * The fields of a Collection anatomy as Columns menu entries, after its primary (title) column: the same keys the
 * Collection draws, so the menu and the table never disagree about a column.
 */
export function collectionColumnsMenuColumns(
  primary: Readonly<{ id: string; title: string }>,
  fields: readonly Readonly<{
    key: string;
    title: string;
    description?: string;
    source?: string;
    defaultHidden?: boolean;
  }>[],
): readonly CollectionColumnsMenuColumn[] {
  return [
    { id: primary.id, title: primary.title, primary: true },
    ...fields.map((field) => ({
      id: field.key,
      title: field.title,
      ...(field.defaultHidden === true ? { defaultHidden: true } : {}),
      // A description that only repeats the name says nothing more: the row keeps one line.
      ...(field.description === undefined || field.description === field.title
        ? {}
        : { description: field.description }),
      ...(field.source === undefined ? {} : { source: field.source }),
    })),
  ];
}


/** The trigger stands at the page head's trailing edge, so the menu hangs from that edge and grows inward. */
const TRAILING_EDGE_PORTAL = {
  ...MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
  anchorAlign: 'end',
  // The menu is as wide as its rows (the content-sized popover bounds), attached to its "⋯".
  sizeToContent: true,
} as const;

const NO_EMPTY_COLUMNS: readonly string[] = Object.freeze([]);

/** The last measured fit. A list admits no columns, represented by an empty array. */
export type CollectionColumnsFit = Readonly<{ fittedIds: readonly string[]; emptyIds: readonly string[] }>;

/**
 * Holds a Collection's column fit for its Columns menu: pass `onColumnsFit` to the Collection and `fit` (`null` until
 * the first report) to the menu, so every menu explains a hidden shown column with the same reason.
 */
export function useCollectionColumnsFit() {
  const [fit, setFit] = React.useState<CollectionColumnsFit | null>(null);
  const onColumnsFit = React.useCallback(
    (fittedIds: readonly string[] | null, emptyIds: readonly string[]) => setFit({ fittedIds: fittedIds ?? NO_EMPTY_COLUMNS, emptyIds }),
    [],
  );
  return { fit, onColumnsFit };
}

/**
 * A wide table's "⋯" in its page head, opening the one Columns menu (D35, UI refinements 11-17): the person shows,
 * hides and orders the table's columns; the choice is an Account preference read and written through the
 * collection column owner (`useCollectionColumns`). A phone draws no columns, so its pages leave this out.
 */
export function CollectionColumnsMenuButton(
  props: Readonly<{
    collectionId: string;
    columns: readonly CollectionColumnsMenuColumn[];
    /** The shown columns the table's width admits now (`Collection` `onColumnsFit`); omitted: all of them. */
    fittedIds?: readonly string[] | null;
    /** The shown columns standing aside because no loaded row has a value (`onColumnsFit`'s second argument). */
    emptyIds?: readonly string[];
    label?: string;
    beforeColumns?: React.ReactNode;
    /** What follows the columns (a "New section" row): the menu's foot. */
    afterColumns?: React.ReactNode;
    /** `labelled`: the toolbar's "View" button (scene 8), its glyph and word; the page head keeps the bare "⋯". */
    trigger?: 'icon' | 'labelled';
    phoneSheet?: boolean;
    /** Opened from outside (its row in a phone bar's "⋯"); uncontrolled otherwise. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    testID: string;
  }>,
) {
  const controller = useCollectionColumns(props.collectionId, props.columns);
  const scope = usePlacementDragScope();
  const reorder = React.useMemo(
    () =>
      buildCollectionColumnReorderBinding({
        collectionId: props.collectionId,
        scope,
        controller,
      }),
    [controller, props.collectionId, scope],
  );
  return (
    <CollectionColumnsMenuTrigger testID={props.testID} label={props.label} phoneSheet={props.phoneSheet === true}
      {...(props.trigger ? { trigger: props.trigger } : {})}
      {...(props.open === undefined ? {} : { open: props.open })}
      {...(props.onOpenChange === undefined ? {} : { onOpenChange: props.onOpenChange })}>
      {props.beforeColumns}
      <CollectionColumnsMenuView
        columns={props.columns}
        controller={controller}
        reorder={reorder}
        fittedIds={props.fittedIds ?? null}
        emptyIds={props.emptyIds ?? NO_EMPTY_COLUMNS}
        testID={props.testID}
      />
      {props.afterColumns}
    </CollectionColumnsMenuTrigger>
  );
}

/** The page head's "⋯" and its anchored popover; the menu body is the child. */
export function CollectionColumnsMenuTrigger(
  props: Readonly<{
    testID: string;
    /** Content that opens another page takes the function form and closes the menu as it leaves. */
    children: React.ReactNode | ((close: () => void) => React.ReactNode);
    initiallyOpen?: boolean;
    autoFocusOnOpen?: boolean;
    label?: string;
    trigger?: 'icon' | 'labelled';
    /** The bare trigger's glyph: the page head's "⋯" by default; a column's View menu uses its sliders. */
    iconName?: 'dots-three' | 'sliders-horizontal';
    /** A phone shows the body as the shared bottom sheet (a View sheet of switches), not an anchored menu. */
    phoneSheet?: boolean;
    /** Opened from outside (its row in a phone bar's "⋯"); uncontrolled otherwise. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
  }>,
) {
  const [ownOpen, setOwnOpen] = React.useState(props.initiallyOpen === true);
  const open = props.open ?? ownOpen;
  const onOpenChange = props.onOpenChange;
  const setOpen = React.useCallback((next: boolean) => {
    setOwnOpen(next);
    onOpenChange?.(next);
  }, [onOpenChange]);
  const { theme } = useUnistyles();
  const anchorRef = React.useRef<View>(null);
  const control = useHeaderControlMetrics(TITLE_ROW_HEADER_CONTROL);
  const label = props.label ?? t('collectionColumns.title');
  return (
    <>
      <View ref={anchorRef} collapsable={false}>
        {props.trigger === 'labelled' ? (
          <RoundButton
            testID={props.testID}
            size="small"
            display="secondary"
            title={label}
            leading={<Icon name="sliders-horizontal" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
            expanded={open}
            onPress={() => setOpen(!open)}
          />
        ) : <IconButton
          testID={props.testID}
          iconName={props.iconName ?? 'dots-three'}
          variant="plain"
          size={control.sizePx}
          iconSize={control.glyphPx}
          accessibilityLabel={label}
          tooltip={label}
          tooltipHidden={open}
          expanded={open}
          hasPopup="menu"
          selected={open}
          onPress={() => setOpen(!open)}
        />}
      </View>
      {open ? (
        <Popover
          open
          anchorRef={anchorRef}
          placement="bottom"
          gap={6}
          onRequestClose={() => setOpen(false)}
          backdrop={{ enabled: false }}
          autoFocusOnOpen={props.autoFocusOnOpen}
          {...(props.phoneSheet ? { phonePresentation: 'sheet' as const } : {})}
          portal={TRAILING_EDGE_PORTAL}
          accessibilityLabel={label}
        >
          {({ maxHeight }) => (
            <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme">
              {typeof props.children === 'function' ? props.children(() => setOpen(false)) : props.children}
            </FloatingOverlay>
          )}
        </Popover>
      ) : null}
    </>
  );
}

/**
 * Folded into a phone bar's "⋯", a View menu that opens as a phone sheet reads as one row in its own word ("View");
 * the bar keeps this same menu mounted and the row opens its sheet (Group by, then Columns). An anchored menu has no
 * sheet to open from a row, so it does not fold.
 */
function foldColumnsMenu(
  props: Readonly<{ testID: string; label?: string; phoneSheet?: boolean }>,
): HeaderFoldedChooser<Readonly<{ open: boolean; onOpenChange: (open: boolean) => void }>> | null {
  if (props.phoneSheet !== true) return null;
  return {
    id: props.testID,
    testID: `${props.testID}.folded`,
    title: props.label ?? t('collectionColumns.title'),
    icon: 'sliders-horizontal',
    controlledOpen: (open, onOpenChange) => ({ open, onOpenChange }),
  };
}
CollectionColumnsMenuButton.happierHeaderFold = foldColumnsMenu;
CollectionColumnsMenuTrigger.happierHeaderFold = foldColumnsMenu;

/**
 * The Columns menu (lab p8Columns menuB, UI refinements' LAB-P8 review): "Shown" lists the drawn columns in table
 * order, the primary column first and fixed, the others with their grip and check; the hidden columns wait below,
 * grouped by where they come from; "Reset to default" clears the saved override.
 * Pressing a row shows or hides its column; dragging a grip reorders the shown ones.
 */
export function CollectionColumnsMenuView(
  props: Readonly<{
    columns: readonly CollectionColumnsMenuColumn[];
    controller: Pick<
      CollectionColumnsController,
      'ordered' | 'visibleIds' | 'hasOverride' | 'setVisible' | 'reset'
    >;
    reorder: EntityFlatReorderBinding;
    /** The shown columns the width admits; a shown column outside it says it is hidden for want of room. */
    fittedIds: readonly string[] | null;
    /** The shown columns no loaded row has a value for; each says so rather than blaming the width. */
    emptyIds?: readonly string[];
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const fitted = React.useMemo(() => (props.fittedIds === null ? null : new Set(props.fittedIds)), [props.fittedIds]);
  const empty = React.useMemo(() => new Set(props.emptyIds ?? NO_EMPTY_COLUMNS), [props.emptyIds]);
  const { columns, controller, testID } = props;
  const byId = React.useMemo(
    () => new Map(columns.map((column) => [column.id, column])),
    [columns],
  );
  const visible = React.useMemo(
    () => new Set(controller.visibleIds),
    [controller.visibleIds],
  );
  const ordered = controller.ordered.flatMap((column) => {
    const entry = byId.get(column.id);
    return entry === undefined ? [] : [entry];
  });
  const primary = ordered.find((column) => column.primary === true) ?? null;
  const shown = ordered.filter(
    (column) => column.primary !== true && visible.has(column.id),
  );
  const hidden = ordered.filter(
    (column) => column.primary !== true && !visible.has(column.id),
  );
  // Built-in columns wait first, then each source in the order its columns are declared.
  const builtIn = t('collectionColumns.builtIn');
  const hiddenGroups: {
    title: string;
    columns: CollectionColumnsMenuColumn[];
  }[] = [];
  for (const column of [
    ...hidden.filter((entry) => entry.source === undefined),
    ...hidden.filter((entry) => entry.source !== undefined),
  ]) {
    const title = column.source ?? builtIn;
    const group = hiddenGroups.find((entry) => entry.title === title);
    if (group) group.columns.push(column);
    else hiddenGroups.push({ title, columns: [column] });
  }
  const toggle = (column: CollectionColumnsMenuColumn) => {
    void controller.setVisible(column.id, !visible.has(column.id));
  };
  // A hidden row keeps the grip's place, so every title in the menu starts on one edge.
  const gripSlot = <View style={GRIP_SLOT_STYLE} />;
  const row = (column: CollectionColumnsMenuColumn): ActionListItem => ({
    id: column.id,
    testID: `${testID}.column:${column.id}`,
    label: column.title,
    // The choice stands; the rows' values and the width decide. A value or a wider page brings it back.
    ...(visible.has(column.id) && empty.has(column.id)
      ? { subtitle: t('collectionColumns.noValues') }
      : visible.has(column.id) && fitted !== null && !fitted.has(column.id)
      ? { subtitle: t('collectionColumns.tooNarrow') }
      : column.description === undefined
        ? {}
        : { subtitle: column.description }),
    checked: visible.has(column.id),
    onPress: () => toggle(column),
    icon: gripSlot,
  });
  const shownRows: ActionListItem[] = [
    ...(primary === null
      ? []
      : [
          {
            id: primary.id,
            testID: `${testID}.column:${primary.id}`,
            label: primary.title,
            subtitle: t('collectionColumns.alwaysFirst'),
            icon: gripSlot,
            right: (
              <Icon
                name="lock"
                size={ICON_SIZE.xs}
                color={theme.colors.text.tertiary}
              />
            ),
            accessibilityLabel: `${primary.title}, ${t('collectionColumns.alwaysFirst')}`,
          },
        ]),
    ...shown.map((column): ActionListItem => ({
      ...row(column),
      renderItem: (item, renderDefaultItem) => (
        <EntityFlatReorderRow id={column.id}>
          {({ renderHandle }) =>
            renderDefaultItem({
              ...item,
              icon: renderHandle(`${testID}.move:${column.id}`) ?? gripSlot,
            })
          }
        </EntityFlatReorderRow>
      ),
    })),
  ];
  return (
    <View testID={`${testID}.menu`} style={MENU_STYLE}>
      {/* The menu names what it arranges, on the menu rows' inset, where Reset to default stands (lab p8Columns menu). */}
      <Text variant="label" emphasis="semiBold" style={[HEADING_STYLE, { color: theme.colors.text.primary }]} accessibilityRole="header">
        {t('collectionColumns.title')}
      </Text>
      <EntityFlatReorderList
        binding={props.reorder}
        testID={`${testID}.reorder`}
        alwaysOrganizing
      >
        <ActionListSection
          title={t('navigationPlacement.shown')}
          actions={shownRows}
        />
      </EntityFlatReorderList>
      {hiddenGroups.map((group) => (
        <ActionListSection
          key={group.title}
          title={group.title}
          actions={group.columns.map(row)}
        />
      ))}
      <ActionListSection
        separatorAbove
        actions={[
          {
            id: 'reset',
            testID: `${testID}.reset`,
            label: t('collectionColumns.reset'),
            disabled: !controller.hasOverride,
            onPress: () => {
              void controller.reset();
            },
          },
        ]}
      />
    </View>
  );
}

const PROFILE_ID_KEYS = ['id'] as const;
const selectProfileId = (profile: Readonly<{ id: string }>) => profile.id;

/** The person's drag scope (this Home and Account), as the navigation customizer derives it. */
function usePlacementDragScope() {
  const profileId = useProfile(selectProfileId, PROFILE_ID_KEYS);
  const home = useActiveServerSnapshot();
  return React.useMemo(
    () =>
      home.serverId && profileId
        ? { serverId: home.serverId, accountId: profileId }
        : null,
    [home.serverId, profileId],
  );
}

const HEADING_STYLE = {
  paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
  paddingTop: MENU_ROW_METRICS.paddingVerticalPx + MENU_ROW_METRICS.sectionPaddingVerticalPx,
} as const;
const GRIP_SLOT_STYLE = { width: ICON_SIZE.md, height: ICON_SIZE.md } as const;
/** Wide enough for a column's name and the line that says what it shows, on one line each. */
const MENU_STYLE = { width: 320, maxWidth: '100%' } as const;

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierSkeletonBlock } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import {
  FIELD_INLINE_ACTION_SIZE_PX,
  FieldTextInput,
} from '@/components/ui/forms/FieldTextInput';
import { FIELD_BOX_METRICS } from '@/components/ui/forms/fieldBox';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { HomePlansCell } from './homePlansEditorModel';

/** What a cell asks of the page: every edit is staged there, nothing is written from a cell. */
export type HomePlanLimitCellActions = Readonly<{
  onText: (path: string, text: string) => void;
  onNoLimit: (path: string) => void;
  onDefault: (path: string) => void;
  /** Escape: the cell returns to what it held before this edit. */
  onRestore: (path: string) => void;
  onFocus: (path: string) => void;
  onBlur: (path: string) => void;
  /** Return: on to the same plan's next limit. */
  onSubmit: (path: string) => void;
  register: (path: string, input: Readonly<{ focus: () => void }> | null) => void;
}>;

const NO_LIMIT = 'no-limit';
const DEFAULT = 'default';
/** Typing over the words "No limit" keeps only what could be a number. */
const NOT_NUMERIC = /[^\d.,\s  ']/g;

export const homePlanLimitCellTestID = (path: string) =>
  `home-plans-cell:${path}`;

/**
 * One limit of one plan (lab cloud-admin-1205 `apPlans`, "Cell anatomy"): the field, where a default stands as the
 * placeholder and an override as an entered value, and the menu that holds the two values that cannot be typed
 * ("No limit", "Default"). The menu opens with ↓ in the field, or from the caret the cell shows while the person is
 * in it. The cell's one meta line is drawn by {@link HomePlanLimitCellMeta}, under the field or under the row's label.
 */
export const HomePlanLimitCell = React.memo(function HomePlanLimitCell(
  props: Readonly<{
    cell: HomePlansCell;
    /** The cell the person is in: it shows the caret that opens its menu. */
    active: boolean;
    /** The limits are shown as last read: nothing can be typed or reset. */
    readOnly: boolean;
    /** The meta line stands under the row's label instead (a phone). */
    metaElsewhere?: boolean;
    actions: HomePlanLimitCellActions;
  }>,
) {
  const { cell, actions } = props;
  const { field } = cell;
  const { theme } = useUnistyles();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const testID = homePlanLimitCellTestID(field.path);
  const label =
    field.planName === null
      ? field.rowTitle
      : t('homeGovernance.plansEditor.limitOnPlan', {
          limit: field.rowTitle,
          plan: field.planName,
        });

  const items = React.useMemo<DropdownMenuItem[]>(
    () => [
      ...(field.allowsNoLimit
        ? [
            {
              id: NO_LIMIT,
              testID: `${testID}.no-limit`,
              title: t('planSurface.noLimit'),
            },
          ]
        : []),
      {
        id: DEFAULT,
        testID: `${testID}.default`,
        title: t('homeGovernance.plansEditor.cell.menuDefault'),
        rightElement: <Text style={styles.menuValue}>{cell.defaultWords}</Text>,
      },
    ],
    [cell.defaultWords, field.allowsNoLimit, testID],
  );
  // "Default" alone, on a cell already on its default, would offer nothing.
  const hasMenu =
    !props.readOnly && (field.allowsNoLimit || cell.state !== 'default');

  const change = React.useCallback(
    (text: string) => {
      actions.onText(
        field.path,
        cell.textIsNoLimit ? text.replace(NOT_NUMERIC, '').trim() : text,
      );
    },
    [actions, cell.textIsNoLimit, field.path],
  );
  const select = React.useCallback(
    (id: string) => {
      if (id === NO_LIMIT) actions.onNoLimit(field.path);
      else actions.onDefault(field.path);
    },
    [actions, field.path],
  );
  const keyPress = React.useCallback(
    (event: Readonly<{ nativeEvent: Readonly<{ key: string }> }>) => {
      if (event.nativeEvent.key === 'ArrowDown' && hasMenu) setMenuOpen(true);
      else if (event.nativeEvent.key === 'Escape')
        actions.onRestore(field.path);
    },
    [actions, field.path, hasMenu],
  );

  const input = (
    <FieldTextInput
      ref={(node) => actions.register(field.path, node)}
      testID={testID}
      value={cell.text}
      placeholder={cell.placeholder}
      placeholderIsValue
      onChangeText={change}
      accessibilityLabel={label}
      accessibilityHint={cell.meta.kind === 'none' ? undefined : cell.meta.text}
      invalid={cell.state === 'invalid'}
      editable={!props.readOnly}
      keyboardType={field.kind === 'storage' ? 'decimal-pad' : 'number-pad'}
      inputMode={field.kind === 'storage' ? 'decimal' : 'numeric'}
      textAlign="right"
      selectTextOnFocus
      onFocus={() => actions.onFocus(field.path)}
      onBlur={() => actions.onBlur(field.path)}
      onSubmitEditing={() => actions.onSubmit(field.path)}
      onKeyPress={keyPress}
      staged={cell.state === 'edited' || cell.state === 'pendingReset'}
      // The slot is always there, so the field keeps one tree (and its focus) when the caret comes and goes.
      leading={
        <View style={styles.menuSlot}>
          {hasMenu && (props.active || menuOpen) ? (
            <IconButton
              testID={`${testID}.menu`}
              iconName="caret-down"
              variant="plain"
              size={FIELD_INLINE_ACTION_SIZE_PX}
              // The field already is the tab stop; ↓ opens the same menu from the keyboard.
              tabIndex={-1}
              accessibilityLabel={t(
                'homeGovernance.plansEditor.cell.menuLabel',
                { limit: label },
              )}
              onPress={() => setMenuOpen(true)}
            />
          ) : null}
        </View>
      }
      trailing={
        cell.unit ? <Text style={styles.unit}>{cell.unit}</Text> : undefined
      }
    />
  );

  return (
    <View>
      {/* Every cell hangs its menu from its field, open or not, so a cell that gains a menu keeps its field mounted. */}
      <DropdownMenu
        open={menuOpen && hasMenu}
        onOpenChange={setMenuOpen}
        items={items}
        onSelect={select}
        trigger={input}
        matchTriggerWidth={false}
        placement="bottom"
        gap={theme.space.s4}
        popoverAccessibilityLabel={label}
      />
      {props.metaElsewhere ? null : (
        <HomePlanLimitCellMeta
          cell={cell}
          readOnly={props.readOnly}
          placement="cell"
          onDefault={actions.onDefault}
        />
      )}
    </View>
  );
});

/**
 * The cell's one meta line, reserved in every state so a row never changes height: the default of an overridden limit
 * with its reset, what an unsaved edit was, the value a waiting change brings, or why a typed value cannot be held.
 * `cell`: under the field, ending on its value edge. `label`: under the row's label, on a phone.
 */
export const HomePlanLimitCellMeta = React.memo(function HomePlanLimitCellMeta(
  props: Readonly<{
    cell: HomePlansCell;
    readOnly: boolean;
    placement: 'cell' | 'label';
    onDefault: (path: string) => void;
  }>,
) {
  const { cell } = props;
  const { path } = cell.field;
  const testID = homePlanLimitCellTestID(path);
  const underField = props.placement === 'cell';
  if (cell.meta.kind === 'none')
    return underField ? <View style={styles.metaSlot} /> : null;
  const error = cell.meta.kind === 'error';
  const resets = cell.meta.kind === 'default' && !props.readOnly;
  const reset = () => props.onDefault(path);
  const line = (
    <View
      style={[
        styles.metaLine,
        underField ? styles.metaUnderField : styles.metaUnderLabel,
      ]}
    >
      <Text
        testID={error ? `${testID}.error` : `${testID}.meta`}
        accessibilityRole={error ? 'alert' : undefined}
        accessibilityLiveRegion={error ? 'polite' : undefined}
        numberOfLines={1}
        style={[styles.metaText, error ? styles.metaError : null]}
      >
        {cell.meta.text}
      </Text>
      {resets ? (
        underField ? (
          <IconButton
            testID={`${testID}.reset`}
            iconName="arrow-counter-clockwise"
            variant="plain"
            size={META_ACTION_PX}
            accessibilityLabel={t('homeGovernance.plansEditor.cell.reset')}
            tooltip={t('homeGovernance.plansEditor.cell.reset')}
            onPress={reset}
          />
        ) : (
          <>
            <Text style={styles.metaText}>{' · '}</Text>
            <TextLinkButton
              testID={`${testID}.reset`}
              label={t('homeGovernance.plansEditor.cell.resetShort')}
              size="meta"
              tone="strong"
              onPress={reset}
            />
          </>
        )
      ) : null}
    </View>
  );
  // Under a field the line keeps the slot every cell reserves and is laid from the field's value edge.
  return underField ? <View style={styles.metaSlot}>{line}</View> : line;
});

/**
 * A cell while the limits are read: the field's box and the meta slot under it, so the cell that lands is the same
 * height. `metaElsewhere` as on the cell: a phone's one field keeps its meta under the label, so it reserves no slot.
 */
export function HomePlanLimitCellPlaceholder(props: Readonly<{ metaElsewhere?: boolean }>) {
  const { theme } = useUnistyles();
  const reducedMotion = useReducedMotionPreference();
  return (
    <View>
      <HappierSkeletonBlock
        width="100%"
        height={FIELD_BOX_METRICS.minHeightPx}
        radius={FIELD_BOX_METRICS.radiusPx}
        color={theme.colors.surface.skeleton}
        reducedMotion={reducedMotion}
      />
      {props.metaElsewhere ? null : <View style={styles.metaSlot} />}
    </View>
  );
}

/** The reset glyph's square: the meta line's own height, so the line never grows for it. */
const META_ACTION_PX = Typography.variant('meta').lineHeight;

const styles = StyleSheet.create((theme) => ({
  unit: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  menuSlot: {
    width: FIELD_INLINE_ACTION_SIZE_PX,
    height: FIELD_INLINE_ACTION_SIZE_PX,
  },
  menuValue: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  metaLine: {
    minHeight: META_ACTION_PX,
    flexDirection: 'row',
    alignItems: 'center',
  },
  // The slot every cell reserves under its field, so a row never changes height. It reaches into the row's own bottom
  // inset: the line belongs to the field above it, not to the gap under the row.
  metaSlot: {
    height: META_ACTION_PX,
    marginTop: theme.space.s4,
    marginBottom: -theme.space.s6,
  },
  // Under the field the line ends on the field's value edge, and runs out to the left when it is longer than the cell.
  metaUnderField: {
    position: 'absolute',
    right: theme.space.s2,
    top: 0,
    gap: theme.space.s4,
  },
  metaUnderLabel: {
    justifyContent: 'flex-start',
  },
  metaText: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
  },
  metaError: {
    color: theme.colors.state.danger.textForeground,
  },
}));

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { FindHighlightedText } from '@/components/ui/text/FindHighlightedText';
import { queryRanges } from '@/components/ui/text/queryRanges';
import { Text } from '@/components/ui/text/Text';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { SELECTION_LIST_TILE_MIN_HEIGHT_PX } from './_constants';

/**
 * One choice of a tile list (`optionPresentation: 'tile'`, lab qa-1216 agent picker): its mark, its name on two lines
 * at most and one line of fact under it (`factLines` for a sentence, on the wider tile). Chosen, the tile takes an ink border and its check; otherwise the check's box
 * shows only under the pointer or the keyboard. A choice that cannot be used is dimmed and its line says why.
 *
 * The press target is the option's own pressable (`children`), so the list keeps its keyboard, ARIA and activation.
 * `factControl` is the tile's one control (its setup or its fix), drawn in the fact line's place outside the press
 * target, so pressing it never toggles the choice.
 */
export function SelectionListTile(
  props: Readonly<{
    selected: boolean;
    disabled: boolean;
    /** Under the pointer or the keyboard's cursor: the tile answers with a faint fill and its box. */
    reached: boolean;
    /** Whether the tile is a checkbox of a multiple-choice list, so its box shows. */
    checkbox: boolean;
    icon?: React.ReactNode;
    title: React.ReactNode;
    highlightQuery?: string;
    fact?: React.ReactNode;
    factLines?: number;
    factControl?: React.ReactNode;
    /** Renders the press target around the tile's body. */
    renderPressable: (body: React.ReactElement) => React.ReactElement;
    testID?: string;
    checkTestID?: string;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const title =
    typeof props.title === 'string' && props.highlightQuery ? (
      <MatchedTitle title={props.title} query={props.highlightQuery} />
    ) : (
      props.title
    );
  const showsBox = props.checkbox && (props.selected || props.reached);
  const body = (
    <View style={styles.body}>
      <View style={[styles.mark, props.disabled ? styles.dimmed : null]}>
        {props.icon}
      </View>
      <Text
        numberOfLines={2}
        style={[styles.title, props.disabled ? styles.dimmed : null]}
      >
        {title}
      </Text>
      {props.factControl === undefined &&
      props.fact != null &&
      props.fact !== '' ? (
        typeof props.fact === 'string' ? (
          <Text numberOfLines={props.factLines ?? 1} style={styles.fact}>
            {props.fact}
          </Text>
        ) : (
          props.fact
        )
      ) : null}
    </View>
  );
  return (
    <View
      testID={props.testID}
      style={[
        styles.tile,
        props.disabled ? styles.tileDisabled : null,
      ]}
    >
      {props.renderPressable(body)}
      {props.factControl === undefined ? null : (
        <View style={styles.factControl}>
          <View style={styles.factControlFit}>{props.factControl}</View>
        </View>
      )}
      {/* A choice keeps its box in place; it shows when chosen, or under the pointer or the cursor. */}
      {props.checkbox ? (
        <View
          testID={props.checkTestID}
          pointerEvents="none"
          style={[styles.check, showsBox ? null : styles.checkHidden]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <SelectionCheckGlyph
            state={props.selected ? 'checked' : 'unchecked'}
            size="compact"
          />
        </View>
      ) : null}
      {/* The ink border is drawn inside the tile, so choosing one never moves its words. */}
      <View
        pointerEvents="none"
        style={[
          styles.outline,
          {
            borderColor: props.selected
              ? theme.colors.text.primary
              : props.disabled
                ? 'transparent'
                : // Under the pointer or the cursor the outline darkens one ink step, as every choice tile's does.
                  props.reached
                  ? theme.colors.border.strong
                  : theme.colors.border.default,
          },
          props.selected ? styles.outlineSelected : null,
        ]}
      />
    </View>
  );
}

function MatchedTitle(
  props: Readonly<{ title: string; query: string }>,
): React.ReactElement {
  const ranges = queryRanges(props.title, props.query);
  return ranges?.length ? (
    <FindHighlightedText text={props.title} ranges={ranges} kind="passage" />
  ) : (
    <>{props.title}</>
  );
}

/**
 * A tile's fact line as its control (its setup, or its fix): the same words, a caret, and amber when the choice needs
 * fixing before it can run. Open, it is underlined in ink while its options hang from it.
 */
export function SelectionListTileFactButton(
  props: Readonly<{
    label: string;
    onPress: () => void;
    accessibilityLabel: string;
    expanded?: boolean;
    tone?: 'attention';
    disabled?: boolean;
    testID?: string;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const color =
    props.tone === 'attention'
      ? theme.colors.state.warning.textForeground
      : props.expanded
        ? theme.colors.text.primary
        : theme.colors.text.secondary;
  return (
    <HappierPressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      expanded={props.expanded === true}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.factButton,
        props.expanded
          ? { borderBottomColor: theme.colors.text.primary }
          : null,
      ]}
    >
      <Text
        numberOfLines={1}
        style={[styles.fact, styles.factButtonLabel, { color }]}
      >
        {props.label}
      </Text>
      <Icon
        name={props.expanded ? 'caret-up' : 'caret-down'}
        size={ICON_SIZE.xxs}
        color={props.tone === 'attention' ? color : theme.colors.text.tertiary}
      />
    </HappierPressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  tile: {
    position: 'relative',
    flexGrow: 1,
    minHeight: SELECTION_LIST_TILE_MIN_HEIGHT_PX,
    borderRadius: theme.borderRadius.lg,
    overflow: 'hidden',
  },
  tileDisabled: { backgroundColor: theme.colors.surface.hover },
  outline: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: theme.borderRadius.lg,
    borderWidth: StyleSheet.hairlineWidth > 0.5 ? StyleSheet.hairlineWidth : 1,
  },
  outlineSelected: { borderWidth: 1.5 },
  body: {
    flexGrow: 1,
    paddingTop: theme.space.s12,
    paddingHorizontal: theme.space.s12,
    paddingBottom: theme.space.s10,
  },
  mark: {
    minHeight: ICON_SIZE.md,
    justifyContent: 'center',
    alignItems: 'flex-start',
    marginBottom: theme.space.s10,
  },
  title: {
    ...Typography.variant('body', 'medium'),
    color: theme.colors.text.primary,
    marginTop: 'auto',
  },
  fact: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  factControl: {
    paddingHorizontal: theme.space.s12,
    paddingBottom: theme.space.s10,
    marginTop: -theme.space.s10,
    flexDirection: 'row',
  },
  // The host's own anchor view around the control doesn't shrink by itself; a long fact would leave the tile.
  factControlFit: { flexShrink: 1, minWidth: 0 },
  factButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    maxWidth: '100%',
    borderBottomWidth: 1,
    borderBottomColor: 'transparent',
  },
  factButtonLabel: { flexShrink: 1 },
  check: { position: 'absolute', top: theme.space.s10, right: theme.space.s10 },
  dimmed: { opacity: 0.45 },
  checkHidden: { opacity: 0 },
}));

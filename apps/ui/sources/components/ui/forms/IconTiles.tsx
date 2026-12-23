import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';

export type IconTileOption<Value> = Readonly<{
  id: string;
  value: Value;
  label: string;
  icon: React.ReactNode;
}>;

type IconTilesProps<Value> = Readonly<{
  choices: readonly IconTileOption<Value>[];
  selectedId: string | null;
  leadingChoice?: React.ReactNode;
  accessibilityLabel: string;
  testIDPrefix: string;
  onChange: (choice: Value) => void;
}>;

/** The wrapped single-choice icon grid used by Collection Spaces and Crews. */
export function IconTiles<Value>(props: IconTilesProps<Value>) {
  const { theme } = useUnistyles();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={props.accessibilityLabel}>
      {props.leadingChoice}
      <View style={styles.grid}>
        {props.choices.map(({ id, value, label, icon }) => {
          const selected = id === props.selectedId;
          return (
            <HappierPressable
              key={id}
              testID={`${props.testIDPrefix}-icon:${id}`}
              accessibilityRole="radio"
              checked={selected}
              accessibilityLabel={label}
              onPress={() => props.onChange(value)}
              style={({ hovered, pressed, focused }) => [
                styles.tile,
                selected ? styles.selected : (hovered || pressed) && styles.hovered,
                focusRingStyle({ focused, color: theme.colors.border.focus }),
              ]}
            >
              {icon}
            </HappierPressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s2,
  },
  tile: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selected: {
    backgroundColor: theme.colors.surface.selected,
    borderWidth: 1.5,
    borderColor: theme.colors.text.primary,
  },
  hovered: {
    backgroundColor: theme.colors.surface.selected,
  },
}));

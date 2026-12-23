import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconTiles } from '@/components/ui/forms/IconTiles';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SelectableRow } from '@/components/ui/lists/SelectableRow';

import { SESSION_SECTION_ICONS, sectionAndCrewIconLabel, type SectionAndCrewIconToken } from './sessionSectionIcons';

type CrewIconTilesProps = Readonly<{
  value?: SectionAndCrewIconToken | null;
  onChange: (choice: SectionAndCrewIconToken | null) => void;
  defaultMark: React.ReactNode;
  defaultLabel: string;
  accessibilityLabel: string;
  testIDPrefix: string;
}>;

/** Render in the Crew icon popover or sheet, with its roster option first. */
export function CrewIconTiles(props: CrewIconTilesProps) {
  const { theme } = useUnistyles();
  const defaultSelected = props.value == null;
  const color = theme.colors.text.secondary;
  return (
    <View style={styles.root}>
      <IconTiles<SectionAndCrewIconToken | null>
        choices={SESSION_SECTION_ICONS.map(({ token, name }) => ({
          id: token,
          value: token,
          label: sectionAndCrewIconLabel(token),
          icon: <Icon name={name} size={ICON_SIZE.sm} color={color} />,
        }))}
        leadingChoice={(
          <SelectableRow
            testID={`${props.testIDPrefix}-icon:default`}
            title={props.defaultLabel}
            left={props.defaultMark}
            selected={defaultSelected}
            accessibilityRole="radio"
            right={defaultSelected ? <Icon name="check" size={ICON_SIZE.sm} color={color} /> : null}
            onPress={() => props.onChange(null)}
            containerStyle={styles.defaultChoice}
          />
        )}
        selectedId={props.value ?? null}
        accessibilityLabel={props.accessibilityLabel}
        testIDPrefix={props.testIDPrefix}
        onChange={props.onChange}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { padding: theme.space.s8 },
  defaultChoice: { marginBottom: theme.space.s4 },
}));

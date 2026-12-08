import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Switch } from '@/components/ui/forms/Switch';
import { Text } from '@/components/ui/text/Text';

/**
 * One switch on a machine flow step (lab machine-pick-1204 o-2more "Start before Send"): its name, the sentence that
 * says what it does under it, the switch at the line's end. No row, divider or card around it.
 */
export function ManagedFlowSwitchLine(
  props: Readonly<{
    label: string;
    description: string;
    value: boolean;
    disabled: boolean;
    onChange: (value: boolean) => void;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.line}>
      <View style={styles.text}>
        <Text variant="label" style={{ color: theme.colors.text.primary }}>{props.label}</Text>
        <Text variant="meta" style={{ color: theme.colors.text.secondary }}>
          {props.description}
        </Text>
      </View>
      <Switch
        testID={props.testID}
        accessibilityLabel={props.label}
        value={props.value}
        onValueChange={props.onChange}
        disabled={props.disabled}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
  text: { flex: 1, minWidth: 0 },
}));

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CopyIconButton } from '@/components/ui/copy/CopyIconButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';

const READ_ONLY = () => {};

export type CopyValueFieldProps = Readonly<{
  /** What is handed over: a link, an address, a redirect URL. Shown whole in the mono face, selectable. */
  value: string;
  accessibilityLabel: string;
  /** The field's test id. */
  testID?: string;
  /** The copy button's test id (defaults to `${testID}:copy`). */
  copyTestID?: string;
  /** A mark before the value inside the field (a result's connected dot). */
  leading?: React.ReactNode;
  /** Where the platform can share text, the caller's share action beside Copy. */
  share?: Readonly<{ label: string; onPress: () => void; testID?: string }>;
}>;

/**
 * A value handed to the person to take elsewhere (a flow sheet's link, a guide's redirect URL): the field box owner,
 * read-only, so the value can be read and selected, with Copy, and Share where offered, inside the field at its end.
 * Copy keeps `CopyIconButton`'s own copied feedback.
 */
export const CopyValueField = React.memo(function CopyValueField(
  props: CopyValueFieldProps,
) {
  const { theme } = useUnistyles();
  const copyTestID =
    props.copyTestID ?? (props.testID ? `${props.testID}:copy` : undefined);
  return (
    <FieldTextInput
      value={props.value}
      onChangeText={READ_ONLY}
      editable={false}
      monospace
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      // The mark stands a word space before the value.
      leading={props.leading ? <View style={styles.leading}>{props.leading}</View> : undefined}
      trailing={
        <View style={styles.actions}>
          <CopyIconButton text={props.value} testID={copyTestID} />
          {props.share ? (
            <RoundButton
              testID={props.share.testID}
              size="small"
              display="secondary"
              leading={
                <Icon
                  name="arrow-up-right"
                  size={14}
                  color={theme.colors.text.primary}
                />
              }
              title={props.share.label}
              onPress={props.share.onPress}
            />
          ) : null}
        </View>
      }
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  leading: {
    marginRight: theme.space.s8,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
}));

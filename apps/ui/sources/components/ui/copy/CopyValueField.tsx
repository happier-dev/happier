import * as React from 'react';
import { View } from 'react-native';
import { HappierSkeletonBlock } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CopyIconButton } from '@/components/ui/copy/CopyIconButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

const READ_ONLY = () => {};
/** About a short address: long enough to read as a value, short enough for a phone. */
const PENDING_VALUE_WIDTH_PX = 180;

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
  /** The value is still being read: a quiet bar holds its place and Copy waits, so nothing moves when it lands. */
  pending?: boolean;
  /** Where the platform can share text, the caller's share action beside Copy. */
  share?: Readonly<{ label: string; onPress: () => void; testID?: string }>;
  /** The Account the value comes from, so Copy runs there; the active Home's otherwise. */
  scope?: ServerAccountScope;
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
  const actionGap = theme.space.s4;
  const reducedMotion = useReducedMotionPreference();
  const copyTestID =
    props.copyTestID ?? (props.testID ? `${props.testID}:copy` : undefined);
  const leading = props.pending ? (
    <HappierSkeletonBlock
      color={theme.colors.surface.skeleton}
      reducedMotion={reducedMotion}
      width={PENDING_VALUE_WIDTH_PX}
      height={theme.space.s10}
      radius={theme.space.s4}
    />
  ) : props.leading;
  return (
    <FieldTextInput
      value={props.pending ? '' : props.value}
      onChangeText={READ_ONLY}
      editable={false}
      monospace
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      // The mark stands a word space before the value.
      leading={leading ? <View style={styles.leading}>{leading}</View> : undefined}
      trailing={
        <View style={[styles.actions, { gap: actionGap }]}>
          <CopyIconButton text={props.value} testID={copyTestID} disabled={props.pending} scope={props.scope}
            interactiveTargetEdgesPx={props.share ? { trailing: actionGap / 2 } : undefined} />
          {props.share ? (
            <RoundButton
              testID={props.share.testID}
              size="small"
              display="secondary"
              hitReach={{ left: actionGap / 2 }}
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
  },
}));

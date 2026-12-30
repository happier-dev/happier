import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

/** The field of a value kept as a Saved Secret: its name, or the invitation to choose one. Pressing opens the picker. */
export function SavedSecretField(props: Readonly<{
  testID: string;
  secretName: string | null;
  attention?: boolean;
  /** What the secret is for, when no name stands beside the field. */
  label?: string;
  onPress: () => void;
}>) {
  const { theme } = useUnistyles();
  const value = props.secretName ?? t('capabilities.valueRows.chooseSecret');
  return (
    <HappierPressable
      testID={props.testID}
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.label ? `${props.label}, ${value}` : value}
      hasPopup="dialog"
    >
      {renderDropdownItemTriggerRightElement({
        detail: props.secretName,
        open: false,
        detailColor: theme.colors.text.primary,
        chevronColor: theme.colors.text.secondary,
        field: resolveFieldBoxColors(theme, props.attention ? 'invalid' : 'idle'),
        placeholder: t('capabilities.valueRows.chooseSecret'),
        placeholderColor: theme.colors.input.placeholder,
        leading: <Icon name="lock" size={14} color={theme.colors.text.secondary} />,
        fieldSpan: 'row',
      })}
    </HappierPressable>
  );
}

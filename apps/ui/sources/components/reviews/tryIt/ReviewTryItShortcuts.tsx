import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Icon } from '@/components/ui/icons/Icon';
import { KeyboardCommandHint, useKeyboardCommandHintLabel } from '@/components/ui/keyboard/KeyHint';
import { useHardwareKeyboard } from '@/components/ui/selectionList/useHardwareKeyboard';
import { Text } from '@/components/ui/text/Text';
import { useKeyboardCommand } from '@/keyboard/KeyboardShortcutProvider';
import { t } from '@/text';

/** Lab `kh`: the way to the App's list of keys, where the report has keys of its own. Its key stands there once single keys are on. */
export const ReviewTryItShortcuts = React.memo(function ReviewTryItShortcuts(props: Readonly<{ testID: string }>) {
  const { theme } = useUnistyles();
  const run = useKeyboardCommand();
  const keyed = useKeyboardCommandHintLabel('shortcutsHelp.open') !== null;
  if (!useHardwareKeyboard()) return null;
  return <HappierPressable testID={props.testID} accessibilityLabel={t('settingsKeyboard.generalGroupTitle')} onPress={() => { run('shortcutsHelp.open'); }}
    style={state => [styles.shortcuts, state.hovered || state.pressed ? styles.hovered : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
    {keyed ? <KeyboardCommandHint commandId="shortcutsHelp.open" /> : <Icon name="question" size={14} color={theme.colors.text.secondary} />}
    <Text variant="meta" style={styles.words}>{t('settingsKeyboard.generalGroupTitle')}</Text>
  </HappierPressable>;
});

const styles = StyleSheet.create(theme => ({
  shortcuts: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, paddingHorizontal: theme.space.s8, paddingVertical: theme.space.s4, borderRadius: theme.borderRadius.md },
  hovered: { backgroundColor: theme.colors.surface.hover },
  words: { color: theme.colors.text.secondary },
}));

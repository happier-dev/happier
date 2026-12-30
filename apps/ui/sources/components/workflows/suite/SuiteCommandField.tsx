import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { KeyHint } from '@/components/ui/keyboard/KeyHint';
import { t } from '@/text';

/**
 * A command typed in its own line: Enter, or leaving the field, takes it; Escape or an empty field leaves everything
 * as it was. `onDone` is told once; after a key its owner puts the focus where the field was opened from.
 */
export function SuiteCommandField(props: Readonly<{ initial: string; onDone: (command: string | null, byKey: boolean) => void; testID: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    const [text, setText] = React.useState(props.initial);
    const done = React.useRef(false);
    const finish = (command: string | null, byKey: boolean) => {
        if (done.current) return;
        done.current = true;
        props.onDone(command, byKey);
    };
    const take = (byKey: boolean) => finish(text.trim() === '' || text.trim() === props.initial ? null : text.trim(), byKey);
    return (
        <View style={styles.line}>
            <Icon name="terminal" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            <View style={styles.field}>
                <FieldTextInput testID={props.testID} accessibilityLabel={t('workflowSuites.start.addCommand')} value={text} onChangeText={setText} monospace autoFocus autoCapitalize="none"
                    returnKeyType="done" onSubmitEditing={() => take(true)} onBlur={() => take(false)} onKeyPress={event => { if (event.nativeEvent.key === 'Escape') finish(null, true); }} />
            </View>
            <KeyHint label="↵" />
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 36 },
    field: { flex: 1, minWidth: 0 },
}));

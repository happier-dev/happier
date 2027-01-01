import * as React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { resolveAgentInputPanelStyle } from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { PrimaryCircleIconButton } from '@/components/ui/buttons/PrimaryCircleIconButton';
import { MultiTextInput, type MultiTextInputHandle, type OnKeyPressCallback } from '@/components/ui/forms/MultiTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Typography } from '@/constants/Typography';
import { useSetting } from '@/sync/store/hooks';
import { t } from '@/text';

const MAX_HEIGHT_PX = 120;

/** One line that grows with its words, as a pill: the agent it goes to, what to say, and the way to send it. */
export const OneLineMessageBox = React.forwardRef<MultiTextInputHandle, Readonly<{
    value: string;
    onChangeText: (text: string) => void;
    placeholder: string;
    /** Left out where the words go to several. */
    agentId?: string | null;
    onSend: () => void;
    sending?: boolean;
    sendDisabled?: boolean;
    style?: StyleProp<ViewStyle>;
    testID: string;
}>>(function OneLineMessageBox(props, ref) {
    const { testID } = props;
    const { theme } = useUnistyles();
    const panel = React.useMemo(() => resolveAgentInputPanelStyle(theme), [theme]);
    const enterToSendWeb = useSetting('agentInputEnterToSend');
    const enterToSendNative = useSetting('agentInputEnterToSendNative');
    const ready = props.value.trim() !== '' && props.sending !== true && props.sendDisabled !== true;
    const onKeyPress: OnKeyPressCallback = (event) => {
        if (event.key !== 'Enter' || event.shiftKey || (Platform.OS === 'web' ? enterToSendWeb : enterToSendNative) !== true) return false;
        if (ready) props.onSend();
        return true;
    };
    return (
        <View testID={testID} style={[panel, styles.box, props.style]}>
            {props.agentId === undefined ? null : <View style={styles.mark}><AgentMarkGlyph agentId={props.agentId} size={ICON_SIZE.sm} /></View>}
            <View style={styles.words}>
                <MultiTextInput ref={ref} testID={`${testID}.input`} value={props.value} onChangeText={props.onChangeText} onKeyPress={onKeyPress} editable={props.sending !== true} maxHeight={MAX_HEIGHT_PX}
                    paddingTop={theme.space.s6} paddingBottom={theme.space.s6} paddingLeft={0} paddingRight={0} textStyle={styles.input as never} placeholder={props.placeholder} accessibilityLabel={props.placeholder} />
            </View>
            <PrimaryCircleIconButton testID={`${testID}.send`} active={ready} disabled={!ready} loading={props.sending} accessibilityLabel={t('common.send')} onPress={props.onSend}>
                <Icon name="arrow-up" size={ICON_SIZE.sm} color={ready ? theme.colors.button.primary.tint : theme.colors.text.secondary} />
            </PrimaryCircleIconButton>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    box: { flexDirection: 'row', alignItems: 'flex-end', gap: theme.space.s8, minHeight: 44, paddingVertical: theme.space.s6 - 1, paddingLeft: theme.space.s12, paddingRight: theme.space.s6, borderRadius: 22, borderWidth: 1, borderColor: theme.colors.border.subtle },
    mark: { height: 32, justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, minHeight: 32, justifyContent: 'center' },
    input: { ...Typography.variant('reading'), color: theme.colors.text.primary },
}));

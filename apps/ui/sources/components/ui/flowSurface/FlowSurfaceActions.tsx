import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useDeviceType } from '@/utils/platform/responsive';

import { FLOW_SURFACE_CONTENT_INSET } from './FlowSurfaceChrome';

export type FlowSurfaceAction = Readonly<{
    testID?: string;
    label: string;
    onPress: () => void | Promise<void>;
    disabled?: boolean;
    loading?: boolean;
    display?: 'default' | 'inverted';
}>;

export type FlowSurfaceActionsProps = Readonly<{
    primary: FlowSurfaceAction;
    secondary?: FlowSurfaceAction;
    /**
     * `card` (default) insets the actions into a flow card's content column. `column` is for a
     * host that already is that column, such as a signed-out step in the welcome workflow pane. `sheet` is a question's
     * sheet: its answers stand centred at one width, and across a phone's sheet (labs first-open connect, mcp-connect).
     */
    placement?: 'card' | 'column' | 'sheet';
}>;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        // The actions belong to the card's content column, not to its edges.
        paddingHorizontal: FLOW_SURFACE_CONTENT_INSET,
        paddingBottom: FLOW_SURFACE_CONTENT_INSET,
        gap: 12,
    },
    column: {
        width: '100%',
        gap: 12,
    },
    sheet: {
        width: '100%',
        alignSelf: 'center',
        gap: 4,
    },
    sheetWide: {
        maxWidth: 320,
    },
    // The quiet second answer under the question's one (labs first-open connect, mcp-connect `.sub`).
    sheetSecondaryText: {
        color: theme.colors.text.secondary,
    },
}));

export function FlowSurfaceActions(props: FlowSurfaceActionsProps) {
    const styles = stylesheet;
    // On the welcome pane's column the step's actions are the pane's actions: the same tier as
    // every other step's primary there, not the card's dialog-sized buttons.
    const size = props.placement === 'column' ? 'large' : props.placement === 'sheet' ? 'sheet' : 'normal';
    const phone = useDeviceType() === 'phone';
    // A secondary withdrawn while the flow works (Don't add while Adding…) leaves its room under the primary, so the
    // primary the person just pressed stays where it was; the room goes with the actions.
    const [secondaryRoom, setSecondaryRoom] = React.useState(0);
    const onSecondaryLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = Math.round(event.nativeEvent.layout.height);
        setSecondaryRoom(previous => (previous === height ? previous : height));
    }, []);

    return (
        <View style={props.placement === 'column' ? styles.column
            : props.placement === 'sheet' ? [styles.sheet, phone ? null : styles.sheetWide] : styles.container}>
            {/* The actions span their column, so a pending action keeps its words beside its activity. */}
            <RoundButton
                testID={props.primary.testID}
                title={props.primary.label}
                action={() => Promise.resolve(props.primary.onPress())}
                size={size}
                disabled={props.primary.disabled}
                loading={props.primary.loading}
                busyKeepsTitle
            />
            {props.secondary ? (
                <View onLayout={onSecondaryLayout}>
                    <RoundButton
                        testID={props.secondary.testID}
                        title={props.secondary.label}
                        action={() => Promise.resolve(props.secondary!.onPress())}
                        size={size}
                        display={props.secondary.display ?? 'inverted'}
                        textStyle={props.placement === 'sheet' && !props.secondary.display ? styles.sheetSecondaryText : undefined}
                        disabled={props.secondary.disabled}
                        loading={props.secondary.loading}
                        busyKeepsTitle
                    />
                </View>
            ) : secondaryRoom > 0 ? (
                <View testID="flow-surface-actions-secondary-room" pointerEvents="none" style={{ height: secondaryRoom }} />
            ) : null}
        </View>
    );
}

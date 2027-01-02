import * as React from 'react';
import { Platform } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { HappierPressable, useHappierMaterialColorResolver, type HappierFocusable } from '@happier-dev/plugin-ui/presentation';

const styles = StyleSheet.create((theme) => ({
    button: {
        width: 36,
        height: 36,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.input.background,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
}));

export function InputBrowseButton(props: Readonly<{
    onPress: () => void | Promise<void>;
    disabled?: boolean;
    testID?: string;
    accessibilityLabel?: string;
    iconName?: IconName;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const paintColor = useHappierMaterialColorResolver();
    const detachMouseGesture = React.useRef<(() => void) | null>(null);
    const setControl = React.useCallback((control: HappierFocusable | null) => {
        detachMouseGesture.current?.();
        detachMouseGesture.current = null;
        if (typeof HTMLElement === 'undefined' || !(control instanceof HTMLElement)) return;

        let pressBounds: DOMRect | null = null;
        const onPointerDown = (event: PointerEvent) => {
            if (event.pointerType !== 'mouse' || !event.isPrimary || event.button !== 0 || !control.setPointerCapture) return;
            // Keep the click on this button if the picker moves under a held mouse.
            try {
                control.setPointerCapture(event.pointerId);
            } catch (error) {
                // A synthetic pointer event may have no corresponding active pointer.
                if (error instanceof DOMException && error.name === 'NotFoundError') return;
                throw error;
            }
            pressBounds = control.getBoundingClientRect();
        };
        const onPointerMove = (event: PointerEvent) => {
            if (!pressBounds || event.pointerType !== 'mouse' || !control.hasPointerCapture(event.pointerId)) return;
            const { clientX, clientY } = event;
            const { left, right, top, bottom } = pressBounds;
            // Leaving the original hit area by moving the mouse still cancels a press.
            if (clientX < left || clientX >= right || clientY < top || clientY >= bottom) {
                control.releasePointerCapture(event.pointerId);
            }
        };
        control.addEventListener('pointerdown', onPointerDown);
        control.addEventListener('pointermove', onPointerMove);
        detachMouseGesture.current = () => {
            control.removeEventListener('pointerdown', onPointerDown);
            control.removeEventListener('pointermove', onPointerMove);
        };
    }, []);

    return (
        <HappierPressable
            testID={props.testID}
            accessibilityRole="button"
            accessibilityLabel={props.accessibilityLabel}
            disabled={props.disabled === true}
            controlRef={Platform.OS === 'web' ? setControl : undefined}
            onPress={() => {
                void props.onPress();
            }}
            style={({ pressed }) => [
                styles.button,
                { backgroundColor: paintColor(theme.colors.input.background) },
                { opacity: props.disabled ? 0.45 : pressed ? motionTokens.press.opacitySubtle : 1 },
            ]}
        >
            <Icon
                name={props.iconName ?? 'folder-open'}
                size={16}
                color={theme.colors.text.secondary}
            />
        </HappierPressable>
    );
}

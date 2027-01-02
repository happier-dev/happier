import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';

/** The small window a step or a plus opens beside it, and from below on a phone. */
export function PlanSharedStepPopover(props: Readonly<{
    title: string;
    testID: string;
    anchorRef: React.RefObject<View | null>;
    onClose: () => void;
    children: (sheet: boolean) => React.ReactNode;
}>) {
    return (
        <Popover open anchorRef={props.anchorRef} boundaryRef={null} placement="auto-vertical" gap={6} edgePadding={{ horizontal: 8, vertical: 8 }}
            phonePresentation="sheet" accessibilityLabel={props.title} portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'start' }}
            maxWidthCap={WIDTH_PX} maxHeightCap={620} autoFocusOnOpen onRequestClose={props.onClose}>
            {({ maxHeight, presentation }) => {
                const sheet = presentation === 'sheet';
                return (
                    <FloatingOverlay maxHeight={maxHeight} edgeFades={{ top: true, bottom: true }} surfaceChrome="theme" keyboardShouldPersistTaps="always"
                        containerStyle={sheet ? undefined : styles.window}>
                        <View testID={props.testID} style={[styles.body, sheet ? styles.sheetBody : null]}>{props.children(sheet)}</View>
                    </FloatingOverlay>
                );
            }}
        </Popover>
    );
}

const WIDTH_PX = 302;
const styles = StyleSheet.create(theme => ({
    window: { width: WIDTH_PX },
    body: { paddingHorizontal: theme.space.s12, paddingTop: theme.space.s12, paddingBottom: theme.space.s8 },
    sheetBody: { paddingHorizontal: theme.space.s16, paddingTop: theme.space.s4, paddingBottom: theme.space.s12 },
}));

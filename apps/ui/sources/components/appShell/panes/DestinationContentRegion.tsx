import * as React from 'react';
import { Platform, View } from 'react-native';
import { HappierPageBarFrameProvider } from '@happier-dev/plugin-ui/presentation';
import { PopoverPaneProvider } from '@/components/ui/popover/PopoverBoundary';
import { usePaneRegionFocusBoundary } from './paneRegion';
import { t } from '@/text';

/** Pages without a pane host still have main content; a specialized pane owns entry when present. */
export function DestinationContentRegion(props: Readonly<{ children: React.ReactNode }>) {
    const boundary = usePaneRegionFocusBoundary('main', true, undefined, 'control', true);
    const paneRef = React.useRef<View | null>(null);
    const focusRef = boundary.ref;
    const attach = React.useCallback((node: View | null) => {
        paneRef.current = node;
        focusRef(node);
    }, [focusRef]);
    return <View {...boundary} ref={attach} style={{ flex: 1, minHeight: 0 }}
        {...(Platform.OS === 'web' ? { role: 'region' as const, tabIndex: -1, accessibilityLabel: t('settingsKeyboard.paneRegions.main') } : {})}>
        {/* The page is the frame its plugin list bars float over when no pane is nearer. */}
        <PopoverPaneProvider paneRef={paneRef}><HappierPageBarFrameProvider>{props.children}</HappierPageBarFrameProvider></PopoverPaneProvider>
    </View>;
}

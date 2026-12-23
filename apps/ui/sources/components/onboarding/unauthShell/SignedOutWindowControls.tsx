import * as React from 'react';
import { View } from 'react-native';

import { DesktopShellWindowControlsHost } from '@/components/navigation/shell/desktopChrome/DesktopShellWindowControlsHost';
import { useResolvedDesktopWindowControls } from '@/components/navigation/shell/desktopChrome/useResolvedDesktopWindowControls';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';

/** The desktop window's own buttons, in the top-left corner over a signed-out page and never in its centred column. */
export function SignedOutWindowControls() {
    const chromeSafeArea = useChromeSafeAreaInsets();
    const controls = useResolvedDesktopWindowControls({ variant: 'expanded' });
    return (
        <View
            testID="desktop-unauth-shell-chrome"
            pointerEvents="box-none"
            style={{ position: 'absolute', top: chromeSafeArea.top + 12, left: chromeSafeArea.left + 16, zIndex: 10 }}
        >
            <DesktopShellWindowControlsHost>{controls}</DesktopShellWindowControlsHost>
        </View>
    );
}

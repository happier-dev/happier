import { useHeaderHeight } from '@/utils/platform/responsive';
import type { EmbeddedComposerKeyboardLayout } from '@/components/sessions/shell/embedded/embeddedSessionPresentation';
import { ComposerKeyboardScaffold } from '@/components/sessions/keyboardAvoidance';
import { useSessionCockpitComposerBottomChromeHeight } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useAppShellBottomInset, useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useKeyboardDismissOnTap } from './useKeyboardDismissOnTap';
import { useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';

interface AgentContentViewProps {
    input?: React.ReactNode | null;
    content?: React.ReactNode | null;
    placeholder?: React.ReactNode | null;
    corner?: React.ReactNode;
    /** Space kept under the composer (a Session's bottom gap), painted with the content's own surface. */
    bottomInsetPx?: number;
    composerKeyboardLayout?: EmbeddedComposerKeyboardLayout;
}

export const AgentContentView: React.FC<AgentContentViewProps> = React.memo(({ input, content, placeholder, corner, bottomInsetPx = 0, composerKeyboardLayout }) => {
    const safeArea = useChromeSafeAreaInsets();
    const headerHeight = useHeaderHeight();
    const bottomChromeHeight = useSessionCockpitComposerBottomChromeHeight();
    const shellBottomInset = useAppShellBottomInset();
    const keyboardDismissOnTapHandlers = useKeyboardDismissOnTap();
    const { theme } = useUnistyles();
    const materialColor = useHappierMaterialColorResolver();

    // Reserve the floating bar's height *inside the session screen* (not the global
    // chrome host) so the composer/transcript sit above the overlay bar AND this
    // reserved area slides away with the session on dismiss — the window canvas
    // behind the bar is never exposed as a lingering bottom band. `bottomChromeHeight`
    // is 0 when the bar is hidden (e.g. keyboard open), collapsing the reservation
    // so the scaffold geometry is identical to having no bar.
    return (
        <View style={{ flex: 1, minHeight: 0, paddingBottom: bottomChromeHeight + bottomInsetPx, backgroundColor: materialColor(theme.colors.surface.base, 'transparent') }}>
        <ComposerKeyboardScaffold
            {...composerKeyboardLayout}
            testID="agent-content-keyboard-host"
            mode="session"
            contentTestID="agent-content-scroll-region"
            composerTestID="agent-content-input-footer"
            layoutBottomInset={shellBottomInset + bottomChromeHeight}
            safeAreaBottom={safeArea.bottom}
            headerHeight={headerHeight}
            contentProps={keyboardDismissOnTapHandlers}
            composer={input}
        >
            {content ? (
                <View
                    testID="agent-content-layer"
                    style={{
                        bottom: 0,
                        left: 0,
                        minWidth: 0,
                        overflow: 'hidden',
                        position: 'absolute',
                        right: 0,
                        top: 0,
                    }}
                >
                    {content}
                </View>
            ) : null}
            {placeholder ? (
                <ScrollView
                    testID="agent-content-placeholder-layer"
                    style={{
                        bottom: 0,
                        left: 0,
                        minWidth: 0,
                        position: 'absolute',
                        right: 0,
                        top: 0,
                    }}
                    contentContainerStyle={{
                        alignItems: 'center',
                        flexGrow: 1,
                        justifyContent: 'center',
                        paddingTop: safeArea.top + headerHeight,
                    }}
                    keyboardShouldPersistTaps="handled"
                    alwaysBounceVertical={false}
                >
                    {placeholder}
                </ScrollView>
            ) : null}
            {corner}
        </ComposerKeyboardScaffold>
        </View>
    );
});

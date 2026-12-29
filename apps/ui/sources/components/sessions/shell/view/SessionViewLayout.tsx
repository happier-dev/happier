import { resolveThemeColor } from '@/theme/parseThemeColor';
import * as React from 'react';
import { Platform, View, type LayoutChangeEvent, useWindowDimensions } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import type { EmbeddedComposerKeyboardLayout } from '@/components/sessions/shell/embedded/embeddedSessionPresentation';
import { AgentContentView } from '@/components/sessions/transcript/AgentContentView';
import { useFullScreenLandscapeKeyboard } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';
import { usePaneMainBodyPresentation } from '@/components/ui/panels/paneMainComposerAnchor';
import { useSessionViewContentBottomSpacing } from './useSessionViewContentBottomSpacing';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

export type SessionViewLayoutProps = Readonly<{
    content: React.ReactNode;
    input: React.ReactNode;
    placeholder: React.ReactNode;
    isLandscape: boolean;
    deviceType: string;
    onBackPress: () => void;
    chatBottomSpacing?: 'default' | 'none';
    composerKeyboardLayout?: EmbeddedComposerKeyboardLayout;
    /** Viewer-local Session Companion placement. It reserves width as a flex sibling. */
    companion?: React.ReactNode;
    /**
     * The logical side the viewer chose for that rail.
     *
     * It is applied by reversing this one row rather than by an `order` style,
     * because Yoga has no `order`: a CSS-only reorder works on web and desktop
     * and silently does nothing on iOS and Android, which would leave "Move to
     * the left side" as a control with no observable effect on a tablet.
     */
    companionEdge?: 'leading' | 'trailing';
    /** Floats in the transcript column's bottom-right corner, over the transcript (the Star Ask). */
    corner?: React.ReactNode;
}>;

function SessionLandscapeBackButton({ onPress }: Readonly<{ onPress: () => void }>) {
    const fullScreenLandscapeKeyboard = useFullScreenLandscapeKeyboard();
    const { hiddenProps } = usePaneMainBodyPresentation();
    const { theme } = useUnistyles();
    const safeArea = useChromeSafeAreaInsets();
    if (fullScreenLandscapeKeyboard) return null;

    // The host View carries the pane owner's pointer, focus and accessibility hiding.
    return (
        <View {...hiddenProps} style={{ position: 'absolute', top: safeArea.top + 8, left: 16, zIndex: 1000 }}>
            <HappierPressable
                onPress={onPress}
                testID="session-view-landscape-back-button"
                accessibilityLabel={t('common.back')}
                accessibilityRole="button"
                style={{
                    width: 44,
                    height: 44,
                    borderRadius: 22,
                    backgroundColor: resolveThemeColor(theme.colors.chrome.header.background).alpha(0.9).rgb().string(),
                    alignItems: 'center',
                    justifyContent: 'center',
                    ...shadowLevelStyle(theme.colors.shadowLevels[4]),
                }}
            >
                <Icon
                    name={Platform.OS === 'ios' ? 'caret-left' : 'arrow-left'}
                    size={24}
                    color={theme.colors.text.primary}
                />
            </HappierPressable>
        </View>
    );
}

export function SessionViewLayout(props: SessionViewLayoutProps) {
    const { width: windowWidth } = useWindowDimensions();
    const [measuredContentWidth, setMeasuredContentWidth] = React.useState<number | null>(null);
    const showBackButton = props.isLandscape && props.deviceType === 'phone';
    const handleContentLayout = React.useCallback((event: LayoutChangeEvent) => {
        const nextWidth = Math.trunc(event.nativeEvent.layout.width);
        if (!Number.isFinite(nextWidth) || nextWidth <= 0) return;
        setMeasuredContentWidth((currentWidth) => (
            currentWidth === nextWidth ? currentWidth : nextWidth
        ));
    }, []);
    const contentPaddingBottom = useSessionViewContentBottomSpacing(measuredContentWidth ?? windowWidth, props.chatBottomSpacing ?? 'default');

    return (
        <>
            <View
                style={{
                    flex: 1,
                    minHeight: 0,
                    minWidth: 0,
                    flexDirection: props.companionEdge === 'leading' ? 'row-reverse' : 'row',
                }}
            >
                <View
                    onLayout={handleContentLayout}
                    style={{ flexBasis: 0, flexGrow: 1, minHeight: 0, minWidth: 0 }}
                >
                    {/* The gap under the composer is the content's own painted space, so the content's surface
                        runs to the pane's bottom (owner 11-08: no differently coloured band under the composer). */}
                    <AgentContentView
                        content={props.content}
                        input={props.input}
                        placeholder={props.placeholder}
                        corner={showBackButton ? (
                            <>
                                {props.corner}
                                <SessionLandscapeBackButton onPress={props.onBackPress} />
                            </>
                        ) : props.corner}
                        bottomInsetPx={contentPaddingBottom}
                        composerKeyboardLayout={props.composerKeyboardLayout}
                    />
                </View>
                {props.companion}
            </View>

        </>
    );
}

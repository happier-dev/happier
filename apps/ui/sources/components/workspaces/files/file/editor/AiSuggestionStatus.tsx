import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useIsMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { t } from '@/text';

export type AiSuggestionFooterState = 'off' | 'signed_out' | 'rate_limited' | 'model_unavailable' | null;

/**
 * The footer's one reason, from the inline-suggestion operation's state (null: healthy, say nothing). An
 * operation that is merely not taking requests yet (the editor waiting for the person after a layout change)
 * reads "off" too, so the setting decides whether "AI suggestions off" is true.
 */
export function resolveAiSuggestionFooterState(
    snapshot: Readonly<{ status: 'off' | 'idle' | 'requesting' | 'ready' | 'unavailable'; reason?: string }>,
    settings: Readonly<{ enabled: boolean }>,
): AiSuggestionFooterState {
    if (snapshot.reason === 'excluded' || snapshot.reason === 'language_disabled') return 'off';
    if (snapshot.status === 'off') return settings.enabled ? null : 'off';
    if (snapshot.status !== 'unavailable' || snapshot.reason === 'transport_failed') return null;
    if (snapshot.reason === 'signed_out' || snapshot.reason === 'account_unavailable') return 'signed_out';
    return snapshot.reason === 'rate_limited' ? 'rate_limited' : 'model_unavailable';
}

/** The controller supplies the reason; this quiet footer action opens its existing settings owner. */
export function AiSuggestionStatus(props: Readonly<{ state: AiSuggestionFooterState; onOpenSettings: () => void }>) {
    const compact = useIsMobileLayoutWidth();
    const label = props.state === 'off' ? t('files.editing.aiSuggestions.off')
        : props.state === 'signed_out' ? t('files.editing.aiSuggestions.signedOut')
            : props.state === 'rate_limited' ? t('files.editing.aiSuggestions.rateLimited')
                : props.state === 'model_unavailable' ? t('files.editing.aiSuggestions.modelUnavailable') : null;
    // The footer sits on the page's own edge-to-edge column, so it takes the page inset the File page's other lines keep.
    if (!label) return null;
    const action = <TextLinkButton testID="file-editor-ai-status" label={label} size="meta" tone="quiet" onPress={props.onOpenSettings} />;
    if (Platform.OS === 'web' && !compact) {
        return <PagePinnedBar appearance="embedded" style={styles.footer}>{action}</PagePinnedBar>;
    }
    return <View style={[styles.footer, styles.phoneFooter]}>{action}</View>;
}

const styles = StyleSheet.create((theme) => ({
    footer: { alignItems: 'flex-start', paddingHorizontal: theme.space.s16 },
    // At the head of the phone's key row, under that row's hairline.
    phoneFooter: { paddingTop: theme.space.s8 },
}));

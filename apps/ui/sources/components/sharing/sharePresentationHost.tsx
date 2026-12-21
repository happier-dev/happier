import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ITEM_CHEVRON_SIZE } from '@/components/ui/lists/itemDensityMetrics';
import { useResolvedItemDensity } from '@/components/ui/lists/useResolvedItemDensity';
import { t } from '@/text';
import type { ShareGrantRowPresentation } from '@happier-dev/plugin-ui/components';
import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { HappierShareChoiceProps, HappierShareHost, HappierShareLinkProps, HappierShareTextProps, HappierShareSheetButtonProps } from '@happier-dev/plugin-ui/presentation';
import { Text } from '@/components/ui/text/Text';
import { useItemSubtitleTextStyle } from '@/components/ui/lists/ItemSubtitleText';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';

const styles = StyleSheet.create(theme => ({
    primary: { color: theme.colors.text.primary },
    secondary: { color: theme.colors.text.secondary },
    selected: { color: theme.colors.text.link },
    strong: { color: theme.colors.text.primary, fontWeight: '600' },
    destructive: { color: theme.colors.state.danger.textForeground },
    buttonSecondary: { backgroundColor: theme.colors.button.secondary.background },
}));

function ShareText({ tone = 'primary', variant, ...props }: HappierShareTextProps) {
    // Inside a row's description the words take that line's own size; everywhere else this is null.
    const rowLine = useItemSubtitleTextStyle();
    return <Text {...props} variant={variant ?? 'label'} emphasis="regular" style={[rowLine, styles[tone]]} />;
}

/** A grant's levels on the app's one segmented value control, with its sliding thumb. */
function ShareLevelChoice(props: HappierShareChoiceProps) {
    const selected = props.choices.find(choice => choice.selected)?.id ?? '';
    return <SegmentedTabBar role="radiogroup" segmentSizing="content" accessibilityLabel={props.accessibilityLabel}
        disabled={props.disabled} activeTabId={selected}
        tabs={props.choices.map(choice => ({ id: choice.id, label: choice.label, disabled: choice.disabled, testID: choice.testID }))}
        onSelectTab={id => { const choice = props.choices.find(entry => entry.id === id); if (choice && !choice.selected) void choice.onPress(); }} />;
}

/** An action that ends a row's sentence, in the app's one text-link treatment. */
function ShareLink(props: HappierShareLinkProps) {
    return <TextLinkButton {...props} />;
}

/** Theme/typography only; sharing authority and interaction state stay in the app controllers. */
export function useSharePresentationHost(): HappierShareHost {
    const { theme } = useUnistyles();
    return { Text: ShareText, Choice: ShareLevelChoice, Link: ShareLink, focusColor: theme.colors.border.focus, borderColor: theme.colors.border.subtle,
        noteColor: theme.colors.surface.elevated };
}

export function ShareSheetButton({ label, emphasis, leading, style, ...props }: HappierShareSheetButtonProps & Readonly<{ loading?: boolean }>) {
    return <RoundButton {...props} title={label} size="small" display={emphasis === 'secondary' ? 'secondary' : undefined}
        leading={leading} style={emphasis === 'secondary' ? [styles.buttonSecondary, style] : style} titleNumberOfLines="complete" />;
}

export function useShareGrantRowPresentation(): ShareGrantRowPresentation {
    const host = useSharePresentationHost();
    const { theme } = useUnistyles();
    const density = useResolvedItemDensity();
    return { host, accessLevel: t('shareSheet.accessLevel'), remove: t('shareSheet.remove'),
        confirmRemove: t('shareSheet.confirmRemove'), cancel: t('common.cancel'), retry: t('common.retry'),
        accessibleControl: (name, value) => t('shareSheet.accessibleControl', { name, control: t('shareSheet.accessLevel'), value }),
        lock: testID => <Icon name="lock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} testID={testID} />,
        caret: () => <Icon name="caret-down" size={ITEM_CHEVRON_SIZE[density]} color={theme.colors.text.secondary} /> };
}

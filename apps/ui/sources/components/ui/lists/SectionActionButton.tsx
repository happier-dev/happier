import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HappierPageRowFieldLayoutContext } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';

/**
 * A section's trailing action (`ItemGroup` `action`): a quiet text button with a glyph, such as
 * "+ Add member", "Refresh" or "Invite". It never competes with the page's one primary action.
 * An action that goes somewhere else ("Browse all") is a `destination`: its title is followed by the
 * same onward caret a destination row draws, instead of a leading glyph. A text-only action ("Edit", "Move…")
 * draws no glyph slot, so its label starts on the section's text edge when it wraps beneath the description.
 */
export const SectionActionButton = React.memo(function SectionActionButton(props: Readonly<{
    testID?: string;
    shortcutCommandId?: React.ComponentProps<typeof RoundButton>['shortcutCommandId'];
    title: string;
    /** Receives the press event, so a caller can return focus to this control. */
    onPress: (event?: unknown) => void;
    disabled?: boolean;
    loading?: boolean;
    accessibilityLabel?: string;
    accessibilityHint?: string;
    /** For an action that opens something in place (a picker under the section): whether it is open. */
    expanded?: boolean;
    /** The press target's box (a header action keeps the platform's minimum target around its quiet pill). */
    style?: React.ComponentProps<typeof RoundButton>['style'];
} & (
    | Readonly<{ icon: IconName; destination?: never }>
    | Readonly<{ icon?: never; destination: true }>
    | Readonly<{ icon?: never; destination?: never }>
)>) {
    const { theme } = useUnistyles();
    // Dropped beneath its row's label on a narrow page, the action keeps its own width on the label's edge rather than
    // stretching into a centred full-width button (UI-FIDELITY-R2 N3); beside the label nothing changes.
    const stacked = React.useContext(HappierPageRowFieldLayoutContext)?.stacked === true;
    return (
        <RoundButton
            testID={props.testID}
            shortcutCommandId={props.shortcutCommandId}
            size="small"
            display="inverted"
            title={props.title}
            accessibilityLabel={props.accessibilityLabel}
            accessibilityHint={props.accessibilityHint}
            {...(props.destination
                ? { trailing: <Icon name="caret-right" size={14} color={theme.colors.text.secondary} /> }
                : props.icon ? { leading: <Icon name={props.icon} size={14} color={theme.colors.text.secondary} /> } : {})}
            textStyle={{ color: theme.colors.text.secondary }}
            disabled={props.disabled}
            loading={props.loading}
            expanded={props.expanded}
            style={stacked ? [STACKED_IN_ROW, props.style] : props.style}
            onPress={props.onPress}
        />
    );
});

const STACKED_IN_ROW = { alignSelf: 'flex-start' } as const;

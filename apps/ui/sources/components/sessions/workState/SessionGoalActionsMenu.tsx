import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActionListMenu, ActionListSection, type ActionListItem } from '@/components/ui/lists/ActionListSection';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { t } from '@/text';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

/**
 * Goal lifecycle actions (Pause/Resume, Complete, Clear) folded into a single `⋯` overflow menu so
 * the goal header cannot wrap unpredictably on narrow widths (U-5). Edit stays inline at the call
 * site — only the secondary/destructive lifecycle actions live here. Menu items keep the canonical
 * `session-goal-*-button` testIDs and fire their handlers synchronously (the menu closes first), so
 * both the UI contract and the popover behavior tests target the same ids.
 *
 * Built on the app's canonical menu primitives (`Popover` + `ActionListSection`), mirroring the
 * changed-files-row `⋯` pattern, rather than a bespoke surface. Ported from remote-dev by intent.
 */

// The held look shared by every Goal action that cannot be pressed while a request is in flight.
export const BUSY_DIM_OPACITY = 0.42;

export type SessionGoalMenuAction = Readonly<{
    id: string;
    testID: string;
    label: string;
    /** What the action leaves alone, where its word doesn't say it. */
    subtitle?: string;
    icon: IconName;
    destructive?: boolean;
    onPress: () => void;
}>;

export function SessionGoalActionsMenu(props: Readonly<{
    actions: readonly SessionGoalMenuAction[];
    disabled?: boolean;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<View>(null);

    if (props.actions.length === 0) return null;

    const items: ActionListItem[] = props.actions.map((action) => ({
        id: action.id,
        testID: action.testID,
        label: action.label,
        ...(action.subtitle ? { subtitle: action.subtitle } : {}),
        icon: (
            <Icon
                name={action.icon}
                size={16}
                color={action.destructive ? theme.colors.state.danger.foreground : theme.colors.button.secondary.tint}
            />
        ),
        onPress: () => {
            setOpen(false);
            action.onPress();
        },
    }));

    return (
        <View ref={anchorRef}>
            <HappierPressable
                testID="session-goal-actions-overflow"
                accessibilityRole="button"
                accessibilityLabel={t('common.moreActions')}
                accessibilityHint={t('common.moreActionsHint')}
                {...(Platform.OS === 'web' ? { hasPopup: 'menu' as const, expanded: open } : {})}
                disabled={props.disabled}
                onPress={() => setOpen((current) => !current)}
                style={[styles.trigger, props.disabled ? { opacity: BUSY_DIM_OPACITY } : null]}
            >
                <Icon name="dots-three" size={20} color={theme.colors.text.secondary} />
            </HappierPressable>
            <Popover
                open={open}
                autoFocusOnOpen={Platform.OS === 'web'}
                anchorRef={anchorRef}
                placement="left"
                gap={8}
                maxWidthCap={260}
                maxHeightCap={280}
                edgePadding={{ vertical: 8, horizontal: 8 }}
                portal={{
                    web: true,
                    native: true,
                    matchAnchorWidth: false,
                    anchorAlignVertical: 'center',
                }}
                onRequestClose={() => setOpen(false)}
                backdrop={{ effect: 'blur', closeOnPan: true }}
            >
                {({ maxHeight }: { maxHeight: number }) => (
                    <FloatingOverlay
                        maxHeight={maxHeight}
                        keyboardShouldPersistTaps="always"
                        edgeFades={Platform.OS === 'web' ? undefined : { top: true, bottom: true, size: 24 }}
                    >
                        <ActionListMenu label={t('common.moreActions')}>
                            <ActionListSection actions={items} />
                        </ActionListMenu>
                    </FloatingOverlay>
                )}
            </Popover>
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    trigger: {
        minHeight: 34,
        minWidth: 34,
        alignItems: 'center',
        justifyContent: 'center',
    },
}));

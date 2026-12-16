import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_COLLECTION_LIST_METRICS, HappierPressable, useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';

import {
    ConnectionStatusControl,
    type ConnectionStatusTriggerState,
} from '@/components/navigation/ConnectionStatusControl';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { DeferredAnchoredTooltip } from '@/components/ui/overlays/DeferredAnchoredTooltip';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { formatAccountDisplayName, resolveViewerAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { getAvatarUrl } from '@/sync/domains/profiles/profile';
import { useProfile } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { WorkspaceLocalChromeContext } from '@/components/appShell/workspace/WorkspaceRouteHostingContext';

import { APP_RAIL_AVATAR_SIZE_PX, APP_RAIL_ITEM_EDGES_PX, APP_RAIL_ITEM_SIZE_PX } from './appRailMetrics';
import { useAppRailPopoverSide } from './appRailPopoverSide';

const ACCOUNT_IDENTITY_PROFILE_KEYS = ['id', 'name', 'username', 'avatar', 'linkedProviders'] as const;

type AccountIdentity =
    | Readonly<{ kind: 'signedIn'; name: string; profileId: string; imageUrl: string | null; thumbhash?: string }>
    | Readonly<{ kind: 'notLinked'; title: string }>;

/**
 * Who is here, at the foot of the rail: the person's avatar with their Home's state as a dot. It is the
 * trigger of the one Home/account popover (`ConnectionStatusControl`, owned by the Homes program),
 * which opens beside the rail. Only when there is no person to show and this device holds no sign-in
 * to the Home's own sign-in service (`state.accountService`, the popover's owner) does the mark stand
 * for "Link to {service}" instead.
 */
export const AppRailAccount = React.memo(function AppRailAccount(props: Readonly<{
    renderTrigger?: (state: ConnectionStatusTriggerState) => React.ReactNode;
    /** The person's name beside the avatar: the column's foot names who is here (design lab `shell-top-1212`). */
    showName?: boolean;
}>) {
    const showName = props.showName === true;
    const renderTrigger = React.useCallback(
        (state: ConnectionStatusTriggerState) => <AppRailAccountTrigger state={state} showName={showName} />,
        [showName],
    );
    const side = useAppRailPopoverSide();

    return (
        <ConnectionStatusControl variant="sidebar" popoverPlacement={side} renderTrigger={props.renderTrigger ?? renderTrigger} />
    );
});

function resolveAccountIdentity(
    profile: ReturnType<typeof useProfile>,
    accountService: ConnectionStatusTriggerState['accountService'],
): AccountIdentity {
    const displayName = formatAccountDisplayName(profile);
    if (!displayName && accountService.kind === 'service' && accountService.signedIn === false) {
        return {
            kind: 'notLinked',
            title: accountService.serviceName
                ? t('sidebarFooter.linkToService', { service: accountService.serviceName })
                : t('sidebarFooter.addHomeOrSignIn'),
        };
    }
    // Signed in, the Home's own service, no service, or not read yet: the person stays.
    return {
        kind: 'signedIn',
        name: resolveViewerAccountDisplayName(displayName),
        profileId: profile.id,
        imageUrl: getAvatarUrl(profile),
        thumbhash: profile.avatar?.thumbhash,
    };
}

const AppRailAccountTrigger = React.memo(function AppRailAccountTrigger(props: Readonly<{
    state: ConnectionStatusTriggerState;
    showName?: boolean;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const side = useAppRailPopoverSide();
    const materialColor = useHappierMaterialColorResolver();
    const { state } = props;
    const selectAccountIdentity = React.useCallback(
        (profile: ReturnType<typeof useProfile>) => resolveAccountIdentity(profile, state.accountService),
        [state.accountService],
    );
    const liveIdentity = useProfile(selectAccountIdentity, ACCOUNT_IDENTITY_PROFILE_KEYS);
    const localChrome = React.useContext(WorkspaceLocalChromeContext);
    const identity: AccountIdentity = localChrome ? {
        kind: 'signedIn', name: t('settings.account'), profileId: localChrome.profileId,
        imageUrl: null, thumbhash: localChrome.avatarThumbhash,
    } : liveIdentity;
    const anchorRef = React.useRef<View>(null);
    const [hovered, setHovered] = React.useState(false);
    const [focused, setFocused] = React.useState(false);
    const title = identity.kind === 'signedIn' ? identity.name : identity.title;
    const tooltip = `${title} · ${state.homeLabel}`;
    return (
        <View
            ref={anchorRef}
            collapsable={false}
            {...(Platform.OS === 'web' ? { onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) } : null)}
        >
            <HappierPressable
                testID={identity.kind === 'signedIn' ? 'app-rail-account' : 'app-rail-account-link-entry'}
                accessibilityLabel={`${title}, ${state.accessibilityLabel}`}
                expanded={state.open}
                hasPopup="dialog"
                // The avatar fills its rail slot's width; above and below it the hit area takes half the slot's free space.
                hitReach={{ top: APP_RAIL_ITEM_EDGES_PX.top, bottom: APP_RAIL_ITEM_EDGES_PX.bottom }}
                disabled={localChrome !== null}
                onPress={state.activate}
                onFocusChange={setFocused}
                style={(pressState) => [
                    styles.trigger,
                    props.showName && identity.kind === 'signedIn' ? styles.triggerNamed : null,
                    pressState.hovered || state.open ? styles.triggerActive : null,
                    pressState.pressed ? [styles.triggerPressed, { backgroundColor: materialColor(theme.colors.surface.pressed, theme.colors.surface.pressedOverlay) }] : null,
                    focusRingStyle({ focused: pressState.focused, color: theme.colors.border.focus }),
                ]}
            >
                {identity.kind === 'signedIn' ? (
                    <Avatar
                        id={identity.profileId}
                        size={APP_RAIL_AVATAR_SIZE_PX}
                        imageUrl={identity.imageUrl}
                        thumbhash={identity.thumbhash}
                    />
                ) : (
                    <Icon name="user-circle" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />
                )}
                {props.showName && identity.kind === 'signedIn' ? (
                    <Text variant="body" emphasis="medium" numberOfLines={1} style={styles.name}>{identity.name}</Text>
                ) : null}
                {/* The Home's state on the avatar's corner; a Home that needs the person shows a warning mark. */}
                <View style={[styles.status, props.showName && identity.kind === 'signedIn' ? styles.statusNamed : null, { backgroundColor: materialColor(theme.colors.background.canvas, 'transparent') }]}>
                    {state.needsAttention ? (
                        <Icon name="warning" size={10} color={state.statusColor} />
                    ) : (
                        <StatusDot color={state.statusColor} isPulsing={state.connecting} size={8} />
                    )}
                </View>
            </HappierPressable>
            {Platform.OS === 'web' && (hovered || focused) && !state.open ? (
                <DeferredAnchoredTooltip hovered={hovered} focused={focused}
                    activationKey={`${hovered}`}
                    anchorRef={anchorRef}
                    placement={side}
                    label={tooltip}
                    testID="app-rail-account-tooltip"
                />
            ) : null}
        </View>
    );
});

// Named, in the column's foot, the avatar stands one gutter inside the trigger's fill and the name a row gap after it,
// so with the foot on the rows' gutter the avatar and name sit where lab `shell-top-1212` draws them.
const NAMED_AVATAR_INSET_PX = HAPPIER_COLLECTION_LIST_METRICS.rowInset;

const stylesheet = StyleSheet.create((theme) => ({
    trigger: {
        width: APP_RAIL_ITEM_SIZE_PX,
        height: APP_RAIL_ITEM_SIZE_PX,
        borderRadius: APP_RAIL_ITEM_SIZE_PX / 2,
        alignItems: 'center',
        justifyContent: 'center',
    },
    // With the person's name the trigger widens past the avatar's circle and keeps the circle's radius.
    triggerNamed: {
        width: undefined,
        minWidth: APP_RAIL_ITEM_SIZE_PX,
        flexDirection: 'row',
        gap: theme.space.s8,
        paddingLeft: NAMED_AVATAR_INSET_PX,
        paddingRight: theme.space.s12,
    },
    name: {
        flexShrink: 1,
        minWidth: 0,
        color: theme.colors.text.primary,
    },
    triggerActive: {
        backgroundColor: theme.colors.surface.selected,
    },
    triggerPressed: {
        backgroundColor: theme.colors.surface.pressed,
    },
    // The dot stays on the avatar's corner, not the trigger's.
    statusNamed: {
        right: undefined,
        left: NAMED_AVATAR_INSET_PX + APP_RAIL_AVATAR_SIZE_PX - 9,
    },
    status: {
        position: 'absolute',
        right: 3,
        bottom: 3,
        padding: 1.5,
        borderRadius: 6,
        backgroundColor: theme.colors.background.canvas,
    },
}));

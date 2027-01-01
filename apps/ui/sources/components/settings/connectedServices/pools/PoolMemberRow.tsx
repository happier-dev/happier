import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { resolveQuotaMeterTone } from '@/sync/domains/connectedServices/resolveQuotaTone';
import { formatConnectedServiceQuotaReportedAmount } from '@/sync/domains/connectedServices/accountUsage/formatProviderUsageAmount';
import type { ConnectedAccountIndexMeter } from '../index/projectIndexMeters';
import { t } from '@/text';
import { presentConnectedAccountSignedOut, type SignedOutAccount } from '../account/connectedAccountCredentialStatusLabel';

import { UsageMeterRow, UsageMeterStack } from '../usage/UsageMeterRow';

/** One window on a member's row, as the summary-meter owner selects it. */
export type PoolMemberMeter = ConnectedAccountIndexMeter;

/** What the row shows beside the member: its limits, a quiet state, or nothing. */
export type PoolMemberUsage =
    | Readonly<{ kind: 'meters'; meters: readonly PoolMemberMeter[] }>
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'off' }>
    /** `onSignInAgain` signs the member's own account in; a shared one is signed in by the person who shared it. */
    | Readonly<{ kind: 'signedOut'; account?: SignedOutAccount; onSignInAgain?: () => void }>
    | Readonly<{ kind: 'none' }>;

/** A quiet line under the identity: why a member is off, or how old its usage is. */
export type PoolMemberNote = Readonly<{ icon: 'info'; text: string }>;

const LOADING_METERS = ['first', 'second'] as const;
/** The meter's card columns (name, value, reset) with a readable bar between them. */
const USAGE_COLUMN_WIDTH_PX = 296;
/**
 * Below this row width the meters move under the member's identity (the lab's phone twin) while the
 * switch stays beside the name: the rest of the row is the handle, the controls and room for an email.
 * Compact rows offer the remaining actions by long press; intentional Organize mode supplies the shared
 * drag grip on phones.
 */
const INLINE_USAGE_MIN_ROW_WIDTH_PX = USAGE_COLUMN_WIDTH_PX + 344;

/**
 * A pool member (lab `csvc` PL): drag handle (priority), its name (Active), who it is (email · plan) and
 * — beside it — its own limits on the one meter; the on/off switch (`enabled`) and ⋯ for the rest (make
 * active, move, remove). The row itself opens the account. A switched-off member
 * says it is not used, and one the pool turned off says why.
 */
export const PoolMemberRow = React.memo(function PoolMemberRow(props: Readonly<{
    testID: string;
    title: string;
    identityLabel: string | null;
    active: boolean;
    enabled: boolean;
    note: PoolMemberNote | null;
    usage: PoolMemberUsage;
    /** Null when the member cannot be made active from here (already active, or fallback unavailable). */
    onMakeActive: (() => void) | null;
    onEnabledChange: ((enabled: boolean) => void) | null;
    onOpen: (() => void) | null;
    actions: ReadonlyArray<ItemAction>;
    /** Shared entity handle; intentional Organize mode makes it available on phones. */
    reorderHandle?: React.ReactNode;
    showDivider?: boolean;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { title } = props;
    const [inlineUsage, setInlineUsage] = React.useState(true);
    const [actionsOpen, setActionsOpen] = React.useState(false);
    const openActions = React.useCallback(() => setActionsOpen(true), []);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const width = event.nativeEvent.layout.width;
        if (!Number.isFinite(width) || width <= 0) return;
        const next = width >= INLINE_USAGE_MIN_ROW_WIDTH_PX;
        setInlineUsage((current) => (current === next ? current : next));
    }, []);

    const signedOut = props.usage.kind === 'signedOut' ? presentConnectedAccountSignedOut(props.usage.account) : null;
    const onSignInAgain = props.usage.kind === 'signedOut' ? props.usage.onSignInAgain : undefined;
    // One line per window, beside the name or under it (lab csvc PL): two windows stand level with the name
    // and its email, so the meters never outgrow the row.
    const usage = props.usage.kind === 'meters' && props.usage.meters.length > 0 ? (
        <UsageMeterStack testID={`${props.testID}:meters`}>
            {props.usage.meters.map((meter) => (
                <UsageMeterRow
                    key={meter.meterId}
                    label={meter.label}
                    remainingPct={meter.remainingPct}
                    amount={formatConnectedServiceQuotaReportedAmount(meter.reportedAmount)}
                    resetsAt={meter.resetsAt}
                    tone={resolveQuotaMeterTone(meter)}
                    estimated={meter.status === 'estimated'}
                    size="card"
                />
            ))}
        </UsageMeterStack>
    ) : props.usage.kind === 'loading' ? (
        <UsageMeterStack testID={`${props.testID}:meters-loading`}>
            {LOADING_METERS.map((key) => (
                <UsageMeterRow key={key} label="" remainingPct={null} resetsAt={null} tone="neutral" size="card" loading />
            ))}
        </UsageMeterStack>
    ) : signedOut ? (
        // Its last-known limits can't be refreshed, so the row says why instead of showing them as current.
        <View style={styles.signedOut}>
            <Text testID={`${props.testID}:signed-out`} style={styles.quiet} numberOfLines={2}>
                {onSignInAgain ? signedOut.state : signedOut.phrase}
            </Text>
            {onSignInAgain ? <TextLinkButton testID={`${props.testID}:sign-in-again`} size="meta" tone="strong"
                label={signedOut.action} accessibilityLabel={joinHappierFacts(signedOut.action, title)} onPress={onSignInAgain} /> : null}
        </View>
    ) : props.usage.kind === 'off' ? (
        <Text testID={`${props.testID}:off`} style={styles.quiet} numberOfLines={2}>
            {t('connectedServicesPool.offNotUsed')}
        </Text>
    ) : null;

    // Making a member active is an occasional decision, so it lives in ⋯ with the other rare actions; the
    // Active pill beside the name says which member is. The row opens the account.
    const signInLabel = signedOut?.action;
    const actions = React.useMemo<ItemAction[]>(() => [
        ...(onSignInAgain && signInLabel ? [{
            id: `${props.testID}:action:sign-in-again`,
            title: signInLabel,
            icon: 'sign-in' as const,
            onPress: onSignInAgain,
        }] : []),
        ...(props.onMakeActive === null ? [] : [{
            id: `${props.testID}:action:make-active`,
            title: t('connectedServices.detail.groupActions.makeActive'),
            icon: 'check-circle' as const,
            onPress: props.onMakeActive,
        }]),
        ...props.actions,
    ], [onSignInAgain, props.actions, props.onMakeActive, props.testID, signInLabel]);

    const row = (
        <View testID={`${props.testID}:layout`} onLayout={onLayout}>
            <Item
                // Item measures a trailing operation only while it sits inline and keeps a stacked one
                // stacked; crossing this row's own breakpoint changes what trails (meters move under the
                // name), so the row lays its controls out afresh rather than inheriting the wide verdict.
                key={inlineUsage ? 'inline-usage' : 'usage-below'}
                testID={props.testID}
                dataSet={{ entityDragBody: 'true' }}
                onLongPress={(Platform.OS !== 'web' || !inlineUsage) && actions.length > 0 ? openActions : undefined}
                onContextMenu={!inlineUsage && actions.length > 0 ? (event) => { (event as { preventDefault?: () => void }).preventDefault?.(); setActionsOpen(true); } : undefined}
                accessibilityActions={!inlineUsage ? actions.filter((action) => !action.disabled).map((action) => ({ name: action.id, label: action.title })) : undefined}
                onAccessibilityAction={!inlineUsage ? (event) => actions.find((action) => action.id === event.nativeEvent.actionName)?.onPress?.() : undefined}
                onKeyDown={!inlineUsage ? (event) => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault?.(); setActionsOpen(true); } } : undefined}
                title={title}
                titleAccessory={props.active ? (
                    <StatusPill testID={`${props.testID}:active`} variant="neutral" hideDot label={t('connectedServicesPool.active')} />
                ) : undefined}
                titleStyle={props.enabled ? undefined : styles.muted}
                subtitle={props.identityLabel ?? undefined}
                subtitleAccessory={props.note ? (
                    <View testID={`${props.testID}:note`} style={styles.note}>
                        {/* A stale check or an automatic switch-off is a fact, not a call to act: neutral ink (amber means "needs you"). */}
                        <Icon name={props.note.icon} size={12} color={theme.colors.text.secondary} />
                        <Text style={styles.noteText} numberOfLines={2}>{props.note.text}</Text>
                    </View>
                ) : undefined}
                onPress={props.onOpen ?? undefined}
                leftElement={props.reorderHandle}
                // The handle is a control of its own, never inside the row's button.
                leftElementOutsidePressable
                bottomElement={!inlineUsage ? usage : undefined}
                bottomElementOutsidePressable={onSignInAgain !== undefined}
                rightElement={(
                    <View style={styles.right}>
                        {inlineUsage ? <View style={styles.usage}>{usage}</View> : null}
                        <View style={styles.controls}>
                            {/* A host that only reads the pool (the multi-provider editor) offers no switch to show off. */}
                            {props.onEnabledChange === null ? null : <Switch
                                testID={`${props.testID}:enabled`}
                                value={props.enabled}
                                onValueChange={props.onEnabledChange}
                                accessibilityLabel={t('connectedServicesPool.memberOnA11y', { name: title })}
                                compact
                            />}
                            {actions.length > 0 ? (
                                <ItemRowActions
                                    title={title}
                                    actions={actions}
                                    iconSize={18}
                                    compactThreshold={Number.POSITIVE_INFINITY}
                                    compactActionIds={[]}
                                    overflowTriggerTestID={`${props.testID}:actions-menu`}
                                    overflowOpen={actionsOpen}
                                    onOverflowOpenChange={setActionsOpen}
                                    renderOverflowTrigger={!inlineUsage ? () => null : undefined}
                                />
                            ) : null}
                        </View>
                    </View>
                )}
                rightElementOutsidePressable
                showChevron={false}
                accessoryLayout="inline"
                showDivider={props.showDivider}
            />
        </View>
    );
    return row;
});

const stylesheet = StyleSheet.create((theme) => ({
    right: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s16,
        flexShrink: 1,
        minWidth: 0,
    },
    usage: {
        width: USAGE_COLUMN_WIDTH_PX,
        maxWidth: '100%',
        flexShrink: 1,
        minWidth: 0,
    },
    controls: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        flexShrink: 0,
    },
    muted: {
        color: theme.colors.text.secondary,
    },
    note: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        marginTop: 3,
    },
    noteText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    signedOut: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: theme.space.s8,
    },
    quiet: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
}));

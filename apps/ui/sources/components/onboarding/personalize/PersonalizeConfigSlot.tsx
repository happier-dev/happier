import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierModalCardFooterActions } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { resolveVerticalScrollEdgeMaskStyle } from '@/components/ui/scroll/resolveScrollEdgeMaskStyle';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { personalizeLayoutTokens } from './personalizeLayoutTokens';

export type PersonalizeConfigAction = () => void | Promise<void>;

export type PersonalizeConfigControllerSurface = Readonly<{
    body: React.ReactNode;
    onPrimary?: PersonalizeConfigAction | null;
    primaryLabel: React.ReactNode;
    primaryDisabled?: boolean | null;
    onBack?: PersonalizeConfigAction | null;
    backLabel?: React.ReactNode;
    showBack?: boolean | null;
    onSkip?: PersonalizeConfigAction | null;
    skipLabel?: React.ReactNode | null;
    skipDisabled?: boolean | null;
    showSkip?: boolean | null;
    footerHint?: React.ReactNode | null;
}>;

/**
 * - `scroll` (default): the config body owns its own vertical ScrollView. Used by
 *   the mobile story-scroller thumb zone where the slot is a self-contained,
 *   height-bounded region.
 * - `flow`: the slot contributes its content to a SINGLE outer ScrollView owned by
 *   the desktop narration column (R1 WorkflowPanel architecture, D18). The body
 *   flows at natural height (never clipped), a flex spacer pushes the in-flow
 *   footer + actions to the bottom, and the per-step skip is an inline quiet
 *   secondary rather than a floating trailing row.
 */
export type PersonalizeConfigSlotLayout = 'scroll' | 'flow';

export type PersonalizeConfigSlotProps = Readonly<{
    controller: PersonalizeConfigControllerSurface;
    layout?: PersonalizeConfigSlotLayout;
    /**
     * Scroll layout on a phone: `fill` draws the actions as the phone rail under the body; `sheetFooter` leaves them to
     * the sheet frame's footer slot, which draws the same `PersonalizePhoneRail`.
     */
    primarySizing?: 'content' | 'fill' | 'sheetFooter';
    testID?: string;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        flex: 1,
        minHeight: 0,
        width: '100%',
        gap: 14,
    },
    rootFlow: {
        flexGrow: 1,
        minHeight: 0,
        width: '100%',
        gap: 14,
    },
    body: {
        flex: 1,
        minHeight: 0,
        width: '100%',
    },
    bodyFlow: {
        width: '100%',
        minWidth: 0,
    },
    flowSpacer: {
        flex: 1,
        minHeight: 0,
    },
    bodyContent: {
        minWidth: 0,
    },
    footerHint: {
        color: theme.colors.text.secondary,
        fontSize: 13,
        lineHeight: 18,
    },
    actionBar: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s10,
        flexWrap: 'wrap',
    },
    secondaryActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        flexWrap: 'wrap',
        minWidth: 0,
    },
    phoneRail: {
        flexDirection: 'row',
        alignItems: 'center',
        width: '100%',
    },
    phoneRailActions: {
        flex: 1,
        minWidth: 0,
    },
    skipRow: {
        alignItems: 'center',
        alignSelf: 'flex-end',
        marginTop: theme.space.s10,
        minHeight: 18,
        width: personalizeLayoutTokens.action.trailingRailWidth,
    },
}));

/**
 * Next is the app's primary button (its gradient, in both themes), Back its secondary, and the quiet actions (Skip, a
 * scroll layout's Back) the ghost; the page draws none of them itself. A phone's rail takes the sheet's footer height.
 */
function ConfigActionButton(props: Readonly<{
    label: React.ReactNode;
    onPress: PersonalizeConfigAction;
    disabled?: boolean | null;
    primary?: boolean;
    /** On a phone sheet's rail: the sheet footer's one action height. */
    sheet?: boolean;
    quiet?: boolean;
    testID: string;
}>): React.ReactElement {
    return (
        <RoundButton
            testID={props.testID}
            size={props.sheet ? 'sheet' : 'normal'}
            display={props.primary ? 'default' : props.quiet ? 'ghost' : 'secondary'}
            title={props.label}
            disabled={props.disabled === true}
            onPress={() => { void props.onPress(); }}
        />
    );
}

function ConfigFooterHint(props: Readonly<{
    footerHint: React.ReactNode;
    testID: string;
}>): React.ReactElement {
    const styles = stylesheet;
    return (
        <View testID={props.testID}>
            {typeof props.footerHint === 'string' || typeof props.footerHint === 'number' ? (
                <Text style={styles.footerHint}>{props.footerHint}</Text>
            ) : (
                props.footerHint
            )}
        </View>
    );
}

/**
 * The phone rail (lab pphone-P1), in the sheet frame's footer slot or, on the route page, under the body: Skip leads as a quiet text action at its
 * own width, and the button actions take the rest through the shared phone footer, the primary last, nearest the thumb.
 */
export function PersonalizePhoneRail(props: Readonly<{ controller: PersonalizeConfigControllerSurface; testID: string }>): React.ReactElement | null {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { controller, testID } = props;
    const showBack = controller.showBack !== false && Boolean(controller.onBack);
    const showSkip = controller.showSkip !== false && Boolean(controller.onSkip);
    const showPrimary = Boolean(controller.onPrimary);
    if (!showBack && !showSkip && !showPrimary) return null;
    return (
        <View testID={`${testID}-actions`} style={[styles.phoneRail, { gap: theme.space.s16 }]}>
            {showSkip && controller.onSkip ? <ConfigActionButton testID={`${testID}-skip`}
                label={controller.skipLabel ?? t('common.skip')} disabled={controller.skipDisabled}
                onPress={controller.onSkip} quiet sheet /> : null}
            <View style={styles.phoneRailActions}>
                <HappierModalCardFooterActions phoneSheet gap={theme.space.s10}>
                    {[
                        showBack && controller.onBack ? <ConfigActionButton key="back" testID={`${testID}-back`}
                            label={controller.backLabel ?? t('common.back')} onPress={controller.onBack} sheet /> : null,
                        showPrimary && controller.onPrimary ? <ConfigActionButton key="primary" testID={`${testID}-primary`}
                            label={controller.primaryLabel} disabled={controller.primaryDisabled}
                            primary sheet onPress={controller.onPrimary} /> : null,
                    ].filter(Boolean)}
                </HappierModalCardFooterActions>
            </View>
        </View>
    );
}

export function PersonalizeConfigSlot(props: PersonalizeConfigSlotProps): React.ReactElement {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const testID = props.testID ?? 'personalize-config-slot';
    const controller = props.controller;
    const layout: PersonalizeConfigSlotLayout = props.layout ?? 'scroll';
    const showBack = controller.showBack !== false && Boolean(controller.onBack);
    const showSkip = controller.showSkip !== false && Boolean(controller.onSkip);
    const showPrimary = Boolean(controller.onPrimary);
    const hasActions = showBack || showSkip || showPrimary;
    // The scrolled body fades into the head and the sheet footer at whichever edge has more to read (the mask is a web
    // style), as a card's own scrolled body does, so a tile is never sliced by a hard cut.
    const faded = Platform.OS === 'web';
    const fades = useScrollEdgeFades({ enabledEdges: { top: faded, bottom: faded } });
    const maskStyle = React.useMemo(() => faded
        ? resolveVerticalScrollEdgeMaskStyle(fades.visibility, { fadeSize: theme.space.s16 }) : null,
    [faded, fades.visibility, theme.space.s16]);

    // Flow layout (D18): the body flows at natural height inside the desktop
    // column's single outer ScrollView — never bounded by an inner scroller — and
    // a flex spacer pushes the in-flow footer + action bar to the pane bottom.
    // The per-step skip lives inline as a quiet secondary so there is exactly one
    // advance affordance (primary) and no floating trailing skip/dot chrome.
    if (layout === 'flow') {
        return (
            <View testID={testID} style={styles.rootFlow}>
                <View testID={`${testID}-body`} style={styles.bodyFlow}>
                    {controller.body}
                </View>
                <View style={styles.flowSpacer} />
                {controller.footerHint ? (
                    <ConfigFooterHint footerHint={controller.footerHint} testID={`${testID}-footer`} />
                ) : null}
                {hasActions ? (
                    <View testID={`${testID}-actions`} style={styles.actionBar}>
                        <View style={styles.secondaryActions}>
                            {showSkip && controller.onSkip ? (
                                <ConfigActionButton
                                    testID={`${testID}-skip`}
                                    label={controller.skipLabel ?? t('common.skip')}
                                    disabled={controller.skipDisabled}
                                    onPress={controller.onSkip}
                                    quiet
                                />
                            ) : null}
                        </View>
                        <View style={styles.secondaryActions}>
                            {showBack && controller.onBack ? (
                                <ConfigActionButton
                                    testID={`${testID}-back`}
                                    label={controller.backLabel ?? t('common.back')}
                                    onPress={controller.onBack}
                                />
                            ) : null}
                            {showPrimary && controller.onPrimary ? (
                                <ConfigActionButton
                                    testID={`${testID}-primary`}
                                    label={controller.primaryLabel}
                                    disabled={controller.primaryDisabled}
                                    primary
                                    onPress={controller.onPrimary}
                                />
                            ) : null}
                        </View>
                    </View>
                ) : null}
            </View>
        );
    }

    return (
        <View testID={testID} style={styles.root}>
            <ScrollView
                testID={`${testID}-body`}
                style={[styles.body, maskStyle]}
                contentContainerStyle={styles.bodyContent}
                showsVerticalScrollIndicator={false}
                {...(faded ? { onLayout: fades.onViewportLayout, onContentSizeChange: fades.onContentSizeChange, onScroll: fades.onScroll,
                    onMomentumScrollEnd: fades.onMomentumScrollEnd, scrollEventThrottle: 16 } : null)}
            >
                {controller.body}
            </ScrollView>
            {controller.footerHint ? (
                <ConfigFooterHint footerHint={controller.footerHint} testID={`${testID}-footer`} />
            ) : null}
            {props.primarySizing === 'sheetFooter' ? null : props.primarySizing === 'fill' ? (
                <PersonalizePhoneRail controller={controller} testID={testID} />
            ) : hasActions ? (
                <>
                    <View testID={`${testID}-actions`} style={styles.actionBar}>
                        <View style={styles.secondaryActions}>
                            {showBack && controller.onBack ? (
                                <ConfigActionButton
                                    testID={`${testID}-back`}
                                    label={controller.backLabel ?? t('common.back')}
                                    onPress={controller.onBack}
                                    quiet
                                />
                            ) : null}
                        </View>
                        {showPrimary && controller.onPrimary ? (
                            <ConfigActionButton
                                testID={`${testID}-primary`}
                                label={controller.primaryLabel}
                                disabled={controller.primaryDisabled}
                                primary
                                onPress={controller.onPrimary}
                            />
                        ) : null}
                    </View>
                    {showSkip && controller.onSkip ? (
                        <View testID={`${testID}-skip-row`} style={styles.skipRow}>
                            <ConfigActionButton
                                testID={`${testID}-skip`}
                                label={controller.skipLabel ?? t('common.skip')}
                                disabled={controller.skipDisabled}
                                onPress={controller.onSkip}
                                quiet
                            />
                        </View>
                    ) : null}
                </>
            ) : null}
        </View>
    );
}

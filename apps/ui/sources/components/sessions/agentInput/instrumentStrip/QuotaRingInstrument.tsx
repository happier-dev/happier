import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useSharedValue } from 'react-native-reanimated';
import { GaugeRing } from '@/components/instrument/gauge/GaugeRing';

import { SessionUsagePopoverContent } from '@/components/navigation/shell/sidebarFooter/SessionUsagePopoverContent';
import { RAIL_POPOVER_WIDE_WIDTH_PX } from '@/components/navigation/shell/sidebarFooter/sidebarFooterLayout';
import { TokenUsageRing, type TokenUsageTone } from '@/components/sessions/usage';
import { useHoverPreviewPopover, type HoverPreviewScope } from '@/components/ui/popover/useHoverPreviewPopover';
import { Text } from '@/components/ui/text/Text';
import type { ConnectedServiceQuotaGaugeViewModel } from '@/sync/domains/connectedServices/connectedServiceQuotaGauge';
import type { Metadata } from '@happier-dev/session-core/state';
import { t } from '@/text';

import { AgentInputContentPopover } from '../components/AgentInputContentPopover';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { instrumentStripStyles, useInstrumentStripHitReach } from './instrumentStripStyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

/**
 * Plan/quota usage instrument: the ring is the session's tightest limit (the canonical System-B quota
 * view model). Resting on it previews and a press pins the one Usage popover (lab `csvc` U3), scoped
 * to the account this session signs in with, with "All accounts" to widen it.
 */

export type QuotaRingInstrumentProps = Readonly<{
    viewModel: ConnectedServiceQuotaGaugeViewModel | null;
    onRetry?: (() => void) | null;
    /** The session's metadata and agent: the popover reads which account the session signs in with. */
    metadata?: Metadata | null;
    agentId?: string | null;
    /** The session's own usage-reset action, for a session that signs in on its own. */
    onRecoveryCreditPress?: () => void;
    recoveryCreditPending?: boolean;
    /** Show the provider caption under the ring (≥360px available width). */
    showProviderGlyph: boolean;
    /** Also name a lone ring; multiple rings always show their usage windows. */
    showLabels?: boolean;
    popoverScope?: HoverPreviewScope;
    testID?: string;
}>;

function mapQuotaToneToTokenTone(tone: ConnectedServiceQuotaGaugeViewModel['tone']): TokenUsageTone {
    if (tone === 'critical') return 'critical';
    if (tone === 'warning') return 'warning';
    return 'neutral';
}

export const QuotaRingInstrument = React.memo(function QuotaRingInstrument(props: QuotaRingInstrumentProps) {
    const styles = quotaStyles;
    const anchorRef = React.useRef(null);
    const hitReach = useInstrumentStripHitReach();
    // Resting the pointer on the ring previews the popover (web); a press pins it (the shared hover owner).
    const { mode, toggle, close, hoverProps, popoverLayer } = useHoverPreviewPopover({
        enabled: Platform.OS === 'web',
        scope: props.popoverScope,
    });

    const { viewModel } = props;
    // Keep the drawn windows independent of the chosen headline number: a lone ring may carry the number chosen for
    // another window, but rings side by side each carry their own window's name and number.
    const rings = !viewModel ? [] : viewModel.usageRings.length > 0
        ? viewModel.usageRings
        : [{
            meterId: viewModel.effectiveMeter.meterId,
            label: viewModel.effectiveMeter.label,
            usedPct: viewModel.usedPct,
            valueLabel: viewModel.valueLabel,
            tone: viewModel.tone,
        }];
    const ringAccessibilityValues = rings.map((ring) => `${ring.label} ${ring.valueLabel}`);
    const accessibilityLabel = t('agentInput.providerUsage.accessibilityLabel', {
        value: viewModel ? [...new Set([
            `${viewModel.ringValueWindowLabel} ${viewModel.ringValueText}`,
            ...ringAccessibilityValues,
        ])].join(', ') : t('usage.board.page.readFailedTitle'),
    });
    const providerCaption = viewModel?.scopePrefix ?? viewModel?.providerDisplayName;
    // Each ring says what is left beside it ("9% left"), at every width: a bare number inside the ring
    // next to the context gauge reads as another percentage used. A compact strip drops only the caption.

    return (
        <>
            <View ref={anchorRef} style={styles.trigger} {...hoverProps}>
                <HappierPressable
                    testID={props.testID ?? 'session-instrument-quota-ring'}
                    accessibilityRole="button"
                    accessibilityLabel={accessibilityLabel}
                    onPress={() => toggle()}
                    hitReach={hitReach}
                    style={({ pressed }) => (pressed ? styles.triggerPressed : null)}
                >
                    {viewModel ? (
                        <View style={styles.rings}>
                            {rings.map((ring, index) => {
                                const isPrimary = index === 0;
                                const testIDSuffix = isPrimary ? '' : `:${ring.meterId}`;
                                return (
                                    <View key={ring.meterId} style={styles.ring}>
                                        {props.showLabels === true || rings.length > 1 ? (
                                            <Text
                                                testID={`session-instrument-quota-meter-label${testIDSuffix}`}
                                                style={instrumentStripStyles.instrumentLabelText}
                                                numberOfLines={1}
                                            >
                                                {rings.length === 1 ? viewModel.ringValueWindowLabel : ring.label}
                                            </Text>
                                        ) : null}
                                        <TokenUsageRing
                                            used={ring.usedPct}
                                            limit={100}
                                            label={rings.length === 1 ? accessibilityLabel : ringAccessibilityValues[index]!}
                                            tone={mapQuotaToneToTokenTone(ring.tone)}
                                            size={16}
                                            strokeWidth={2}
                                            ringTestID={`session-instrument-quota-ring-arc${testIDSuffix}`}
                                        />
                                        <Text
                                            testID={`session-instrument-quota-ring-value${testIDSuffix}`}
                                            style={instrumentStripStyles.instrumentValueText}
                                            numberOfLines={1}
                                        >
                                            {rings.length === 1 ? viewModel.ringValueText : ring.valueLabel}
                                        </Text>
                                    </View>
                                );
                            })}
                        </View>
                    ) : <UnknownQuotaRing />}
                </HappierPressable>
                {props.showProviderGlyph && providerCaption ? (
                    <Text style={styles.providerCaption} numberOfLines={1}>
                        {providerCaption}
                    </Text>
                ) : null}
            </View>

            <AgentInputContentPopover
                open={mode !== 'closed'}
                autoFocusOnOpen={mode === 'open'}
                hoverProps={hoverProps}
                layer={popoverLayer}
                anchorRef={anchorRef}
                onRequestClose={close}
                maxWidthCap={RAIL_POPOVER_WIDE_WIDTH_PX}
                testID="session-instrument-quota-popover"
                content={(
                    <SessionUsagePopoverContent
                        close={close}
                        metadata={props.metadata ?? null}
                        agentId={props.agentId ?? null}
                        viewModel={viewModel}
                        quotaReadFailure={viewModel ? undefined : { onRetry: props.onRetry }}
                        onUseReset={props.onRecoveryCreditPress}
                        resetPending={props.recoveryCreditPending}
                    />
                )}
            />
        </>
    );
});

/** The failed first read keeps its quiet track and dot inside the shared quota control. */
function UnknownQuotaRing() {
    const { theme } = useUnistyles();
    const fillPct = useSharedValue(0);
    const strokeColor = useSharedValue(theme.colors.text.tertiary);
    return (
        <View style={quotaStyles.ring}>
            <GaugeRing fillPct={fillPct} strokeColor={strokeColor} size={16} trackColor={theme.colors.border.default}
                stale staleDotColor={theme.colors.text.tertiary} testID="session-instrument-quota-ring-arc" />
            <Text testID="session-instrument-quota-ring-value" style={[instrumentStripStyles.instrumentValueText, { color: theme.colors.text.tertiary }]}
                numberOfLines={1}>
                {t('usage.board.page.readFailedTitle')}
            </Text>
        </View>
    );
}

const quotaStyles = StyleSheet.create((theme) => ({
    trigger: {
        alignItems: 'center',
        justifyContent: 'center',
        gap: 1,
    },
    triggerPressed: {
        opacity: motionTokens.press.opacitySubtle,
    },
    rings: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    ring: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    providerCaption: {
        fontSize: 8,
        lineHeight: 9,
        letterSpacing: 0.4,
        textTransform: 'uppercase',
        color: theme.colors.text.tertiary,
        maxWidth: 44,
    },
}));

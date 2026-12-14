import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { readMachineTelemetryV1 } from '@happier-dev/protocol';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useNowMs } from '@/hooks/time/useNowMs';
import { resolveSleepInhibitionPresentation } from '@/sync/domains/machines/sleepInhibitionPresentation';
import { t } from '@/text';

import { describeSleepInhibition } from './sleepInhibitionText';

const styles = StyleSheet.create(() => ({
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    badge: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
    },
}));

/**
 * Compact machine-list telemetry: CPU, sleep inhibition and idle time come from
 * the heartbeat's `telemetryV1`. The sleep badge additionally checks the
 * published expiry against the shared minute clock, so an elapsed guarantee
 * shows no remaining window while inhibition stays active.
 */
export function MachineTelemetryBadges(props: Readonly<{ daemonState: unknown }>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const nowMs = useNowMs();
    const telemetry = readMachineTelemetryV1(props.daemonState);
    if (!telemetry) return null;
    const sleep = resolveSleepInhibitionPresentation(telemetry.sleepInhibition, nowMs);
    const minutesSinceInteraction = telemetry.lastInteractionAtMs === null
        ? null
        : Math.max(0, Math.round((telemetry.sampledAtMs - telemetry.lastInteractionAtMs) / 60_000));
    const sleepRemainingMinutes = sleep?.phase === 'active'
        ? Math.max(1, Math.ceil((sleep.remainingMs ?? 0) / 60_000))
        : null;
    return (
        <View style={styles.row}>
            {telemetry.cpuPercent !== null ? (
                <View style={styles.badge} accessible accessibilityLabel={t('machine.notifications.telemetryCpu')}>
                    <Icon name="cpu" size={12} color={theme.colors.text.secondary} />
                    <Text style={{ color: theme.colors.text.secondary, fontSize: 12 }}>{telemetry.cpuPercent}%</Text>
                </View>
            ) : null}
            <View
                style={styles.badge}
                accessible
                accessibilityLabel={describeSleepInhibition(sleep)}
            >
                <Icon
                    name={sleep?.active ? 'sun' : 'moon'}
                    size={12}
                    color={sleep?.active ? theme.colors.status.connected : theme.colors.text.secondary}
                />
                {sleepRemainingMinutes !== null ? (
                    <Text style={{ color: theme.colors.text.secondary, fontSize: 12 }}>{sleepRemainingMinutes}m</Text>
                ) : null}
            </View>
            {minutesSinceInteraction !== null ? (
                <View style={styles.badge} accessible accessibilityLabel={t('machine.notifications.telemetryLastInteraction')}>
                    <Icon name="clock" size={12} color={theme.colors.text.secondary} />
                    <Text style={{ color: theme.colors.text.secondary, fontSize: 12 }}>{minutesSinceInteraction}m</Text>
                </View>
            ) : null}
        </View>
    );
}

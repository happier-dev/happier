import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { formatMachineDuration } from '@/components/machines/durationWords';
import { useElapsedMs, useRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { useBareContentInsetPx } from '@/components/ui/lists/bareRowBleed';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import type { MachineCaretakingRead } from './useMachineCaretaking';

/** A Machine the Home watches: answering, away but not yet counted as down, or down since a moment. */
type MachineWatch = Readonly<{ kind: 'watching' | 'offline' }> | Readonly<{ kind: 'down'; since: number; told: boolean }>;

function readMachineWatch(read: MachineCaretakingRead | null, online: boolean | null): MachineWatch | null {
    if (read === null || online === null) return null;
    if (online) return { kind: 'watching' };
    const { downSince, toldAt } = read.observation;
    return downSince === null ? { kind: 'offline' } : { kind: 'down', since: downSince, told: toldAt !== null };
}

type Watched = Readonly<{ caretaking: MachineCaretakingRead | null; online: boolean | null }>;

/**
 * The head of "Looked after by" (lab f-f1…f-f4): who, how the watch goes, and what it covers with the last check. Without
 * the Home's own answer it says only who and what.
 */
export function MachineLookedAfterHead(props: Watched & Readonly<{ title: string; line: string; action?: React.ReactNode }>) {
    const watch = readMachineWatch(props.caretaking, props.online);
    const lookedAt = watch === null ? null : props.caretaking?.observation.lastLookedAt ?? null;
    return (
        <ItemGroup title={props.title} surface="none" testID="machine-detail.alwaysOn" action={props.action}
            titleAccessory={watch ? <WatchPill watch={watch} /> : undefined}
            description={lookedAt === null || props.caretaking === null ? props.line
                // While the Machine answers, the Home hears from it all the time: the age it gave stays true and doesn't count up.
                : watch?.kind === 'watching' ? checkedLine(props.line, formatRelativeTime(lookedAt, props.caretaking.readAt))
                    : <CountingCheckedLine line={props.line} at={lookedAt} />} />
    );
}

function checkedLine(line: string, when: string): string {
    return `${line} · ${t('alwaysOnLookAfter.lastCheck', { when })}`;
}

function CountingCheckedLine(props: Readonly<{ line: string; at: number }>) {
    return <>{checkedLine(props.line, useRelativeTime(props.at))}</>;
}

function WatchPill({ watch }: Readonly<{ watch: MachineWatch }>) {
    const { theme } = useUnistyles();
    if (watch.kind === 'down') return <DownPill since={watch.since} />;
    const watching = watch.kind === 'watching';
    return <StatusPill testID="machine-detail.alwaysOn.watch" variant="neutral" shape="capsule" labelStyle={styles.pill}
        dotColor={watching ? theme.colors.status.connected : undefined}
        label={watching ? t('alwaysOnLookAfter.watching') : t('status.offline')} />;
}

function DownPill(props: Readonly<{ since: number }>) {
    return <StatusPill testID="machine-detail.alwaysOn.watch" variant="danger" shape="capsule" labelStyle={styles.pill}
        label={t('alwaysOnLookAfter.down', { duration: formatMachineDuration(useElapsedMs(props.since)) })} />;
}

/**
 * "When it goes down" (lab f-f1…f-f6): its head, the outage as it stands (f-f3), then the responses. The outage has its own
 * place between them, so a response being changed stays as it is when the Machine goes down or comes back.
 */
export function MachineDownGroup(props: Watched & Readonly<{ children: React.ReactNode }>) {
    const watch = readMachineWatch(props.caretaking, props.online);
    const down = watch?.kind === 'down' ? watch : null;
    const title = t('alwaysOnLookAfter.whenItGoesDown');
    return (
        <>
            {/* Its rule opens the rows on a flat page; the outage takes that place while there is one. */}
            <ItemGroup title={title} titleRole="label" description={t('alwaysOnLookAfter.whenItGoesDownLine')} surface={down ? 'none' : undefined} />
            <ItemGroup header="none" surface="none">
                {down ? <OutageLine since={down.since} told={down.told} /> : null}
            </ItemGroup>
            <ItemGroup header="none" accessibilityLabel={title} testID="machine-detail.responses">{props.children}</ItemGroup>
        </>
    );
}

function OutageLine(props: Readonly<{ since: number; told: boolean }>) {
    const { theme } = useUnistyles();
    const insetPx = useBareContentInsetPx();
    return (
        <View testID="machine-detail.outage" style={[styles.outage, { paddingHorizontal: insetPx }]}>
            <StatusDot color={theme.colors.state.danger.foreground} />
            <Text variant="body" style={styles.outageText}>
                <Text variant="body" emphasis="semiBold">
                    {t('alwaysOnLookAfter.down', { duration: formatMachineDuration(useElapsedMs(props.since)) })}
                </Text>
                {props.told ? ` · ${t('alwaysOnLookAfter.toldYou')}` : null}
            </Text>
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    pill: { ...Typography.variant('meta', 'medium') },
    outage: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingBottom: theme.space.s10 },
    outageText: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
}));
